// 모드 jar의 META-INF/mods.toml을 읽고, 필요한 모드가 빠졌거나 겹치는지 확인한다.
const fs = require('fs')
const os = require('os')
const path = require('path')
const StreamZip = require('node-stream-zip')

// mods.toml에서 쓰는 만큼만 읽는다: [[mods]]와 [[dependencies.*]] 안의 key = 값.
function parseToml(text) {
    const tables = []
    let now = null
    const lines = text.replace(/'''[\s\S]*?'''|"""[\s\S]*?"""/g, '""').split(/\r?\n/)
    for (const line of lines) {
        const head = line.match(/^\s*\[\[?\s*([^\]]+?)\s*\]\]?/)
        if (head) { tables.push(now = { table: head[1].replace(/["']/g, '') }); continue }
        const pair = line.match(/^\s*"?([\w-]+)"?\s*=\s*(?:"([^"]*)"|'([^']*)'|(true|false))/)
        if (pair && now) now[pair[1]] = pair[2] ?? pair[3] ?? pair[4] === 'true'
    }
    return tables
}

async function readMod(file) {
    const out = { ids: {}, own: [], deps: [], name: null, forge: false }
    const zip = new StreamZip.async({ file })
    try {
        const entries = await zip.entries()
        const text = async name => entries[name] ? (await zip.entryData(name)).toString('utf8') : ''
        const manifest = await text('META-INF/MANIFEST.MF')
        const jarVersion = manifest.match(/^Implementation-Version:\s*(\S+)/m)?.[1] ?? ''
        const toml = await text('META-INF/mods.toml')
        out.forge = Boolean(toml) || /^FMLModType:/m.test(manifest)
        for (const t of parseToml(toml)) {
            if (t.table === 'mods' && t.modId) {
                out.ids[t.modId] = String(t.version ?? '').includes('${') ? jarVersion : String(t.version ?? jarVersion)
                out.own.push(t.modId)
                out.name ??= t.displayName || t.modId
            } else if (t.table.startsWith('dependencies') && t.modId) {
                out.deps.push({ id: t.modId, range: t.versionRange || '', side: String(t.side ?? 'BOTH').toUpperCase(), optional: t.mandatory !== true })
            }
        }
        // jar 안에 든 다른 모드도 있는 것으로 친다.
        for (const e of Object.values(entries).filter(e => /^META-INF\/jarjar\/[^/]+\.jar$/.test(e.name))) {
            const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sunriffle-jar-')), 'in.jar')
            try {
                await zip.extract(e.name, tmp)
                out.ids = { ...(await readMod(tmp)).ids, ...out.ids }
            } catch { /* 읽을 수 없는 안쪽 jar는 없는 것으로 친다 */ } finally {
                fs.rmSync(path.dirname(tmp), { recursive: true, force: true })
            }
        }
        return out
    } finally {
        await zip.close()
    }
}

// Maven 방식: 숫자는 숫자로, alpha/beta/rc 같은 말은 정식 버전보다 낮게 본다.
function compare(a, b) {
    const parts = v => String(v).toLowerCase().split('+')[0].match(/\d+|[a-z]+/g) ?? []
    const x = parts(a), y = parts(b)
    const rank = p => p === undefined ? 0 : /^\d/.test(p) ? 1 : /^(alpha|a|beta|b|milestone|m|rc|cr|snapshot|pre)$/.test(p) ? -1 : 0
    for (let i = 0; i < Math.max(x.length, y.length); i++) {
        const [p, q] = [x[i], y[i]]
        const n = v => /^\d/.test(v ?? '0') ? Number(v ?? 0) : NaN
        if (!Number.isNaN(n(p)) && !Number.isNaN(n(q))) { if (n(p) !== n(q)) return n(p) - n(q); continue }
        if (rank(p) !== rank(q)) return rank(p) - rank(q)
        if ((p ?? '') !== (q ?? '')) return (p ?? '') < (q ?? '') ? -1 : 1
    }
    return 0
}

function inRange(version, range) {
    const sets = range.match(/[[(][^\])]*[\])]/g)
    if (!sets || !/^\d/.test(version)) return true // "1.0" 같은 권장 버전이거나 버전을 알 수 없으면 막지 않는다
    return sets.some(s => {
        const [low, high = low] = s.slice(1, -1).split(',').map(v => v.trim())
        const over = !low || (s[0] === '[' ? compare(version, low) >= 0 : compare(version, low) > 0)
        const under = !high || (s.at(-1) === ']' ? compare(version, high) <= 0 : compare(version, high) < 0)
        return over && under
    })
}

const BUILT_IN = { minecraft: '1.20.1', forge: '47.4.0', java: '17', fml: '47', javafml: '47', lowcodefml: '47' }

// mods: [{ file, sides, ids, own, deps, name }]. 문제마다 key를 붙여서 원본 팩에도 있던 문제는 뺄 수 있게 한다.
function problems(mods) {
    const found = []
    for (const side of ['server', 'client']) {
        const here = mods.filter(m => m.sides.includes(side))
        const have = new Map(Object.entries(BUILT_IN).map(([id, version]) => [id, { version }]))
        for (const m of here) for (const [id, version] of Object.entries(m.ids)) {
            // 다른 모드 안에 같이 든 라이브러리는 Forge가 알아서 하나만 쓴다.
            const own = m.own.includes(id), other = have.get(id)
            if (own && other?.own) found.push({ key: `same ${id}`, text: `${m.name}이(가) 두 개예요: ${other.file}, ${m.file}` })
            if (!other || own) have.set(id, { version, file: m.file, own })
        }
        for (const m of here) for (const d of m.deps) {
            if (d.side !== 'BOTH' && d.side !== side.toUpperCase()) continue
            const hit = have.get(d.id)
            if (!hit && d.optional) continue // 없어도 되지만, 있으면 Forge가 버전을 검사해서 서버가 멈춘다
            if (!hit) found.push({ key: `need ${m.file} ${d.id}`, need: d.id, text: `${m.name ?? m.file}에 필요한 모드가 없어요: ${d.id} ${d.range}`.trim() })
            else if (!inRange(hit.version, d.range)) found.push({ key: `version ${m.file} ${d.id}`, need: d.id, text: `${m.name ?? m.file}에는 ${d.id} ${d.range}이(가) 필요한데 ${hit.version}이(가) 있어요.` })
        }
    }
    return [...new Map(found.map(p => [p.key, p])).values()]
}

module.exports = { readMod, parseToml, compare, inRange, problems }
