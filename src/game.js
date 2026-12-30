// Java, Forge, 게임 실행. 직접 로그인하면 바로 실행하고, 아니면 공식 런처에 프로필을 만든다.
const { execFile, spawn } = require('child_process')
const fs = require('fs')
const fsp = require('fs/promises')
const os = require('os')
const path = require('path')
const { promisify } = require('util')
const { getMojangOS, isLibraryCompatible, validateLocalFile } = require('helios-core/common')
const { MojangIndexProcessor, downloadFile, downloadQueue, getExpectedDownloadSize } = require('helios-core/dl')
const { latestOpenJDK, extractJdk } = require('helios-core/java')
const { download } = require('./sync')

const VERSION_ID = 'sunriffle'
const PROFILE_FILES = ['launcher_profiles.json', 'launcher_profiles_microsoft_store.json']

const readJson = async file => JSON.parse(await fsp.readFile(file, 'utf8'))

async function ensureJava(dataDir, onProgress) {
    const marker = path.join(dataDir, 'java-path.txt')
    const saved = await fsp.readFile(marker, 'utf8').catch(() => null)
    if (saved && fs.existsSync(saved)) return saved
    const asset = await latestOpenJDK(17, dataDir)
    if (!asset) throw new Error('Java를 받지 못했어요. 인터넷 연결을 확인해 주세요.')
    await downloadFile(asset.url, asset.path, p => onProgress({ bytes: p.transferred, total: asset.size }))
    if (!await validateLocalFile(asset.path, asset.algo, asset.hash)) throw new Error('받은 Java 파일이 손상됐어요. 다시 시도해 주세요.')
    const exe = await extractJdk(asset.path)
    if (!exe || !fs.existsSync(exe)) throw new Error('Java 압축을 풀지 못했어요. 디스크 공간을 확인해 주세요.')
    await fsp.writeFile(marker, exe)
    return exe
}

async function editProfiles(mcDir, edit) {
    for (const f of PROFILE_FILES.filter(f => fs.existsSync(path.join(mcDir, f)))) {
        const file = path.join(mcDir, f)
        const data = await readJson(file)
        data.profiles ??= {}
        const before = JSON.stringify(data)
        edit(data.profiles, f)
        if (JSON.stringify(data) === before) continue
        // 다른 프로필이 들어 있는 파일이라, 쓰다가 끊겨도 원본이 남게 바꿔치기한다.
        await fsp.writeFile(file + '.sunriffle-tmp', JSON.stringify(data, null, 2))
        await fsp.rename(file + '.sunriffle-tmp', file)
    }
}

// Forge 설치 프로그램은 "forge" 프로필을 만들거나 고친다. 설치 전 상태로 되돌린다.
async function keepForgeProfile(mcDir, install) {
    const old = {}
    await editProfiles(mcDir, (profiles, f) => { old[f] = structuredClone(profiles.forge) })
    try {
        return await install()
    } finally {
        await editProfiles(mcDir, (profiles, f) => {
            if (old[f]) profiles.forge = old[f]
            else delete profiles.forge
        })
    }
}

function summarizeForgeFailure(err, installerLog = '') {
    const streamLines = `${err?.stderr ?? ''}\n${err?.stdout ?? ''}\n${installerLog ?? ''}`
        .split(/\r?\n/)
        .map(l => l.trim())
        .filter(Boolean)
    const important = streamLines.filter(l => /exception|error|failed|caused by|unable to|cannot|enoent|eacces|denied|timed out|invalid|corrupt|could not/i.test(l))
    const picked = (important.length ? important : streamLines).slice(-3).join(' / ')
    if (picked) return picked.length > 260 ? picked.slice(0, 260) + '...' : picked
    if (err?.code) return `종료 코드 ${err.code}`
    const fallback = String(err?.message ?? '').replace(/^Command failed:[^\r\n]*/i, '').trim()
    return fallback ? (fallback.length > 200 ? fallback.slice(0, 200) + '...' : fallback) : ''
}

const isAscii = s => /^[\x00-\x7F]*$/.test(String(s ?? ''))

// OpenJDK 17의 Windows java.exe/javaw.exe는 명령행 인자를 시스템 ANSI 코드페이지(CP_ACP)로 읽는다.
// 한글 계정명 + 영문 시스템 로캘 조합에서 'C:\Users\예지'가 'C:\Users\??'로 깨지므로 8.3 짧은 경로로 바꾼다.
async function windowsShortPaths(paths, execImpl = promisify(execFile)) {
    if (process.platform !== 'win32' || paths.every(isAscii)) return paths
    const payload = Buffer.from(JSON.stringify(paths), 'utf8').toString('base64')
    const script = [
        "$ProgressPreference = 'SilentlyContinue'",
        '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
        '$fso = New-Object -ComObject Scripting.FileSystemObject',
        `$items = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${payload}')) | ConvertFrom-Json`,
        '$out = foreach ($p in $items) {',
        '  try {',
        '    if (Test-Path -LiteralPath $p -PathType Container) { $fso.GetFolder($p).ShortPath }',
        '    elseif (Test-Path -LiteralPath $p -PathType Leaf) { $fso.GetFile($p).ShortPath }',
        '    else { $p }',
        '  } catch { $p }',
        '}',
        'ConvertTo-Json -InputObject @($out) -Compress'
    ].join('\n')
    const encoded = Buffer.from(script, 'utf16le').toString('base64')
    try {
        const { stdout } = await execImpl(
            'powershell.exe',
            ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
            { windowsHide: true, timeout: 10000, maxBuffer: 4 * 1024 * 1024 }
        )
        const parsed = JSON.parse(String(stdout ?? '').trim())
        const list = Array.isArray(parsed) ? parsed : [parsed]
        if (list.length === paths.length) {
            return list.map((v, i) => (typeof v === 'string' && v && fs.existsSync(v)) ? v : paths[i])
        }
    } catch { /* 8.3 이름을 얻지 못하면 상대 경로 폴백을 쓴다 */ }
    return paths
}

function javaPathArg(targetPath, cwdPath) {
    if (isAscii(targetPath)) return targetPath
    if (cwdPath) {
        const rel = path.relative(cwdPath, targetPath) || '.'
        if (rel && isAscii(rel)) return rel
    }
    return targetPath
}

function forgeInstallerArgs(jar, mcRoot, tmpDir) {
    const args = [
        '-Dfile.encoding=UTF-8',
        '-Dstdout.encoding=UTF-8',
        '-Dstderr.encoding=UTF-8',
        '-Djava.net.preferIPv4Stack=true'
    ]
    if (tmpDir && isAscii(tmpDir)) args.push(`-Djava.io.tmpdir=${tmpDir}`)
    args.push('-jar', jar, '--installClient', mcRoot)
    return args
}

// 공식 Forge 설치 프로그램을 그대로 실행한다. 바닐라 클라이언트와 라이브러리도 여기서 받는다.
async function ensureForge(mcRoot, java, forge, cacheDir, execImpl = promisify(execFile)) {
    const marker = path.join(mcRoot, 'versions', forge.id, '.sunriffle-installed')
    if (fs.existsSync(marker)) return
    if (!PROFILE_FILES.some(f => fs.existsSync(path.join(mcRoot, f)))) {
        await fsp.mkdir(mcRoot, { recursive: true })
        await fsp.writeFile(path.join(mcRoot, PROFILE_FILES[0]), '{"profiles":{}}')
    }
    const jar = path.join(cacheDir, 'forge-installer.jar')
    await download(forge, jar)
    const javaExe = String(java).replace(/javaw\.exe$/i, 'java.exe')
    const rawTmp = os.tmpdir()
    const [safeCacheDir, safeMcRoot, safeTmp] = await windowsShortPaths([cacheDir, mcRoot, rawTmp])
    const runCwd = isAscii(safeCacheDir) ? safeCacheDir : cacheDir
    const jarArg = path.basename(jar)
    const mcRootArg = javaPathArg(safeMcRoot, runCwd)
    const tmpArg = !isAscii(rawTmp) && isAscii(safeTmp) ? safeTmp : null
    try {
        await keepForgeProfile(mcRoot, () => execImpl(
            javaExe,
            forgeInstallerArgs(jarArg, mcRootArg, tmpArg),
            { cwd: runCwd, windowsHide: true, maxBuffer: 64 * 1024 * 1024 }
        ))
    } catch (e) {
        const installerLog = await fsp.readFile(path.join(cacheDir, 'forge-installer.jar.log'), 'utf8').catch(() => '')
        const logBody = [
            `time: ${new Date().toISOString()}`,
            `java: ${javaExe}`,
            `mcRoot: ${mcRoot}`,
            `runCwd: ${runCwd}`,
            `mcRootArg: ${mcRootArg}`,
            `code: ${e?.code ?? ''}`,
            `message: ${e?.message ?? ''}`,
            '--- stdout ---',
            String(e?.stdout ?? ''),
            '--- stderr ---',
            String(e?.stderr ?? ''),
            '--- forge-installer.jar.log ---',
            installerLog
        ].join('\n')
        await fsp.writeFile(path.join(cacheDir, 'forge-error.log'), logBody, 'utf8').catch(() => {})
        const detail = summarizeForgeFailure(e, installerLog)
        const err = new Error(detail
            ? `Forge를 설치하지 못했습니다. (${detail})`
            : 'Forge를 설치하지 못했습니다. 인터넷 연결과 백신 차단 여부를 확인해 주세요.')
        err.cause = e
        throw err
    }
    await fsp.writeFile(marker, '')
}

/* 공식 런처로 실행 */

function minecraftDir() {
    return path.join(process.env.APPDATA ?? path.join(os.homedir(), '.minecraft-official'), '.minecraft')
}

function officialVersion(forgeJson, server) {
    const json = structuredClone(forgeJson)
    json.id = VERSION_ID
    if (server) json.arguments.game.push('--quickPlayMultiplayer', server)
    return json
}

function officialProfile(old, { gameDir, memoryGb, now }) {
    return {
        created: now, icon: 'Grass', ...old,
        name: 'Sunriffle', type: 'custom', lastUsed: now, lastVersionId: VERSION_ID,
        gameDir, javaArgs: `-Xmx${memoryGb}G -XX:+UseG1GC`
    }
}

async function officialLauncherRunning() {
    if (process.platform !== 'win32') return false
    const { stdout } = await promisify(execFile)('tasklist', ['/fo', 'csv', '/nh'], { windowsHide: true, maxBuffer: 8 * 1024 * 1024 })
    return /^"(MinecraftLauncher|Minecraft)\.exe"/mi.test(stdout)
}

async function installOfficialProfile(mcDir, forgeId, { gameDir, memoryGb, server }) {
    const forgeJson = await readJson(path.join(mcDir, 'versions', forgeId, `${forgeId}.json`))
    const versionDir = path.join(mcDir, 'versions', VERSION_ID)
    await fsp.mkdir(versionDir, { recursive: true })
    await fsp.writeFile(path.join(versionDir, `${VERSION_ID}.json`), JSON.stringify(officialVersion(forgeJson, server), null, 2))
    await editProfiles(mcDir, profiles => {
        delete profiles['sunlit-valley'] // 0.4.0까지 만들던 프로필
        profiles[VERSION_ID] = officialProfile(profiles[VERSION_ID], { gameDir, memoryGb, now: new Date().toISOString() })
    })
}

function openOfficialLauncher() {
    const legacy = path.join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Minecraft Launcher', 'MinecraftLauncher.exe')
    const [cmd, args] = fs.existsSync(legacy)
        ? [legacy, []]
        : ['explorer.exe', ['shell:AppsFolder\\Microsoft.4297127D64EC6_8wekyb3d8bbwe!Minecraft']]
    return new Promise((resolve, reject) => {
        const child = spawn(cmd, args, { detached: true, stdio: 'ignore' })
        child.once('spawn', () => { child.unref(); resolve() })
        child.once('error', () => reject(new Error('공식 런처를 직접 열고 "Sunriffle" 프로필로 플레이해 주세요.')))
    })
}

/* 직접 실행 */

async function ensureVanilla(mcRoot, version, onProgress) {
    const mojang = new MojangIndexProcessor(mcRoot, version)
    await mojang.init()
    const missing = async () => Object.values(await mojang.validate(async () => {})).flat()
    const todo = await missing()
    if (todo.length) {
        const total = getExpectedDownloadSize(todo)
        await downloadQueue(todo, bytes => onProgress({ bytes, total }))
        if ((await missing()).length) throw new Error('마인크래프트 파일을 다 받지 못했어요. 다시 시도해 주세요.')
    }
    return mojang.getVersionJson()
}

function jvmRuleAllows(rules) {
    return rules.every(({ action, os: o }) => {
        const match = !o || ((!o.name || o.name === getMojangOS()) && (!o.arch || (o.arch === 'x86') === (process.arch === 'ia32')))
        return (action === 'allow') === match
    })
}

function launchArgs(vanilla, forge, { mcRoot, gameDir, account, memoryGb, server, clientId, version, tmpDir }) {
    const libDir = path.join(mcRoot, 'libraries')
    const libs = new Map()
    for (const lib of [...forge.libraries, ...vanilla.libraries]) {
        if (!isLibraryCompatible(lib.rules, lib.natives) || !lib.downloads?.artifact) continue
        const [group, artifact, , classifier = ''] = lib.name.split(':')
        const key = `${group}:${artifact}:${classifier}`
        if (!libs.has(key)) libs.set(key, path.join(libDir, lib.downloads.artifact.path))
    }
    const vars = {
        auth_player_name: account.name, auth_uuid: account.uuid, auth_access_token: account.accessToken,
        auth_xuid: '', clientid: clientId, user_type: 'msa', version_name: forge.id, version_type: vanilla.type,
        game_directory: gameDir, assets_root: path.join(mcRoot, 'assets'), assets_index_name: vanilla.assetIndex.id,
        natives_directory: path.join(mcRoot, 'natives'), library_directory: libDir, classpath_separator: path.delimiter,
        classpath: [...libs.values()].join(path.delimiter), launcher_name: 'sunriffle-launcher', launcher_version: version
    }
    const flat = list => list.flatMap(a => typeof a === 'string' ? a : jvmRuleAllows(a.rules) ? a.value : [])
    const extraJvm = tmpDir && isAscii(tmpDir) ? [`-Djava.io.tmpdir=${tmpDir}`] : []
    const args = [
        ...flat([...vanilla.arguments.jvm, ...forge.arguments.jvm]),
        ...extraJvm,
        `-Xmx${memoryGb}G`, '-XX:+UseG1GC',
        forge.mainClass,
        // 바닐라의 조건부 게임 인자는 데모, 해상도, 바로 접속용이라 빼고, 필요한 것만 직접 넣는다.
        ...vanilla.arguments.game.filter(a => typeof a === 'string'),
        ...forge.arguments.game
    ].map(a => a.replace(/\$\{(\w+)\}/g, (all, k) => vars[k] ?? all))
    if (server) args.push('--quickPlayMultiplayer', server)
    return args
}

async function prepareLaunchPaths(mcRoot, gameDir, rawTmp = os.tmpdir(), shortImpl = windowsShortPaths) {
    const [safeMcRoot, safeGameDir, safeTmp] = await shortImpl([mcRoot, gameDir, rawTmp])
    const cwd = isAscii(safeGameDir) ? safeGameDir : gameDir
    const mcRootArg = javaPathArg(safeMcRoot, cwd)
    const gameDirArg = javaPathArg(safeGameDir, cwd)
    const tmpDir = !isAscii(rawTmp) && isAscii(safeTmp) ? safeTmp : null
    return { cwd, mcRoot: mcRootArg, gameDir: gameDirArg, tmpDir }
}

async function launchDirect(java, pack, opts) {
    await fsp.mkdir(opts.gameDir, { recursive: true })
    const vanilla = await readJson(path.join(opts.mcRoot, 'versions', pack.minecraft, `${pack.minecraft}.json`))
    const forge = await readJson(path.join(opts.mcRoot, 'versions', pack.forge.id, `${pack.forge.id}.json`))
    const safe = await prepareLaunchPaths(opts.mcRoot, opts.gameDir)
    const args = launchArgs(vanilla, forge, { ...opts, mcRoot: safe.mcRoot, gameDir: safe.gameDir, tmpDir: safe.tmpDir })
    return new Promise((resolve, reject) => {
        const child = spawn(java, args, { cwd: safe.cwd, detached: true, stdio: 'ignore' })
        child.once('spawn', () => { child.unref(); resolve(child) })
        child.once('error', reject)
    })
}

module.exports = {
    isAscii, windowsShortPaths, javaPathArg, prepareLaunchPaths,
    ensureJava, ensureForge, forgeInstallerArgs, summarizeForgeFailure, keepForgeProfile, ensureVanilla, launchArgs, launchDirect, minecraftDir,
    officialVersion, officialProfile, officialLauncherRunning, installOfficialProfile, openOfficialLauncher, PROFILE_FILES
}
