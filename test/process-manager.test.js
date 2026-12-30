const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { ProcessManager, stripAnsi, classifyLogLine, diagnoseCrash, MAX_LOG_ENTRIES } = require('../admin/process-manager')
const { resolvePaths } = require('../admin/paths')

test('process-manager: ANSI stripping, level classification, and crash diagnosis', () => {
    assert.equal(stripAnsi('\x1b[1;31m[22:50:00] [Server thread/ERROR]: boom\x1b[m'), '[22:50:00] [Server thread/ERROR]: boom')
    assert.equal(classifyLogLine('server', '[22:50:00] [Server thread/INFO] [minecraft/Server]: hi', 'stdout').level, 'INFO')
    assert.equal(classifyLogLine('server', '[22:50:00] [Server thread/WARN] [x/]: watch out', 'stdout').level, 'WARN')
    assert.equal(classifyLogLine('server', '[22:50:00] [Server thread/ERROR] [x/]: fail', 'stdout').level, 'ERROR')
    assert.equal(classifyLogLine('server', '\tat dev.boring.Test.run(Test.java:10)', 'stdout').isHeader, false)

    const diag = diagnoseCrash([
        { level: 'ERROR', text: '[22:50:01] [Server thread/ERROR]: **** FAILED TO BIND TO PORT!' },
        { level: 'ERROR', text: '[22:50:02] [Server thread/ERROR]: Saved crash report to crash-reports/crash-2026-12-30.txt' }
    ])
    assert.match(diag.hint, /포트/)
    assert.equal(diag.crashReport, 'crash-2026-12-30.txt')
})

test('process-manager: managed child lifecycle, stack grouping, UTF-8, slash strip, and clean stdin stop', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sunriffle-pm-'))
    try {
        const srv = path.join(tmp, 'server')
        const forgeDir = path.join(srv, 'libraries', 'net', 'minecraftforge', 'forge', '1.20.1-47.4.0')
        fs.mkdirSync(path.join(srv, 'mods'), { recursive: true })
        fs.mkdirSync(forgeDir, { recursive: true })
        fs.writeFileSync(path.join(forgeDir, 'win_args.txt'), '')

        const fakeScript = path.join(tmp, 'fake-server.js')
        fs.writeFileSync(fakeScript, `
const rl = require('readline').createInterface({ input: process.stdin });
console.log('\\x1b[1;32m[23:00:00] [Server thread/INFO] [minecraft/Server]: Done (1.2s)! For help, type "help"\\x1b[m');
console.log('[23:00:01] [Server thread/ERROR] [test/]: 한글 오류 테스트');
console.log('\\tat Example.main(Example.java:1)');
rl.on('line', l => {
  const t = l.trim();
  if (t === 'save-all') console.log('[23:00:02] [Server thread/INFO] [minecraft/Server]: Saved the game');
  if (t === 'stop') { console.log('[23:00:03] [Server thread/INFO] [minecraft/Server]: Stopping server'); process.exit(0); }
});
`, 'utf8')

        const p = resolvePaths({ root: path.join(tmp, 'launcher'), home: tmp })
        const pm = new ProcessManager(p, {
            externalChecker: async () => false,
            spawn: (cmd, args, opts) => {
                // Verify we spawn java directly with UTF-8 flags and shell: false
                assert.equal(opts.shell, false)
                assert.ok(args.includes('-Dfile.encoding=UTF-8'))
                assert.ok(args.includes('-Dterminal.ansi=false'))
                return require('child_process').spawn(process.execPath, [fakeScript], opts)
            }
        })

        await pm.start('server')
        await pm.waitForConsoleMatch('server', /Done \(/, 5000)
        assert.equal(pm.getState('server').status, 'running')

        // Leading slash stripped, newline rejected
        assert.throws(() => pm.sendCommand('server', 'list\nstop'), /줄바꿈/)
        const savedWait = pm.waitForConsoleMatch('server', /Saved the game/, 5000)
        const sent = pm.sendCommand('server', '/save-all')
        assert.equal(sent.command, 'save-all')
        await savedWait

        // Stack trace attached to parent ERROR entry
        const errEntry = pm.getLogs('server').find(e => e.text.includes('한글 오류 테스트'))
        assert.ok(errEntry)
        assert.equal(errEntry.level, 'ERROR')
        assert.ok(errEntry.text.includes('at Example.main'))

        // Force kill requires confirmed: true
        await assert.rejects(() => pm.forceKill('server', { confirmed: false }), /확인/)

        await pm.stop('server', { timeoutMs: 5000 })
        assert.equal(pm.getState('server').status, 'stopped')
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})

test('process-manager: caps ring buffer at MAX_LOG_ENTRIES', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sunriffle-ring-'))
    try {
        const p = resolvePaths({ root: path.join(tmp, 'launcher'), home: tmp })
        const pm = new ProcessManager(p, { externalChecker: async () => false })
        for (let i = 0; i < MAX_LOG_ENTRIES + 250; i++) {
            pm._pushLog('bot', `line ${i}`, 'stdout')
        }
        assert.equal(pm.getLogs('bot').length, MAX_LOG_ENTRIES)
        assert.ok(pm.getLogs('bot')[0].text.includes('line 250'))
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})
