const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { ConfigStore, parseTomlSections, updateTomlText, parseProperties, updatePropertiesText, updateJvmArgsText } = require('../admin/config-store')
const { resolvePaths } = require('../admin/paths')

test('config-store: TOML section-aware edit preserves duplicate keys in other sections and comments', () => {
    const raw = [
        '# header comment',
        '[demand]',
        '\tenabled = true',
        '',
        '[contest]',
        '\tenabled = true',
        '',
        '[market]',
        '\t# keep comment',
        '\tmaxListings = 10',
        '\tmessageSold = "market %3$s"',
        '',
        '[auction]',
        '\tmaxListings = 3',
        '\tmessageSold = "auction %3$d"',
        '\tfeePercent = 5',
        '',
        '[nightMarket]',
        '\tdays = []',
        ''
    ].join('\r\n')

    const updated = updateTomlText(raw, [
        { section: 'demand', key: 'enabled', value: false, type: 'boolean' },
        { section: 'market', key: 'maxListings', value: 15, type: 'int' },
        { section: 'auction', key: 'feePercent', value: 8, type: 'int' },
        { section: 'nightMarket', key: 'days', value: ['SATURDAY', 'SUNDAY'], type: 'weekdays' }
    ])

    assert.ok(updated.includes('# keep comment'))
    assert.ok(updated.includes('\r\n'))
    const parsed = parseTomlSections(updated)
    assert.equal(parsed.demand.enabled, false)
    assert.equal(parsed.contest.enabled, true)
    assert.equal(parsed.market.maxListings, 15)
    assert.equal(parsed.market.messageSold, 'market %3$s')
    assert.equal(parsed.auction.maxListings, 3)
    assert.equal(parsed.auction.messageSold, 'auction %3$d')
    assert.equal(parsed.auction.feePercent, 8)
    assert.deepEqual(parsed.nightMarket.days, ['SATURDAY', 'SUNDAY'])
})

test('config-store: properties preserves Korean UTF-8, comments, and voicechat special values', () => {
    const raw = '# voicechat\r\nport=24454\r\nbind_address=127.0.0.1\r\nmax_voice_distance=48.0\r\nmotd=볕여울\r\n'
    const next = updatePropertiesText(raw, { port: '712', bind_address: '', motd: '볕여울 시즌 2' })
    assert.ok(next.includes('# voicechat'))
    const parsed = parseProperties(next)
    assert.equal(parsed.port, '712')
    assert.equal(parsed.bind_address, '')
    assert.equal(parsed.motd, '볕여울 시즌 2')
    assert.equal(parsed.max_voice_distance, '48.0')
})

test('config-store: user_jvm_args.txt preserves console flags and validates Xms <= Xmx <= 85% RAM', () => {
    const raw = '-Xms4G\r\n-Xmx8G\r\n-XX:-UseBASE64Intrinsics\r\n-Dterminal.ansi=true\r\n-Dlog4j.configurationFile=log4j2-console.xml\r\n'
    const total16G = 16 * 1024 * 1024 * 1024
    const updated = updateJvmArgsText(raw, { xms: '6G', xmx: '12G' }, total16G)
    assert.ok(updated.includes('-Xms6G'))
    assert.ok(updated.includes('-Xmx12G'))
    assert.ok(updated.includes('-XX:-UseBASE64Intrinsics'))
    assert.ok(updated.includes('-Dlog4j.configurationFile=log4j2-console.xml'))

    assert.throws(() => updateJvmArgsText(raw, { xms: '10G', xmx: '8G' }, total16G), /클 수 없습니다/)
    assert.throws(() => updateJvmArgsText(raw, { xms: '4G', xmx: '15G' }, total16G), /초과/)
    assert.throws(() => updateJvmArgsText(raw, { xms: '4G -XX:Bad', xmx: '8G' }, total16G), /형식/)
})

test('config-store: secrets stay masked on read, sync bridge+bot, and never copy into config-backups', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sunriffle-cfg-'))
    try {
        const srv = path.join(tmp, 'server')
        const bot = path.join(tmp, 'discord-bot')
        fs.mkdirSync(path.join(srv, 'config'), { recursive: true })
        fs.mkdirSync(path.join(srv, 'mods'), { recursive: true })
        fs.mkdirSync(bot, { recursive: true })
        fs.writeFileSync(path.join(srv, 'config', 'sunrifflecore-bridge.toml'), '[bridge]\n\tenabled = false\n\tport = 25580\n\ttokenFile = "config/sunrifflecore-bridge.token"\n')
        fs.writeFileSync(path.join(bot, '.env'), 'DISCORD_BOT_TOKEN=existing-discord-token-1234567890\nBRIDGE_URL=http://127.0.0.1:25580\nBRIDGE_TOKEN=old-bridge-token-123456\nPOLL_INTERVAL_MS=1500\n')

        const p = resolvePaths({ root: path.join(tmp, 'launcher'), home: tmp })
        const store = new ConfigStore(p, { totalMemBytes: 16 * 1024 ** 3 })

        const res = store.writeSection('discord', {
            'bridge.enabled': true,
            'bridge.port': 25588,
            'bridge.token': 'brand-new-secret-bridge-token-999'
        })
        assert.deepEqual(res.restartTargets.sort(), ['bot', 'server'])

        // Read never exposes plaintext secret
        const snap = store.readAll()
        assert.equal(snap.values['bridge.port'], 25588)
        assert.equal(snap.secrets['bridge.token'].configured, true)
        assert.equal('bridge.token' in snap.values, false)
        assert.equal('bot.discordToken' in snap.values, false)

        // Both server token file and discord-bot/.env synced
        assert.equal(fs.readFileSync(path.join(srv, 'config', 'sunrifflecore-bridge.token'), 'utf8').trim(), 'brand-new-secret-bridge-token-999')
        const envTxt = fs.readFileSync(path.join(bot, '.env'), 'utf8')
        assert.ok(envTxt.includes('BRIDGE_URL=http://127.0.0.1:25588'))
        assert.ok(envTxt.includes('BRIDGE_TOKEN=brand-new-secret-bridge-token-999'))
        assert.ok(envTxt.includes('DISCORD_BOT_TOKEN=existing-discord-token-1234567890'))

        // Backups contain non-secret bridge.toml ONLY, never .env or .token
        assert.ok(res.backupDir)
        const walk = dir => fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)])
        const backedUp = walk(p.configBackupsDir)
        assert.ok(backedUp.some(f => f.endsWith('sunrifflecore-bridge.toml')))
        assert.equal(backedUp.some(f => /\.env$|\.token$/i.test(f)), false)
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})
