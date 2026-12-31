'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { execFileSync } = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { pathToFileURL } = require('url')
const adminPublish = require('../src/admin-publish')

test('런처 관리자 게이트: 일반 유저 환경은 차단하고 관리자 저장소만 허용한다', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sunriffle-adm-gate-'))
    try {
        const fakeData = path.join(tmp, 'userData')
        const fakeApp = path.join(tmp, 'app')
        fs.mkdirSync(fakeData, { recursive: true })
        fs.mkdirSync(fakeApp, { recursive: true })

        // Packaged regular player -> null (admin hidden)
        assert.equal(adminPublish.resolveAdminRepo({
            appDir: fakeApp,
            dataDir: fakeData,
            isPackaged: true,
            env: {}
        }), null)

        // Create valid admin repo
        const repoDir = path.join(tmp, 'launcher-repo')
        fs.mkdirSync(path.join(repoDir, '.git'), { recursive: true })
        fs.writeFileSync(path.join(repoDir, 'launcher.config.json'), '{}')

        // Unpackaged dev run in valid repo -> allowed
        assert.equal(adminPublish.resolveAdminRepo({
            appDir: repoDir,
            dataDir: fakeData,
            isPackaged: false,
            env: {}
        }), path.resolve(repoDir))

        // Packaged run with admin.json pointing to valid repo -> allowed
        fs.writeFileSync(path.join(fakeData, 'admin.json'), JSON.stringify({ repoDir }))
        assert.equal(adminPublish.resolveAdminRepo({
            appDir: fakeApp,
            dataDir: fakeData,
            isPackaged: true,
            env: {}
        }), path.resolve(repoDir))

        // Packaged run with invalid admin.json path -> null
        fs.writeFileSync(path.join(fakeData, 'admin.json'), JSON.stringify({ repoDir: path.join(tmp, 'missing') }))
        assert.equal(adminPublish.resolveAdminRepo({
            appDir: fakeApp,
            dataDir: fakeData,
            isPackaged: true,
            env: {}
        }), null)
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})

test('런처 관리자 게시 모듈: 공지 추가/수정/삭제, 서버 주소(IP:Port), 릴리스 태그', async () => {
    const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'sunriffle-adm-bare-'))
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'sunriffle-adm-work-'))
    try {
        const git = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim()
        git(bare, 'init', '-q', '--bare')
        git(work, 'init', '-q')
        fs.writeFileSync(path.join(work, 'package.json'), '{"version":"0.5.6"}')
        fs.writeFileSync(path.join(work, 'package-lock.json'), '{"version":"0.5.6","packages":{"":{"version":"0.5.6"}}}')
        fs.writeFileSync(path.join(work, 'notice.txt'), '초기 공지\n본문\n')
        fs.writeFileSync(path.join(work, 'server.txt'), 'example.kro.kr:25565\n')
        git(work, 'add', '-A')
        git(work, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init')
        git(work, 'push', '-q', bare, 'HEAD:refs/heads/main')
        const remote = pathToFileURL(bare).href

        const created = await adminPublish.createNotice(remote, { head: '점검 안내', body: '10분 점검' })
        assert.equal(created.length, 2)
        assert.equal(created[0].head, '점검 안내')
        assert.equal(git(bare, 'show', 'main:notice.txt'), '점검 안내\n10분 점검')

        const updated = await adminPublish.updateNotice(remote, { id: created[0].id, head: '점검 완료', body: '접속 가능' })
        assert.equal(updated[0].head, '점검 완료')

        const deleted = await adminPublish.deleteNotice(remote, created[0].id)
        assert.equal(deleted.length, 1)
        assert.equal(deleted[0].head, '초기 공지')

        const addr = await adminPublish.setServerAddress(remote, { host: 'play.example.com', port: '25566' })
        assert.equal(addr, 'play.example.com:25566')
        assert.equal(git(bare, 'show', 'main:server.txt'), 'play.example.com:25566')

        const ver = await adminPublish.releaseLauncher(remote)
        assert.equal(ver, '0.5.6')
        assert.equal(git(bare, 'rev-parse', 'v0.5.6'), git(bare, 'rev-parse', 'main'))
    } finally {
        fs.rmSync(bare, { recursive: true, force: true })
        fs.rmSync(work, { recursive: true, force: true })
    }
})

test('런처 관리자 신규 파일에 금지 문자(U+00B7) 미포함 및 PackService 생성 확인', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'admin-publish.js'), 'utf8')
    assert.ok(!src.includes('\u00B7'))
    const svc = adminPublish.createPackService(path.join(__dirname, '..'))
    assert.equal(typeof svc.packStatus, 'function')
    assert.equal(typeof svc.applyPack, 'function')
})
