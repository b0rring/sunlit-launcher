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

        // Packaged run with UTF-8 BOM admin.json (PowerShell 5.1 Set-Content -Encoding UTF8) -> allowed
        fs.writeFileSync(path.join(fakeData, 'admin.json'), '\uFEFF' + JSON.stringify({ repoDir }))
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

test('런처 관리자 신규 파일에 금지 문자(U+00B7) 미포함 및 경로/링크 유틸 검증', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'admin-publish.js'), 'utf8')
    assert.ok(!src.includes('\u00B7'))
    const svc = adminPublish.createPackService(path.join(__dirname, '..'))
    assert.equal(typeof svc.packStatus, 'function')
    assert.equal(typeof svc.applyPack, 'function')
    assert.equal(typeof svc.note, 'function')
    assert.equal(typeof svc.putBack, 'function')
    assert.equal(typeof svc.revert, 'function')

    const dirs = adminPublish.getAdminPaths(path.join(__dirname, '..'))
    assert.equal(path.basename(dirs.client), 'client')
    assert.equal(path.basename(dirs.update), 'update')
    assert.equal(path.basename(dirs.server), 'server')

    assert.equal(adminPublish.repoLinkUrl('b0rring/sunriffle-launcher', 'releases'), 'https://github.com/b0rring/sunriffle-launcher/releases')
    assert.equal(adminPublish.repoLinkUrl('b0rring/sunriffle-launcher', 'actions'), 'https://github.com/b0rring/sunriffle-launcher/actions/workflows/release.yml')
    assert.throws(() => adminPublish.repoLinkUrl('bad slug', 'releases'))
    assert.throws(() => adminPublish.repoLinkUrl('b0rring/sunriffle-launcher', 'evil'))
})

test('런처 통합 관리자 탭 UI: 일반 유저 숨김, 관리자 모드 전환, 모드팩 diff 렌더링', () => {
    const vm = require('vm')
    const makeEl = (tag = 'div') => ({
        tagName: tag.toUpperCase(),
        textContent: '',
        value: '',
        className: '',
        hidden: false,
        disabled: false,
        checked: false,
        style: {},
        dataset: {},
        children: [],
        attrs: {},
        append(...nodes) { this.children.push(...nodes) },
        replaceChildren(...nodes) { this.children = [...nodes] },
        setAttribute(k, v) { this.attrs[k] = String(v) },
        getAttribute(k) { return this.attrs[k] },
        removeAttribute(k) { delete this.attrs[k] },
        addEventListener() {},
        focus() {},
        showModal() { this.open = true },
        close() { this.open = false },
        hidePopover() {}
    })
    const elements = new Map()
    const getEl = id => {
        if (!elements.has(id)) elements.set(id, makeEl())
        return elements.get(id)
    }
    const uiCode = fs.readFileSync(path.join(__dirname, '..', 'ui', 'ui.js'), 'utf8')
        .replace(/\(async \(\) => \{[\s\S]*\}\)\(\)\s*$/, '')
    const sandbox = {
        document: { getElementById: getEl, createElement: tag => makeEl(tag), activeElement: null },
        window: {
            launcher: {
                onDownload() {},
                onUpdate() {},
                onProgress() {},
                onAdminStatus() {},
                adminOverview: async () => ({ ok: true, value: { repoSlug: 'b0rring/sunriffle-launcher', notices: [], server: 'b0rring.kro.kr', launcher: { version: '0.5.8', building: false, failed: false, changed: false }, pack: { liveVersion: 'sv-0.24.0', hasPackTools: true }, paths: { mods: 'm', client: 'c', update: 'u', server: 's', backups: 'b', repo: 'r' } } }),
                adminPackStatus: async () => ({ ok: true, value: { client: 'sv-0.24.0', base: 'sv-0.24.0', version: 'sv-0.24.0', launcher: 'sv-0.24.0', update: 'sv-0.24.0', done: true, canRevert: false, problems: [], change: { added: [], removed: [] }, words: '' } })
            }
        },
        setInterval() {},
        setTimeout: () => 0,
        clearTimeout() {},
        Date,
        Promise
    }
    vm.runInNewContext(uiCode + '\nthis.__api = { show, switchAppMode, switchAdminTab, renderAdminPack };', sandbox)
    const { show, switchAppMode, switchAdminTab, renderAdminPack } = sandbox.__api

    // 1. 일반 유저는 모드 스위치가 숨겨지고 관리자 모드로 전환 불가
    show({ isAdmin: false, canLogin: true, launcherVersion: '0.5.8', notices: [] })
    assert.equal(getEl('modeSwitch').hidden, true)
    switchAppMode('admin')
    assert.equal(getEl('adminView').hidden, true)
    assert.equal(getEl('playHero').hidden, false)

    // 2. 관리자 환경은 상단 플레이/관리자 탭 표시 및 전환 가능
    show({ isAdmin: true, canLogin: true, launcherVersion: '0.5.8', notices: [] })
    assert.equal(getEl('modeSwitch').hidden, false)
    switchAppMode('admin')
    assert.equal(getEl('adminView').hidden, false)
    assert.equal(getEl('playHero').hidden, true)
    assert.equal(getEl('playNotice').hidden, true)

    // 3. 서브탭 전환
    switchAdminTab('notices')
    assert.equal(getEl('adminPaneNotices').hidden, false)
    assert.equal(getEl('adminPanePack').hidden, true)
    switchAdminTab('pack')
    assert.equal(getEl('adminPanePack').hidden, false)

    // 4. 모드팩 diff 렌더링 (추가/제거/문제)
    renderAdminPack({
        client: 'sv-0.24.0',
        base: 'sv-0.24.0',
        version: 'sv-0.24.0',
        launcher: 'sv-0.24.0',
        update: 'sv-0.24.0',
        done: false,
        canRevert: true,
        problems: [{ text: '의존 모드 누락', need: 'kotlinforforge' }],
        change: {
            added: [{ name: 'TestMod', file: 'test.jar', sha1: 'abc', sides: ['server', 'client'], url: '' }],
            removed: [{ name: 'OldMod', file: 'old.jar' }]
        },
        words: 'secret'
    })
    assert.equal(getEl('adminPackBadge').textContent, '확인 필요')
    assert.equal(getEl('adminPackRevertBtn').hidden, false)
    assert.equal(getEl('adminApplyPackBtn').disabled, true)
    assert.equal(getEl('adminPackChanges').children.length, 3)
})
