const { ipcMain, shell } = require('electron')
const fs = require('fs')
const path = require('path')
const { probeJavaVersion, probeNodeVersion } = require('./paths')

function redactSecrets(text, configStore) {
    let msg = String(text ?? '')
    try {
        const info = configStore.readBridgeRuntimeInfo()
        if (info.token && info.token.length >= 8) {
            msg = msg.split(info.token).join('[REDACTED]')
        }
    } catch {}
    return msg
}

function registerIpc({ paths, locks, configStore, processManager, bridgeApi, backupManager, packService, getWindow, tray, requestQuit }) {
    const pendingRestarts = new Set()

    const send = (channel, payload) => {
        const win = getWindow()
        if (win && !win.isDestroyed()) {
            win.webContents.send(channel, payload)
        }
    }

    const handle = (name, fn) => {
        ipcMain.handle(name, async (e, arg) => {
            try {
                const value = await fn(arg, text => e.sender.send('say', text))
                return { ok: true, value }
            } catch (err) {
                const safeErr = redactSecrets(
                    err?.stderr ? `GitHub에 연결하지 못했습니다.\n${String(err.stderr).trim().split('\n').at(-1)}` : (err?.message || String(err)),
                    configStore
                )
                console.error(`[admin:${name}]`, safeErr)
                return { ok: false, error: safeErr }
            }
        })
    }

    // Forward process state, log batches, and crash alerts to renderer + tray
    processManager.on('state', state => {
        if (state.server.status === 'starting' || state.server.status === 'stopped') pendingRestarts.delete('server')
        if (state.bot.status === 'starting' || state.bot.status === 'stopped') pendingRestarts.delete('bot')
        send('proc:state', { ...state, pendingRestarts: [...pendingRestarts] })
        tray?.refreshMenu()
    })

    processManager.on('logBatch', batch => {
        send('proc:logBatch', batch)
    })

    processManager.on('crash', info => {
        tray?.notifyCrash(info.target)
    })

    // Periodic bridge metrics polling (every 2.5s when server is running or external)
    let lastMetrics = { connected: false }
    const pollMetrics = async () => {
        const st = processManager.getState('server')
        if (st.status !== 'running' && st.status !== 'external') {
            if (lastMetrics.connected) {
                lastMetrics = { connected: false }
                send('bridge:metrics', lastMetrics)
                tray?.setOnlineText('')
            }
            return
        }
        const m = await bridgeApi.status()
        lastMetrics = m
        send('bridge:metrics', m)
        tray?.setOnlineText(m.connected ? `${m.onlineCount}/${m.maxPlayers}명` : '')
    }
    const metricsTimer = setInterval(() => { pollMetrics().catch(() => {}) }, 2500)
    metricsTimer.unref?.()

    /* ---------- Environment ---------- */
    handle('app:env', () => ({
        hasServer: paths.hasServer,
        hasBot: paths.hasBot,
        hasBotEnv: paths.hasBotEnv,
        hasGame: paths.hasGame,
        forgeVersion: paths.forge?.version || null,
        javaVersion: probeJavaVersion(paths.javaExe)?.raw || null,
        nodeVersion: probeNodeVersion(paths.nodeExe)?.raw || null,
        totalRamGb: paths.totalRamGb,
        pendingRestarts: [...pendingRestarts]
    }))

    handle('app:quitAll', () => requestQuit())

    /* ---------- Managed Processes ---------- */
    handle('proc:state', async () => {
        const st = await processManager.detectExternalProcesses()
        return { ...st, pendingRestarts: [...pendingRestarts] }
    })

    handle('proc:start', async ({ target }) => {
        return locks.tryWithLock('deploy', '모드팩 배포가 끝난 뒤 서버를 시작해 주세요.', () => processManager.start(target))
    })

    handle('proc:stop', async ({ target }) => processManager.stop(target))

    handle('proc:restart', async ({ target, announceSeconds }) => {
        return locks.tryWithLock('deploy', '모드팩 배포 중에는 재시작할 수 없습니다.', async () => {
            if (target === 'server' && announceSeconds && Number(announceSeconds) > 0) {
                const sec = Math.max(3, Math.min(30, Math.round(Number(announceSeconds))))
                try {
                    await bridgeApi.announce({
                        title: '서버 재시작 안내',
                        subtitle: `${sec}초 뒤 서버를 재시작합니다. 잠시 후 다시 접속해 주세요.`,
                        durationSeconds: Math.min(sec, 10),
                        accentColor: 0xFFC94D,
                        playSound: true,
                        relayDiscord: true
                    }, processManager)
                } catch {}
                await new Promise(r => setTimeout(r, sec * 1000))
            }
            return processManager.restart(target)
        })
    })

    handle('proc:kill', async ({ target, confirmed }) => processManager.forceKill(target, { confirmed: Boolean(confirmed) }))
    handle('proc:command', ({ target, line }) => processManager.sendCommand(target, line))
    handle('proc:logs', ({ target }) => processManager.getLogs(target))
    handle('proc:clearLogs', ({ target }) => { processManager.clearLogs(target); return true })

    handle('proc:openLogs', async ({ target }) => {
        const key = target === 'bot' ? 'botDir' : 'logsDir'
        const targetPath = paths.openAllowlist[key]
        if (!targetPath || !fs.existsSync(targetPath)) throw new Error('폴더를 찾지 못했습니다.')
        await shell.openPath(targetPath)
    })

    handle('proc:openCrashReport', async ({ fileName }) => {
        const safe = path.basename(String(fileName || ''))
        if (!/^crash-[A-Za-z0-9._-]+\.txt$/.test(safe)) throw new Error('올바른 크래시 리포트 파일명이 아닙니다.')
        const full = path.join(paths.files.crashReportsDir, safe)
        if (!fs.existsSync(full)) throw new Error('크래시 리포트 파일을 찾지 못했습니다.')
        await shell.openPath(full)
    })

    /* ---------- Local HTTP Bridge & Ops ---------- */
    handle('bridge:status', () => bridgeApi.status())
    handle('bridge:players', () => bridgeApi.players())
    handle('bridge:announce', input => bridgeApi.announce(input, processManager))
    handle('bridge:playerAction', input => bridgeApi.playerAction(input, processManager))

    /* ---------- Schema-Driven Server Settings ---------- */
    handle('config:schema', () => configStore.getSchema())
    handle('config:read', () => configStore.readAll())
    handle('config:write', ({ sectionId, patch }) => {
        return locks.withLock('config', () => {
            const res = configStore.writeSection(sectionId, patch)
            const st = processManager.getState()
            const activeRestartNeeded = []
            for (const t of res.restartTargets) {
                if (st[t]?.status === 'running' || st[t]?.status === 'starting' || st[t]?.status === 'external') {
                    pendingRestarts.add(t)
                    activeRestartNeeded.push(t)
                }
            }
            send('proc:state', { ...st, pendingRestarts: [...pendingRestarts] })
            return { ...res, activeRestartNeeded, pendingRestarts: [...pendingRestarts] }
        })
    })

    handle('config:openFile', async ({ fileId }) => {
        const targetPath = paths.openAllowlist[String(fileId ?? '')]
        if (!targetPath) throw new Error('열 수 없는 설정 항목입니다.')
        if (!fs.existsSync(targetPath)) throw new Error('파일이 아직 생성되지 않았습니다.')
        await shell.openPath(targetPath)
    })

    /* ---------- World Backups ---------- */
    handle('backup:list', () => backupManager.listBackups())
    handle('backup:create', () => {
        return locks.tryWithLock('backup', '이미 백업이 진행 중입니다.', () =>
            backupManager.createBackup({ mode: 'manual', processManager })
        )
    })
    handle('backup:openDir', async () => {
        fs.mkdirSync(paths.backupsDir, { recursive: true })
        await shell.openPath(paths.backupsDir)
    })

    /* ---------- Legacy Deploy, Notices, Server Address, Launcher Release ---------- */
    handle('notice', () => packService.latestNotices())
    handle('setNotice', payload => packService.setNotice(payload))
    handle('server', () => packService.getServerAddress())
    handle('setServer', input => packService.setServerAddress(input))
    handle('launcher', () => packService.launcherStatus())
    handle('release', () => packService.releaseLauncher())
    handle('pack', (_, say) => packService.packStatus(say))
    handle('applyPack', (arg, say) => packService.applyPack(arg, say))
    handle('openMods', async () => {
        fs.mkdirSync(paths.modsDir, { recursive: true })
        await shell.openPath(paths.modsDir)
    })
    handle('findMod', id => shell.openExternal(`https://modrinth.com/mods?q=${encodeURIComponent(String(id ?? ''))}&g=categories:forge&v=1.20.1`))
    handle('note', arg => packService.note(arg))
    handle('putBack', file => packService.putBack(file))
    handle('revert', () => packService.revert())

    return {
        dispose() {
            clearInterval(metricsTimer)
        }
    }
}

module.exports = { registerIpc, redactSecrets }
