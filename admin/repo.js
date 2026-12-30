// 저장소의 main을 임시 폴더에 받아 고치고 바로 올린다. PC의 작업 폴더는 건드리지 않는다.
const { execFile } = require('child_process')
const crypto = require('crypto')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { promisify } = require('util')

const run = async (cwd, ...args) => (await promisify(execFile)('git', args, { cwd, windowsHide: true, maxBuffer: 64 * 1024 * 1024 })).stdout.trim()

// 유저가 받는 파일 (package.json의 build.files와 같은 목록)
const SHIPPED = /^(main\.js|preload\.js|launcher\.config\.json|package(-lock)?\.json|(src|ui|build)\/)/
const MAX_NOTICES = 50

function parseNoticeText(text) {
    const raw = String(text ?? '').replace(/\r\n?/g, '\n').trim()
    if (!raw) return null
    const [head, ...rest] = raw.split('\n')
    const cleanHead = head.trim()
    if (!cleanHead) return null
    return { head: cleanHead, body: rest.join('\n').trim() }
}

function formatNoticeText(entry) {
    if (!entry || !entry.head) return ''
    const head = String(entry.head).trim()
    const body = String(entry.body ?? '').trim()
    return body ? `${head}\n${body}` : head
}

function makeNoticeId(existing = []) {
    const used = new Set(existing.map(n => n?.id).filter(Boolean))
    for (;;) {
        const id = `n-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`
        if (!used.has(id)) return id
    }
}

function normalizeNotices(list) {
    if (!Array.isArray(list)) return []
    const out = []
    const seen = new Set()
    for (const item of list) {
        if (!item || typeof item !== 'object') continue
        const head = String(item.head ?? '').trim()
        if (!head) continue
        const body = String(item.body ?? '').replace(/\r\n?/g, '\n').trim()
        let id = String(item.id ?? '').trim()
        if (!id || seen.has(id)) id = makeNoticeId(out)
        seen.add(id)
        const createdAt = typeof item.createdAt === 'string' ? item.createdAt.trim() : ''
        out.push({ id, head, body, createdAt })
        if (out.length >= MAX_NOTICES) break
    }
    return out
}

function readDirNotices(dir) {
    const jsonFile = path.join(dir, 'notices.json')
    if (fs.existsSync(jsonFile)) {
        try {
            const parsed = JSON.parse(fs.readFileSync(jsonFile, 'utf8'))
            if (Array.isArray(parsed)) return normalizeNotices(parsed)
        } catch {}
    }
    const txtFile = path.join(dir, 'notice.txt')
    if (fs.existsSync(txtFile)) {
        const parsed = parseNoticeText(fs.readFileSync(txtFile, 'utf8'))
        if (parsed) {
            return [{ id: 'legacy', head: parsed.head, body: parsed.body, createdAt: '' }]
        }
    }
    return []
}

function writeDirNotices(dir, list) {
    const capped = normalizeNotices(list).slice(0, MAX_NOTICES)
    fs.writeFileSync(path.join(dir, 'notices.json'), JSON.stringify(capped, null, 2) + '\n')
    const latest = formatNoticeText(capped[0])
    fs.writeFileSync(path.join(dir, 'notice.txt'), latest ? latest + '\n' : '')
    return capped
}

function parseNoticeInput(input) {
    if (typeof input === 'string') return parseNoticeText(input)
    if (input && typeof input === 'object') {
        const head = String(input.head ?? '').trim()
        const body = String(input.body ?? '').replace(/\r\n?/g, '\n').trim()
        return head ? { head, body } : null
    }
    return null
}

async function editMain(remote, edit) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sunriffle-main-'))
    const git = (...args) => run(dir, ...args)
    try {
        await git('init', '-q')
        await git('config', 'core.autocrlf', 'false')
        // 공개되는 커밋이라 실제 이메일 대신 GitHub 비공개용 주소를 쓴다.
        await git('config', 'user.name', 'b0rring')
        await git('config', 'user.email', '128016497+b0rring@users.noreply.github.com')
        await git('remote', 'add', 'origin', remote)
        await git('fetch', '-q', '--depth', '1', 'origin', 'refs/heads/main')
        await git('checkout', '-q', 'FETCH_HEAD')
        const { message, tag } = await edit(dir, git)
        await git('add', '-A')
        if (await git('status', '--porcelain')) await git('commit', '-q', '-m', message)
        if (tag) await git('tag', tag)
        await git('push', '-q', '--atomic', 'origin', 'HEAD:refs/heads/main', ...(tag ? [`refs/tags/${tag}`] : []))
    } finally {
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
    }
}

async function createNotice(remote, input, now) {
    const parsed = parseNoticeInput(input)
    if (!parsed) throw new Error('공지 제목을 입력해 주세요.')
    let result = []
    await editMain(remote, dir => {
        const list = readDirNotices(dir)
        const entry = {
            id: makeNoticeId(list),
            head: parsed.head,
            body: parsed.body,
            createdAt: now || new Date().toISOString()
        }
        result = writeDirNotices(dir, [entry, ...list])
        return { message: '공지 추가' }
    })
    return result
}

async function updateNotice(remote, input) {
    const parsed = parseNoticeInput(input)
    if (!parsed) throw new Error('공지 제목을 입력해 주세요.')
    const id = input && typeof input === 'object' ? String(input.id ?? '').trim() : ''
    let result = []
    await editMain(remote, dir => {
        const list = readDirNotices(dir)
        const idx = id ? list.findIndex(n => n.id === id) : 0
        if (idx < 0 || idx >= list.length) throw new Error('수정할 공지를 찾지 못했습니다.')
        list[idx] = { ...list[idx], head: parsed.head, body: parsed.body }
        result = writeDirNotices(dir, list)
        return { message: '공지 수정' }
    })
    return result
}

async function deleteNotice(remote, id) {
    const targetId = String(id ?? '').trim()
    if (!targetId) throw new Error('삭제할 공지를 선택해 주세요.')
    let result = []
    await editMain(remote, dir => {
        const list = readDirNotices(dir)
        const next = list.filter(n => n.id !== targetId)
        if (next.length === list.length) throw new Error('삭제할 공지를 찾지 못했습니다.')
        result = writeDirNotices(dir, next)
        return { message: '공지 삭제' }
    })
    return result
}

async function setNotice(remote, input) {
    if (input && typeof input === 'object' && input.action) {
        if (input.action === 'create') return createNotice(remote, input)
        if (input.action === 'update') return updateNotice(remote, input)
        if (input.action === 'delete') return deleteNotice(remote, input.id)
        throw new Error('지원하지 않는 공지 작업입니다.')
    }
    const parsed = parseNoticeInput(input)
    if (!parsed) throw new Error('공지 제목을 입력해 주세요.')
    let result = []
    await editMain(remote, dir => {
        const hasJson = fs.existsSync(path.join(dir, 'notices.json'))
        const list = readDirNotices(dir)
        if (hasJson && list[0] && list[0].head === parsed.head && list[0].body === parsed.body) {
            result = list
            return { message: '공지 바꾸기' }
        }
        const entry = {
            id: makeNoticeId(list),
            head: parsed.head,
            body: parsed.body,
            createdAt: new Date().toISOString()
        }
        result = writeDirNotices(dir, [entry, ...list])
        return { message: '공지 바꾸기' }
    })
    return result
}

// 태그를 올리면 GitHub가 설치 파일을 만들어 릴리스에 올린다 (.github/workflows/release.yml).
async function releaseLauncher(remote) {
    let version
    await editMain(remote, async (dir, git) => {
        const read = name => JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'))
        const write = (name, json) => fs.writeFileSync(path.join(dir, name), JSON.stringify(json, null, 2) + '\n')
        const pkg = read('package.json'), lock = read('package-lock.json')
        const tags = (await git('ls-remote', '--tags', 'origin')).split('\n').map(l => l.split('refs/tags/')[1])
        // GitHub의 빌드 목록은 늦게 바뀌어서, 만드는 중에 또 누르면 내용이 같은 버전이 하나 더 나간다.
        if (tags.includes(`v${pkg.version}`)) {
            await git('fetch', '-q', '--depth', '1', 'origin', `refs/tags/v${pkg.version}`)
            const changed = (await git('diff', '--name-only', 'FETCH_HEAD', 'HEAD')).split('\n')
            if (!changed.some(f => SHIPPED.test(f))) throw new Error(`${pkg.version}을 이미 배포했어요. 만드는 데 3분쯤 걸려요.`)
        }
        while (tags.includes(`v${pkg.version}`)) pkg.version = pkg.version.replace(/\d+$/, n => Number(n) + 1)
        version = pkg.version
        lock.version = lock.packages[''].version = version
        write('package.json', pkg)
        write('package-lock.json', lock)
        return { message: `런처 ${version}`, tag: `v${version}` }
    })
    return version
}

function setServer(remote, address) {
    return editMain(remote, dir => {
        fs.writeFileSync(path.join(dir, 'server.txt'), address + '\n')
        return { message: '서버 주소 바꾸기' }
    })
}

module.exports = {
    SHIPPED,
    MAX_NOTICES,
    run,
    parseNoticeText,
    formatNoticeText,
    normalizeNotices,
    readDirNotices,
    writeDirNotices,
    createNotice,
    updateNotice,
    deleteNotice,
    setNotice,
    setServer,
    releaseLauncher
}
