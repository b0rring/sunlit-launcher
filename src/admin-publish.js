'use strict'

const { execFile } = require('child_process')
const crypto = require('crypto')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { promisify } = require('util')
const { isAddress, joinAddress } = require('./address')

const execFileAsync = promisify(execFile)
const SHIPPED = /^(main\.js|preload\.js|launcher\.config\.json|package(-lock)?\.json|(src|ui|build)\/)/
const MAX_NOTICES = 50
const VERSION_RE = /^(\s*packVersion\s*=\s*")([^"]+)"/m

async function gitRun(cwd, ...args) {
    const { stdout } = await execFileAsync('git', args, {
        cwd,
        windowsHide: true,
        maxBuffer: 64 * 1024 * 1024,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' }
    })
    return stdout.trim()
}

function isValidAdminRepo(dir) {
    if (!dir) return false
    try {
        const abs = path.resolve(dir)
        return fs.existsSync(path.join(abs, '.git')) && fs.existsSync(path.join(abs, 'launcher.config.json'))
    } catch {
        return false
    }
}

function resolveAdminRepo({ appDir, dataDir, isPackaged = false, env = process.env } = {}) {
    if (env.SUNRIFFLE_ADMIN_DIR && isValidAdminRepo(env.SUNRIFFLE_ADMIN_DIR)) {
        return path.resolve(env.SUNRIFFLE_ADMIN_DIR)
    }
    if (!isPackaged && isValidAdminRepo(appDir)) {
        return path.resolve(appDir)
    }
    if (dataDir) {
        const cfgFile = path.join(dataDir, 'admin.json')
        if (fs.existsSync(cfgFile)) {
            try {
                const raw = fs.readFileSync(cfgFile, 'utf8').replace(/^\uFEFF/, '')
                const parsed = JSON.parse(raw)
                if (parsed?.repoDir && isValidAdminRepo(parsed.repoDir)) {
                    return path.resolve(parsed.repoDir)
                }
            } catch {}
        }
    }
    return null
}

function parseOwnerRepo(remoteUrl) {
    const m = String(remoteUrl ?? '').match(/github\.com[:/]([^/]+\/[^/.]+?)(?:\.git)?$/i)
    return m ? m[1] : 'b0rring/sunlit-launcher'
}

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
        if (parsed) return [{ id: 'legacy', head: parsed.head, body: parsed.body, createdAt: '' }]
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
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sunriffle-admin-'))
    const git = (...args) => gitRun(dir, ...args)
    try {
        await git('init', '-q')
        await git('config', 'core.autocrlf', 'false')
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

async function getRemote(repoDir) {
    return gitRun(repoDir, 'remote', 'get-url', 'origin')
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

async function setServerAddress(remote, input) {
    const address = typeof input === 'object' && input !== null
        ? joinAddress(input.host, input.port)
        : (isAddress(String(input ?? '').trim()) ? String(input).trim() : null)
    if (!address) throw new Error('서버 주소(IP/도메인)와 포트(1~65535)를 확인해 주세요.')
    await editMain(remote, dir => {
        fs.writeFileSync(path.join(dir, 'server.txt'), address + '\n')
        return { message: '서버 주소 바꾸기' }
    })
    return address
}

async function releaseLauncher(remote) {
    let version
    await editMain(remote, async (dir, git) => {
        const read = name => JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'))
        const write = (name, json) => fs.writeFileSync(path.join(dir, name), JSON.stringify(json, null, 2) + '\n')
        const pkg = read('package.json')
        const lock = read('package-lock.json')
        const tags = (await git('ls-remote', '--tags', 'origin')).split('\n').map(l => l.split('refs/tags/')[1])
        if (tags.includes(`v${pkg.version}`)) {
            await git('fetch', '-q', '--depth', '1', 'origin', `refs/tags/v${pkg.version}`)
            const changed = (await git('diff', '--name-only', 'FETCH_HEAD', 'HEAD')).split('\n')
            if (!changed.some(f => SHIPPED.test(f))) {
                throw new Error(`${pkg.version} 버전이 이미 배포되어 있습니다.`)
            }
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

function newestZip(names) {
    const nums = n => n.match(/-sv-(\d+)\.(\d+)\.(\d+)\.zip$/)?.slice(1).map(Number)
    return names.filter(nums).sort((a, b) => {
        const [x, y] = [nums(a), nums(b)]
        return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]
    }).at(-1) || null
}

function readLocalPackVersion(dir) {
    if (!dir) return null
    for (const name of ['sunrifflecore-common.toml', 'sunlitcore-common.toml']) {
        const f = path.join(dir, name)
        if (fs.existsSync(f)) {
            const m = fs.readFileSync(f, 'utf8').match(VERSION_RE)
            if (m) return m[2]
        }
    }
    return null
}

async function fetchJson(url) {
    const res = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(15000) })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return res.json()
}

async function fetchText(url) {
    const res = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(15000) })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return (await res.text()).trim()
}

function getAdminPaths(repoDir) {
    const absRepo = path.resolve(repoDir)
    const home = path.resolve(absRepo, '..')
    return {
        repo: absRepo,
        home,
        mods: path.join(home, '모드팩', 'mods'),
        client: path.join(home, 'client'),
        update: path.join(home, 'update'),
        server: path.join(home, 'server'),
        backups: path.join(home, '월드 백업')
    }
}

function repoLinkUrl(slug, target) {
    const safeSlug = String(slug ?? '').trim()
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(safeSlug)) {
        throw new Error('올바른 GitHub 저장소 주소가 아닙니다.')
    }
    if (target === 'releases') return `https://github.com/${safeSlug}/releases`
    if (target === 'actions') return `https://github.com/${safeSlug}/actions/workflows/release.yml`
    if (target === 'repo') return `https://github.com/${safeSlug}`
    throw new Error('열 수 없는 GitHub 링크입니다.')
}

async function getAdminOverview(repoDir) {
    const remote = await getRemote(repoDir)
    const slug = process.env.SUNRIFFLE_REPO || parseOwnerRepo(remote)
    const api = process.env.SUNRIFFLE_API || `https://api.github.com/repos/${slug}`
    const raw = process.env.SUNRIFFLE_RAW || `https://raw.githubusercontent.com/${slug}`

    let mainSha = 'main'
    let packSha = 'pack'
    try {
        const refs = await gitRun(repoDir, 'ls-remote', remote, 'refs/heads/main', 'refs/heads/pack')
        for (const line of refs.split('\n')) {
            const [sha, ref] = line.trim().split(/\s+/)
            if (ref === 'refs/heads/main' && sha) mainSha = sha
            if (ref === 'refs/heads/pack' && sha) packSha = sha
        }
    } catch {}

    const [notices, server, launcher, livePack] = await Promise.all([
        (async () => {
            try {
                const parsed = await fetchJson(`${raw}/${mainSha}/notices.json`)
                if (Array.isArray(parsed)) return normalizeNotices(parsed)
            } catch {}
            try {
                const txt = await fetchText(`${raw}/${mainSha}/notice.txt`)
                const p = parseNoticeText(txt)
                return p ? [{ id: 'legacy', head: p.head, body: p.body, createdAt: '' }] : []
            } catch {
                return []
            }
        })(),
        fetchText(`${raw}/${mainSha}/server.txt`).catch(() => ''),
        (async () => {
            try {
                const [release, wf] = await Promise.all([
                    fetchJson(`${api}/releases/latest`),
                    fetchJson(`${api}/actions/workflows/release.yml/runs?per_page=1`)
                ])
                const last = wf?.workflow_runs?.[0]
                const compare = await fetchJson(`${api}/compare/${release.tag_name}...main`)
                return {
                    version: release.tag_name.replace(/^v/, ''),
                    building: Boolean(last) && last.status !== 'completed',
                    failed: last?.conclusion === 'failure',
                    changed: Array.isArray(compare?.files) && compare.files.some(f => SHIPPED.test(f.filename))
                }
            } catch (e) {
                return { version: '', building: false, failed: false, changed: false, error: e.message }
            }
        })(),
        fetchJson(`${raw}/${packSha}/pack.json`).catch(() => null)
    ])

    const dirs = getAdminPaths(repoDir)
    const serverConfigDir = path.join(dirs.server, 'config')

    const clientZip = fs.existsSync(dirs.client) ? newestZip(fs.readdirSync(dirs.client)) : null
    const clientVer = clientZip ? (clientZip.match(/sv-[\d.]+(?=\.zip$)/)?.[0] ?? '') : ''
    const updateVer = readLocalPackVersion(dirs.update) || ''
    const serverVer = readLocalPackVersion(serverConfigDir) || ''
    const hasPackTools = fs.existsSync(path.join(repoDir, 'admin', 'pack-service.js')) && fs.existsSync(path.join(repoDir, 'tools', 'update-pack.js'))

    return {
        repoDir,
        repoSlug: slug,
        notices,
        server,
        launcher,
        paths: {
            repo: dirs.repo,
            mods: dirs.mods,
            client: dirs.client,
            update: dirs.update,
            server: dirs.server,
            backups: dirs.backups
        },
        pack: {
            liveVersion: livePack?.packVersion || '',
            clientZip: clientZip || '',
            clientVersion: clientVer,
            updateVersion: updateVer,
            serverVersion: serverVer,
            modsDir: fs.existsSync(dirs.mods) ? dirs.mods : dirs.home,
            hasPackTools
        }
    }
}

function createPackService(repoDir) {
    const adminDir = path.join(repoDir, 'admin')
    const { resolvePaths } = require(path.join(adminDir, 'paths'))
    const { NamedLocks } = require(path.join(adminDir, 'locks'))
    const { BackupManager } = require(path.join(adminDir, 'backup-manager'))
    const { PackService } = require(path.join(adminDir, 'pack-service'))

    const paths = resolvePaths({ root: repoDir })
    const locks = new NamedLocks()
    const backupManager = new BackupManager(paths)
    const noopProcessManager = {
        getState: () => ({ status: 'stopped' }),
        stop: async () => true,
        start: async () => true
    }
    return new PackService(paths, { processManager: noopProcessManager, backupManager, locks })
}

module.exports = {
    SHIPPED,
    MAX_NOTICES,
    isValidAdminRepo,
    resolveAdminRepo,
    parseOwnerRepo,
    parseNoticeText,
    formatNoticeText,
    normalizeNotices,
    readDirNotices,
    writeDirNotices,
    getRemote,
    createNotice,
    updateNotice,
    deleteNotice,
    setServerAddress,
    releaseLauncher,
    getAdminPaths,
    repoLinkUrl,
    getAdminOverview,
    createPackService
}
