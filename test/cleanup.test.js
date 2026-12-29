const test = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { cleanup } = require('../src/cleanup')
const { isAddress } = require('../src/address')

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
    for (const ok of ['127.0.0.1', 'play.example.com:25565', 'localhost']) assert.ok(isAddress(ok), ok)
    for (const bad of ['', 'http://a.com', 'a b', 'a.com:', '--x', 'a.com:123456', 'a\nb']) assert.ok(!isAddress(bad), bad)
})
