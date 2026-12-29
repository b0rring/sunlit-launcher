const { app, BrowserWindow, dialog, ipcMain, safeStorage, shell } = require('electron')
const { spawn } = require('child_process')
const fs = require('fs')
const fsp = require('fs/promises')
const os = require('os')
const path = require('path')
const { autoUpdater } = require('electron-updater')
const { getServerStatus } = require('helios-core/mojang')
const { plan, apply, collectManual, forget } = require('./src/sync')
const game = require('./src/game')
const { dataFolder } = require('./src/data-folder')
const { gameRunning } = require('./src/cleanup')
const { isAddress } = require('./src/address')
const { login, fetchSkin } = require('./src/auth')
const config = require('./launcher.config.json')

const userData = process.env.SUNRIFFLE_DATA_DIR || dataFolder(app.getPath('appData'))
fs.mkdirSync(userData, { recursive: true })
app.setPath('userData', userData)
const packUrl = process.env.SUNRIFFLE_PACK_URL || config.packUrl

const dataDir = app.getPath('userData')
const gameDir = path.join(dataDir, 'game')
// 'cache'로 하면 Windows에서 Electron의 Cache 폴더와 겹친다.
const cacheDir = path.join(dataDir, 'pack-cache')
const ownRoot = path.join(dataDir, 'minecraft')
const settingsFile = path.join(dataDir, 'settings.json')
const logFile = path.join(dataDir, 'launcher.log')

const totalGb = Math.floor(os.totalmem() / 1024 ** 3)
const maxGb = Math.max(4, Math.min(16, totalGb - 2))
let settings = { memoryGb: Math.min(8, maxGb), autoConnect: true, account: null }
let win, pack
let notice = ''
let busy = false
let manualLeft = []
const hashed = new Map()

function log(msg) {
    fs.appendFile(logFile, `${new Date().toISOString()} ${msg}\n`, () => {})
}

async function saveSettings(patch) {
    settings = { ...settings, ...patch }
    await fsp.writeFile(settingsFile, JSON.stringify(settings))
}

const send = progress => win?.webContents.send('progress', progress)

async function loadPack() {
    if (!packUrl) throw new Error('모드팩 배포 주소가 아직 설정되지 않았어요.')
    let res
    try {
        res = await fetch(packUrl, { cache: 'no-store', signal: AbortSignal.timeout(15000) })
    } catch {
        throw new Error('인터넷 연결을 확인해 주세요.')
    }
    if (!res.ok) throw new Error(`모드팩 정보를 받지 못했어요. (HTTP ${res.status})`)
    pack = await res.json()
    return pack
}

async function loadText(url) {
    const res = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(15000) })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return (await res.text()).trim()
}

// 공지를 못 받아도 플레이에는 지장이 없어서 기록만 남긴다.
async function loadNotice() {
    try {
        notice = await loadText(process.env.SUNRIFFLE_NOTICE_URL || config.noticeUrl)
    } catch (e) {
        log(`공지를 받지 못함: ${e.message}`)
    }
}

// 주소를 못 받으면 마지막으로 받은 주소를 쓴다.
async function loadServer() {
    try {
        const server = await loadText(process.env.SUNRIFFLE_SERVER_URL || config.serverUrl)
        if (!isAddress(server)) throw new Error('주소 형식이 아님')
        if (server !== settings.server) await saveSettings({ server })
    } catch (e) {
        log(`서버 주소를 받지 못함: ${e.message}`)
    }
}

function installedVersion() {
    try {
        return JSON.parse(fs.readFileSync(path.join(gameDir, '.sunriffle-state.json'), 'utf8')).packVersion ?? '복구 필요'
    } catch {
        return null
    }
}

function publicState() {
    return {
        packVersion: pack?.packVersion, notice, installed: installedVersion(),
        memoryGb: settings.memoryGb, maxGb, autoConnect: settings.autoConnect,
        canLogin: Boolean(config.azureClientId), accountName: settings.account?.name ?? null,
        launcherVersion: app.getVersion()
    }
}

// 모드팩을 최신으로 맞춘다. 직접 받아야 할 모드가 남으면 { manual }을 돌려준다.
async function updatePack() {
    await Promise.all([loadPack(), loadServer()])
    await fsp.mkdir(cacheDir, { recursive: true })
    send({ label: '파일 확인 중' })
    const todo = await plan(pack, gameDir)
    if (todo.manual.length) {
        manualLeft = await collectManual(todo.manual, gameDir, app.getPath('downloads'), hashed)
        if (manualLeft.length) return { manual: manualLeft.map(({ name, page, path: p }) => ({ name, page, file: path.basename(p) })) }
    }
    await apply(pack, gameDir, todo, {
        cacheDir, packUrl, curseforgeApiKey: config.curseforgeApiKey,
        onProgress: p => send({ label: '모드 받는 중', ...p })
    })
    return {}
}

async function play() {
    const direct = Boolean(settings.account && config.azureClientId)
    const mcRoot = direct ? ownRoot : game.minecraftDir()

    if (!direct) {
        if (!game.PROFILE_FILES.some(f => fs.existsSync(path.join(mcRoot, f)))) {
            throw new Error('공식 마인크래프트 런처를 설치하고 로그인한 뒤 다시 눌러 주세요.')
        }
        if (await game.officialLauncherRunning()) {
            throw new Error('공식 마인크래프트 런처를 끄고 다시 눌러 주세요.')
        }
    }

    const { manual } = await updatePack()
    if (manual) return { manual }

    send({ label: 'Java 준비 중' })
    const java = await game.ensureJava(dataDir, p => send({ label: 'Java 받는 중', ...p }))
    send({ label: 'Forge 준비 중' })
    await game.ensureForge(mcRoot, java, pack.forge, cacheDir)

    const server = settings.autoConnect ? settings.server : null
    const { memoryGb } = settings
    if (!direct) {
        await game.installOfficialProfile(mcRoot, pack.forge.id, { gameDir, memoryGb, server })
        await game.openOfficialLauncher()
        return { launched: 'official' }
    }

    await game.ensureVanilla(mcRoot, pack.minecraft, p => send({ label: '마인크래프트 받는 중', ...p }))
    send({ label: '로그인 확인 중' })
    const account = await login(safeStorage.decryptString(Buffer.from(settings.account.token, 'base64')), true, config.azureClientId)
    await saveAccount(account)
    await game.launchDirect(java, pack, { mcRoot, gameDir, account, memoryGb, server, clientId: config.azureClientId, version: app.getVersion() })
    return { launched: 'direct' }
}

async function saveAccount({ name, refreshToken }) {
    if (!safeStorage.isEncryptionAvailable()) throw new Error('로그인 정보를 안전하게 저장할 수 없는 PC예요.')
    await saveSettings({ account: { name, token: safeStorage.encryptString(refreshToken).toString('base64') } })
}

const REDIRECT = 'https://login.microsoftonline.com/common/oauth2/nativeclient'

function askLoginCode() {
    return new Promise((resolve, reject) => {
        const popup = new BrowserWindow({
            parent: win, modal: true, width: 520, height: 640, autoHideMenuBar: true, title: 'Microsoft 로그인',
            webPreferences: { partition: `login-${Date.now()}` }
        })
        const check = (_, url) => {
            if (!url.startsWith(REDIRECT)) return
            const q = new URL(url).searchParams
            if (q.get('code')) resolve(q.get('code'))
            else reject(new Error('로그인이 취소됐어요.'))
            popup.close()
        }
        popup.webContents.on('will-redirect', check)
        popup.webContents.on('did-navigate', check)
        popup.on('closed', () => reject(new Error('로그인 창을 닫았어요.')))
        const query = new URLSearchParams({
            client_id: config.azureClientId, response_type: 'code', redirect_uri: REDIRECT,
            scope: 'XboxLive.signin offline_access', prompt: 'select_account'
        })
        popup.loadURL(`https://login.microsoftonline.com/consumers/oauth2/v2.0/authorize?${query}`)
    })
}

// 새 런처는 뒤에서 받아 두고, 업데이트 버튼을 누르거나 런처를 끌 때 설치한다. 실패해도 플레이에는 지장이 없어서 기록만 남긴다.
function updateLauncher() {
    autoUpdater.logger = null
    autoUpdater.on('error', e => log(`런처 업데이트 실패: ${e.message}`))
    autoUpdater.on('update-downloaded', ({ version }) => {
        log(`런처 ${version} 받음`)
        win.webContents.send('update', version)
    })
    autoUpdater.on('download-progress', ({ percent }) => win.webContents.send('download', Math.floor(percent)))
    checkLauncher().catch(() => {}) // 오류는 위의 error 이벤트가 기록한다
}

async function checkLauncher() {
    const res = await autoUpdater.checkForUpdates()
    res?.downloadPromise?.catch(() => {})
    return Boolean(res?.isUpdateAvailable)
}

// 화면에는 항상 { ok, value | error }로 돌려준다.
function handle(name, fn) {
    ipcMain.handle(name, async (_, arg) => {
        try {
            return { ok: true, value: await fn(arg) }
        } catch (e) {
            log(`${name}: ${e.stack}`)
            return { ok: false, error: e.message }
        }
    })
}

function exclusive(fn) {
    return async arg => {
        if (busy) throw new Error('이미 진행 중이에요.')
        busy = true
        try { return await fn(arg) } finally { busy = false }
    }
}

handle('refresh', async () => { await Promise.all([loadPack(), loadNotice(), loadServer()]); return publicState() })
handle('checkUpdate', async () => {
    await Promise.all([loadPack(), loadServer()])
    return { ...publicState(), launcherUpdate: app.isPackaged && await checkLauncher() }
})
handle('updatePack', exclusive(updatePack))
handle('notice', async () => { await loadNotice(); return notice })
handle('state', publicState)
handle('play', exclusive(play))
handle('checkManual', async () => {
    manualLeft = await collectManual(manualLeft, gameDir, app.getPath('downloads'), hashed)
    return manualLeft.map(f => path.basename(f.path))
})
handle('repair', exclusive(async () => {
    await forget(gameDir)
    if (pack) for (const root of [ownRoot, game.minecraftDir()]) {
        await fsp.rm(path.join(root, 'versions', pack.forge.id, '.sunriffle-installed'), { force: true })
    }
}))
handle('status', async () => {
    await loadServer()
    if (!settings.server) throw new Error('서버 주소를 아직 받지 못했어요.')
    const [host, port] = settings.server.split(':')
    const s = await getServerStatus(763, host, Number(port) || 25565)
    return { online: s.players.online, max: s.players.max }
})
handle('settings', async ({ memoryGb, autoConnect }) => {
    await saveSettings({ memoryGb: Math.min(maxGb, Math.max(4, Math.round(memoryGb) || 8)), autoConnect: Boolean(autoConnect) })
    return publicState()
})
handle('login', exclusive(async () => {
    await saveAccount(await login(await askLoginCode(), false, config.azureClientId))
    return publicState()
}))
handle('logout', async () => { await saveSettings({ account: null }); return publicState() })
handle('skin', () => fetchSkin(settings.account.name))
handle('installUpdate', exclusive(() => autoUpdater.quitAndInstall(true, true)))
handle('uninstall', exclusive(async () => {
    const dir = path.dirname(process.execPath)
    const exe = app.isPackaged && fs.readdirSync(dir).find(f => /^Uninstall .*\.exe$/i.test(f))
    if (!exe) throw new Error('설치한 런처에서만 지울 수 있어요.')
    if (gameRunning(dataDir)) throw new Error('게임을 끄고 다시 눌러 주세요.')
    autoUpdater.autoInstallOnAppQuit = false
    spawn(path.join(dir, exe), ['/S'], { detached: true, stdio: 'ignore', cwd: os.tmpdir() }).unref()
    setImmediate(() => app.exit())
}))
handle('openFolder', async () => { await fsp.mkdir(gameDir, { recursive: true }); await shell.openPath(gameDir) })
handle('openLog', async () => { await shell.openPath(logFile) })
handle('openPage', async page => {
    const pages = pack?.files.filter(f => f.page).map(f => f.page) ?? []
    if (!pages.includes(page) || !page.startsWith('https://www.curseforge.com/')) throw new Error('열 수 없는 주소예요.')
    await shell.openExternal(page)
})

if (!app.requestSingleInstanceLock()) app.quit()
app.on('second-instance', () => { if (win?.isMinimized()) win.restore(); win?.focus() })
app.on('window-all-closed', () => app.quit())

// 작업 표시줄에서 설치된 바로가기와 같은 앱으로 묶이게 package.json의 appId와 맞춘다.
app.setAppUserModelId('kr.sunriffle.launcher')

app.whenReady().then(async () => {
    await fsp.mkdir(dataDir, { recursive: true })
    try {
        settings = { ...settings, ...JSON.parse(await fsp.readFile(settingsFile, 'utf8')) }
    } catch (e) {
        if (e.code !== 'ENOENT') log(`설정을 읽지 못해 기본값을 씀: ${e.message}`)
    }
    win = new BrowserWindow({
        width: 1280, height: 720, minWidth: 960, minHeight: 600, backgroundColor: '#FFE8A8', title: 'Sunriffle', icon: path.join(__dirname, 'ui', 'icon.png'),
        titleBarStyle: 'hidden', titleBarOverlay: { color: '#00000000', symbolColor: '#123D2B', height: 36 },
        webPreferences: { preload: path.join(__dirname, 'preload.js') }
    })
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.on('close', e => {
        if (!busy) return
        const quit = dialog.showMessageBoxSync(win, {
            type: 'question', message: '설치 중이에요. 닫을까요?', detail: '다음에 켜면 이어서 받아요.',
            buttons: ['계속 설치', '닫기'], defaultId: 0, cancelId: 0
        })
        if (quit === 0) e.preventDefault()
    })
    await win.loadFile(path.join(__dirname, 'ui', 'index.html'))
    if (app.isPackaged) updateLauncher()
})
