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
const { isAddress, splitAddress, joinAddress } = require('./src/address')
const { login, fetchSkin } = require('./src/auth')
const adminPublish = require('./src/admin-publish')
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
let settings = { memoryGb: Math.min(8, maxGb), autoConnect: true, account: null, customServer: '' }
let win, pack
let notice = ''
let notices = []
let busy = false
let manualLeft = []
const hashed = new Map()
let adminRepoDir = null
let adminPackService = null

function refreshAdminRepo() {
    adminRepoDir = adminPublish.resolveAdminRepo({
        appDir: __dirname,
        dataDir,
        isPackaged: app.isPackaged
    })
    return adminRepoDir
}

function requireAdminRepo() {
    const dir = adminRepoDir || refreshAdminRepo()
    if (!dir) throw new Error('관리자 환경이 아닙니다.')
    return dir
}

function getPackService(repoDir) {
    if (!adminPackService || adminPackService._repoDir !== repoDir) {
        const svc = adminPublish.createPackService(repoDir)
        svc._repoDir = repoDir
        adminPackService = svc
    }
    return adminPackService
}

function log(msg) {
    fs.appendFile(logFile, `${new Date().toISOString()} ${msg}\n`, () => {})
}

async function saveSettings(patch) {
    settings = { ...settings, ...patch }
    await fsp.writeFile(settingsFile, JSON.stringify(settings))
}

const send = progress => win?.webContents.send('progress', progress)

async function loadPack() {
    if (!packUrl) throw new Error('모드팩 배포 주소가 아직 설정되지 않았습니다.')
    let res
    try {
        res = await fetch(packUrl, { cache: 'no-store', signal: AbortSignal.timeout(15000) })
    } catch {
        throw new Error('인터넷 연결을 확인해 주세요.')
    }
    if (!res.ok) throw new Error(`모드팩 정보를 받지 못했습니다. (HTTP ${res.status})`)
    pack = await res.json()
    return pack
}

async function loadText(url) {
    const res = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(15000) })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return (await res.text()).trim()
}

function deriveNoticesUrl(noticeUrl) {
    if (!noticeUrl) return null
    return /\/notice\.txt(\?.*)?$/i.test(noticeUrl)
        ? noticeUrl.replace(/\/notice\.txt(\?.*)?$/i, '/notices.json$1')
        : null
}

function formatNoticeText(entry) {
    if (!entry || !entry.head) return ''
    return entry.body ? `${entry.head}\n${entry.body}` : entry.head
}

function normalizeNotices(list) {
    if (!Array.isArray(list)) return []
    const out = []
    for (const item of list) {
        if (!item || typeof item !== 'object') continue
        const head = String(item.head ?? '').trim()
        if (!head) continue
        const body = String(item.body ?? '').replace(/\r\n?/g, '\n').trim()
        const id = String(item.id ?? '').trim() || `notice-${out.length}`
        const createdAt = typeof item.createdAt === 'string' ? item.createdAt.trim() : ''
        out.push({ id, head, body, createdAt })
        if (out.length >= 50) break
    }
    return out
}

function parseLegacyNotice(text) {
    const raw = String(text ?? '').replace(/\r\n?/g, '\n').trim()
    if (!raw) return []
    const [head, ...rest] = raw.split('\n')
    const cleanHead = head.trim()
    if (!cleanHead) return []
    return [{ id: 'legacy', head: cleanHead, body: rest.join('\n').trim(), createdAt: '' }]
}

// 공지를 못 받아도 플레이에는 지장이 없어서 기록만 남긴다.
async function loadNotice() {
    const noticeUrl = process.env.SUNRIFFLE_NOTICE_URL || config.noticeUrl
    const noticesUrl = process.env.SUNRIFFLE_NOTICES_URL
        || (process.env.SUNRIFFLE_NOTICE_URL ? deriveNoticesUrl(noticeUrl) : (config.noticesUrl || deriveNoticesUrl(noticeUrl)))
    try {
        if (noticesUrl) {
            try {
                const res = await fetch(noticesUrl, { cache: 'no-store', signal: AbortSignal.timeout(15000) })
                if (res.ok) {
                    const data = await res.json()
                    if (Array.isArray(data)) {
                        const parsed = normalizeNotices(data)
                        notices = parsed
                        notice = formatNoticeText(parsed[0])
                        return
                    }
                    log('notices.json 형식이 올바르지 않아 notice.txt로 대체함')
                } else if (res.status !== 404) {
                    log(`notices.json을 받지 못해 notice.txt로 대체함: HTTP ${res.status}`)
                }
            } catch (e) {
                log(`notices.json을 읽지 못해 notice.txt로 대체함: ${e.message}`)
            }
        }
        const text = await loadText(noticeUrl)
        notices = parseLegacyNotice(text)
        notice = text
    } catch (e) {
        log(`공지를 받지 못함: ${e.message}`)
    }
}

function effectiveServer() {
    const custom = typeof settings.customServer === 'string' ? settings.customServer.trim() : ''
    if (custom && isAddress(custom)) return custom
    return settings.server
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
        packVersion: pack?.packVersion, notice, notices, installed: installedVersion(),
        memoryGb: settings.memoryGb, maxGb, autoConnect: settings.autoConnect,
        server: settings.server ?? '', customServer: settings.customServer ?? '',
        effectiveServer: effectiveServer() ?? '',
        canLogin: Boolean(config.azureClientId), accountName: settings.account?.name ?? null,
        launcherVersion: app.getVersion(),
        isAdmin: Boolean(adminRepoDir || refreshAdminRepo())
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

    const server = settings.autoConnect ? effectiveServer() : null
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
    if (!safeStorage.isEncryptionAvailable()) throw new Error('로그인 정보를 안전하게 저장할 수 없는 환경입니다.')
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
            else reject(new Error('로그인이 취소되었습니다.'))
            popup.close()
        }
        popup.webContents.on('will-redirect', check)
        popup.webContents.on('did-navigate', check)
        popup.on('closed', () => reject(new Error('로그인 창이 닫혔습니다.')))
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
            const causeErr = String(e.cause?.stderr ?? '').trim()
            if (causeErr) log(`${name} cause stderr: ${causeErr.slice(0, 1000)}`)
            return { ok: false, error: e.message }
        }
    })
}

function exclusive(fn) {
    return async arg => {
        if (busy) throw new Error('이미 작업이 진행 중입니다.')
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
handle('notice', async () => { await loadNotice(); return { notice, notices } })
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
    const target = effectiveServer()
    if (!target) throw new Error('서버 주소를 아직 받지 못했습니다.')
    const parsed = splitAddress(target)
    if (!parsed) throw new Error('서버 주소 형식이 올바르지 않습니다.')
    const s = await getServerStatus(763, parsed.host, parsed.port)
    if (!s?.players) throw new Error('서버 상태 응답이 비어 있습니다.')
    return { online: s.players.online, max: s.players.max, server: target }
})
handle('settings', async ({ memoryGb, autoConnect, customServerHost, customServerPort, customServer } = {}) => {
    const patch = {
        memoryGb: Math.min(maxGb, Math.max(4, Math.round(memoryGb) || 8)),
        autoConnect: Boolean(autoConnect)
    }
    if (customServerHost !== undefined || customServerPort !== undefined) {
        const host = String(customServerHost ?? '').trim()
        const port = String(customServerPort ?? '').trim()
        if (!host) {
            if (port) throw new Error('포트만 입력할 수 없습니다. IP 또는 도메인도 함께 입력해 주세요.')
            patch.customServer = ''
        } else {
            const joined = joinAddress(host, port)
            if (!joined) throw new Error('서버 주소(IP/도메인)와 포트(1~65535)를 확인해 주세요.')
            patch.customServer = joined
        }
    } else if (customServer !== undefined) {
        const raw = String(customServer ?? '').trim()
        if (!raw) patch.customServer = ''
        else if (!isAddress(raw)) throw new Error('서버 주소(IP/도메인)와 포트(1~65535)를 확인해 주세요.')
        else patch.customServer = raw
    }
    await saveSettings(patch)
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
    if (!exe) throw new Error('설치된 런처에서만 삭제할 수 있습니다.')
    if (gameRunning(dataDir)) throw new Error('게임을 끄고 다시 눌러 주세요.')
    autoUpdater.autoInstallOnAppQuit = false
    spawn(path.join(dir, exe), ['/S'], { detached: true, stdio: 'ignore', cwd: os.tmpdir() }).unref()
    setImmediate(() => app.exit())
}))
handle('openFolder', async () => { await fsp.mkdir(gameDir, { recursive: true }); await shell.openPath(gameDir) })
handle('openLog', async () => { await shell.openPath(logFile) })
handle('openPage', async page => {
    const pages = pack?.files.filter(f => f.page).map(f => f.page) ?? []
    if (!pages.includes(page) || !page.startsWith('https://www.curseforge.com/')) throw new Error('열 수 없는 주소입니다.')
    await shell.openExternal(page)
})

// 관리자 전용 작업 (로컬 저장소 또는 admin.json이 확인된 관리자 PC에서만 허용)
handle('adminOverview', async () => {
    const repoDir = requireAdminRepo()
    return adminPublish.getAdminOverview(repoDir)
})
handle('adminCreateNotice', exclusive(async payload => {
    const repoDir = requireAdminRepo()
    const remote = await adminPublish.getRemote(repoDir)
    const next = await adminPublish.createNotice(remote, payload)
    notices = next
    notice = adminPublish.formatNoticeText(next[0])
    return { notices: next, state: publicState() }
}))
handle('adminUpdateNotice', exclusive(async payload => {
    const repoDir = requireAdminRepo()
    const remote = await adminPublish.getRemote(repoDir)
    const next = await adminPublish.updateNotice(remote, payload)
    notices = next
    notice = adminPublish.formatNoticeText(next[0])
    return { notices: next, state: publicState() }
}))
handle('adminDeleteNotice', exclusive(async ({ id } = {}) => {
    const repoDir = requireAdminRepo()
    const remote = await adminPublish.getRemote(repoDir)
    const next = await adminPublish.deleteNotice(remote, id)
    notices = next
    notice = adminPublish.formatNoticeText(next[0])
    return { notices: next, state: publicState() }
}))
handle('adminSetServer', exclusive(async payload => {
    const repoDir = requireAdminRepo()
    const remote = await adminPublish.getRemote(repoDir)
    const address = await adminPublish.setServerAddress(remote, payload)
    await saveSettings({ server: address })
    return { address, state: publicState() }
}))
handle('adminReleaseLauncher', exclusive(async () => {
    const repoDir = requireAdminRepo()
    const remote = await adminPublish.getRemote(repoDir)
    const version = await adminPublish.releaseLauncher(remote)
    return { version }
}))
handle('adminPackStatus', async () => {
    const repoDir = requireAdminRepo()
    const svc = getPackService(repoDir)
    return svc.packStatus(msg => win?.webContents.send('adminStatus', msg))
})
handle('adminPackNote', exclusive(async payload => {
    const repoDir = requireAdminRepo()
    const svc = getPackService(repoDir)
    return svc.note(payload || {})
}))
handle('adminPackPutBack', exclusive(async file => {
    const repoDir = requireAdminRepo()
    const svc = getPackService(repoDir)
    return svc.putBack(file)
}))
handle('adminPackRevert', exclusive(async () => {
    const repoDir = requireAdminRepo()
    const svc = getPackService(repoDir)
    return svc.revert()
}))
handle('adminApplyPack', exclusive(async ({ words } = {}) => {
    const repoDir = requireAdminRepo()
    const svc = getPackService(repoDir)
    return svc.applyPack({ words, autoStop: false, autoRestart: false }, msg => win?.webContents.send('adminStatus', msg))
}))
handle('adminFindMod', async id => {
    requireAdminRepo()
    const query = encodeURIComponent(String(id ?? '').trim())
    if (!query) throw new Error('검색할 모드 ID가 비어 있습니다.')
    await shell.openExternal(`https://modrinth.com/mods?q=${query}&g=categories:forge&v=1.20.1`)
})
handle('adminOpenRepoLink', async target => {
    const repoDir = requireAdminRepo()
    const remote = await adminPublish.getRemote(repoDir)
    const slug = process.env.SUNRIFFLE_REPO || adminPublish.parseOwnerRepo(remote)
    await shell.openExternal(adminPublish.repoLinkUrl(slug, target))
})
handle('adminOpenDir', async key => {
    const repoDir = requireAdminRepo()
    const dirs = adminPublish.getAdminPaths(repoDir)
    const allowed = ['mods', 'client', 'update', 'server', 'backups', 'repo']
    if (!allowed.includes(key)) throw new Error('열 수 없는 폴더입니다.')
    const target = dirs[key]
    if (key === 'mods' || key === 'backups') fs.mkdirSync(target, { recursive: true })
    if (!fs.existsSync(target)) throw new Error(`폴더를 찾지 못했습니다: ${target}`)
    await shell.openPath(target)
})
handle('adminOpenPackDir', async () => {
    const repoDir = requireAdminRepo()
    const dirs = adminPublish.getAdminPaths(repoDir)
    fs.mkdirSync(dirs.mods, { recursive: true })
    await shell.openPath(dirs.mods)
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
            type: 'question', message: '설치 중입니다. 창을 닫을까요?', detail: '다음에 실행하면 이어서 받습니다.',
            buttons: ['계속 설치', '닫기'], defaultId: 0, cancelId: 0
        })
        if (quit === 0) e.preventDefault()
    })
    await win.loadFile(path.join(__dirname, 'ui', 'index.html'))
    if (app.isPackaged) updateLauncher()
})
