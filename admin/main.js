// 보링이 PC에서 공지, 런처 배포, 모드팩 적용을 하는 창. 유저가 받는 런처에는 들어가지 않는다.
const { app, BrowserWindow, ipcMain } = require('electron')
const { execFile, fork } = require('child_process')
const fs = require('fs')
const path = require('path')
const { isAddress } = require('../src/address')
const { run, setNotice, setServer, releaseLauncher } = require('./repo')
const { newest, saveWords } = require('../tools/update-pack')

const REPO = 'b0rring/sunlit-launcher'
const API = process.env.SUNRIFFLE_API || `https://api.github.com/repos/${REPO}`
const RAW = process.env.SUNRIFFLE_RAW || `https://raw.githubusercontent.com/${REPO}`
const root = path.join(__dirname, '..')
const home = path.join(root, '..')
const update = path.join(home, 'update')
const game = path.join(process.env.APPDATA ?? '', 'PrismLauncher', 'instances', 'SunlitValleyServer-sv-0.9.0', 'minecraft')
const privateFile = path.join(root, 'private.txt')
// 로그인이 풀렸을 때 보이지 않는 입력 창을 기다리지 않고 바로 실패하게 한다.
Object.assign(process.env, { GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' })

const remote = () => run(root, 'remote', 'get-url', 'origin')

async function get(url) {
    const res = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(15000) })
    if (!res.ok) throw new Error(`GitHub에서 정보를 받지 못했어요. (HTTP ${res.status})`)
    return res
}

// 브랜치 주소는 몇 분 동안 옛 내용을 주므로 커밋 번호로 받는다.
async function latestFile(branch, file) {
    const sha = (await run(root, 'ls-remote', await remote(), `refs/heads/${branch}`)).split('\t')[0]
    return (await get(`${RAW}/${sha}/${file}`)).text()
}

async function launcherStatus() {
    const [release, { workflow_runs: [last] }] = await Promise.all(
        [`${API}/releases/latest`, `${API}/actions/workflows/release.yml/runs?per_page=1`].map(async url => (await get(url)).json()))
    const { files } = await (await get(`${API}/compare/${release.tag_name}...main`)).json()
    return {
        version: release.tag_name.slice(1),
        building: Boolean(last) && last.status !== 'completed',
        failed: last?.conclusion === 'failure',
        // 유저가 받는 파일이 바뀌었을 때만 배포할 게 있다. (package.json의 build.files와 같은 목록)
        changed: files.some(f => /^(main\.js|preload\.js|launcher\.config\.json|package(-lock)?\.json|(src|ui|build)\/)/.test(f.filename))
    }
}

// 모드 이름이 sunrifflecore로 바뀌는 중이라 새 이름의 설정을 먼저 찾는다.
const packVersion = dir => fs.readFileSync(['sunrifflecore', 'sunlitcore'].map(n => path.join(dir, `${n}-common.toml`)).find(fs.existsSync), 'utf8').match(/^\s*packVersion\s*=\s*"([^"]+)"/m)[1]

async function packStatus() {
    const live = JSON.parse(await latestFile('pack', 'pack.json'))
    const name = newest(fs.readdirSync(path.join(home, 'client')))
    return {
        name, launcher: live.packVersion,
        client: name?.match(/sv-[\d.]+(?=\.zip$)/)[0],
        server: packVersion(path.join(home, 'server', 'config')),
        game: packVersion(path.join(game, 'config')),
        update: packVersion(update),
        words: fs.existsSync(privateFile) ? fs.readFileSync(privateFile, 'utf8').trim() : '', half
    }
}

function step(name, arg) {
    return new Promise((resolve, reject) => {
        const child = fork(path.join(root, 'tools', 'update-pack.js'), [name, JSON.stringify(arg)])
        child.once('message', ({ value, error }) => error ? reject(new Error(error)) : resolve(value))
        child.once('exit', () => reject(new Error('모드팩 작업이 갑자기 끝났어요.')))
    })
}

const command = (file, args) => new Promise(resolve => {
    const child = execFile(file, args, { cwd: update, windowsHide: true, encoding: 'buffer' }, (e, stdout) =>
        resolve({ code: e ? e.code : 0, text: new TextDecoder('euc-kr').decode(stdout) }))
    child.stdin.end()
})

const OPEN = { 1: '서버를 끄고 다시 눌러 주세요. 서버 창에 stop을 입력하면 꺼져요.', 2: '게임을 끄고 다시 눌러 주세요.', 3: '서버와 게임을 끄고 다시 눌러 주세요. 서버 창에 stop을 입력하면 꺼져요.' }

async function updateServer(say) {
    say('서버와 게임이 꺼졌는지 확인 중')
    const { code } = await command('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', 'check-open.ps1', path.join(home, 'server'), game])
    if (code) throw new Error(OPEN[code] ?? '서버와 게임을 끄고 1분 뒤에 다시 눌러 주세요.')
    say('서버 업데이트 중')
    half = true
    const done = await command('cmd', ['/c', 'update.bat'])
    half = Boolean(done.code)
    if (half) throw new Error(`서버를 업데이트하지 못했어요. 이 내용을 Claude에게 보여 주세요.\n${done.text.trim()}`)
}

// 서버를 먼저 바꾼다. 서버에서 실패하면 유저에게는 아무것도 나가지 않는다.
let half = false // 서버 업데이트가 중간에 실패하면 버전 표시만 먼저 바뀔 수 있어서 다시 실행한다.
async function applyPack(words, say) {
    saveWords(privateFile, words)
    const s = await packStatus()
    if (s.client !== s.update) throw new Error(`준비된 파일의 버전이 서로 달라요. 모드팩은 ${s.client}, 서버 업데이트는 ${s.update}예요.`)
    if (s.launcher !== s.client) {
        if (newest([`-${s.launcher}.zip`, s.name]) !== s.name) throw new Error(`런처에 더 새로운 ${s.launcher}이 올라가 있어요.`)
        say('모드팩 검사 중')
        await step('prepare', { name: s.name })
    }
    if (half || s.server !== s.update || s.game !== s.update) {
        await updateServer(say)
    }
    if (s.launcher !== s.client) {
        say('런처에 올리는 중')
        await step('publish', { remote: await remote() })
    }
    return packStatus()
}

let busy = false
function handle(name, fn) {
    ipcMain.handle(name, async (e, arg) => {
        try {
            return { ok: true, value: await fn(arg, text => e.sender.send('say', text)) }
        } catch (err) {
            console.error(err)
            // git 오류는 명령 전체가 나오므로 마지막 설명만 보여 준다.
            return { ok: false, error: err.stderr ? `GitHub에 연결하지 못했어요.\n${String(err.stderr).trim().split('\n').at(-1)}` : err.message }
        }
    })
}
const change = fn => async (...args) => {
    if (busy) throw new Error('다른 작업이 끝난 뒤 다시 눌러 주세요.')
    busy = true
    try { return await fn(...args) } finally { busy = false }
}

handle('notice', () => latestFile('main', 'notice.txt'))
handle('setNotice', change(async text => setNotice(await remote(), text)))
handle('server', async () => (await latestFile('main', 'server.txt')).trim())
handle('setServer', change(async address => {
    if (!isAddress(address)) throw new Error('주소를 다시 확인해 주세요. 예: play.example.com 또는 play.example.com:25565')
    await setServer(await remote(), address)
}))
handle('launcher', launcherStatus)
handle('release', change(async () => releaseLauncher(await remote())))
handle('pack', packStatus)
handle('applyPack', change(applyPack))

// Claude가 고친 관리 창을 받아 온다. 못 받으면 지금 것으로 연다.
async function selfUpdate() {
    const head = () => run(root, 'rev-parse', 'HEAD')
    try {
        const before = await head()
        await run(root, 'pull', '-q', '--ff-only', 'origin', 'main')
        return before !== await head()
    } catch (e) {
        console.error(e.message)
        return false
    }
}

if (!app.requestSingleInstanceLock()) app.quit()
let win
app.on('second-instance', () => { if (win?.isMinimized()) win.restore(); win?.focus() })
app.on('window-all-closed', () => app.quit())
app.whenReady().then(async () => {
    if (await selfUpdate()) { app.relaunch(); return app.exit() }
    win = new BrowserWindow({
        width: 960, height: 740, minWidth: 820, minHeight: 700, backgroundColor: '#FFE8A8', title: 'Sunriffle 관리', autoHideMenuBar: true,
        icon: path.join(root, 'ui', 'icon.png'), webPreferences: { preload: path.join(__dirname, 'preload.js') }
    })
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.on('close', e => { if (busy) { e.preventDefault(); win.webContents.send('say', '작업이 끝난 뒤 닫을 수 있어요') } })
    await win.loadFile(path.join(__dirname, 'index.html'))
})
