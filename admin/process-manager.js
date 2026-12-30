const { EventEmitter } = require('events')
const fs = require('fs')
const path = require('path')
const { spawn, execFile } = require('child_process')
const { StringDecoder } = require('string_decoder')

const MAX_LOG_ENTRIES = 2000
const MAX_LINE_CHARS = 16384
const BATCH_INTERVAL_MS = 60
const CRASH_WINDOW_MS = 2 * 60 * 1000
const ANSI_REGEX = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g

function stripAnsi(str) {
    return String(str ?? '').replace(ANSI_REGEX, '').replace(/\r/g, '')
}

function isPidAlive(pid) {
    if (!Number.isInteger(pid) || pid <= 0) return false
    try {
        process.kill(pid, 0)
        return true
    } catch (err) {
        return err?.code === 'EPERM'
    }
}

function classifyLogLine(target, plainText, stream) {
    if (stream === 'stdin') return { isHeader: true, level: 'SYSTEM' }
    if (target === 'server') {
        const header = plainText.match(/^\[(\d{2}:\d{2}:\d{2})\]\s+\[[^/\]]+\/(TRACE|DEBUG|INFO|WARN|ERROR|FATAL)\]/i)
        if (header) {
            const rawLvl = header[2].toUpperCase()
            if (rawLvl === 'ERROR' || rawLvl === 'FATAL') return { isHeader: true, level: 'ERROR' }
            if (rawLvl === 'WARN') return { isHeader: true, level: 'WARN' }
            if (/\[Discord\]|<[^>]+>\s|\u00BB\s/.test(plainText)) return { isHeader: true, level: 'CHAT' }
            return { isHeader: true, level: 'INFO' }
        }
        if (/^\[STDERR\]/i.test(plainText) || stream === 'stderr') {
            if (/Exception|Error:|Caused by:|\tat\s/.test(plainText)) return { isHeader: false, level: 'ERROR' }
        }
        return { isHeader: false, level: null }
    }
    if (/error|fatal|exception|rejected/i.test(plainText) || stream === 'stderr') {
        return { isHeader: true, level: 'ERROR' }
    }
    if (/warn/i.test(plainText)) return { isHeader: true, level: 'WARN' }
    return { isHeader: true, level: 'INFO' }
}

function diagnoseCrash(entries) {
    const recent = entries.slice(-60)
    const joined = recent.map(e => e.text).join('\n')
    let hint = null
    if (/FAILED TO BIND TO PORT|Address already in use/i.test(joined)) {
        hint = '이미 같은 포트를 사용 중인 서버가 있습니다. 기존 서버 창이나 포트 설정을 확인해 주세요.'
    } else if (/OutOfMemoryError|Java heap space/i.test(joined)) {
        hint = '서버 메모리가 부족합니다. 설정 탭에서 최대 메모리(-Xmx)를 늘려 주세요.'
    } else if (/ModLoadingException|Missing or unsupported mandatory dependencies|MixinApplyError/i.test(joined)) {
        hint = '모드 충돌 또는 필수 선행 모드 누락이 발생했습니다. 아래 오류 로그를 확인해 주세요.'
    } else if (/eula\.txt/i.test(joined)) {
        hint = 'eula.txt 동의 설정을 확인해 주세요.'
    }
    const reportMatch = joined.match(/crash-reports[\\/](crash-[^\s"']+\.txt)/i)
    const lastErrors = recent
        .filter(e => e.level === 'ERROR')
        .slice(-3)
        .map(e => e.text.split('\n')[0])
    return {
        hint,
        crashReport: reportMatch ? reportMatch[1] : null,
        lastErrors
    }
}

class ProcessManager extends EventEmitter {
    constructor(paths, options = {}) {
        super()
        this.paths = paths
        this.spawnImpl = options.spawn ?? spawn
        this.execFileImpl = options.execFile ?? execFile
        this.externalChecker = options.externalChecker ?? null
        this.autoSavePaused = false

        this._procs = {
            server: this._createSlot('server'),
            bot: this._createSlot('bot')
        }
        this._seq = 0
        this._pendingBatches = { server: [], bot: [] }
        this._batchTimer = null
        this._waiters = { server: new Set(), bot: new Set() }
        this._externalTimer = null
    }

    _createSlot(target) {
        return {
            target,
            child: null,
            status: 'stopped',
            pid: null,
            startedAt: null,
            readyAt: null,
            stopRequested: false,
            stopRequestedAt: null,
            exitCode: null,
            crashInfo: null,
            crashTimes: [],
            logs: [],
            lineBuffers: { stdout: '', stderr: '' },
            decoders: { stdout: new StringDecoder('utf8'), stderr: new StringDecoder('utf8') }
        }
    }

    _saveRuntimePids() {
        try {
            const data = {
                server: this._procs.server.pid && this._procs.server.child ? { pid: this._procs.server.pid, startedAt: this._procs.server.startedAt } : null,
                bot: this._procs.bot.pid && this._procs.bot.child ? { pid: this._procs.bot.pid, startedAt: this._procs.bot.startedAt } : null
            }
            if (!data.server && !data.bot) {
                if (fs.existsSync(this.paths.runtimePidsFile)) fs.rmSync(this.paths.runtimePidsFile, { force: true })
                return
            }
            fs.mkdirSync(path.dirname(this.paths.runtimePidsFile), { recursive: true })
            fs.writeFileSync(this.paths.runtimePidsFile, JSON.stringify(data, null, 2) + '\n', 'utf8')
        } catch {}
    }

    _readRuntimePids() {
        try {
            if (!fs.existsSync(this.paths.runtimePidsFile)) return {}
            return JSON.parse(fs.readFileSync(this.paths.runtimePidsFile, 'utf8')) || {}
        } catch {
            return {}
        }
    }

    getState(target) {
        if (target) return this._serializeSlot(this._procs[target])
        return {
            server: this._serializeSlot(this._procs.server),
            bot: this._serializeSlot(this._procs.bot)
        }
    }

    _serializeSlot(slot) {
        const unavailableReason = this._availabilityIssue(slot.target)
        const status = unavailableReason && slot.status === 'stopped' ? 'unavailable' : slot.status
        const now = Date.now()
        const recentCrashes = slot.crashTimes.filter(t => now - t <= CRASH_WINDOW_MS).length
        return {
            target: slot.target,
            status,
            pid: slot.pid,
            startedAt: slot.startedAt,
            readyAt: slot.readyAt,
            stopRequestedAt: slot.stopRequestedAt,
            exitCode: slot.exitCode,
            crashInfo: slot.crashInfo,
            crashLoopWarning: recentCrashes >= 3,
            autoSavePaused: slot.target === 'server' ? this.autoSavePaused : false,
            canSendCommand: slot.target === 'server' && Boolean(slot.child) && (slot.status === 'running' || slot.status === 'starting'),
            unavailableReason
        }
    }

    _availabilityIssue(target) {
        if (target === 'server') {
            if (!this.paths.hasServer) return 'server 폴더를 찾지 못했습니다.'
            if (!this.paths.forge) return 'Forge win_args.txt를 찾지 못했습니다.'
            return null
        }
        if (!this.paths.hasBot) return 'discord-bot/src/index.js를 찾지 못했습니다.'
        if (!this.paths.hasBotEnv) return 'discord-bot/.env 파일이 없습니다. 설정 탭에서 토큰을 저장해 주세요.'
        return null
    }

    hasActiveManaged() {
        return ['server', 'bot'].some(t => Boolean(this._procs[t].child))
    }

    getLogs(target) {
        return this._procs[target]?.logs ?? []
    }

    clearLogs(target) {
        const slot = this._procs[target]
        if (!slot) return
        slot.logs = []
    }

    _emitState() {
        this.emit('state', this.getState())
    }

    _pushLog(target, plainText, stream) {
        const slot = this._procs[target]
        if (!slot) return
        const text = plainText.length > MAX_LINE_CHARS ? plainText.slice(0, MAX_LINE_CHARS) + ' ...(생략)' : plainText
        const { isHeader, level } = classifyLogLine(target, text, stream)
        const now = Date.now()

        let emittedEntry = null
        if (!isHeader && slot.logs.length > 0 && target === 'server') {
            const prev = slot.logs[slot.logs.length - 1]
            if (prev.stream === stream || (prev.level === 'ERROR' || prev.level === 'WARN')) {
                prev.text += '\n' + text
                prev.lines = (prev.lines || 1) + 1
                prev.updated = true
                emittedEntry = { ...prev }
            }
        }
        if (!emittedEntry) {
            const entry = {
                seq: ++this._seq,
                ts: now,
                stream,
                level: level || (stream === 'stderr' ? 'ERROR' : 'INFO'),
                text,
                lines: 1
            }
            slot.logs.push(entry)
            if (slot.logs.length > MAX_LOG_ENTRIES) {
                slot.logs.splice(0, slot.logs.length - MAX_LOG_ENTRIES)
            }
            emittedEntry = entry
        }

        // Startup readiness detection
        if (slot.status === 'starting') {
            if (target === 'server' && /Done \([\d.]+s\)! For help, type "help"/i.test(text)) {
                slot.status = 'running'
                slot.readyAt = now
                this._emitState()
            } else if (target === 'bot' && /\[discord-bot\] Ready as /i.test(text)) {
                slot.status = 'running'
                slot.readyAt = now
                this._emitState()
            }
        }

        // Resolve any console pattern waiters
        for (const w of [...this._waiters[target]]) {
            if (w.regex.test(text)) {
                this._waiters[target].delete(w)
                clearTimeout(w.timer)
                w.resolve(text)
            }
        }

        this._pendingBatches[target].push(emittedEntry)
        if (!this._batchTimer) {
            this._batchTimer = setTimeout(() => {
                this._batchTimer = null
                for (const t of ['server', 'bot']) {
                    if (this._pendingBatches[t].length) {
                        const batch = this._pendingBatches[t]
                        this._pendingBatches[t] = []
                        this.emit('logBatch', { target: t, entries: batch })
                    }
                }
            }, BATCH_INTERVAL_MS)
            this._batchTimer.unref?.()
        }
    }

    _handleStreamChunk(target, stream, chunk) {
        const slot = this._procs[target]
        const decoded = slot.decoders[stream].write(chunk)
        slot.lineBuffers[stream] += decoded
        const parts = slot.lineBuffers[stream].split(/\r?\n/)
        slot.lineBuffers[stream] = parts.pop() ?? ''
        for (const raw of parts) {
            const plain = stripAnsi(raw)
            if (plain.length === 0) continue
            this._pushLog(target, plain, stream)
        }
    }

    _flushStreams(target) {
        const slot = this._procs[target]
        for (const stream of ['stdout', 'stderr']) {
            const tail = slot.lineBuffers[stream] + slot.decoders[stream].end()
            slot.lineBuffers[stream] = ''
            slot.decoders[stream] = new StringDecoder('utf8')
            const plain = stripAnsi(tail)
            if (plain.length > 0) this._pushLog(target, plain, stream)
        }
    }

    async detectExternalProcesses() {
        const saved = this._readRuntimePids()
        let changed = false

        // Check Minecraft server external process
        const srv = this._procs.server
        if (!srv.child) {
            let extServer = false
            if (saved.server?.pid && isPidAlive(Number(saved.server.pid))) {
                extServer = true
            } else if (this.externalChecker) {
                extServer = Boolean(await this.externalChecker('server'))
            } else {
                extServer = await this._probeServerOpenViaScript()
            }
            if (extServer && srv.status !== 'external') {
                srv.status = 'external'
                srv.pid = saved.server?.pid && isPidAlive(Number(saved.server.pid)) ? Number(saved.server.pid) : null
                changed = true
            } else if (!extServer && srv.status === 'external') {
                srv.status = 'stopped'
                srv.pid = null
                changed = true
            }
        }

        // Check Discord bot external process
        const bot = this._procs.bot
        if (!bot.child) {
            let extBotPid = null
            if (saved.bot?.pid && isPidAlive(Number(saved.bot.pid))) {
                extBotPid = Number(saved.bot.pid)
            } else if (fs.existsSync(this.paths.files.botLock)) {
                try {
                    const lockData = JSON.parse(fs.readFileSync(this.paths.files.botLock, 'utf8'))
                    const pid = Number(lockData?.pid)
                    if (isPidAlive(pid)) extBotPid = pid
                } catch {}
            } else if (this.externalChecker) {
                if (await this.externalChecker('bot')) extBotPid = -1
            }
            if (extBotPid != null && bot.status !== 'external') {
                bot.status = 'external'
                bot.pid = extBotPid > 0 ? extBotPid : null
                changed = true
            } else if (extBotPid == null && bot.status === 'external') {
                bot.status = 'stopped'
                bot.pid = null
                changed = true
            }
        }

        if (changed) this._emitState()
        return this.getState()
    }

    _probeServerOpenViaScript() {
        const script = path.join(this.paths.updateDir, 'check-open.ps1')
        if (!fs.existsSync(script) || process.platform !== 'win32') return Promise.resolve(false)
        return new Promise(resolve => {
            this.execFileImpl(
                'powershell',
                ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, this.paths.serverDir, ''],
                { windowsHide: true, timeout: 5000 },
                err => {
                    const code = err ? Number(err.code) : 0
                    resolve(code === 1 || code === 3)
                }
            )
        })
    }

    startExternalPolling(intervalMs = 5000) {
        this.stopExternalPolling()
        this.detectExternalProcesses().catch(() => {})
        this._externalTimer = setInterval(() => {
            this.detectExternalProcesses().catch(() => {})
        }, intervalMs)
        this._externalTimer.unref?.()
    }

    stopExternalPolling() {
        if (this._externalTimer) {
            clearInterval(this._externalTimer)
            this._externalTimer = null
        }
    }

    async start(target) {
        const slot = this._procs[target]
        if (!slot) throw new Error(`알 수 없는 대상: ${target}`)
        const issue = this._availabilityIssue(target)
        if (issue) throw new Error(issue)
        if (slot.child || slot.status === 'starting' || slot.status === 'running' || slot.status === 'stopping') {
            throw new Error(target === 'server' ? '서버가 이미 실행 중입니다.' : '디스코드 봇이 이미 실행 중입니다.')
        }

        // Synchronous transition prevents double-start race before async external check
        slot.status = 'starting'
        slot.stopRequested = false
        slot.stopRequestedAt = null
        slot.exitCode = null
        slot.crashInfo = null
        this._emitState()

        try {
            // Re-check for external processes before spawning
            if (target === 'server') {
                const ext = this.externalChecker ? Boolean(await this.externalChecker('server')) : await this._probeServerOpenViaScript()
                if (ext) {
                    slot.status = 'external'
                    this._emitState()
                    throw new Error('외부 창에서 마인크래프트 서버가 이미 실행 중입니다. 중복 실행은 차단됩니다.')
                }
            } else {
                if (fs.existsSync(this.paths.files.botLock)) {
                    try {
                        const lockData = JSON.parse(fs.readFileSync(this.paths.files.botLock, 'utf8'))
                        if (isPidAlive(Number(lockData?.pid))) {
                            slot.status = 'external'
                            slot.pid = Number(lockData.pid)
                            this._emitState()
                            throw new Error('외부에서 디스코드 봇이 이미 실행 중입니다.')
                        }
                    } catch (err) {
                        if (err.message.includes('이미 실행 중')) throw err
                    }
                }
            }

            let cmd, args, cwd
            if (target === 'server') {
                cmd = this.paths.javaExe
                args = [
                    '@user_jvm_args.txt',
                    '-Dfile.encoding=UTF-8',
                    '-Dstdout.encoding=UTF-8',
                    '-Dstderr.encoding=UTF-8',
                    '-Dconsole.encoding=UTF-8',
                    '-Dterminal.ansi=false',
                    '-Dterminal.jline=false',
                    `@${this.paths.forge.relPath}`,
                    'nogui'
                ]
                cwd = this.paths.serverDir
            } else {
                cmd = this.paths.nodeExe
                args = [this.paths.files.botEntry]
                cwd = this.paths.botDir
            }

            const child = this.spawnImpl(cmd, args, {
                cwd,
                shell: false,
                windowsHide: true,
                stdio: ['pipe', 'pipe', 'pipe']
            })
            slot.child = child
            slot.pid = child.pid ?? null
            slot.startedAt = Date.now()
            slot.readyAt = null
            slot.lineBuffers = { stdout: '', stderr: '' }
            slot.decoders = { stdout: new StringDecoder('utf8'), stderr: new StringDecoder('utf8') }
            this._saveRuntimePids()
            this._pushLog(target, target === 'server' ? '[관리 콘솔] 마인크래프트 서버를 시작합니다.' : '[관리 콘솔] 디스코드 봇을 시작합니다.', 'system')
            this._emitState()

            child.stdout?.on('data', chunk => this._handleStreamChunk(target, 'stdout', chunk))
            child.stderr?.on('data', chunk => this._handleStreamChunk(target, 'stderr', chunk))
            child.on('error', err => {
                this._pushLog(target, `[관리 콘솔] 프로세스 실행 실패: ${err.message}`, 'stderr')
                slot.child = null
                slot.pid = null
                slot.status = 'crashed'
                slot.crashInfo = { hint: `실행 파일을 확인해 주세요: ${cmd}`, crashReport: null, lastErrors: [err.message] }
                this._saveRuntimePids()
                this._emitState()
            })
            child.on('exit', (code, signal) => {
                this._flushStreams(target)
                const wasRequested = slot.stopRequested
                const wasReady = Boolean(slot.readyAt)
                slot.child = null
                slot.pid = null
                slot.exitCode = code
                slot.stopRequested = false
                slot.stopRequestedAt = null
                this._saveRuntimePids()

                for (const w of [...this._waiters[target]]) {
                    this._waiters[target].delete(w)
                    clearTimeout(w.timer)
                    w.reject(new Error('프로세스가 종료되었습니다.'))
                }

                const cleanExit = wasRequested || (code === 0 && (wasReady || target === 'bot'))
                if (cleanExit) {
                    slot.status = 'stopped'
                    slot.crashInfo = null
                    this._pushLog(target, `[관리 콘솔] 정상 종료되었습니다. (종료 코드 ${code ?? 0})`, 'system')
                } else {
                    slot.status = 'crashed'
                    slot.crashTimes.push(Date.now())
                    slot.crashTimes = slot.crashTimes.filter(t => Date.now() - t <= CRASH_WINDOW_MS)
                    slot.crashInfo = diagnoseCrash(slot.logs)
                    this._pushLog(target, `[관리 콘솔] 예기치 않게 종료되었습니다. (종료 코드 ${code ?? signal ?? '?'})`, 'stderr')
                    this.emit('crash', { target, exitCode: code, crashInfo: slot.crashInfo })
                }
                this._emitState()
            })

            return this.getState(target)
        } catch (err) {
            if (!slot.child && slot.status === 'starting') {
                slot.status = 'stopped'
                this._emitState()
            }
            throw err
        }
    }

    sendCommand(target, rawLine) {
        const slot = this._procs[target]
        if (!slot || !slot.child || !slot.child.stdin || slot.child.stdin.destroyed) {
            throw new Error('관리 중인 실행 프로세스에 명령어를 보낼 수 없습니다.')
        }
        const raw = String(rawLine ?? '')
        if (/[\r\n\0]/.test(raw)) {
            throw new Error('명령어에는 줄바꿈 문자를 포함할 수 없습니다.')
        }
        let cmd = raw.trim()
        if (!cmd) throw new Error('명령어를 입력해 주세요.')
        if (target === 'server' && cmd.startsWith('/')) {
            cmd = cmd.slice(1).trim()
        }
        if (!cmd) throw new Error('명령어를 입력해 주세요.')
        slot.child.stdin.write(cmd + '\n', 'utf8')
        this._pushLog(target, `> ${cmd}`, 'stdin')
        return { sent: true, command: cmd }
    }

    waitForConsoleMatch(target, regex, timeoutMs = 25000) {
        const slot = this._procs[target]
        if (!slot || !slot.child) return Promise.reject(new Error('프로세스가 실행 중이 아닙니다.'))
        return new Promise((resolve, reject) => {
            const entry = {
                regex,
                resolve,
                reject,
                timer: setTimeout(() => {
                    this._waiters[target].delete(entry)
                    reject(new Error('응답 대기 시간이 초과되었습니다.'))
                }, timeoutMs)
            }
            this._waiters[target].add(entry)
        })
    }

    async stop(target, { timeoutMs = 30000 } = {}) {
        const slot = this._procs[target]
        if (!slot) throw new Error(`알 수 없는 대상: ${target}`)
        if (!slot.child) {
            if (slot.status === 'external') {
                throw new Error('외부 창에서 실행된 프로세스는 여기서 종료할 수 없습니다.')
            }
            return this.getState(target)
        }
        const child = slot.child
        slot.stopRequested = true
        slot.stopRequestedAt = Date.now()
        slot.status = 'stopping'
        this._emitState()
        this._pushLog(target, '[관리 콘솔] 안전 종료 명령을 보냅니다.', 'system')

        const exitPromise = new Promise(resolve => {
            if (child.exitCode !== null || child.killed) return resolve(true)
            const timer = setTimeout(() => resolve(false), timeoutMs)
            child.once('exit', () => {
                clearTimeout(timer)
                resolve(true)
            })
        })

        try {
            if (child.stdin && !child.stdin.destroyed) {
                child.stdin.write('stop\n', 'utf8')
            } else {
                child.kill('SIGTERM')
            }
        } catch {
            try { child.kill('SIGTERM') } catch {}
        }

        const exited = await exitPromise
        if (!exited && target === 'bot' && slot.child === child) {
            // Bot has no world save risk; clean terminate after stdin timeout.
            await this.forceKill(target, { confirmed: true })
        }
        return this.getState(target)
    }

    async restart(target, options = {}) {
        const slot = this._procs[target]
        if (!slot) throw new Error(`알 수 없는 대상: ${target}`)
        if (slot.child) {
            await this.stop(target, options)
            if (slot.child) throw new Error('안전 종료가 시간 내에 완료되지 않아 재시작을 중단했습니다.')
        }
        return this.start(target)
    }

    async forceKill(target, { confirmed = false } = {}) {
        if (!confirmed) throw new Error('강제 종료는 확인 절차가 필요합니다.')
        const slot = this._procs[target]
        if (!slot || !slot.child) return this.getState(target)
        const pid = Number(slot.child.pid)
        slot.stopRequested = true
        this._pushLog(target, '[관리 콘솔] 강제 종료를 실행합니다.', 'stderr')

        if (process.platform === 'win32' && Number.isInteger(pid) && pid > 0) {
            await new Promise(resolve => {
                this.execFileImpl('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, timeout: 5000 }, () => resolve())
            })
        } else {
            try { slot.child.kill('SIGKILL') } catch {}
        }
        return this.getState(target)
    }

    async stopAllGraceful(timeoutMs = 30000) {
        const tasks = []
        if (this._procs.bot.child) tasks.push(this.stop('bot', { timeoutMs: 5000 }).catch(() => {}))
        if (this._procs.server.child) tasks.push(this.stop('server', { timeoutMs }).catch(() => {}))
        await Promise.all(tasks)
    }
}

module.exports = {
    MAX_LOG_ENTRIES,
    stripAnsi,
    isPidAlive,
    classifyLogLine,
    diagnoseCrash,
    ProcessManager
}
