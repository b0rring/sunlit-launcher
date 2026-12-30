const test = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { cleanup } = require('../src/cleanup')
const { DEFAULT_PORT, isAddress, splitAddress, joinAddress, parseAddress, formatAddress } = require('../src/address')

test('런처 삭제: 런처가 만든 것만 남김없이 지운다', () => {
    const a = fs.mkdtempSync(path.join(os.tmpdir(), 'sunriffle-')), l = fs.mkdtempSync(path.join(os.tmpdir(), 'sunriffle-'))
    const put = (root, file, text = 'x') => { const f = path.join(root, file); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text) }
    put(a, 'Sunriffle Launcher/game/saves/w/level.dat')
    put(a, 'Sunriffle Launcher/settings.json')
    put(a, 'Sunlit Launcher/settings.json')
    put(l, 'sunriffle-launcher-updater/installer.exe')
    put(l, 'other/keep.txt')
    put(a, '.minecraft/saves/mine/level.dat')
    put(a, '.minecraft/versions/sunriffle/sunriffle.json')
    put(a, '.minecraft/versions/forge/forge.json')
    put(a, '.minecraft/versions/forge/.sunriffle-installed')
    put(a, '.minecraft/launcher_profiles.json', JSON.stringify({ profiles: { sunriffle: {}, mine: { name: '내 것' } }, settings: { a: 1 } }))
    assert.ok(cleanup(a, l))
    assert.deepEqual([fs.readdirSync(a), fs.readdirSync(l)], [['.minecraft'], ['other']])
    assert.deepEqual(fs.readdirSync(path.join(a, '.minecraft/versions'), { recursive: true }).sort(), ['forge', path.join('forge', 'forge.json')])
    assert.ok(fs.existsSync(path.join(a, '.minecraft/saves/mine/level.dat')))
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(a, '.minecraft/launcher_profiles.json'), 'utf8')), { profiles: { mine: { name: '내 것' } }, settings: { a: 1 } })
    assert.ok(cleanup(a, l)) // 두 번 불러도 괜찮다
})

test('서버 주소 형식', () => {
    for (const ok of ['127.0.0.1', 'play.example.com:25565', 'play.example.com:1', 'play.example.com:65535', 'localhost', 'b0rring.kro.kr']) {
        assert.ok(isAddress(ok), ok)
    }
    for (const bad of [
        '', ' ', 'http://a.com', 'a b', 'a.com:', '--x', 'a.com:0', 'a.com:00', 'a.com:02556',
        'a.com:65536', 'a.com:99999', 'a.com:123456', 'a.com:abc', 'a.com:1:2',
        '999.0.0.1', '256.1.1.1', '1.2.3', '12345', '127.0.0.01', 'a..b.com', '-a.com', 'a-.com', 'a\nb'
    ]) {
        assert.ok(!isAddress(bad), bad)
    }
    assert.deepEqual(parseAddress('b0rring.kro.kr'), { host: 'b0rring.kro.kr', port: DEFAULT_PORT, hasPort: false })
    assert.deepEqual(parseAddress('play.example.com:25566'), { host: 'play.example.com', port: 25566, hasPort: true })
    assert.deepEqual(splitAddress('127.0.0.1:25566'), { host: '127.0.0.1', port: 25566, hasPort: true })
    assert.equal(parseAddress('bad:0'), null)
    assert.equal(parseAddress('bad:65536'), null)
    assert.equal(parseAddress('bad:99999'), null)
    assert.equal(parseAddress('bad:abc'), null)
    assert.equal(formatAddress('play.example.com', 25565), 'play.example.com')
    assert.equal(formatAddress('play.example.com', ''), 'play.example.com')
    assert.equal(formatAddress('play.example.com', '25566'), 'play.example.com:25566')
    assert.equal(joinAddress('127.0.0.1', 0), null)
    assert.equal(joinAddress('127.0.0.1', 65536), null)
    assert.equal(joinAddress('127.0.0.1', 'abc'), null)
    assert.equal(joinAddress('999.0.0.1', 25565), null)
    assert.equal(isAddress(' 127.0.0.1'), false)
    assert.equal(isAddress('127.0.0.1 '), false)
    assert.equal(isAddress('127.0.0.1: 25565'), false)
})
