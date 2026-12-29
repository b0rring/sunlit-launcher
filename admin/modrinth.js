// 파일 해시로 Modrinth에서 같은 파일을 찾는다. 제작자가 올린 주소로만 받게 하고, 모드 파일을 우리가 다시 올리지 않는다.
const API = process.env.SUNRIFFLE_MODRINTH || 'https://api.modrinth.com/v2'
const headers = { 'content-type': 'application/json', 'user-agent': 'sunriffle-launcher-tools/0.1' }

async function json(path, options) {
    const res = await fetch(API + path, { headers, signal: AbortSignal.timeout(20000), ...options }).catch(() => null)
    if (!res?.ok) throw new Error('Modrinth에서 모드 정보를 받지 못했어요. 잠시 뒤 다시 확인해 주세요.')
    return res.json()
}

// { sha1: { url, name, sides } }. 없는 파일은 빠진다.
async function lookup(hashes) {
    if (!hashes.length) return {}
    const versions = await json('/version_files', { method: 'POST', body: JSON.stringify({ hashes, algorithm: 'sha1' }) })
    const ids = [...new Set(Object.values(versions).map(v => v.project_id))]
    if (!ids.length) return {}
    const projects = new Map((await json(`/projects?ids=${encodeURIComponent(JSON.stringify(ids))}`)).map(p => [p.id, p]))
    const found = {}
    for (const [hash, v] of Object.entries(versions)) {
        const p = projects.get(v.project_id), file = v.files.find(f => f.hashes.sha1 === hash)
        if (!p || !file?.url.startsWith('https://cdn.modrinth.com/')) continue
        found[hash] = { url: file.url, name: p.title, sides: ['server', 'client'].filter(s => p[`${s}_side`] !== 'unsupported') }
    }
    return found
}

// CurseForge에는 API 키 없이 확인할 방법이 없어서, 유저가 공식 페이지에서 직접 받게 한다.
function curseforgePage(link) {
    const hit = link.trim().match(/^https:\/\/(?:www\.)?curseforge\.com\/minecraft\/mc-mods\/([\w-]+)\/(?:files|download)\/(\d+)/)
    return hit && `https://www.curseforge.com/minecraft/mc-mods/${hit[1]}/download/${hit[2]}`
}

module.exports = { lookup, curseforgePage }
