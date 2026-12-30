const test = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const vm = require('vm')
const {
    MAX_NOTICES,
    parseNoticeText,
    formatNoticeText,
    normalizeNotices,
    readDirNotices,
    writeDirNotices
} = require('../admin/repo')

test('공지 누적 목록: 최대 50개 제한 및 notice.txt 동기화', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sunriffle-notice-'))
    try {
        // notice.txt만 있을 때 시딩
        fs.writeFileSync(path.join(dir, 'notice.txt'), '첫 제목\n첫 본문\n둘째 줄\n')
        const seeded = readDirNotices(dir)
        assert.equal(seeded.length, 1)
        assert.equal(seeded[0].head, '첫 제목')
        assert.equal(seeded[0].body, '첫 본문\n둘째 줄')

        // 55개 쓰면 50개까지만 남고 notice.txt는 0번과 일치한다
        const many = Array.from({ length: 55 }, (_, i) => ({
            id: `id-${i}`,
            head: `공지 ${i}`,
            body: `내용 ${i}`,
            createdAt: '2026-12-30T00:00:00.000Z'
        }))
        const saved = writeDirNotices(dir, many)
        assert.equal(saved.length, MAX_NOTICES)
        assert.equal(saved[0].head, '공지 0')
        assert.equal(saved[49].head, '공지 49')
        assert.equal(fs.readFileSync(path.join(dir, 'notice.txt'), 'utf8'), '공지 0\n내용 0\n')
        assert.equal(readDirNotices(dir).length, 50)

        // 모두 삭제하면 빈 배열과 빈 notice.txt가 된다
        const empty = writeDirNotices(dir, [])
        assert.deepEqual(empty, [])
        assert.equal(fs.readFileSync(path.join(dir, 'notice.txt'), 'utf8'), '')

        // notices.json이 손상되었거나 배열이 아니면 notice.txt로 안전하게 대체한다
        fs.writeFileSync(path.join(dir, 'notice.txt'), '대체 제목\n대체 본문\n')
        fs.writeFileSync(path.join(dir, 'notices.json'), '{not-json')
        const fromCorrupt = readDirNotices(dir)
        assert.equal(fromCorrupt.length, 1)
        assert.equal(fromCorrupt[0].id, 'legacy')
        assert.equal(fromCorrupt[0].head, '대체 제목')

        fs.writeFileSync(path.join(dir, 'notices.json'), '{"bad":true}')
        const fromNonArray = readDirNotices(dir)
        assert.equal(fromNonArray.length, 1)
        assert.equal(fromNonArray[0].head, '대체 제목')
    } finally {
        fs.rmSync(dir, { recursive: true, force: true })
    }
})

test('공지 파싱/정규화 및 기본 파일 동기화', () => {
    assert.equal(parseNoticeText('  \r\n  '), null)
    assert.deepEqual(parseNoticeText('제목만\r\n'), { head: '제목만', body: '' })
    assert.equal(formatNoticeText({ head: '제목', body: '' }), '제목')
    assert.equal(formatNoticeText({ head: '제목', body: '내용' }), '제목\n내용')

    const normalized = normalizeNotices([
        null,
        { head: '   ', body: 'skip' },
        { id: 'a', head: '정상', body: '본문\r\n둘째', createdAt: '2026-12-30T00:00:00.000Z' },
        { id: 'a', head: '중복 아이디', body: '' }
    ])
    assert.equal(normalized.length, 2)
    assert.equal(normalized[0].body, '본문\n둘째')
    assert.notEqual(normalized[1].id, 'a')

    // 저장소의 notice.txt와 notices.json 동기화 확인
    const root = path.join(__dirname, '..')
    const txt = parseNoticeText(fs.readFileSync(path.join(root, 'notice.txt'), 'utf8'))
    const json = JSON.parse(fs.readFileSync(path.join(root, 'notices.json'), 'utf8'))
    assert.ok(Array.isArray(json) && json.length >= 1)
    assert.equal(json[0].head, txt.head)
    assert.equal(json[0].body, txt.body)
})

test('런처 UI showNotice: 구조화 목록과 평문 오류 문자열 모두 안전하게 처리', () => {
    const makeEl = (tag = 'div') => {
        const el = {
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
            showModal() { this.open = true },
            close() { this.open = false },
            hidePopover() {}
        }
        return el
    }
    const elements = new Map()
    const getEl = id => {
        if (!elements.has(id)) elements.set(id, makeEl())
        return elements.get(id)
    }
    const uiCode = fs.readFileSync(path.join(__dirname, '..', 'ui', 'ui.js'), 'utf8')
        .replace(/\(async \(\) => \{[\s\S]*\}\)\(\)\s*$/, '')
    const sandbox = {
        document: {
            getElementById: getEl,
            createElement: tag => makeEl(tag)
        },
        window: {
            launcher: {
                onDownload() {},
                onUpdate() {},
                onProgress() {}
            }
        },
        setInterval() {},
        setTimeout,
        Date,
        Promise
    }
    vm.runInNewContext(uiCode + '\nthis.__showNotice = showNotice;', sandbox)
    const { __showNotice: showNotice } = sandbox

    // 1. 구조화 객체 { notices: [...] }
    showNotice({
        notices: [
            { id: '2', head: '최신 공지', body: '최신 내용', createdAt: '2026-12-30T01:02:00.000Z' },
            { id: '1', head: '이전 공지', body: '이전 내용', createdAt: '2026-12-29T01:02:00.000Z' }
        ]
    })
    assert.equal(getEl('noticeHead').textContent, '최신 공지')
    assert.equal(getEl('notice').textContent, '최신 내용')
    assert.ok(getEl('noticeDate').textContent.includes('2026-12-30'))
    assert.equal(getEl('noticeHistoryWrap').hidden, false)
    assert.equal(getEl('noticeHistoryCount').textContent, '1개')
    assert.equal(getEl('noticeHistory').children.length, 1)
    assert.equal(getEl('noticeAllBtn').hidden, false)
    assert.equal(getEl('noticeAllBtn').textContent, '전체 공지 (2)')

    // 전체 공지 모달 열기 동작 확인
    getEl('noticeAllBtn').onclick()
    assert.equal(getEl('noticeDialog').open, true)
    assert.equal(getEl('noticeDialogList').children.length, 2)

    // 이전 공지 항목 클릭 시 본문 펼침/접힘 및 전체 토글 동작
    const [itemBtn, itemBody] = getEl('noticeHistory').children[0].children
    assert.equal(itemBody.hidden, true)
    itemBtn.onclick()
    assert.equal(itemBody.hidden, false)
    assert.equal(itemBtn.attrs['aria-expanded'], 'true')
    getEl('noticeHistoryToggle').onclick()
    assert.equal(getEl('noticeHistory').hidden, true)

    // 공지가 1개뿐이어도 '이전 공지' 버튼은 보여서 전체 공지 창을 열 수 있다
    showNotice({
        notices: [{ id: 'only', head: '단독 공지', body: '본문', createdAt: '2026-12-30T01:02:00.000Z' }]
    })
    assert.equal(getEl('noticeAllBtn').hidden, false)
    assert.equal(getEl('noticeAllBtn').textContent, '이전 공지')
    assert.equal(getEl('noticeHistoryWrap').hidden, true)

    // 2. 평문 오류 문자열 (catch (e) { showNotice(e.message) })
    showNotice('인터넷 연결을 확인해 주세요.')
    assert.equal(getEl('noticeHead').textContent, '인터넷 연결을 확인해 주세요.')
    assert.equal(getEl('notice').textContent, '')
    assert.equal(getEl('noticeDate').textContent, '')
    assert.equal(getEl('noticeHistoryWrap').hidden, true)
    assert.equal(getEl('noticeAllBtn').hidden, true)

    // 3. 빈 목록
    showNotice({ notices: [], notice: '' })
    assert.equal(getEl('noticeHead').textContent, '새 공지가 없습니다.')
    assert.equal(getEl('noticeHistoryWrap').hidden, true)
})

test('금지 문자(중점 U+00B7) 미포함 검증', () => {
    const root = path.join(__dirname, '..')
    const files = [
        'main.js', 'preload.js', 'launcher.config.json', 'notice.txt', 'notices.json',
        'src/address.js',
        'ui/index.html', 'ui/ui.js', 'ui/ui.css',
        'admin/index.html', 'admin/admin.js', 'admin/admin.css', 'admin/main.js', 'admin/repo.js',
        'test/admin.test.js', 'test/cleanup.test.js', 'test/notice.test.js'
    ]
    for (const rel of files) {
        const text = fs.readFileSync(path.join(root, rel), 'utf8')
        assert.ok(!text.includes('\u00B7'), `${rel}에 U+00B7이 포함되어 있음`)
    }
})
