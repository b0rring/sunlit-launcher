const test = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const {
    isAscii, windowsShortPaths, javaPathArg, prepareLaunchPaths,
    keepForgeProfile, launchArgs, officialVersion, officialProfile, ensureForge, forgeInstallerArgs, summarizeForgeFailure
} = require('../src/game')
const { modEntries } = require('../tools/make-pack')

const lib = (name, p) => ({ name, downloads: { artifact: { path: p } } })
const forge = {
    id: '1.20.1-forge-47.4.0', mainClass: 'Boot',
    libraries: [lib('org.ow2.asm:asm:9.7.1', 'asm-9.7.1.jar')],
    arguments: { game: ['--launchTarget', 'forgeclient'], jvm: ['-DignoreList=${version_name}.jar', '-DlibraryDirectory=${library_directory}'] }
}
const vanilla = {
    type: 'release', assetIndex: { id: '5' },
    libraries: [
        lib('org.ow2.asm:asm:9.3', 'asm-9.3.jar'), lib('org.lwjgl:lwjgl:3.3.1', 'lwjgl.jar'),
        { ...lib('org.lwjgl:lwjgl:3.3.1:natives', 'natives.jar'), rules: [{ action: 'allow', os: { name: process.platform === 'win32' ? 'windows' : 'linux' } }] },
        { ...lib('ca.weblite:objc:1', 'mac.jar'), rules: [{ action: 'allow', os: { name: 'osx' } }] }
    ],
    arguments: {
        jvm: [{ rules: [{ action: 'allow', os: { arch: 'x86' } }], value: '-Xss1M' }, '-cp', '${classpath}'],
        game: ['--username', '${auth_player_name}', '--accessToken', '${auth_access_token}', { rules: [{ action: 'allow', features: { is_demo_user: true } }], value: '--demo' }]
    }
}

test('직접 실행 인자', () => {
    const args = launchArgs(vanilla, forge, {
        mcRoot: '/mc', gameDir: '/game', account: { name: 'Tester', uuid: 'u', accessToken: 't$&' },
        memoryGb: 6, server: 'play.example.com:25565', clientId: 'c', version: '1'
    })
    const cp = args[args.indexOf('-cp') + 1].split(path.delimiter).map(p => path.basename(p))
    assert.deepEqual(cp, ['asm-9.7.1.jar', 'lwjgl.jar', 'natives.jar'])
    assert.ok(args.includes('-DignoreList=1.20.1-forge-47.4.0.jar'))
    assert.ok(args.includes('-Xmx6G'))
    assert.ok(!args.includes('--demo') && !args.includes('-Xss1M'))
    assert.ok(args.indexOf('-Xmx6G') < args.indexOf('Boot') && args.indexOf('Boot') < args.indexOf('--username'))
    assert.equal(args[args.indexOf('--accessToken') + 1], 't$&')
    assert.deepEqual(args.slice(-2), ['--quickPlayMultiplayer', 'play.example.com:25565'])
    assert.ok(!args.some(a => a.includes('${')))
})

test('공식 런처 프로필은 원본 Forge 정보를 바꾸지 않고, 유저가 고친 값은 남긴다', () => {
    const v = officialVersion(forge, 'host:1')
    assert.equal(v.id, 'sunriffle')
    assert.deepEqual(v.arguments.game.slice(-2), ['--quickPlayMultiplayer', 'host:1'])
    assert.equal(forge.arguments.game.length, 2)
    const p = officialProfile({ created: 'old', resolution: { width: 1 } }, { gameDir: 'g', memoryGb: 8, now: 'now' })
    assert.deepEqual([p.created, p.lastUsed, p.resolution.width, p.lastVersionId], ['old', 'now', 1, 'sunriffle'])
})

test('모드 주소: Modrinth 우선, 재배포 금지는 페이지, 나머지는 CurseForge', () => {
    const project = (id, extra) => ({
        type: 'MOD', name: { curseforge: id }, slug: { curseforge: id }, ...extra,
        files: [{ id, file_name: `${id}.jar`, url: `https://edge.forgecdn.net/${id}`, size: 1, hashes: { sha1: 'h' + id } }]
    })
    const lock = { projects: [project('1'), project('2', { redistributable: false }), project('3', { redistributable: false })] }
    const files = [1, 2, 3].map(fileID => ({ projectID: 0, fileID }))
    const [a, b, c] = modEntries({ files }, lock, { h3: 'https://cdn.modrinth.com/3' })
    assert.equal(a.url, 'https://edge.forgecdn.net/1')
    assert.equal(b.url, undefined)
    assert.equal(b.page, 'https://www.curseforge.com/minecraft/mc-mods/2/download/2')
    assert.equal(c.url, 'https://cdn.modrinth.com/3')
    assert.throws(() => modEntries({ files: [{ fileID: 9 }] }, lock, {}), /lock 파일에 없는 모드/)
})

test('Forge가 만든 프로필만 지우고, 원래 있던 프로필은 그대로 둔다', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sunriffle-'))
    const files = ['launcher_profiles.json', 'launcher_profiles_microsoft_store.json'].map(f => path.join(dir, f))
    const read = f => JSON.parse(fs.readFileSync(f, 'utf8'))
    const mine = { forge: { name: 'mine', lastVersionId: 'old' }, other: { name: 'o' } }
    const reset = () => {
        fs.writeFileSync(files[0], JSON.stringify({ profiles: mine, version: 3 }))
        fs.writeFileSync(files[1], JSON.stringify({ profiles: { other: { name: 'o' } } }))
    }
    const install = async () => {
        for (const f of files) {
            const data = read(f)
            data.profiles.forge = { ...data.profiles.forge, lastVersionId: 'new' }
            fs.writeFileSync(f, JSON.stringify(data))
        }
    }
    const check = () => {
        assert.deepEqual(read(files[0]), { profiles: mine, version: 3 })
        assert.deepEqual(read(files[1]), { profiles: { other: { name: 'o' } } })
    }
    reset()
    await keepForgeProfile(dir, install)
    check()
    // 설치가 중간에 실패해도 되돌린다.
    await assert.rejects(keepForgeProfile(dir, async () => { await install(); throw new Error('fail') }), /fail/)
    check()
})

test('옛 데이터 폴더를 새 이름으로 옮긴다', () => {
    const { dataFolder } = require('../src/data-folder')
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sunriffle-'))
    const now = path.join(dir, 'Sunriffle Launcher')
    assert.equal(dataFolder(dir), now) // 처음 설치
    assert.ok(!fs.existsSync(now))
    fs.mkdirSync(path.join(dir, 'Sunlit Launcher', 'game'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'Sunlit Launcher', 'game', '.sunlit-state.json'), '{}')
    fs.writeFileSync(path.join(dir, 'Sunlit Launcher', 'java-path.txt'), path.join(dir, 'Sunlit Launcher', 'jdk', 'javaw.exe'))
    assert.equal(dataFolder(dir), now)
    assert.ok(fs.existsSync(path.join(now, 'game', '.sunriffle-state.json')))
    assert.ok(!fs.existsSync(path.join(dir, 'Sunlit Launcher')))
    assert.equal(fs.readFileSync(path.join(now, 'java-path.txt'), 'utf8'), path.join(now, 'jdk', 'javaw.exe'))
    assert.equal(dataFolder(dir), now)
})

test('Forge 설치는 UTF-8과 IPv4 옵션을 전달하고, 실패 시 상세 원인을 로그와 메시지에 남긴다', async () => {
    const http = require('http')
    const crypto = require('crypto')
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sunriffle-예지-'))
    const mcRoot = path.join(root, 'minecraft')
    const cacheDir = path.join(root, 'cache')
    const jarBytes = Buffer.from('fake-forge-installer')
    const jarSha1 = crypto.createHash('sha1').update(jarBytes).digest('hex')
    const server = http.createServer((req, res) => { res.end(jarBytes) })
    await new Promise(r => server.listen(0, '127.0.0.1', r))
    const url = `http://127.0.0.1:${server.address().port}/forge.jar`

    try {
        const seen = []
        await assert.rejects(
            ensureForge(mcRoot, 'C:\\Users\\예지\\bin\\JAVAW.EXE', { id: '1.20.1-forge-47.4.0', url, sha1: jarSha1, size: jarBytes.length }, cacheDir, async (cmd, args) => {
                seen.push({ cmd, args })
                const err = new Error('Command failed')
                err.code = 1
                err.stderr = 'java.io.IOException: Failed to download library from maven'
                throw err
            }),
            /Failed to download library from maven/
        )
        assert.equal(seen.length, 1)
        assert.equal(seen[0].cmd, 'C:\\Users\\예지\\bin\\java.exe')
        assert.ok(seen[0].args.includes('-Dfile.encoding=UTF-8'))
        assert.ok(seen[0].args.includes('-Djava.net.preferIPv4Stack=true'))
        assert.equal(seen[0].args[seen[0].args.indexOf('-jar') + 1], 'forge-installer.jar')
        assert.ok(seen[0].args.every(isAscii), `모든 Forge 인자는 ASCII여야 함: ${seen[0].args.join(' ')}`)
        assert.ok(fs.existsSync(path.join(cacheDir, 'forge-error.log')))
        assert.match(fs.readFileSync(path.join(cacheDir, 'forge-error.log'), 'utf8'), /Failed to download library/)
        assert.deepEqual(forgeInstallerArgs('a.jar', 'mc').slice(-3), ['a.jar', '--installClient', 'mc'])
        assert.match(summarizeForgeFailure({ stderr: 'ok\nCaused by: javax.net.ssl.SSLHandshakeException', message: 'Command failed: java.exe ...' }), /SSLHandshakeException/)
        assert.doesNotMatch(summarizeForgeFailure({ stderr: 'real error line', message: 'Command failed: java.exe ...' }), /Command failed/)
        assert.match(summarizeForgeFailure({ message: 'Command failed: java.exe ...', code: 1 }, 'Failed to download net.minecraft:client'), /Failed to download/)
    } finally {
        server.closeAllConnections()
        server.close()
        fs.rmSync(root, { recursive: true, force: true })
    }
})

test('비ASCII 사용자 경로는 8.3 짧은 경로 또는 ASCII 상대 경로로 변환된다', async () => {
    const base = path.join('C:\\Users\\예지\\AppData\\Roaming\\Sunriffle Launcher')
    const mc = path.join(base, 'minecraft')
    const gameDir = path.join(base, 'game')
    const cache = path.join(base, 'pack-cache')

    // 8.3이 꺼져 있어도 상대 경로 폴백으로 ASCII 인자를 만든다.
    assert.equal(javaPathArg(mc, cache), path.join('..', 'minecraft'))
    assert.equal(javaPathArg(gameDir, gameDir), '.')
    const fallback = await prepareLaunchPaths(mc, gameDir, 'C:\\Users\\예지\\Temp', async p => p)
    assert.equal(fallback.mcRoot, path.join('..', 'minecraft'))
    assert.equal(fallback.gameDir, '.')
    assert.equal(fallback.tmpDir, null)

    // 8.3이 켜져 있으면 절대 ASCII 경로와 tmpDir을 사용한다.
    const short = await prepareLaunchPaths(mc, gameDir, 'C:\\Users\\예지\\Temp', async () => [
        'C:\\Users\\SHORT~1\\SUNRIF~1\\MINECR~1',
        'C:\\Users\\SHORT~1\\SUNRIF~1\\game',
        'C:\\Users\\SHORT~1\\Temp'
    ])
    assert.equal(short.mcRoot, 'C:\\Users\\SHORT~1\\SUNRIF~1\\MINECR~1')
    assert.equal(short.gameDir, 'C:\\Users\\SHORT~1\\SUNRIF~1\\game')
    assert.equal(short.tmpDir, 'C:\\Users\\SHORT~1\\Temp')

    if (process.platform === 'win32') {
        const nonAcp = fs.mkdtempSync(path.join(os.tmpdir(), 'sunriffle-ไทย-'))
        try {
            const [resolved] = await windowsShortPaths([nonAcp])
            assert.ok(fs.existsSync(resolved))
            // 8.3이 활성화된 볼륨이면 ASCII 절대 경로가 나온다.
            if (resolved !== nonAcp) assert.ok(isAscii(resolved))
        } finally {
            fs.rmSync(nonAcp, { recursive: true, force: true })
        }
    }
})
