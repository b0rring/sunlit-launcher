const test = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const zip = require('./zip')
const { readMod, compare, inRange, problems } = require('../admin/jar')
const { ModFolder, overlayPack } = require('../admin/folder')
const { curseforgePage } = require('../admin/modrinth')

const jar = (id, version, deps = '') => zip({ 'META-INF/mods.toml': `modLoader="javafml"\n[[mods]]\nmodId="${id}" # 이름\nversion="${version}"\ndisplayName="${id.toUpperCase()}"\ndescription='''\n[[mods]]\nmodId="가짜"\n'''\n${deps}` })
const dep = (id, need, range, side = 'BOTH') => `[[dependencies.${id}]]\n    modId="${need}"\n    mandatory=true\n    versionRange="${range}"\n    side="${side}"\n`

test('버전 범위', () => {
    assert.ok(compare('1.10', '1.9') > 0 && compare('1.0', '1') === 0 && compare('1.0-beta', '1.0') < 0)
    for (const [v, r, ok] of [['6.0.4', '[6.0,)', true], ['5.1', '[6.0,)', false], ['47.4.0', '[47,48)', true], ['1.20.1', '[1.20.1]', true], ['1.21', '[1.20.1]', false], ['2', '[1,2)', false], ['1.4', '(,1.2],[1.4,)', true], ['1', '', true], ['1.20.1', '1.20', true]]) {
        assert.equal(inRange(v, r), ok, `${v} ${r}`)
    }
})

test('mods.toml 읽기, 빠진 모드, 겹친 모드, 한쪽에만 필요한 모드', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sunriffle-'))
    const read = async (file, data, sides = ['server', 'client']) => { fs.writeFileSync(path.join(dir, file), data); return { ...await readMod(path.join(dir, file)), file, sides } }
    const inner = zip({ 'META-INF/jarjar/lib.jar': jar('lib', '1.0'), 'META-INF/mods.toml': '[[mods]]\nmodId="holder"\nversion="1"\n' })
    const a = await read('a.jar', jar('a', '1.0', dep('a', 'b', '[2,)') + dep('a', 'screen', '', 'CLIENT') + dep('a', 'forge', '[47,)')))
    assert.deepEqual([a.own, a.ids, a.name, a.forge], [['a'], { a: '1.0' }, 'A', true])
    assert.deepEqual(problems([a]).map(p => p.need), ['b', 'screen'])
    const b = await read('b.jar', jar('b', '1.5'))
    assert.match(problems([a, b])[0].text, /b \[2,\).*1\.5/)
    assert.equal(problems([b, await read('b2.jar', jar('b', '3'))])[0].key, 'same b')
    const h = await read('h.jar', inner), l = await read('l.jar', jar('needs', '1', dep('needs', 'lib', '[1,)')))
    assert.deepEqual(problems([h, l]), [])
    assert.equal(problems([l]).length, 1)
    const o = await read('o.jar', jar('o', '1', dep('o', 'b', '[2,)').replace('mandatory=true', 'mandatory=false')))
    assert.deepEqual([problems([o]).length, problems([o, b]).length], [0, 1]) // 선택 모드는 깔려 있을 때만 버전을 본다
    assert.equal((await read('x.jar', zip({ 'fabric.mod.json': '{}' }))).forge, false)
})

test('모드팩 폴더: 넣고 빼기, 원본으로 되돌리기, 새 팩에 이어 가기', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'sunriffle-'))
    const at = (...p) => path.join(home, ...p)
    const put = (dir, name, data) => { fs.mkdirSync(at(dir), { recursive: true }); fs.writeFileSync(at(dir, name), data) }
    const ls = dir => fs.readdirSync(at(dir)).filter(n => n.endsWith('.jar')).sort()
    for (const d of ['server', 'client']) { put(d, 'core-1.jar', jar('core', '1')); put(d, 'farm-1.jar', jar('farm', '1')); put(d, 'map-1.jar', jar('map', '1')) }
    put('client', 'shine.jar', jar('shine', '1'))
    const open = () => new ModFolder({ folder: at('mods'), store: at('store'), dirs: { server: at('server'), client: at('client') } })
    let m = open()
    const files = () => ls('client').map(n => ({ path: `mods/${n}`, sha1: require('crypto').createHash('sha1').update(fs.readFileSync(at('client', n))).digest('hex') }))
    const none = f => { throw new Error(`없음 ${f.path}`) }
    await m.readBase('v1', files(), none); await m.fill({ added: [], removed: [] }); m.save()
    assert.deepEqual(ls('mods'), ['core-1.jar', 'farm-1.jar', 'map-1.jar', 'shine.jar'])

    // 모드 하나 추가, 하나 빼기, 하나는 다른 버전으로
    put('mods', 'new.jar', jar('new', '1')); fs.rmSync(at('mods', 'farm-1.jar')); fs.rmSync(at('mods', 'map-1.jar')); put('mods', 'map-2.jar', jar('map', '2'))
    const change = await m.diff()
    change.added.forEach(a => { a.sides = a.file === 'new.jar' ? ['client'] : ['server', 'client'] })
    assert.deepEqual([change.added.map(a => a.file), change.removed.map(r => r.file)], [['map-2.jar', 'new.jar'], ['farm-1.jar', 'map-1.jar']])
    assert.deepEqual(await m.check(change), [])
    for (const a of change.added) await m.keep(a.sha1, at('mods', a.file))
    await m.restore(); await m.overlay(change); m.state.applied = change; m.save()
    assert.deepEqual([ls('server'), ls('client')], [['core-1.jar', 'map-2.jar'], ['core-1.jar', 'map-2.jar', 'new.jar', 'shine.jar']])

    // 새 팩은 원본 위에 적용된다: core와 farm이 새 버전이 되고 new가 원본에 들어왔다
    m = open()
    await m.restore()
    assert.deepEqual([ls('server'), ls('client')], [['core-1.jar', 'farm-1.jar', 'map-1.jar'], ['core-1.jar', 'farm-1.jar', 'map-1.jar', 'shine.jar']])
    for (const d of ['server', 'client']) for (const id of ['core', 'farm']) { fs.rmSync(at(d, `${id}-1.jar`)); put(d, `${id}-2.jar`, jar(id, '2')) }
    for (const d of ['server', 'client']) put(d, 'new-9.jar', jar('new', '9'))
    await m.readBase('v2', files(), none)
    const next = await m.carry(change)
    assert.deepEqual([next.change.added.map(a => a.file), next.change.removed.map(r => r.file), next.dropped.map(a => a.file)], [['map-2.jar'], ['farm-2.jar', 'map-1.jar'], ['new.jar']])
    await m.overlay(next.change); await m.fill(next.change)
    assert.deepEqual([ls('server'), ls('mods')], [['core-2.jar', 'map-2.jar', 'new-9.jar'], ['core-2.jar', 'map-2.jar', 'new-9.jar', 'shine.jar']])
    m.state.applied = next.change; m.prune()
    const again = await m.diff()
    assert.deepEqual([again.added.map(a => a.file), again.removed.map(r => r.file)], [['map-2.jar'], ['farm-2.jar', 'map-1.jar']])
    await m.restore()
    assert.deepEqual(ls('server'), ['core-2.jar', 'farm-2.jar', 'map-1.jar', 'new-9.jar'])

    // 새 팩을 넣다가 멈추면, 다시 할 때 이름이 바뀐 새 jar를 지우고 원본으로 돌아간다
    m.touch(['renamed-3.jar', 'farm-2.jar'])
    const before = ls('server')
    put('server', 'renamed-3.jar', jar('core', '3')); fs.rmSync(at('server', 'core-2.jar'))
    await m.restore()
    assert.deepEqual(ls('server').includes('core-2.jar') && ls('server').includes('farm-2.jar') && !ls('server').includes('renamed-3.jar'), true, before.join())
    await m.overlay(m.state.applied)

    // 게임이 없는 PC: 서버에 없는 모드는 받아 온다
    const list = files().map(f => ({ ...f, url: 'https://x' })), got = []
    const alone = new ModFolder({ folder: at('mods2'), store: at('store2'), dirs: { server: at('server') } })
    await assert.rejects(alone.readBase('v2', files(), none), /직접 받아야.*\nshine\.jar/)
    assert.ok(fs.existsSync(at('mods2')))
    await alone.readBase('v2', list, (f, dest) => { got.push(f.path); fs.copyFileSync(at('client', path.basename(f.path)), dest) })
    await alone.fill({ added: [], removed: [] })
    assert.deepEqual([got, ls('mods2')], [['mods/shine.jar'], ls('client')])
})

test('런처 목록에 바뀐 모드 얹기와 CurseForge 주소', () => {
    const pack = { packVersion: 'v1', files: [{ path: 'mods/a.jar' }, { path: 'mods/b.jar' }, { path: 'config/c.toml', sha1: 'old' }] }
    const out = overlayPack(pack, {
        added: [{ file: 'n.jar', sha1: '1', size: 1, sides: ['client'], url: 'u' }, { file: 'p.jar', sha1: '2', size: 2, sides: ['server', 'client'], name: 'P', page: 'pg' }, { file: 's.jar', sha1: '3', size: 3, sides: ['server'] }],
        removed: [{ file: 'a.jar' }]
    }, 'v1+1', { path: 'config/c.toml', sha1: 'new' })
    assert.equal(out.packVersion, 'v1+1')
    assert.deepEqual(out.files, [{ path: 'mods/b.jar' }, { path: 'mods/n.jar', sha1: '1', size: 1, strict: true, url: 'u' }, { path: 'mods/p.jar', sha1: '2', size: 2, strict: true, name: 'P', page: 'pg' }, { path: 'config/c.toml', sha1: 'new' }])
    assert.equal(curseforgePage(' https://www.curseforge.com/minecraft/mc-mods/jei/files/123?x=1'), 'https://www.curseforge.com/minecraft/mc-mods/jei/download/123')
    for (const bad of ['https://evil.com/minecraft/mc-mods/jei/files/1', 'https://www.curseforge.com/minecraft/mc-mods/jei', 'jei']) assert.ok(!curseforgePage(bad))
})
