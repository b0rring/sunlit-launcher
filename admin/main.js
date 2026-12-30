// 보링이 PC에서 모드를 바꾸고 공지와 런처를 올리는 창. 유저가 받는 런처에는 들어가지 않는다.
const StreamZip = require('node-stream-zip')
const { app, BrowserWindow, ipcMain, shell } = require('electron')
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
const removable = require('./removable.json') // 빼도 서버와 월드가 괜찮은 모드 ID. 모드팩을 만들 때 확인한 것만 넣는다.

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

async function latestNotices() {
    const sha = (await run(root, 'ls-remote', await remote(), 'refs/heads/main')).split('\t')[0]
    const jsonRes = await fetch(`${RAW}/${sha}/notices.json`, { cache: 'no-store', signal: AbortSignal.timeout(15000) })
    if (jsonRes.ok) {
        try {
            const parsed = await jsonRes.json()
            if (Array.isArray(parsed)) return { notices: normalizeNotices(parsed) }
        } catch {}
    } else if (jsonRes.status !== 404) {
        throw new Error(`GitHub에서 공지를 받지 못했습니다. (HTTP ${jsonRes.status})`)
    }
    const txtRes = await fetch(`${RAW}/${sha}/notice.txt`, { cache: 'no-store', signal: AbortSignal.timeout(15000) })
    if (txtRes.status === 404) return { notices: [] }
    if (!txtRes.ok) throw new Error(`GitHub에서 공지를 받지 못했습니다. (HTTP ${txtRes.status})`)
    const parsed = parseNoticeText(await txtRes.text())
    return { notices: parsed ? [{ id: 'legacy', head: parsed.head, body: parsed.body, createdAt: '' }] : [] }
}

async function launcherStatus() {
    const [release, { workflow_runs: [last] }] = await Promise.all(
        [`${API}/releases/latest`, `${API}/actions/workflows/release.yml/runs?per_page=1`].map(async url => (await get(url)).json()))
    const { files } = await (await get(`${API}/compare/${release.tag_name}...main`)).json()
    return {
        version: release.tag_name.slice(1),
        building: Boolean(last) && last.status !== 'completed',
        failed: last?.conclusion === 'failure',
        changed: files.some(f => SHIPPED.test(f.filename))
    }
}

// 모드 이름이 sunrifflecore로 바뀌는 중이라 새 이름의 설정을 먼저 찾는다.
const configFile = dir => ['sunrifflecore', 'sunlitcore'].map(n => path.join(dir, `${n}-common.toml`)).find(f => fs.existsSync(f))
const VERSION = /^(\s*packVersion\s*=\s*")([^"]+)"/m
const packVersion = dir => fs.readFileSync(configFile(dir), 'utf8').match(VERSION)[2]
const setVersion = (dir, version) => fs.writeFileSync(configFile(dir), fs.readFileSync(configFile(dir), 'utf8').replace(VERSION, `$1${version}"`))
const original = version => version.split('+')[0] // 보링이 모드를 바꾼 버전은 sv-0.21.0+3처럼 쓴다

const server = path.join(home, 'server')
const hasGame = fs.existsSync(path.join(game, 'mods')) // 서버만 있는 PC에는 게임 폴더가 없다
const configs = [path.join(server, 'config'), ...hasGame ? [path.join(game, 'config')] : []]
const mods = new ModFolder({
    folder: path.join(home, '모드팩', 'mods'), store: path.join(root, 'pack-state'),
    dirs: { server: path.join(server, 'mods'), ...hasGame && { client: path.join(game, 'mods') } }
})

const fetchJar = ({ url, sha1 }, dest) => download({ url, sha1 }, dest)

// 처음 열면 지금 서버와 게임의 모드로 폴더를 만든다.
async function openFolder(say) {
    const [now, now2 = now] = configs.map(packVersion)
    // 업데이트가 중간에 멈췄으면 기록은 그대로 두고 다시 적용하게 한다.
    if (mods.state.base === original(now) || mods.state.half) return
    if (now !== now2 || now.includes('+') || mods.state.applied.added.length || mods.state.applied.removed.length) {
        throw new Error('서버와 게임의 버전이 이 창의 기록과 달라요. Claude에게 알려 주세요.')
    }
    say('모드팩 폴더 만드는 중')
    const live = JSON.parse(await latestFile('pack', 'pack.json'))
    if (live.packVersion !== now) throw new Error(`서버는 ${now}, 런처는 ${live.packVersion}이라 폴더를 만들 수 없어요. Claude에게 알려 주세요.`)
    await mods.readBase(now, live.files, fetchJar)
    mods.state.version = now
    await mods.fill({ added: [], removed: [] })
    mods.save()
}

// 폴더에서 바뀐 모드를 찾고, 받을 곳과 서버/게임 중 필요한 쪽을 붙인다.
async function readChange() {
    const { added, removed } = await mods.diff()
    const notes = mods.state.notes
    const unknown = added.filter(a => !notes[a.sha1]?.checked)
    const found = await lookup(unknown.map(a => a.sha1))
    for (const a of unknown) notes[a.sha1] = { sides: ['server', 'client'], ...found[a.sha1], checked: true }
    for (const a of added) {
        const { url, page, sides, name } = notes[a.sha1]
        Object.assign(a, { url, page, sides, name: name ?? a.name })
    }
    mods.save()
    return { added, removed }
}

async function packStatus(_, say = () => {}) {
    await openFolder(say)
    say('바뀐 모드 확인 중')
    const live = JSON.parse(await latestFile('pack', 'pack.json'))
    const name = newest(fs.readdirSync(path.join(home, 'client')))
    if (!name) throw new Error('client 폴더에 모드팩 zip이 없어요. Claude에게 알려 주세요.')
    const change = await readChange()
    const problems = [
        ...change.added.filter(a => !a.forge).map(a => ({ text: `${a.file}은(는) Forge용 모드가 아니에요.` })),
        ...change.removed.filter(r => !r.own.some(id => removable.includes(id)) && !change.added.some(a => a.own.some(id => r.own.includes(id))))
            .map(r => ({ text: `${r.name}은(는) 빼면 서버나 월드가 망가질 수 있어요. 아래에서 다시 넣어 주세요.` })),
        ...await mods.check(change)
    ]
    const installed = configs.map(packVersion)
    const { applied, version, base, previous, half } = mods.state
    const key = c => JSON.stringify([c.added.map(a => [a.file, a.sha1, a.sides, a.page]).sort(), c.removed.map(r => r.file).sort()])
    const client = name.match(/sv-[\d.]+(?=\.zip$)/)[0]
    return {
        name, client, base, change, problems, version,
        launcher: live.packVersion, update: packVersion(update),
        modsChanged: key(change) !== key(applied), canRevert: Boolean(previous),
        // 전에 넣었다가 지금 빼는 모드
        lost: applied.added.filter(a => !change.added.some(b => b.own.some(id => a.own.includes(id)))).map(a => a.name),
        done: !half && client === base && key(change) === key(applied) && [live.packVersion, ...installed].every(v => v === version),
        words: fs.existsSync(privateFile) ? fs.readFileSync(privateFile, 'utf8').trim() : ''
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

async function checkClosed(say) {
    say('서버와 게임이 꺼졌는지 확인 중')
    const { code } = await command('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', 'check-open.ps1', server, game])
    if (code) throw new Error(OPEN[code] ?? '서버와 게임을 끄고 1분 뒤에 다시 눌러 주세요.')
}

// 모드를 바꾸면 월드가 달라질 수 있어서 먼저 통째로 복사해 둔다. 최근 2개만 남긴다.
async function backupWorld() {
    const level = fs.readFileSync(path.join(server, 'server.properties'), 'utf8').match(/^level-name=(.*)$/m)?.[1].trim() || 'world'
    const dir = path.join(home, '월드 백업')
    const backups = () => fs.existsSync(dir) ? fs.readdirSync(dir).filter(n => /^\d{4}-/.test(n)).sort() : []
    // 서버는 저장할 때마다 level.dat을 쓴다. 마지막 백업 뒤로 그대로면 다시 만들지 않아서, 여러 번 실패해도 앞의 백업이 밀려나지 않는다.
    const last = backups().at(-1)
    if (last && fs.statSync(path.join(server, level, 'level.dat')).mtimeMs < fs.statSync(path.join(dir, last)).mtimeMs) return
    const date = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 19).replace('T', ' ').replaceAll(':', '-')
    const part = path.join(dir, '복사 중')
    await fsp.rm(part, { recursive: true, force: true })
    await fsp.cp(path.join(server, level), part, { recursive: true, filter: f => path.basename(f) !== 'session.lock' })
    await fsp.rename(part, path.join(dir, date))
    for (const n of backups().slice(0, -2)) await fsp.rm(path.join(dir, n), { recursive: true, force: true })
}

// 순서: 검사 → 백업 → 원본으로 되돌리기 → 새 팩 → 바뀐 모드 얹기 → 런처에 올리기.
// 어디서 멈춰도 다시 누르면 처음부터 같은 결과가 되고, 런처에는 서버까지 끝난 뒤에만 나간다.
async function applyPack(words, say) {
    saveWords(privateFile, words)
    const s = await packStatus(null, say)
    if (s.done) return s
    if (s.client !== s.update) throw new Error(`준비된 파일의 버전이 서로 달라요. 모드팩은 ${s.client}, 서버 업데이트는 ${s.update}예요.`)
    if (newest([`-${original(s.launcher)}.zip`, s.name]) !== s.name) throw new Error(`런처에 더 새로운 ${s.launcher}이 올라가 있어요.`)
    if (s.problems.length) throw new Error(s.problems[0].text)
    const lost = s.change.added.find(a => a.sides.includes('client') && !a.url && !a.page)
    if (lost) throw new Error(`${lost.name}을(를) 받을 CurseForge 주소를 넣어 주세요.`)

    say('모드팩 검사 중')
    await step('prepare', { name: s.name })
    await checkClosed(say)
    const { state } = mods
    let { change } = s, dropped = []
    for (const a of change.added) await mods.keep(a.sha1, path.join(mods.folder, a.file))
    if (s.modsChanged) {
        say('월드 백업 중')
        await backupWorld()
    }

    state.half = true
    await mods.restore()
    for (const dir of configs) setVersion(dir, state.base)
    mods.save()
    if (s.client !== state.base) {
        say('서버 업데이트 중')
        const { files } = JSON.parse(fs.readFileSync(path.join(root, 'pack-out', 'pack.json'), 'utf8'))
        // 여기서 멈추면 다음 시도의 restore가 새 팩의 jar를 지운다. 이름이 바뀐 우리 모드가 옛것과 같이 남지 않는다.
        mods.touch(files.filter(f => f.path.startsWith('mods/')).map(f => path.basename(f.path)))
        const done = await command('cmd', ['/c', 'update.bat'])
        if (done.code) throw new Error(`서버를 업데이트하지 못했어요. 이 내용을 Claude에게 보여 주세요.\n${done.text.trim()}`)
        await mods.readBase(s.client, files, fetchJar);
        ({ change, dropped } = await mods.carry(change))
        state.previous = null // 이전 팩의 모드 목록으로는 되돌릴 수 없다
    } else if (s.modsChanged) state.previous = state.applied

    say('모드 넣는 중')
    const changed = change.added.length + change.removed.length > 0
    if (s.modsChanged || s.client !== s.base) state.rev++
    state.version = changed ? `${s.client}+${state.rev}` : s.client
    await mods.overlay(change)
    for (const dir of configs) setVersion(dir, state.version)
    await mods.fill(change)
    state.applied = change
    mods.save()

    say('런처에 올리는 중')
    if (changed) await writePack(change, state.version)
    await step('publish', { remote: await remote() })
    state.half = false
    mods.prune()
    mods.save()
    const next = await packStatus(null, say)
    return { ...next, dropped: dropped.map(a => a.name) }
}

async function writePack(change, version) {
    const out = path.join(root, 'pack-out')
    const pack = JSON.parse(fs.readFileSync(path.join(out, 'pack.json'), 'utf8'))
    const zip = new StreamZip.async({ file: path.join(out, pack.bundle.url) })
    const file = pack.files.find(f => /^config\/(sunrifflecore|sunlitcore)-common\.toml$/.test(f.path)).path
    const toml = Buffer.from((await zip.entryData(pack.bundle.prefix + file)).toString('utf8').replace(VERSION, `$1${version}"`))
    await zip.close()
    const sha1 = crypto.createHash('sha1').update(toml).digest('hex')
    fs.writeFileSync(path.join(out, `config-${sha1}.toml`), toml)
    const config = { path: file, sha1, size: toml.length, strict: true, url: `${RAW}/pack/config-${sha1}.toml` }
    fs.writeFileSync(path.join(out, 'pack.json'), JSON.stringify(overlayPack(pack, change, version, config)))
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

handle('notice', () => latestNotices())
handle('setNotice', change(async payload => setNotice(await remote(), payload)))
handle('server', async () => (await latestFile('main', 'server.txt')).trim())
handle('setServer', change(async input => {
    const address = typeof input === 'object' && input !== null
        ? joinAddress(input.host, input.port)
        : (isAddress(String(input ?? '').trim()) ? String(input).trim() : null)
    if (!address) throw new Error('서버 주소(IP/도메인)와 포트(1~65535)를 확인해 주세요. 예: play.example.com, 25565')
    await setServer(await remote(), address)
    return address
}))
handle('launcher', launcherStatus)
handle('release', change(async () => releaseLauncher(await remote())))
handle('pack', change(packStatus))
handle('openMods', () => shell.openPath(mods.folder))
handle('findMod', id => shell.openExternal(`https://modrinth.com/mods?q=${encodeURIComponent(id)}&g=categories:forge&v=1.20.1`))
handle('note', change(async ({ sha1, sides, page }) => {
    const note = mods.state.notes[sha1]
    if (sides) note.sides = sides
    if (page) {
        note.page = curseforgePage(page)
        if (!note.page) throw new Error('CurseForge에서 그 파일을 누른 뒤 나오는 주소를 넣어 주세요. 예: https://www.curseforge.com/minecraft/mc-mods/jei/files/1234567')
    }
    return packStatus()
}))
handle('putBack', change(async file => {
    const { sha1 } = mods.state.mods[file]
    await fsp.copyFile(mods.kept(sha1), path.join(mods.folder, file))
    return packStatus()
}))
handle('revert', change(async () => {
    if (!mods.state.previous) throw new Error('되돌릴 이전 모드 목록이 없어요.')
    await mods.fill(mods.state.previous)
    return packStatus()
}))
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
        width: 1080, height: 760, minWidth: 900, minHeight: 700, backgroundColor: '#FFE8A8', title: 'Sunriffle 업데이트', autoHideMenuBar: true,
        icon: path.join(root, 'ui', 'icon.png'), webPreferences: { preload: path.join(__dirname, 'preload.js') }
    })
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.on('close', e => { if (busy) { e.preventDefault(); win.webContents.send('say', '작업이 끝난 뒤 닫을 수 있어요') } })
    await win.loadFile(path.join(__dirname, 'index.html'))
})
