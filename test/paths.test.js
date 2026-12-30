const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { resolvePaths, resolveForgeWinArgs, resolveJavaExe, resolveSafeTokenFile } = require('../admin/paths')
const { SHIPPED } = require('../admin/repo')

test('paths: Forge win_args.txt chooses highest numeric version and prefers start.bat reference', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sunriffle-paths-'))
    try {
        const srv = path.join(tmp, 'server')
        for (const ver of ['1.20.1-47.4.0', '1.20.1-47.10.0', '1.20.1-47.4.9']) {
            const d = path.join(srv, 'libraries', 'net', 'minecraftforge', 'forge', ver)
            fs.mkdirSync(d, { recursive: true })
            fs.writeFileSync(path.join(d, 'win_args.txt'), '-cp test')
        }

        // Without start.bat: numeric sort picks 47.10.0 over 47.4.9
        const auto = resolveForgeWinArgs(srv)
        assert.equal(auto.version, '1.20.1-47.10.0')
        assert.equal(auto.relPath, 'libraries/net/minecraftforge/forge/1.20.1-47.10.0/win_args.txt')

        // With start.bat referencing 47.4.9: respects start.bat
        fs.writeFileSync(path.join(srv, 'start.bat'), 'java @libraries/net/minecraftforge/forge/1.20.1-47.4.9/win_args.txt nogui\n')
        const fromBat = resolveForgeWinArgs(srv)
        assert.equal(fromBat.version, '1.20.1-47.4.9')
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})

test('paths: reads java-path.txt and swaps javaw.exe to java.exe', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sunriffle-java-'))
    try {
        const appData = path.join(tmp, 'AppData')
        const binDir = path.join(appData, 'Sunriffle Launcher', 'runtime', 'bin')
        fs.mkdirSync(binDir, { recursive: true })
        const javaExe = path.join(binDir, 'java.exe')
        const javawExe = path.join(binDir, 'javaw.exe')
        fs.writeFileSync(javaExe, '')
        fs.writeFileSync(javawExe, '')
        fs.writeFileSync(path.join(appData, 'Sunriffle Launcher', 'java-path.txt'), javawExe)

        const found = resolveJavaExe({ appData, env: {} })
        assert.equal(found, javaExe)
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})

test('paths: rejects tokenFile paths outside server/config or referencing server-private', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sunriffle-tok-'))
    try {
        const srv = path.join(tmp, 'server')
        fs.mkdirSync(path.join(srv, 'config'), { recursive: true })
        const ok = resolveSafeTokenFile(srv, 'config/sunrifflecore-bridge.token')
        assert.equal(ok, path.join(srv, 'config', 'sunrifflecore-bridge.token'))

        assert.throws(() => resolveSafeTokenFile(srv, '../server-private/sunrifflecore-honor.toml'), /server-private/)
        assert.throws(() => resolveSafeTokenFile(srv, '../outside.token'), /server\/config/)
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})

test('paths & SHIPPED: graceful missing dirs and admin files excluded from player launcher', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sunriffle-empty-'))
    try {
        const p = resolvePaths({ root: path.join(tmp, 'launcher'), home: tmp, appData: path.join(tmp, 'app') })
        assert.equal(p.hasServer, false)
        assert.equal(p.hasBot, false)
        assert.equal(p.hasGame, false)
        assert.equal(SHIPPED.test('admin/main.js'), false)
        assert.equal(SHIPPED.test('admin/tabs/console.js'), false)
        assert.equal(SHIPPED.test('test/paths.test.js'), false)
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})

test('admin files contain zero prohibited middle-dot characters (U+00B7)', () => {
    const adminDir = path.join(__dirname, '..', 'admin')
    const walk = dir => {
        const out = []
        for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, ent.name)
            if (ent.isDirectory()) out.push(...walk(full))
            else if (/\.(js|html|css|json)$/i.test(ent.name)) out.push(full)
        }
        return out
    }
    const files = walk(adminDir)
    assert.ok(files.length >= 10)
    for (const f of files) {
        const txt = fs.readFileSync(f, 'utf8')
        assert.equal(txt.includes('\u00B7'), false, `U+00B7 found in ${f}`)
    }
})
