const fs = require('fs')
const fsp = require('fs/promises')
const path = require('path')

const DEFAULT_KEEP_MANUAL = 10
const DEFAULT_KEEP_DEPLOY = 4

function formatLocalStamp(date = new Date()) {
    const pad = n => String(n).padStart(2, '0')
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}`
}

function readLevelName(serverDir) {
    const propPath = path.join(serverDir, 'server.properties')
    if (!fs.existsSync(propPath)) return 'world'
    try {
        const match = fs.readFileSync(propPath, 'utf8').match(/^level-name=(.*)$/m)
        const name = match?.[1]?.trim()
        return name || 'world'
    } catch {
        return 'world'
    }
}

async function dirSizeBytes(dir) {
    let total = 0
    const stack = [dir]
    while (stack.length) {
        const cur = stack.pop()
        let entries
        try {
            entries = await fsp.readdir(cur, { withFileTypes: true })
        } catch {
            continue
        }
        for (const ent of entries) {
            const full = path.join(cur, ent.name)
            if (ent.isDirectory()) stack.push(full)
            else if (ent.isFile()) {
                try { total += (await fsp.stat(full)).size } catch {}
            }
        }
    }
    return total
}

class BackupManager {
    constructor(paths, options = {}) {
        this.paths = paths
        this.keepCount = options.keepCount ?? DEFAULT_KEEP_MANUAL
    }

    worldDir() {
        return path.join(this.paths.serverDir, readLevelName(this.paths.serverDir))
    }

    async listBackups() {
        const dir = this.paths.backupsDir
        if (!fs.existsSync(dir)) return { dir, items: [] }
        const entries = await fsp.readdir(dir, { withFileTypes: true })
        const dirs = entries
            .filter(e => e.isDirectory() && /^\d{4}-/.test(e.name))
            .map(e => e.name)
            .sort()
            .reverse()
        const items = []
        for (const name of dirs) {
            const full = path.join(dir, name)
            const st = await fsp.stat(full)
            const sizeBytes = await dirSizeBytes(full)
            items.push({
                name,
                createdAt: st.mtime.toISOString(),
                sizeBytes
            })
        }
        return { dir, items }
    }

    async createBackup({ mode = 'manual', processManager = null, skipIfUnchanged = false } = {}) {
        const world = this.worldDir()
        const levelDat = path.join(world, 'level.dat')
        if (!fs.existsSync(levelDat)) {
            throw new Error(`월드 폴더를 찾지 못했습니다: ${world}`)
        }

        const dir = this.paths.backupsDir
        await fsp.mkdir(dir, { recursive: true })

        if (skipIfUnchanged) {
            const existing = fs.readdirSync(dir).filter(n => /^\d{4}-/.test(n)).sort()
            const last = existing.at(-1)
            if (last && fs.statSync(levelDat).mtimeMs < fs.statSync(path.join(dir, last)).mtimeMs) {
                return { skipped: true, name: last, path: path.join(dir, last) }
            }
        }

        const srvState = processManager?.getState?.('server')
        if (srvState?.status === 'external') {
            throw new Error('외부 창에서 실행 중인 서버는 라이브 백업이 월드 손상을 일으킬 수 있습니다. 먼저 서버를 종료해 주세요.')
        }
        if (srvState?.status === 'starting' || srvState?.status === 'stopping') {
            throw new Error('서버가 시작되거나 종료되는 중입니다. 상태가 안정된 뒤 백업해 주세요.')
        }

        const isLiveManaged = srvState?.status === 'running' && srvState?.canSendCommand
        const stamp = formatLocalStamp()
        const suffix = mode === 'pre-deploy' ? ' (배포 전)' : ''
        const finalName = `${stamp}${suffix}`
        const staging = path.join(dir, `.복사 중-${process.pid}-${Date.now()}`)
        const dest = path.join(dir, finalName)

        let autoSaveDisabled = false
        let saveOnWarning = null

        try {
            if (isLiveManaged) {
                processManager.autoSavePaused = true
                processManager._emitState?.()
                processManager.sendCommand('server', 'save-off')
                autoSaveDisabled = true
                const flushWait = processManager.waitForConsoleMatch('server', /Saved the game|Automatic saving is now disabled/i, 25000)
                processManager.sendCommand('server', 'save-all flush')
                await flushWait
            }

            await fsp.rm(staging, { recursive: true, force: true })
            await fsp.cp(world, staging, {
                recursive: true,
                filter: src => path.basename(src) !== 'session.lock'
            })
            await fsp.rename(staging, dest)
        } catch (err) {
            await fsp.rm(staging, { recursive: true, force: true }).catch(() => {})
            throw err
        } finally {
            if (autoSaveDisabled && processManager?.getState?.('server')?.canSendCommand) {
                try {
                    const onWait = processManager.waitForConsoleMatch('server', /Automatic saving is now enabled|Saving is already turned on/i, 10000)
                    processManager.sendCommand('server', 'save-on')
                    await onWait
                    processManager.autoSavePaused = false
                    processManager._emitState?.()
                } catch {
                    saveOnWarning = 'save-on 확인 응답을 받지 못했습니다. 콘솔에서 save-on을 직접 확인해 주세요.'
                }
            } else if (processManager) {
                processManager.autoSavePaused = false
                processManager._emitState?.()
            }
        }

        const keep = mode === 'pre-deploy' ? Math.max(this.keepCount, DEFAULT_KEEP_DEPLOY) : this.keepCount
        const all = fs.readdirSync(dir).filter(n => /^\d{4}-/.test(n)).sort()
        for (const old of all.slice(0, -keep)) {
            await fsp.rm(path.join(dir, old), { recursive: true, force: true }).catch(() => {})
        }

        return { skipped: false, name: finalName, path: dest, warning: saveOnWarning }
    }
}

module.exports = { BackupManager, readLevelName, formatLocalStamp }
