const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { untilGameStarts, untilGameEnds } = require('../src/game-watch')

test('새 기록이 생기면 켜진 것으로, 옛 기록만 있으면 아직 안 켜진 것으로 본다', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sunriffle-watch-'))
    try {
        const file = path.join(dir, 'logs', 'latest.log')
        const since = Date.now()
        let left = 3
        assert.equal(await untilGameStarts(dir, since, () => left-- === 0, 1), false) // 파일 없음
        fs.mkdirSync(path.dirname(file))
        fs.writeFileSync(file, '')
        fs.utimesSync(file, new Date(since - 60000), new Date(since - 60000))
        left = 3
        assert.equal(await untilGameStarts(dir, since, () => left-- === 0, 1), false) // 지난번 기록
        setTimeout(() => fs.utimesSync(file, new Date(since + 5000), new Date(since + 5000)), 20)
        assert.equal(await untilGameStarts(dir, since, () => false, 5), true)
    } finally {
        fs.rmSync(dir, { recursive: true, force: true })
    }
})

test('게임이 꺼질 때까지 기다린다', async () => {
    let checks = 0
    await untilGameEnds(() => ++checks < 3, 1)
    assert.equal(checks, 3)
})
