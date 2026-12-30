const fs = require('fs')
const os = require('os')
const path = require('path')
const { execFileSync, spawnSync } = require('child_process')

function compareVersionParts(a, b) {
    const pa = String(a).split(/[^0-9A-Za-z]+/).filter(Boolean)
    const pb = String(b).split(/[^0-9A-Za-z]+/).filter(Boolean)
    const len = Math.max(pa.length, pb.length)
    for (let i = 0; i < len; i++) {
        const xa = pa[i] ?? '0'
        const xb = pb[i] ?? '0'
        const na = /^\d+$/.test(xa)
        const nb = /^\d+$/.test(xb)
        if (na && nb) {
            const diff = Number(xa) - Number(xb)
            if (diff !== 0) return diff
        } else {
            const diff = xa.localeCompare(xb)
            if (diff !== 0) return diff
        }
    }
    return 0
}

function isInsideDir(parentDir, targetPath) {
    const parent = path.resolve(parentDir)
    const target = path.resolve(targetPath)
    const rel = path.relative(parent, target)
    return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel)
}

function resolveForgeWinArgs(serverDir) {
    const forgeRoot = path.join(serverDir, 'libraries', 'net', 'minecraftforge', 'forge')
    for (const scriptName of ['start.bat', 'run.bat']) {
        const scriptPath = path.join(serverDir, scriptName)
        if (!fs.existsSync(scriptPath)) continue
        try {
            const text = fs.readFileSync(scriptPath, 'utf8')
            const match = text.match(/@(libraries[\\/]+net[\\/]+minecraftforge[\\/]+forge[\\/]+([^\\/\s]+)[\\/]+win_args\.txt)/i)
            if (match) {
                const candidate = path.resolve(serverDir, match[1].replaceAll('/', path.sep))
                if (isInsideDir(forgeRoot, candidate) && fs.existsSync(candidate)) {
                    return {
                        version: match[2],
                        absPath: candidate,
                        relPath: path.relative(serverDir, candidate).replaceAll('\\', '/')
                    }
                }
            }
        } catch {}
    }

    if (!fs.existsSync(forgeRoot)) return null
    let dirs = []
    try {
        dirs = fs.readdirSync(forgeRoot, { withFileTypes: true })
            .filter(d => d.isDirectory())
            .map(d => d.name)
            .filter(name => fs.existsSync(path.join(forgeRoot, name, 'win_args.txt')))
    } catch {
        return null
    }
    if (!dirs.length) return null
    dirs.sort(compareVersionParts)
    const chosen = dirs[dirs.length - 1]
    const absPath = path.join(forgeRoot, chosen, 'win_args.txt')
    return {
        version: chosen,
        absPath,
        relPath: path.relative(serverDir, absPath).replaceAll('\\', '/')
    }
}

function normalizeJavaExe(candidate) {
    if (!candidate) return null
    const trimmed = String(candidate).trim().replace(/^"(.*)"$/, '$1')
    if (!trimmed) return null
    if (/javaw\.exe$/i.test(trimmed)) {
        const swapped = trimmed.replace(/javaw\.exe$/i, 'java.exe')
        if (fs.existsSync(swapped)) return swapped
    }
    return fs.existsSync(trimmed) ? trimmed : null
}

function readJavaPathFile(appData, dirName) {
    if (!appData) return null
    const file = path.join(appData, dirName, 'java-path.txt')
    if (!fs.existsSync(file)) return null
    try {
        const content = fs.readFileSync(file, 'utf8').trim()
        return normalizeJavaExe(content)
    } catch {
        return null
    }
}

function resolveJavaExe({ appData = process.env.APPDATA ?? '', env = process.env } = {}) {
    const candidates = [
        normalizeJavaExe(env.SUNRIFFLE_JAVA),
        appData ? normalizeJavaExe(path.join(appData, 'PrismLauncher', 'java', 'java-runtime-gamma', 'bin', 'java.exe')) : null,
        readJavaPathFile(appData, 'Sunriffle Launcher'),
        readJavaPathFile(appData, 'Sunlit Launcher'),
        env.JAVA_HOME ? normalizeJavaExe(path.join(env.JAVA_HOME, 'bin', 'java.exe')) : null
    ].filter(Boolean)
    if (candidates.length) return candidates[0]
    return 'java'
}

function probeJavaVersion(javaExe) {
    try {
        const res = spawnSync(javaExe, ['-version'], {
            encoding: 'utf8',
            windowsHide: true,
            timeout: 4000,
            stdio: ['ignore', 'pipe', 'pipe']
        })
        return parseJavaVersion(`${res.stdout ?? ''}\n${res.stderr ?? ''}`)
    } catch {
        return null
    }
}

function parseJavaVersion(text) {
    const m = String(text ?? '').match(/version\s+"([^"]+)"/i)
    if (!m) return null
    const raw = m[1]
    const majorMatch = raw.startsWith('1.') ? raw.match(/^1\.(\d+)/) : raw.match(/^(\d+)/)
    return { raw, major: majorMatch ? Number(majorMatch[1]) : null }
}

function resolveNodeExe({ env = process.env } = {}) {
    if (env.SUNRIFFLE_NODE && fs.existsSync(env.SUNRIFFLE_NODE)) return env.SUNRIFFLE_NODE
    return 'node'
}

function probeNodeVersion(nodeExe) {
    try {
        const out = execFileSync(nodeExe, ['-v'], {
            encoding: 'utf8',
            windowsHide: true,
            timeout: 4000,
            stdio: ['ignore', 'pipe', 'pipe']
        }).trim()
        const m = out.match(/^v?(\d+)\.(\d+)\.(\d+)/)
        return m ? { raw: out, major: Number(m[1]) } : null
    } catch {
        return null
    }
}

function resolveGameDir({ appData = process.env.APPDATA ?? '', env = process.env } = {}) {
    if (env.SUNRIFFLE_GAME_DIR && fs.existsSync(path.join(env.SUNRIFFLE_GAME_DIR, 'mods'))) {
        return path.resolve(env.SUNRIFFLE_GAME_DIR)
    }
    const prismDefault = appData
        ? path.join(appData, 'PrismLauncher', 'instances', 'SunlitValleyServer-sv-0.9.0', 'minecraft')
        : ''
    if (prismDefault && fs.existsSync(path.join(prismDefault, 'mods'))) return prismDefault

    if (appData) {
        const instancesDir = path.join(appData, 'PrismLauncher', 'instances')
        if (fs.existsSync(instancesDir)) {
            try {
                for (const ent of fs.readdirSync(instancesDir, { withFileTypes: true })) {
                    if (!ent.isDirectory()) continue
                    const mc = path.join(instancesDir, ent.name, 'minecraft')
                    if (fs.existsSync(path.join(mc, 'config', 'sunrifflecore-common.toml')) && fs.existsSync(path.join(mc, 'mods'))) {
                        return mc
                    }
                }
            } catch {}
        }
        const launcherGame = path.join(appData, 'Sunriffle Launcher', 'game')
        if (fs.existsSync(path.join(launcherGame, 'mods'))) return launcherGame
    }
    return prismDefault
}

function resolvePaths(options = {}) {
    const root = path.resolve(options.root ?? path.join(__dirname, '..'))
    const home = path.resolve(options.home ?? path.join(root, '..'))
    const appData = options.appData ?? (process.env.APPDATA ?? '')
    const env = options.env ?? process.env

    const serverDir = path.resolve(options.serverDir ?? path.join(home, 'server'))
    const botDir = path.resolve(options.botDir ?? path.join(home, 'discord-bot'))
    const updateDir = path.resolve(options.updateDir ?? path.join(home, 'update'))
    const clientDir = path.resolve(options.clientDir ?? path.join(home, 'client'))
    const backupsDir = path.resolve(options.backupsDir ?? path.join(home, '월드 백업'))
    const modsDir = path.resolve(options.modsDir ?? path.join(home, '모드팩', 'mods'))
    const packStateDir = path.resolve(options.packStateDir ?? path.join(root, 'pack-state'))
    const privateFile = path.resolve(options.privateFile ?? path.join(root, 'private.txt'))
    const runtimePidsFile = path.resolve(options.runtimePidsFile ?? path.join(root, 'admin', '.runtime-pids.json'))
    const configBackupsDir = path.join(serverDir, 'config-backups')
    const gameDir = options.gameDir !== undefined ? options.gameDir : resolveGameDir({ appData, env })
    const hasGame = Boolean(gameDir && fs.existsSync(path.join(gameDir, 'mods')))

    const files = {
        serverProperties: path.join(serverDir, 'server.properties'),
        jvmArgs: path.join(serverDir, 'user_jvm_args.txt'),
        voicechatConfig: path.join(serverDir, 'config', 'voicechat', 'voicechat-server.properties'),
        bridgeConfig: path.join(serverDir, 'config', 'sunrifflecore-bridge.toml'),
        commonConfig: path.join(serverDir, 'config', 'sunrifflecore-common.toml'),
        botEntry: path.join(botDir, 'src', 'index.js'),
        botEnv: path.join(botDir, '.env'),
        botLock: path.join(botDir, 'data', 'bot.lock'),
        logsDir: path.join(serverDir, 'logs'),
        crashReportsDir: path.join(serverDir, 'crash-reports'),
        trayIcon: path.join(root, 'ui', 'icon.png')
    }

    const forge = resolveForgeWinArgs(serverDir)
    const javaExe = resolveJavaExe({ appData, env })
    const nodeExe = resolveNodeExe({ env })

    const hasServer = fs.existsSync(serverDir) && fs.existsSync(path.join(serverDir, 'mods'))
    const hasBot = fs.existsSync(files.botEntry)
    const hasBotEnv = fs.existsSync(files.botEnv)

    const openAllowlist = {
        modsDir,
        logsDir: files.logsDir,
        crashReportsDir: files.crashReportsDir,
        backupsDir,
        serverProperties: files.serverProperties,
        jvmArgs: files.jvmArgs,
        voicechatConfig: files.voicechatConfig,
        bridgeConfig: files.bridgeConfig,
        commonConfig: files.commonConfig,
        botDir
    }

    return {
        root,
        home,
        appData,
        serverDir,
        botDir,
        updateDir,
        clientDir,
        backupsDir,
        modsDir,
        packStateDir,
        privateFile,
        runtimePidsFile,
        configBackupsDir,
        gameDir,
        hasGame,
        hasServer,
        hasBot,
        hasBotEnv,
        forge,
        javaExe,
        nodeExe,
        files,
        openAllowlist,
        totalRamGb: Math.max(1, Math.round(os.totalmem() / (1024 ** 3)))
    }
}

function resolveSafeTokenFile(serverDir, rawRelPath) {
    const configRoot = path.resolve(serverDir, 'config')
    const rel = String(rawRelPath || 'config/sunrifflecore-bridge.token').trim()
    if (!rel) throw new Error('브리지 토큰 파일 경로가 비어 있습니다.')
    const candidate = path.isAbsolute(rel) ? path.resolve(rel) : path.resolve(serverDir, rel)
    if (candidate.toLowerCase().includes('server-private')) {
        throw new Error('보안 정책상 server-private 경로는 브리지 토큰 파일로 사용할 수 없습니다.')
    }
    if (!isInsideDir(configRoot, candidate)) {
        throw new Error('브리지 토큰 파일은 server/config 폴더 안에 있어야 합니다.')
    }
    return candidate
}

module.exports = {
    compareVersionParts,
    isInsideDir,
    resolveForgeWinArgs,
    normalizeJavaExe,
    resolveJavaExe,
    probeJavaVersion,
    parseJavaVersion,
    resolveNodeExe,
    probeNodeVersion,
    resolveGameDir,
    resolvePaths,
    resolveSafeTokenFile
}
