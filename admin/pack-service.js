const StreamZip = require('node-stream-zip')
const { execFile, fork } = require('child_process')
const crypto = require('crypto')
const fs = require('fs')
const fsp = require('fs/promises')
const path = require('path')
const { isAddress, joinAddress } = require('../src/address')
const { SHIPPED, run, setNotice, setServer, releaseLauncher, parseNoticeText, normalizeNotices } = require('./repo')
const { newest, saveWords } = require('../tools/update-pack')
const { ModFolder, overlayPack } = require('./folder')
const { download } = require('../src/sync')
const { lookup, curseforgePage } = require('./modrinth')
const removable = require('./removable.json')

const VERSION = /^(\s*packVersion\s*=\s*")([^"]+)"/m
const original = version => version.split('+')[0]
const OPEN_MSG = {
    1: '서버를 끄고 다시 눌러 주세요. 서버 창에 stop을 입력하면 꺼져요.',
    2: '게임을 끄고 다시 눌러 주세요.',
    3: '서버와 게임을 끄고 다시 눌러 주세요. 서버 창에 stop을 입력하면 꺼져요.'
}

function parseOwnerRepo(remoteUrl) {
    const m = String(remoteUrl ?? '').match(/github\.com[:/]([^/]+\/[^/.]+?)(?:\.git)?$/i)
    return m ? m[1] : 'b0rring/sunriffle-launcher'
}

class PackService {
    constructor(paths, { processManager, backupManager, locks }) {
        this.paths = paths
        this.processManager = processManager
        this.backupManager = backupManager
        this.locks = locks

        this.configs = [
            path.join(paths.serverDir, 'config'),
            ...(paths.hasGame ? [path.join(paths.gameDir, 'config')] : [])
        ]
        this.mods = new ModFolder({
            folder: paths.modsDir,
            store: paths.packStateDir,
            dirs: {
                server: path.join(paths.serverDir, 'mods'),
                ...(paths.hasGame ? { client: path.join(paths.gameDir, 'mods') } : {})
            }
        })
        this._repoSlug = null
    }

    async remote() {
        return run(this.paths.root, 'remote', 'get-url', 'origin')
    }

    async repoSlug() {
        if (process.env.SUNRIFFLE_REPO) return process.env.SUNRIFFLE_REPO
        if (!this._repoSlug) {
            try {
                this._repoSlug = parseOwnerRepo(await this.remote())
            } catch {
                this._repoSlug = 'b0rring/sunriffle-launcher'
            }
        }
        return this._repoSlug
    }

    async apiBase() {
        return process.env.SUNRIFFLE_API || `https://api.github.com/repos/${await this.repoSlug()}`
    }

    async rawBase() {
        return process.env.SUNRIFFLE_RAW || `https://raw.githubusercontent.com/${await this.repoSlug()}`
    }

    async get(url) {
        const res = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(15000) })
        if (!res.ok) throw new Error(`GitHub에서 정보를 받지 못했습니다. (HTTP ${res.status})`)
        return res
    }

    async latestFile(branch, file) {
        const sha = (await run(this.paths.root, 'ls-remote', await this.remote(), `refs/heads/${branch}`)).split('\t')[0]
        return (await this.get(`${await this.rawBase()}/${sha}/${file}`)).text()
    }

    async latestNotices() {
        const sha = (await run(this.paths.root, 'ls-remote', await this.remote(), 'refs/heads/main')).split('\t')[0]
        const raw = await this.rawBase()
        const jsonRes = await fetch(`${raw}/${sha}/notices.json`, { cache: 'no-store', signal: AbortSignal.timeout(15000) })
        if (jsonRes.ok) {
            try {
                const parsed = await jsonRes.json()
                if (Array.isArray(parsed)) return { notices: normalizeNotices(parsed) }
            } catch {}
        } else if (jsonRes.status !== 404) {
            throw new Error(`GitHub에서 공지를 받지 못했습니다. (HTTP ${jsonRes.status})`)
        }
        const txtRes = await fetch(`${raw}/${sha}/notice.txt`, { cache: 'no-store', signal: AbortSignal.timeout(15000) })
        if (txtRes.status === 404) return { notices: [] }
        if (!txtRes.ok) throw new Error(`GitHub에서 공지를 받지 못했습니다. (HTTP ${txtRes.status})`)
        const parsed = parseNoticeText(await txtRes.text())
        return { notices: parsed ? [{ id: 'legacy', head: parsed.head, body: parsed.body, createdAt: '' }] : [] }
    }

    async setNotice(payload) {
        return this.locks.tryWithLock('git', '다른 GitHub 작업이 끝난 뒤 다시 시도해 주세요.', async () => {
            return setNotice(await this.remote(), payload)
        })
    }

    async getServerAddress() {
        return (await this.latestFile('main', 'server.txt')).trim()
    }

    async setServerAddress(input) {
        return this.locks.tryWithLock('git', '다른 GitHub 작업이 끝난 뒤 다시 시도해 주세요.', async () => {
            const address = typeof input === 'object' && input !== null
                ? joinAddress(input.host, input.port)
                : (isAddress(String(input ?? '').trim()) ? String(input).trim() : null)
            if (!address) throw new Error('서버 주소(IP/도메인)와 포트(1~65535)를 확인해 주세요. 예: play.example.com, 25565')
            await setServer(await this.remote(), address)
            return address
        })
    }

    async launcherStatus() {
        const api = await this.apiBase()
        const [release, { workflow_runs: [last] }] = await Promise.all(
            [`${api}/releases/latest`, `${api}/actions/workflows/release.yml/runs?per_page=1`].map(async url => (await this.get(url)).json())
        )
        const { files } = await (await this.get(`${api}/compare/${release.tag_name}...main`)).json()
        return {
            version: release.tag_name.slice(1),
            building: Boolean(last) && last.status !== 'completed',
            failed: last?.conclusion === 'failure',
            changed: files.some(f => SHIPPED.test(f.filename))
        }
    }

    async releaseLauncher() {
        return this.locks.tryWithLock('git', '다른 GitHub 작업이 끝난 뒤 다시 시도해 주세요.', async () => {
            return releaseLauncher(await this.remote())
        })
    }

    _configFile(dir) {
        const f = path.join(dir, 'sunrifflecore-common.toml')
        return fs.existsSync(f) ? f : undefined
    }

    _packVersion(dir) {
        const f = this._configFile(dir)
        if (!f) throw new Error(`버전 설정 파일을 찾지 못했습니다: ${dir}`)
        return fs.readFileSync(f, 'utf8').match(VERSION)[2]
    }

    _setVersion(dir, version) {
        const f = this._configFile(dir)
        fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace(VERSION, `$1${version}"`))
    }

    async _openFolder(say) {
        const [now, now2 = now] = this.configs.map(d => this._packVersion(d))
        if (this.mods.state.base === original(now) || this.mods.state.half) return
        if (now !== now2 || now.includes('+') || this.mods.state.applied.added.length || this.mods.state.applied.removed.length) {
            throw new Error('서버와 게임의 버전이 이 창의 기록과 다릅니다.')
        }
        say('모드팩 폴더 만드는 중')
        const live = JSON.parse(await this.latestFile('pack', 'pack.json'))
        if (live.packVersion !== now) throw new Error(`서버는 ${now}, 런처는 ${live.packVersion}이라 폴더를 만들 수 없습니다.`)
        await this.mods.readBase(now, live.files, ({ url, sha1 }, dest) => download({ url, sha1 }, dest))
        this.mods.state.version = now
        await this.mods.fill({ added: [], removed: [] })
        this.mods.save()
    }

    async _readChange() {
        const { added, removed } = await this.mods.diff()
        const notes = this.mods.state.notes
        const unknown = added.filter(a => !notes[a.sha1]?.checked)
        const found = await lookup(unknown.map(a => a.sha1))
        for (const a of unknown) notes[a.sha1] = { sides: ['server', 'client'], ...found[a.sha1], checked: true }
        for (const a of added) {
            const { url, page, sides, name } = notes[a.sha1]
            Object.assign(a, { url, page, sides, name: name ?? a.name })
        }
        this.mods.save()
        return { added, removed }
    }

    async packStatus(say = () => {}) {
        await this._openFolder(say)
        say('바뀐 모드 확인 중')
        const live = JSON.parse(await this.latestFile('pack', 'pack.json'))
        const name = newest(fs.readdirSync(this.paths.clientDir))
        if (!name) throw new Error('client 폴더에 모드팩 zip이 없습니다.')
        const change = await this._readChange()
        const problems = [
            ...change.added.filter(a => !a.forge).map(a => ({ text: `${a.file}은(는) Forge용 모드가 아닙니다.` })),
            ...change.removed.filter(r => !r.own.some(id => removable.includes(id)) && !change.added.some(a => a.own.some(id => r.own.includes(id))))
                .map(r => ({ text: `${r.name}은(는) 빼면 서버나 월드가 손상될 수 있습니다. 아래에서 다시 넣어 주세요.` })),
            ...await this.mods.check(change)
        ]
        const installed = this.configs.map(d => this._packVersion(d))
        const { applied, version, base, previous, half } = this.mods.state
        const key = c => JSON.stringify([c.added.map(a => [a.file, a.sha1, a.sides, a.page]).sort(), c.removed.map(r => r.file).sort()])
        const client = name.match(/sv-[\d.]+(?=\.zip$)/)[0]
        return {
            name, client, base, change, problems, version,
            launcher: live.packVersion, update: this._packVersion(this.paths.updateDir),
            modsChanged: key(change) !== key(applied), canRevert: Boolean(previous),
            lost: applied.added.filter(a => !change.added.some(b => b.own.some(id => a.own.includes(id)))).map(a => a.name),
            done: !half && client === base && key(change) === key(applied) && [live.packVersion, ...installed].every(v => v === version),
            words: fs.existsSync(this.paths.privateFile) ? fs.readFileSync(this.paths.privateFile, 'utf8').trim().split(/\s*\n\s*/).join(', ') : ''
        }
    }

    _step(name, arg) {
        return new Promise((resolve, reject) => {
            const child = fork(path.join(this.paths.root, 'tools', 'update-pack.js'), [name, JSON.stringify(arg)])
            child.once('message', ({ value, error }) => error ? reject(new Error(error)) : resolve(value))
            child.once('exit', () => reject(new Error('모드팩 작업이 예기치 않게 종료되었습니다.')))
        })
    }

    _command(file, args) {
        return new Promise(resolve => {
            const env = { ...process.env }
            delete env.NoDefaultCurrentDirectoryInExePath
            const child = execFile(file, args, { cwd: this.paths.updateDir, windowsHide: true, encoding: 'buffer', env }, (e, stdout) =>
                resolve({ code: e ? e.code : 0, text: new TextDecoder('euc-kr').decode(stdout) })
            )
            child.stdin.end()
        })
    }

    async _checkClosed(say) {
        say('서버와 게임이 꺼졌는지 확인 중')
        const { code } = await this._command('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', 'check-open.ps1', this.paths.serverDir, this.paths.gameDir || ''])
        if (code) throw new Error(OPEN_MSG[code] ?? '서버와 게임을 끄고 1분 뒤에 다시 시도해 주세요.')
    }

    async _writePack(change, version) {
        const out = path.join(this.paths.root, 'pack-out')
        const pack = JSON.parse(fs.readFileSync(path.join(out, 'pack.json'), 'utf8'))
        const zip = new StreamZip.async({ file: path.join(out, pack.bundle.url) })
        const file = pack.files.find(f => f.path === 'config/sunrifflecore-common.toml').path
        const toml = Buffer.from((await zip.entryData(pack.bundle.prefix + file)).toString('utf8').replace(VERSION, `$1${version}"`))
        await zip.close()
        const sha1 = crypto.createHash('sha1').update(toml).digest('hex')
        fs.writeFileSync(path.join(out, `config-${sha1}.toml`), toml)
        const config = { path: file, sha1, size: toml.length, strict: true, url: `${await this.rawBase()}/pack/config-${sha1}.toml` }
        fs.writeFileSync(path.join(out, 'pack.json'), JSON.stringify(overlayPack(pack, change, version, config)))
    }

    async applyPack(arg, say = () => {}) {
        return this.locks.tryWithLock('deploy', '다른 배포 작업이 진행 중입니다.', async () => {
            const words = typeof arg === 'string' ? arg : arg?.words
            const autoStop = typeof arg === 'object' && arg !== null ? Boolean(arg.autoStop) : false
            const autoRestart = typeof arg === 'object' && arg !== null ? Boolean(arg.autoRestart) : false

            saveWords(this.paths.privateFile, words)
            const s = await this.packStatus(say)
            if (s.done) return s
            if (s.client !== s.update) throw new Error(`준비된 파일의 버전이 다릅니다. 모드팩은 ${s.client}, 서버 업데이트는 ${s.update}입니다.`)
            if (newest([`-${original(s.launcher)}.zip`, s.name]) !== s.name) throw new Error(`런처에 더 새로운 ${s.launcher} 버전이 올라가 있습니다.`)
            if (s.problems.length) throw new Error(s.problems[0].text)
            const lost = s.change.added.find(a => a.sides.includes('client') && !a.url && !a.page)
            if (lost) throw new Error(`${lost.name}을(를) 받을 CurseForge 주소를 넣어 주세요.`)

            say('모드팩 검사 중')
            await this._step('prepare', { name: s.name })

            const srvState = this.processManager.getState('server')
            let wasRunningManaged = false
            if (srvState.status === 'running' || srvState.status === 'starting') {
                if (!autoStop) throw new Error('서버를 먼저 종료해 주세요.')
                wasRunningManaged = true
                say('서버 안전 종료 중')
                await this.processManager.stop('server', { timeoutMs: 45000 })
                if (this.processManager.getState('server').status !== 'stopped') {
                    throw new Error('서버가 시간 내에 종료되지 않아 업데이트를 중단했습니다.')
                }
            }

            await this._checkClosed(say)
            const { state } = this.mods
            let { change } = s, dropped = []
            for (const a of change.added) await this.mods.keep(a.sha1, path.join(this.mods.folder, a.file))
            if (s.modsChanged) {
                say('월드 백업 중')
                await this.backupManager.createBackup({ mode: 'pre-deploy', processManager: this.processManager, skipIfUnchanged: true })
            }

            state.half = true
            await this.mods.restore()
            for (const dir of this.configs) this._setVersion(dir, state.base)
            this.mods.save()
            if (s.client !== state.base) {
                say('서버 업데이트 중')
                const { files } = JSON.parse(fs.readFileSync(path.join(this.paths.root, 'pack-out', 'pack.json'), 'utf8'))
                this.mods.touch(files.filter(f => f.path.startsWith('mods/')).map(f => path.basename(f.path)))
                const done = await this._command('cmd', ['/c', '.\\update.bat'])
                if (done.code) throw new Error(`서버를 업데이트하지 못했습니다.\n${done.text.trim()}`)
                await this.mods.readBase(s.client, files, ({ url, sha1 }, dest) => download({ url, sha1 }, dest));
                ({ change, dropped } = await this.mods.carry(change))
                state.previous = null
            } else if (s.modsChanged) {
                state.previous = state.applied
            }

            say('모드 넣는 중')
            const changed = change.added.length + change.removed.length > 0
            if (s.modsChanged || s.client !== s.base) state.rev++
            state.version = changed ? `${s.client}+${state.rev}` : s.client
            await this.mods.overlay(change)
            for (const dir of this.configs) this._setVersion(dir, state.version)
            await this.mods.fill(change)
            state.applied = change
            this.mods.save()

            say('런처에 올리는 중')
            if (changed) await this._writePack(change, state.version)
            await this._step('publish', { remote: await this.remote() })
            state.half = false
            this.mods.prune()
            this.mods.save()

            if (wasRunningManaged && autoRestart) {
                say('서버를 다시 시작하는 중')
                await this.processManager.start('server')
            }

            const next = await this.packStatus(say)
            return { ...next, dropped: dropped.map(a => a.name), restarted: wasRunningManaged && autoRestart }
        })
    }

    async note({ sha1, sides, page }) {
        return this.locks.tryWithLock('deploy', '다른 작업이 끝난 뒤 다시 시도해 주세요.', async () => {
            const note = this.mods.state.notes[sha1]
            if (sides) note.sides = sides
            if (page) {
                note.page = curseforgePage(page)
                if (!note.page) throw new Error('CurseForge에서 그 파일을 누른 뒤 나오는 주소를 넣어 주세요.')
            }
            return this.packStatus()
        })
    }

    async putBack(file) {
        return this.locks.tryWithLock('deploy', '다른 작업이 끝난 뒤 다시 시도해 주세요.', async () => {
            const { sha1 } = this.mods.state.mods[file]
            await fsp.copyFile(this.mods.kept(sha1), path.join(this.mods.folder, file))
            return this.packStatus()
        })
    }

    async revert() {
        return this.locks.tryWithLock('deploy', '다른 작업이 끝난 뒤 다시 시도해 주세요.', async () => {
            if (!this.mods.state.previous) throw new Error('되돌릴 이전 모드 목록이 없습니다.')
            await this.mods.fill(this.mods.state.previous)
            return this.packStatus()
        })
    }
}

module.exports = { PackService, parseOwnerRepo }
