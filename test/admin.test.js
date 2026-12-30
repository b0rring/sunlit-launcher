const test = require('node:test')
const assert = require('node:assert')
const { execFileSync } = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { pathToFileURL } = require('url')
const { setNotice, createNotice, updateNotice, deleteNotice, setServer, releaseLauncher } = require('../admin/repo')

test('관리 창: 누적 공지 시딩/추가/수정/삭제, 서버 주소, 릴리스 태그', async () => {
    const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'sunriffle-')), work = fs.mkdtempSync(path.join(os.tmpdir(), 'sunriffle-'))
    const git = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim()
    git(bare, 'init', '-q', '--bare')
    git(work, 'init', '-q')
    fs.writeFileSync(path.join(work, 'package.json'), '{"version":"0.4.0"}')
    fs.writeFileSync(path.join(work, 'package-lock.json'), '{"version":"0.4.0","packages":{"":{"version":"0.4.0"}}}')
    fs.writeFileSync(path.join(work, 'notice.txt'), '옛 공지\n기존 본문\n')
    git(work, 'add', '-A')
    git(work, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', '1')
    git(work, 'push', '-q', bare, 'HEAD:refs/heads/main')
    const remote = pathToFileURL(bare).href

    // 1. notices.json이 없는 상태에서 첫 공지 작성 시 notice.txt에서 시딩 후 맨 앞에 추가
    const afterFirst = await setNotice(remote, '새 공지\n내용\n\n')
    assert.equal(afterFirst.length, 2)
    assert.equal(afterFirst[0].head, '새 공지')
    assert.equal(afterFirst[0].body, '내용')
    assert.equal(afterFirst[1].head, '옛 공지')
    assert.equal(afterFirst[1].body, '기존 본문')
    assert.equal(git(bare, 'show', 'main:notice.txt'), '새 공지\n내용')
    const stored1 = JSON.parse(git(bare, 'show', 'main:notices.json'))
    assert.equal(stored1.length, 2)
    assert.equal(git(bare, 'log', '--format=%s %ae', '-1', 'main'), '공지 바꾸기 128016497+b0rring@users.noreply.github.com')
    assert.deepEqual(git(bare, 'diff', '--name-only', 'main~1', 'main').split('\n').sort(), ['notice.txt', 'notices.json'])

    // 2. 같은 내용으로 다시 호출하면 커밋하지 않는다
    await setNotice(remote, '새 공지\n내용')
    assert.equal(git(bare, 'rev-list', '--count', 'main'), '2')

    // 3. 새 공지 추가 (createNotice) 및 이전 공지 수정 (updateNotice)
    const afterCreate = await createNotice(remote, { head: '세 번째 공지', body: '본문 3' })
    assert.equal(afterCreate.length, 3)
    assert.equal(afterCreate[0].head, '세 번째 공지')
    assert.equal(git(bare, 'show', 'main:notice.txt'), '세 번째 공지\n본문 3')

    const oldId = afterCreate[2].id
    const afterEditOld = await updateNotice(remote, { id: oldId, head: '수정된 옛 공지', body: '수정 본문' })
    assert.equal(afterEditOld[2].head, '수정된 옛 공지')
    assert.equal(git(bare, 'show', 'main:notice.txt'), '세 번째 공지\n본문 3')

    // 4. 최신 공지 수정 및 최신 공지 삭제 시 notice.txt가 다음 공지로 동기화된다
    const latestId = afterEditOld[0].id
    const afterEditLatest = await updateNotice(remote, { id: latestId, head: '수정된 최신', body: '최신 본문' })
    assert.equal(afterEditLatest[0].head, '수정된 최신')
    assert.equal(git(bare, 'show', 'main:notice.txt'), '수정된 최신\n최신 본문')

    const afterDeleteLatest = await deleteNotice(remote, latestId)
    assert.equal(afterDeleteLatest.length, 2)
    assert.equal(afterDeleteLatest[0].head, '새 공지')
    assert.equal(git(bare, 'show', 'main:notice.txt'), '새 공지\n내용')

    // 4-2. 모든 공지를 삭제하면 notices.json은 [], notice.txt는 비어 있어야 한다
    await deleteNotice(remote, afterDeleteLatest[0].id)
    const afterDeleteAll = await deleteNotice(remote, afterDeleteLatest[1].id)
    assert.deepEqual(afterDeleteAll, [])
    assert.equal(git(bare, 'show', 'main:notice.txt'), '')
    assert.deepEqual(JSON.parse(git(bare, 'show', 'main:notices.json')), [])

    // 5. 서버 주소 저장 (IP:Port)
    await setServer(remote, 'play.example.com:25566')
    assert.equal(git(bare, 'show', 'main:server.txt'), 'play.example.com:25566')

    // 6. 릴리스 태그 테스트
    assert.equal(await releaseLauncher(remote), '0.4.0')
    assert.equal(git(bare, 'rev-parse', 'v0.4.0'), git(bare, 'rev-parse', 'main'))
    await assert.rejects(releaseLauncher(remote), /이미 배포/)
    git(work, 'pull', '-q', bare, 'main')
    fs.writeFileSync(path.join(work, 'main.js'), '1')
    git(work, 'add', '-A')
    git(work, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', '2')
    git(work, 'push', '-q', bare, 'HEAD:refs/heads/main')
    assert.equal(await releaseLauncher(remote), '0.4.1')
    assert.equal(git(bare, 'rev-parse', 'v0.4.1'), git(bare, 'rev-parse', 'main'))
    const lock = JSON.parse(git(bare, 'show', 'main:package-lock.json'))
    assert.deepEqual([JSON.parse(git(bare, 'show', 'main:package.json')).version, lock.version, lock.packages[''].version], ['0.4.1', '0.4.1', '0.4.1'])
})

test('관리 창: notices.json이 없을 때 legacy 공지 수정 및 삭제', async () => {
    const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'sunriffle-')), work = fs.mkdtempSync(path.join(os.tmpdir(), 'sunriffle-'))
    const git = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim()
    git(bare, 'init', '-q', '--bare')
    git(work, 'init', '-q')
    fs.writeFileSync(path.join(work, 'notice.txt'), '기존 제목\n기존 내용\n')
    git(work, 'add', '-A')
    git(work, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', '1')
    git(work, 'push', '-q', bare, 'HEAD:refs/heads/main')
    const remote = pathToFileURL(bare).href

    const updated = await updateNotice(remote, { id: 'legacy', head: '고친 제목', body: '고친 내용' })
    assert.equal(updated.length, 1)
    assert.equal(updated[0].id, 'legacy')
    assert.equal(updated[0].head, '고친 제목')
    assert.equal(git(bare, 'show', 'main:notice.txt'), '고친 제목\n고친 내용')

    const deleted = await deleteNotice(remote, 'legacy')
    assert.deepEqual(deleted, [])
    assert.equal(git(bare, 'show', 'main:notice.txt'), '')
})
