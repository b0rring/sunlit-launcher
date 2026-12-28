const test = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const http = require('http')
const os = require('os')
const path = require('path')
const crypto = require('crypto')
const { plan, apply, collectManual, forget } = require('../src/sync')
const { makePack: buildPack } = require('../tools/make-pack')

const h = s => crypto.createHash('sha1').update(s).digest('hex')
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'sunlit-'))

// 간단한 무압축 zip. 테스트용 묶음 파일을 만들 때만 쓴다.
function zip(entries) {
    const crc = buf => require('zlib').crc32(buf)
    const locals = [], central = []
    let offset = 0
    for (const [name, text] of Object.entries(entries)) {
        const n = Buffer.from(name), d = Buffer.from(text)
        const common = Buffer.alloc(26)
        common.writeUInt16LE(20, 0); common.writeUInt32LE(crc(d), 10)
        common.writeUInt32LE(d.length, 14); common.writeUInt32LE(d.length, 18); common.writeUInt16LE(n.length, 22)
        const local = Buffer.concat([Buffer.from('PK\x03\x04'), common, n, d])
        const tail = Buffer.alloc(14); tail.writeUInt32LE(offset, 10)
        central.push(Buffer.concat([Buffer.from('PK\x01\x02'), Buffer.from([20, 0]), common, tail, n]))
        locals.push(local); offset += local.length
    }
    const dir = Buffer.concat(central), end = Buffer.alloc(18)
    end.writeUInt16LE(central.length, 4); end.writeUInt16LE(central.length, 6)
    end.writeUInt32LE(dir.length, 8); end.writeUInt32LE(offset, 12)
    return Buffer.concat([...locals, dir, Buffer.from('PK\x05\x06'), end])
}

async function withServer(files, fn) {
    const hits = {}
    const server = http.createServer((req, res) => {
        hits[req.url] = (hits[req.url] ?? 0) + 1
        const body = files[req.url]
        if (body == null) { res.statusCode = 404; res.end(); return }
        res.end(typeof body === 'function' ? body(hits[req.url]) : body)
    })
    await new Promise(r => server.listen(0, '127.0.0.1', r))
    try { return await fn(`http://127.0.0.1:${server.address().port}`, hits) } finally { server.closeAllConnections(); server.close() }
}

function makePack(base, bundled, mods, files) {
    const data = zip(Object.fromEntries(Object.entries(bundled).map(([k, v]) => ['overrides/' + k, v])))
    files['/bundle.zip'] = data
    return {
        packVersion: 'v', bundle: { url: 'bundle.zip', sha1: h(data), size: data.length, prefix: 'overrides/' },
        files: [
            ...Object.entries(mods).map(([k, v]) => {
                files['/' + k] = v
                return { path: 'mods/' + k, sha1: h(v), size: v.length, strict: true, url: `${base}/${k}` }
            }),
            ...Object.entries(bundled).map(([k, v]) => ({ path: k, sha1: h(v), size: v.length, ...(k.startsWith('kubejs/') && { strict: true }) }))
        ]
    }
}

test('설치, 개인 설정 유지, 업데이트, 빠진 모드 삭제', async () => {
    const root = tmp(), cacheDir = tmp(), files = {}
    const read = p => fs.readFileSync(path.join(root, p), 'utf8')
    await withServer(files, async (base, hits) => {
        const sync = async pack => {
            const todo = await plan(pack, root)
            await apply(pack, root, todo, { cacheDir, packUrl: base + '/pack.json' })
            return todo
        }
        await sync(makePack(base, { 'config/a.toml': 'a1', 'config/b.toml': 'b1', 'kubejs/x.js': 'x1' }, { 'one.jar': '1', 'two.jar': '2' }, files))
        assert.equal(read('mods/one.jar'), '1')
        assert.equal(read('config/a.toml'), 'a1')

        // 유저가 바꾼 설정, 직접 넣은 모드, 망가진 관리 파일
        fs.writeFileSync(path.join(root, 'config/a.toml'), 'mine')
        fs.writeFileSync(path.join(root, 'config/b.toml'), 'mine')
        fs.writeFileSync(path.join(root, 'kubejs/x.js'), 'broken')
        fs.writeFileSync(path.join(root, 'mods/own.jar'), 'own')

        const next = makePack(base, { 'config/a.toml': 'a1', 'config/b.toml': 'b2', 'kubejs/x.js': 'x1' }, { 'one.jar': '1', 'three.jar': '3' }, files)
        const todo = await sync(next)
        assert.deepEqual(todo.download.map(f => f.path), ['mods/three.jar'])
        assert.equal(hits['/one.jar'], 1)
        assert.equal(read('config/a.toml'), 'mine')
        assert.equal(read('config/b.toml'), 'b2')
        assert.equal(read('kubejs/x.js'), 'x1')
        assert.equal(fs.existsSync(path.join(root, 'mods/two.jar')), false)
        assert.equal(read('mods/own.jar'), 'own')

        // 같은 묶음은 다시 받지 않는다.
        fs.rmSync(path.join(root, 'config/a.toml'))
        const before = hits['/bundle.zip']
        await sync(next)
        assert.equal(read('config/a.toml'), 'a1')
        assert.equal(hits['/bundle.zip'], before)

        // 복구한 뒤에도 그 사이 빠진 모드를 지운다.
        fs.writeFileSync(path.join(root, 'config/a.toml'), 'mine')
        await forget(root)
        await sync({ ...next, files: next.files.filter(f => f.path !== 'mods/three.jar') })
        assert.equal(read('config/a.toml'), 'a1')
        assert.equal(fs.existsSync(path.join(root, 'mods/three.jar')), false)
    })
})

test('손상된 파일은 다시 받고, 계속 손상되면 남기지 않는다', async () => {
    const root = tmp(), files = {}
    await withServer(files, async base => {
        const pack = makePack(base, {}, { 'm.jar': 'good' }, files)
        files['/m.jar'] = n => n === 1 ? 'bad!' : 'good'
        await apply(pack, root, await plan(pack, root), { cacheDir: tmp(), packUrl: base })
        assert.equal(fs.readFileSync(path.join(root, 'mods/m.jar'), 'utf8'), 'good')

        const other = tmp()
        delete files['/m.jar']
        await assert.rejects(apply(pack, other, await plan(pack, other), { cacheDir: tmp(), packUrl: base }), /HTTP 404/)
        assert.deepEqual(fs.readdirSync(path.join(other, 'mods')), [])
    })
})

test('게임 폴더 밖의 경로는 거부한다', async () => {
    for (const p of ['../evil.jar', '/etc/evil', 'mods/../../evil']) {
        await assert.rejects(plan({ files: [{ path: p, sha1: '', size: 0 }] }, tmp()), /잘못된 파일 경로/)
    }
})

test('직접 받은 모드는 이름이 달라도 내용으로 찾는다', async () => {
    const root = tmp(), downloads = tmp()
    fs.writeFileSync(path.join(downloads, 'm (1).jar'), 'blocked')
    fs.writeFileSync(path.join(downloads, 'other.jar'), 'BLOCKED')
    const file = (name, body) => ({ path: `mods/${name}`, sha1: h(body), size: body.length })
    const missing = await collectManual([file('m.jar', 'blocked'), file('n.jar', 'missing')], root, downloads)
    assert.deepEqual(missing.map(f => f.path), ['mods/n.jar'])
    assert.equal(fs.readFileSync(path.join(root, 'mods/m.jar'), 'utf8'), 'blocked')
})

test('목록과 묶음에 같은 파일이 있으면 한 번만 넣는다', async () => {
    const dir = tmp(), file = n => path.join(dir, n)
    const manifest = { version: 'v', overrides: 'overrides', files: [{ projectID: 1, fileID: 1 }], minecraft: { version: '1.20.1', modLoaders: [{ id: 'forge-47.4.0', primary: true }] } }
    fs.writeFileSync(file('c.zip'), zip({ 'manifest.json': JSON.stringify(manifest), 'overrides/resourcepacks/s.zip': 'mine' }))
    fs.writeFileSync(file('lock.json'), JSON.stringify({ projects: [{ type: 'RESOURCE_PACK', files: [{ id: 1, file_name: 's.zip', url: 'https://edge.forgecdn.net/s.zip', size: 1, hashes: { sha1: 'x' } }] }] }))
    fs.writeFileSync(file('forge.jar'), '')
    const build = () => buildPack({ client: file('c.zip'), lock: file('lock.json'), forge: file('forge.jar'), out: file('out') }, async () => ({}))
    const pack = await build()
    assert.deepEqual(pack.files, [{ path: 'resourcepacks/s.zip', sha1: h('mine'), size: 4, strict: true }])

    fs.writeFileSync(file('c.zip'), zip({ 'manifest.json': JSON.stringify(manifest), 'overrides/shaderpacks/s.zip': 'mine' }))
    await assert.rejects(build(), /셰이더는 묶음에/)
})

test('받는 중인 파일은 건너뛰고, 다 받으면 찾고, 안 바뀐 파일은 다시 읽지 않는다', async () => {
    const root = tmp(), downloads = tmp(), hashed = new Map()
    const f = { path: 'mods/m.jar', sha1: h('blocked'), size: 7 }
    const check = () => collectManual([f], root, downloads, hashed)
    const put = (name, body, sec) => {
        fs.writeFileSync(path.join(downloads, name), body)
        fs.utimesSync(path.join(downloads, name), sec, sec)
    }
    put('m.jar', 'blo', 1)
    assert.deepEqual(await check(), [f])
    assert.equal(hashed.size, 0)
    // 크기를 먼저 잡아 두고 내용을 채우는 브라우저도 있다.
    put('m.jar', 'blo\0\0\0\0', 2)
    assert.deepEqual(await check(), [f])
    assert.equal(fs.existsSync(path.join(root, 'mods/m.jar')), false)
    // 크기와 시간이 같으면 저장해 둔 해시를 쓴다.
    put('m.jar', 'blocked', 2)
    assert.deepEqual(await check(), [f])
    put('m.jar', 'blocked', 3)
    assert.deepEqual(await check(), [])
    assert.equal(fs.readFileSync(path.join(root, 'mods/m.jar'), 'utf8'), 'blocked')
})
