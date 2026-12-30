// 팩 목록(pack.json)과 게임 폴더를 비교해서 바뀐 것만 받는다.
const crypto = require('crypto')
const fs = require('fs')
const fsp = require('fs/promises')
const path = require('path')
const { Readable, Transform } = require('stream')
const { pipeline } = require('stream/promises')
const StreamZip = require('node-stream-zip')

const STATE = '.sunriffle-state.json'

async function sha1(file) {
    const hash = crypto.createHash('sha1')
    try {
        for await (const chunk of fs.createReadStream(file)) hash.update(chunk)
    } catch (e) {
        if (e.code === 'ENOENT') return null
        throw e
    }
    return hash.digest('hex')
}

// pack.json이 게임 폴더 밖을 가리키면 거부한다.
function resolveInside(root, rel) {
    const full = path.resolve(root, rel)
    if (!full.startsWith(path.resolve(root) + path.sep)) throw new Error(`잘못된 파일 경로: ${rel}`)
    return full
}

async function eachLimit(items, limit, fn) {
    const queue = [...items]
    await Promise.all(Array.from({ length: limit }, async () => {
        while (queue.length) await fn(queue.shift())
    }))
}

async function readState(root) {
    try {
        return JSON.parse(await fsp.readFile(path.join(root, STATE), 'utf8')).files
    } catch (e) {
        if (e.code === 'ENOENT' || e instanceof SyntaxError) return {}
        throw e
    }
}

// strict 파일은 내용까지 맞춘다. 나머지 설정은 팩 쪽 내용이 바뀐 때만 덮어써서 개인 설정을 지킨다.
async function plan(pack, root) {
    const state = await readState(root)
    const need = []
    await eachLimit(pack.files, 16, async f => {
        const full = resolveInside(root, f.path)
        const ok = f.strict
            ? await sha1(full) === f.sha1
            : state[f.path] === f.sha1 && fs.existsSync(full)
        if (!ok) need.push(f)
    })
    const wanted = new Set(pack.files.map(f => f.path))
    return {
        download: need.filter(f => f.url),
        manual: need.filter(f => f.page),
        bundled: need.filter(f => !f.url && !f.page),
        remove: Object.keys(state).filter(p => !wanted.has(p))
    }
}

async function download({ url, sha1: want, size }, dest, { headers, onBytes = () => {}, tries = 4 } = {}) {
    await fsp.mkdir(path.dirname(dest), { recursive: true })
    const part = dest + '.part'
    for (let attempt = 1; ; attempt++) {
        let got = 0
        try {
            // 응답이 30초 동안 끊기면 다시 시도한다.
            const ctl = new AbortController()
            let timer = setTimeout(() => ctl.abort(), 30000)
            const hash = crypto.createHash('sha1')
            try {
                const res = await fetch(url, { headers, signal: ctl.signal })
                if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status })
                await pipeline(Readable.fromWeb(res.body), new Transform({
                    transform(chunk, _, done) {
                        clearTimeout(timer)
                        timer = setTimeout(() => ctl.abort(), 30000)
                        got += chunk.length
                        hash.update(chunk)
                        onBytes(chunk.length)
                        done(null, chunk)
                    }
                }), fs.createWriteStream(part))
            } finally {
                clearTimeout(timer)
            }
            if (want && hash.digest('hex') !== want) throw new Error('받은 파일이 손상됐어요')
            await fsp.rename(part, dest)
            return
        } catch (e) {
            onBytes(-got)
            await fsp.rm(part, { force: true })
            const permanent = e.status >= 400 && e.status < 500 && e.status !== 408 && e.status !== 429
            if (permanent || attempt >= tries) {
                throw Object.assign(new Error(`${path.basename(dest)} 다운로드 실패: ${e.message}`), { status: e.status })
            }
            await new Promise(r => setTimeout(r, 1000 * attempt))
        }
    }
}

// 브라우저가 아직 내려받는 중인 임시 파일은 건너뛴다.
const PARTIAL_DOWNLOAD = /\.(crdownload|part|tmp|opdownload|download)$/i

// 유저가 브라우저로 받은 파일을 다운로드 폴더에서 찾아 옮긴다. 아직 못 찾은 것을 돌려준다.
// hashed에 이미 확인한 파일의 해시를 남겨서, 2초마다 불러도 바뀐 파일만 다시 읽는다.
async function collectManual(files, root, downloadsDir, hashed = new Map()) {
    const missing = []
    let names = []
    try { names = await fsp.readdir(downloadsDir) } catch { /* 다운로드 폴더를 못 읽으면 전부 미완료로 둔다 */ }
    const sized = []
    for (const name of names) {
        if (PARTIAL_DOWNLOAD.test(name)) continue
        const full = path.join(downloadsDir, name)
        const st = await fsp.stat(full).catch(() => null)
        if (st?.isFile()) sized.push({ full, size: st.size, key: `${name}|${st.size}|${st.mtimeMs}` })
    }
    const hashOf = async ({ full, key }) => {
        if (!hashed.has(key)) {
            const hash = await sha1(full).catch(() => null) // 브라우저가 아직 쓰고 있어서 못 읽으면 다음에 다시 본다
            if (!hash) return null
            hashed.set(key, hash)
        }
        return hashed.get(key)
    }
    for (const f of files) {
        let found
        for (const c of sized) {
            if (c.size === f.size && await hashOf(c) === f.sha1) { found = c.full; break }
        }
        if (!found) { missing.push(f); continue }
        const dest = resolveInside(root, f.path)
        await fsp.mkdir(path.dirname(dest), { recursive: true })
        try {
            await fsp.copyFile(found, dest)
        } catch (e) {
            // 검사 직후 브라우저가 이름을 바꾸거나 백신이 잠근 경우 다음 주기에 다시 확인한다.
            if (e.code === 'ENOENT' || e.code === 'EBUSY' || e.code === 'EPERM' || e.code === 'EACCES') {
                missing.push(f)
                continue
            }
            throw e
        }
    }
    return missing
}

async function apply(pack, root, todo, { cacheDir, packUrl, curseforgeApiKey, onProgress = () => {} }) {
    const bundle = { ...pack.bundle, url: new URL(pack.bundle.url, packUrl).href }
    const bundlePath = path.join(cacheDir, `bundle-${bundle.sha1}.zip`)
    const needBundle = todo.bundled.length > 0 && await sha1(bundlePath) !== bundle.sha1

    const total = todo.download.reduce((n, f) => n + f.size, 0) + (needBundle ? bundle.size : 0)
    const count = todo.download.length
    let bytes = 0, done = 0
    const report = () => onProgress({ bytes, total, done, count })
    const onBytes = n => { bytes += n; report() }
    report()

    const jobs = todo.download.map(f => ({ f, dest: resolveInside(root, f.path) }))
    await eachLimit(jobs, 8, async ({ f, dest }) => {
        const url = new URL(f.url)
        const headers = curseforgeApiKey && url.protocol === 'https:' && url.hostname.endsWith('.forgecdn.net')
            ? { 'x-api-key': curseforgeApiKey } : undefined
        await download(f, dest, { headers, onBytes })
        done++
        report()
    })

    if (todo.bundled.length) {
        if (needBundle) await download(bundle, bundlePath, { onBytes })
        for (const old of await fsp.readdir(cacheDir)) {
            if (/^bundle-.*\.zip$/.test(old) && old !== path.basename(bundlePath)) await fsp.rm(path.join(cacheDir, old))
        }
        const zip = new StreamZip.async({ file: bundlePath })
        try {
            for (const f of todo.bundled) {
                const dest = resolveInside(root, f.path)
                await fsp.mkdir(path.dirname(dest), { recursive: true })
                await zip.extract(pack.bundle.prefix + f.path, dest)
            }
        } finally {
            await zip.close()
        }
    }

    for (const p of todo.remove) await fsp.rm(resolveInside(root, p), { force: true })
    const state = { packVersion: pack.packVersion, files: Object.fromEntries(pack.files.map(f => [f.path, f.sha1])) }
    await fsp.mkdir(root, { recursive: true })
    await fsp.writeFile(path.join(root, STATE), JSON.stringify(state))
}

// 다음 실행 때 전부 다시 맞추게 한다. 경로는 남겨 둬야 그 사이 팩에서 빠진 모드도 지울 수 있다.
async function forget(root) {
    const paths = Object.keys(await readState(root))
    if (paths.length) await fsp.writeFile(path.join(root, STATE), JSON.stringify({ files: Object.fromEntries(paths.map(p => [p, ''])) }))
}

module.exports = { forget, plan, apply, collectManual, download, sha1 }
