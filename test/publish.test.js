const test = require('node:test')
const assert = require('node:assert')
const { execFileSync } = require('child_process')
const crypto = require('crypto')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { pathToFileURL } = require('url')
const zip = require('./zip')
const { publish } = require('../tools/publish-pack')

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'sunriffle-'))

test('팩 올리기: 커밋 하나, 직전 zip만 유지, main은 그대로', () => {
    const bare = tmp(), pack = tmp()
    const git = (...args) => execFileSync('git', ['-C', bare, ...args], { encoding: 'utf8' }).trim()
    git('init', '-q', '--bare')
    const tree = git('hash-object', '-t', 'tree', '-w', '--stdin')
    const main = git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit-tree', tree, '-m', 'main')
    git('update-ref', 'refs/heads/main', main)
    const put = (v, body) => {
        const sha1 = crypto.createHash('sha1').update(body).digest('hex')
        fs.writeFileSync(path.join(pack, `client-${v}.zip`), body)
        fs.writeFileSync(path.join(pack, 'pack.json'), JSON.stringify({ packVersion: v, bundle: { url: `client-${v}.zip`, sha1 } }))
        return publish({ pack, remote: pathToFileURL(bare).href })
    }
    const files = () => git('ls-tree', '--name-only', 'pack').split('\n')

    assert.deepEqual(put('1', 'one\r\n'), { version: '1', kept: null })
    assert.deepEqual(files(), ['README.md', 'client-1.zip', 'pack.json'])
    assert.equal(put('2', 'two').kept, 'client-1.zip')
    assert.deepEqual(files(), ['README.md', 'client-1.zip', 'client-2.zip', 'pack.json'])
    assert.equal(git('cat-file', '-s', 'pack:client-1.zip'), '5')
    put('3', 'three')
    assert.deepEqual(files(), ['README.md', 'client-2.zip', 'client-3.zip', 'pack.json'])
    assert.equal(JSON.parse(git('show', 'pack:pack.json')).packVersion, '3')

    // 이미 올린 버전의 내용이 바뀌면 거부하고 브랜치를 건드리지 않는다.
    assert.throws(() => put('3', 'changed'), /팩 버전을 올려/)
    fs.writeFileSync(path.join(pack, 'client-3.zip'), 'broken')
    assert.throws(() => publish({ pack, remote: pathToFileURL(bare).href }), /pack.json과 달라요/)
    const big = path.join(pack, 'client-4.zip')
    assert.throws(() => put('4', Buffer.alloc(100 * 1000 * 1000 + 1)), /100MB/)
    fs.rmSync(big)

    assert.equal(git('rev-list', '--count', 'pack'), '1')
    assert.equal(git('show', '-s', '--format=%s %ae', 'pack'), '3 128016497+b0rring@users.noreply.github.com')
    assert.equal(git('rev-parse', 'main'), main)
})

test('가장 새 팩 zip을 고르고 개인 경로를 찾는다', async () => {
    const { newest, findPrivate } = require('../tools/update-pack')
    assert.equal(newest(['a-sv-0.9.0.zip', 'a-sv-0.17.0.zip', 'a-sv-0.17.0-old.zip', 'x.txt', 'a-sv-0.10.2.zip']), 'a-sv-0.17.0.zip')
    assert.equal(newest(['x.txt']), undefined)
    const file = path.join(tmp(), 'c.zip')
    fs.writeFileSync(file, zip({ 'ok.txt': 'fine', 'a.json': '{"p":"C:\\\\Users\\\\me\\\\x"}', 'b.log': 'c:/users/ME/y', 'c.txt': '별명 여울이' }))
    assert.deepEqual(await findPrivate(file, ['C:\\Users\\me', '']), ['a.json', 'b.log'])
    assert.deepEqual(await findPrivate(file, ['여울이']), ['c.txt'])
})
