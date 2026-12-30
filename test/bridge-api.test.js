const test = require('node:test')
const assert = require('node:assert/strict')
const http = require('http')
const { BridgeApi } = require('../admin/bridge-api')

test('bridge-api: GET status/players and POST /api/v1/announce over loopback HTTP', async () => {
    let seenAnnounce = null
    const server = http.createServer((req, res) => {
        if (req.headers.authorization !== 'Bearer secret-token-123456') {
            res.writeHead(401, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ ok: false, error: 'unauthorized' }))
            return
        }
        if (req.url === '/api/v1/status') {
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ ok: true, tps: 20, mspt: 10.5, onlineCount: 2, maxPlayers: 20, memoryUsedMb: 512, memoryMaxMb: 4096, uptimeMs: 60000 }))
            return
        }
        if (req.url === '/api/v1/players') {
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ ok: true, onlineCount: 1, maxPlayers: 20, players: [{ account: 'Steve', name: '스티브', rankLabel: 'Sprout I', title: '', afk: false }] }))
            return
        }
        if (req.url === '/api/v1/announce' && req.method === 'POST') {
            let body = ''
            req.on('data', c => { body += c })
            req.on('end', () => {
                seenAnnounce = JSON.parse(body)
                res.writeHead(200, { 'Content-Type': 'application/json' })
                res.end(JSON.stringify({ ok: true, onlineCount: 2 }))
            })
            return
        }
        res.writeHead(404)
        res.end()
    })

    await new Promise(r => server.listen(0, '127.0.0.1', r))
    const { port } = server.address()
    try {
        const fakeStore = { readBridgeRuntimeInfo: () => ({ enabled: true, port, token: 'secret-token-123456' }) }
        const api = new BridgeApi(fakeStore)

        const st = await api.status()
        assert.equal(st.connected, true)
        assert.equal(st.tps, 20)

        const pl = await api.players()
        assert.equal(pl.players.length, 1)

        const ann = await api.announce({ title: '점검 안내', subtitle: '5분 뒤', durationSeconds: 10, accentColor: 0xFFC94D, playSound: true, relayDiscord: false })
        assert.deepEqual(ann, { via: 'http', onlineCount: 2 })
        assert.equal(seenAnnounce.title, '점검 안내')
        assert.equal(seenAnnounce.relayDiscord, false)
    } finally {
        await new Promise(r => server.close(r))
    }
})

test('bridge-api: 404 falls back to sanitized console announce, while 401 does NOT fallback', async () => {
    let statusToSend = 404
    const server = http.createServer((req, res) => {
        res.writeHead(statusToSend, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ ok: false, error: statusToSend === 401 ? 'unauthorized' : 'not_found' }))
    })
    await new Promise(r => server.listen(0, '127.0.0.1', r))
    const { port } = server.address()

    const sentCmds = []
    const fakePm = {
        getState: () => ({ status: 'running', canSendCommand: true }),
        sendCommand: (t, cmd) => { sentCmds.push(cmd); return { sent: true } }
    }
    const fakeStore = { readBridgeRuntimeInfo: () => ({ enabled: true, port, token: 'secret-token-123456' }) }
    const api = new BridgeApi(fakeStore)

    try {
        // 404 -> console fallback with | sanitized and newlines stripped
        const fb = await api.announce({ title: '공지|제목\nop hacker', subtitle: '부제|내용', durationSeconds: 12 }, fakePm)
        assert.equal(fb.via, 'console-fallback')
        assert.equal(sentCmds[0], 'sunriffle announce 12 공지/제목 op hacker | 부제/내용')

        // 401 -> MUST throw, never fallback
        statusToSend = 401
        await assert.rejects(() => api.announce({ title: '테스트' }, fakePm), /토큰/)
        assert.equal(sentCmds.length, 1)

        // playerAction validation
        await assert.rejects(() => api.playerAction({ action: 'kick', account: 'bad name; op x' }, fakePm), /계정명/)
        await api.playerAction({ action: 'mute', account: 'Steve_1', minutes: 60, reason: '도배\n주의' }, fakePm)
        assert.equal(sentCmds[1], 'sunriffle mute Steve_1 60 도배 주의')
    } finally {
        await new Promise(r => server.close(r))
    }
})
