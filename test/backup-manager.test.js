const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { BackupManager } = require('../admin/backup-manager')
const { resolvePaths } = require('../admin/paths')

test('backup-manager: offline backup skips session.lock and prunes old backups', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sunriffle-bak-'))
    try {
        const srv = path.join(tmp, 'server')
        const world = path.join(srv, 'custom-world')
        fs.mkdirSync(world, { recursive: true })
        fs.writeFileSync(path.join(srv, 'server.properties'), 'level-name=custom-world\n')
        fs.writeFileSync(path.join(world, 'level.dat'), 'world-data')
        fs.writeFileSync(path.join(world, 'session.lock'), 'locked')

        const p = resolvePaths({ root: path.join(tmp, 'launcher'), home: tmp })
        const bm = new BackupManager(p, { keepCount: 2 })

        // Pre-seed 2 older backups
        fs.mkdirSync(path.join(p.backupsDir, '2026-01-01 00-00-00'), { recursive: true })
        fs.mkdirSync(path.join(p.backupsDir, '2026-01-02 00-00-00'), { recursive: true })

        const res = await bm.createBackup({ mode: 'manual' })
        assert.equal(res.skipped, false)
        assert.equal(fs.existsSync(path.join(res.path, 'level.dat')), true)
        assert.equal(fs.existsSync(path.join(res.path, 'session.lock')), false)

        const listed = await bm.listBackups()
        assert.equal(listed.items.length, 2)
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})

test('backup-manager: live managed backup runs save-off -> save-all flush -> save-on, and blocks external server', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sunriffle-bak-live-'))
    try {
        const srv = path.join(tmp, 'server')
        const world = path.join(srv, 'world')
        fs.mkdirSync(world, { recursive: true })
        fs.writeFileSync(path.join(world, 'level.dat'), 'live-world')

        const p = resolvePaths({ root: path.join(tmp, 'launcher'), home: tmp })
        const bm = new BackupManager(p)

        // External server is rejected
        await assert.rejects(
            () => bm.createBackup({ processManager: { getState: () => ({ status: 'external', canSendCommand: false }) } }),
            /외부 창/
        )

        // Managed running server runs exact save-off / save-all flush / save-on sequence
        const cmds = []
        const fakePm = {
            autoSavePaused: false,
            getState: () => ({ status: 'running', canSendCommand: true }),
            sendCommand: (t, cmd) => cmds.push(cmd),
            waitForConsoleMatch: async (t, regex) => regex.source
        }
        const res = await bm.createBackup({ processManager: fakePm })
        assert.deepEqual(cmds, ['save-off', 'save-all flush', 'save-on'])
        assert.equal(fakePm.autoSavePaused, false)
        assert.equal(res.warning, null)
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})
