const { app, BrowserWindow } = require('electron')
const path = require('path')
const { execFile } = require('child_process')
const { promisify } = require('util')
const { resolvePaths } = require('./paths')
const { NamedLocks } = require('./locks')
const { ConfigStore } = require('./config-store')
const { ProcessManager } = require('./process-manager')
const { BridgeApi } = require('./bridge-api')
const { BackupManager } = require('./backup-manager')
const { PackService } = require('./pack-service')
const { AppTray } = require('./tray')
const { registerIpc } = require('./ipc')

const execFileAsync = promisify(execFile)

// 로그인이 풀렸을 때 보이지 않는 입력 창을 기다리지 않고 바로 실패하게 한다.
Object.assign(process.env, { GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' })

const root = path.join(__dirname, '..')
const paths = resolvePaths({ root })
const locks = new NamedLocks()
const configStore = new ConfigStore(paths)
const processManager = new ProcessManager(paths)
const bridgeApi = new BridgeApi(configStore)
const backupManager = new BackupManager(paths)
const packService = new PackService(paths, { processManager, backupManager, locks })

let win = null
let tray = null
let ipcHandle = null
let quitting = false

async function gitQuick(...args) {
    const { stdout } = await execFileAsync('git', args, { cwd: root, windowsHide: true, timeout: 5000 })
    return stdout.trim()
}

async function selfUpdate() {
    if (process.env.SUNRIFFLE_NO_SELF_UPDATE === '1') return false
    try {
        const dirty = await gitQuick('status', '--porcelain')
        if (dirty) return false
        const before = await gitQuick('rev-parse', 'HEAD')
        await gitQuick('pull', '-q', '--ff-only', 'origin', 'main')
        const after = await gitQuick('rev-parse', 'HEAD')
        if (before === after) return false
        const changed = (await gitQuick('diff', '--name-only', before, after)).split('\n')
        if (changed.some(f => f === 'package.json' || f === 'package-lock.json')) {
            return false
        }
        return true
    } catch {
        return false
    }
}

async function quitAllGracefully() {
    if (quitting) return
    quitting = true
    if (win && !win.isDestroyed()) {
        if (!win.isVisible()) win.show()
        win.webContents.send('app:toast', { level: 'info', text: '서버와 봇을 안전하게 저장 후 종료하는 중입니다...' })
    }
    try {
        await processManager.stopAllGraceful(30000)
    } catch {}
    processManager.stopExternalPolling()
    ipcHandle?.dispose()
    tray?.destroy()
    app.quit()
}

if (!app.requestSingleInstanceLock()) {
    app.quit()
} else {
    app.on('second-instance', () => {
        if (win && !win.isDestroyed()) {
            if (!win.isVisible()) win.show()
            if (win.isMinimized()) win.restore()
            win.focus()
        }
    })

    app.on('before-quit', e => {
        if (!quitting && processManager.hasActiveManaged()) {
            e.preventDefault()
            quitAllGracefully()
        }
    })

    app.on('window-all-closed', () => {
        if (!processManager.hasActiveManaged()) {
            app.quit()
        }
    })

    app.whenReady().then(async () => {
        if (await selfUpdate()) {
            app.releaseSingleInstanceLock()
            app.relaunch()
            return app.exit(0)
        }

        win = new BrowserWindow({
            width: 1220,
            height: 820,
            minWidth: 960,
            minHeight: 700,
            backgroundColor: '#FFE8A8',
            title: 'Sunriffle 서버 관리',
            autoHideMenuBar: true,
            icon: paths.files.trayIcon,
            webPreferences: {
                preload: path.join(__dirname, 'preload.js'),
                contextIsolation: true,
                nodeIntegration: false,
                sandbox: true,
                webSecurity: true,
                allowRunningInsecureContent: false
            }
        })

        win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
        win.webContents.on('will-navigate', e => e.preventDefault())

        tray = new AppTray({
            paths,
            getWindow: () => win,
            processManager,
            onQuitAll: () => quitAllGracefully()
        })
        tray.init()

        ipcHandle = registerIpc({
            paths,
            locks,
            configStore,
            processManager,
            bridgeApi,
            backupManager,
            packService,
            getWindow: () => win,
            tray,
            requestQuit: () => quitAllGracefully()
        })

        win.on('close', e => {
            if (quitting) return
            if (locks.isLocked('deploy') || locks.isLocked('backup')) {
                e.preventDefault()
                win.webContents.send('app:toast', { level: 'warn', text: '진행 중인 배포나 백업 작업이 끝난 뒤 닫을 수 있습니다.' })
                return
            }
            if (processManager.hasActiveManaged()) {
                e.preventDefault()
                win.hide()
                tray.notifyHiddenOnce()
            }
        })

        processManager.startExternalPolling(5000)
        await win.loadFile(path.join(__dirname, 'index.html'))
    })
}
