// 클라이언트 zip(CurseForge 형식)과 pakku-lock.json으로 런처용 pack.json을 만든다.
// 사용법: node tools/make-pack.js --client <zip> --lock <pakku-lock.json> --out <폴더> [--server 주소:포트]
const crypto = require('crypto')
const fs = require('fs')
const path = require('path')
const { parseArgs } = require('util')
const StreamZip = require('node-stream-zip')

const DIRS = { MOD: 'mods', RESOURCE_PACK: 'resourcepacks', SHADER: 'shaderpacks' }
const PAGES = { MOD: 'mc-mods', RESOURCE_PACK: 'texture-packs', SHADER: 'shaders' }
const STRICT = /^(mods|kubejs|patchouli_books|defaultconfigs|resourcepacks)\/|^config\/(sunlitcore|sunrifflecore)-common\.toml$/
const digest = buf => crypto.createHash('sha1').update(buf).digest('hex')

// 재배포 금지 모드는 Modrinth에 제작자가 올린 같은 파일이 있을 때만 자동으로 받는다.
function modEntries(manifest, lock, modrinth) {
    const byFile = new Map(lock.projects.flatMap(p => p.files.map(f => [Number(f.id), { p, f }])))
    return manifest.files.map(({ projectID, fileID }) => {
        const hit = byFile.get(fileID)
        if (!hit) throw new Error(`lock 파일에 없는 모드: 프로젝트 ${projectID}, 파일 ${fileID}`)
        const { p, f } = hit
        const entry = { path: `${DIRS[p.type]}/${f.file_name}`, sha1: f.hashes.sha1, size: f.size, strict: true }
        if (modrinth[f.hashes.sha1]) entry.url = modrinth[f.hashes.sha1]
        else if (p.redistributable === false) {
            entry.name = p.name.curseforge
            entry.page = `https://www.curseforge.com/minecraft/${PAGES[p.type]}/${p.slug.curseforge}/download/${f.id}`
        } else entry.url = f.url
        return entry
    })
}

async function modrinthUrls(hashes) {
    const res = await fetch('https://api.modrinth.com/v2/version_files', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'user-agent': 'sunriffle-launcher-tools/0.1' },
        body: JSON.stringify({ hashes, algorithm: 'sha1' })
    })
    if (!res.ok) throw new Error(`Modrinth 조회 실패: HTTP ${res.status}`)
    const urls = {}
    for (const v of Object.values(await res.json())) for (const f of v.files) urls[f.hashes.sha1] = f.url
    return urls
}

async function download(url) {
    const res = await fetch(url)
    if (!res.ok) throw new Error(`받지 못했어요: ${url} (HTTP ${res.status})`)
    return Buffer.from(await res.arrayBuffer())
}

async function makePack({ client, lock, out, server }, lookup = modrinthUrls, get = download) {
    const zip = new StreamZip.async({ file: client })
    try {
        const manifest = JSON.parse(await zip.entryData('manifest.json'))
        const lockData = JSON.parse(fs.readFileSync(lock, 'utf8'))
        const urls = await lookup(lockData.projects.flatMap(p => p.files.map(f => f.hashes.sha1)))
        // 묶음에도 있는 파일은 묶음 쪽만 남긴다. 같은 경로가 두 번 있으면 서로 덮어쓴다.
        const files = new Map(modEntries(manifest, lockData, urls).map(f => [f.path, f]))

        const prefix = manifest.overrides + '/'
        for (const e of Object.values(await zip.entries())) {
            if (e.isDirectory || !e.name.startsWith(prefix)) continue
            const rel = e.name.slice(prefix.length)
            // Complementary 라이선스는 파일을 직접 올리는 배포를 금지한다. 셰이더는 manifest로만 넣는다.
            if (/^shaderpacks\/.*\.zip$/i.test(rel)) throw new Error(`셰이더는 묶음에 넣을 수 없어요. overrides에서 빼고 pakku로 추가해 주세요: ${rel}`)
            const file = { path: rel, sha1: digest(await zip.entryData(e.name)), size: e.size }
            if (STRICT.test(rel)) file.strict = true
            files.set(rel, file)
        }

        const mc = manifest.minecraft.version
        const forgeVer = manifest.minecraft.modLoaders.find(l => l.primary).id.replace('forge-', '')
        const forgeUrl = `https://maven.minecraftforge.net/net/minecraftforge/forge/${mc}-${forgeVer}/forge-${mc}-${forgeVer}-installer.jar`
        const zipName = `client-${manifest.version}.zip`
        const zipData = fs.readFileSync(client)
        const pack = {
            packVersion: manifest.version,
            minecraft: mc,
            forge: {
                id: `${mc}-forge-${forgeVer}`,
                url: forgeUrl,
                sha1: digest(await get(forgeUrl))
            },
            server: server ?? null,
            bundle: { url: zipName, sha1: digest(zipData), size: zipData.length, prefix },
            files: [...files.values()]
        }
        fs.mkdirSync(out, { recursive: true })
        fs.writeFileSync(path.join(out, zipName), zipData)
        fs.writeFileSync(path.join(out, 'pack.json'), JSON.stringify(pack))
        return pack
    } finally {
        await zip.close()
    }
}

module.exports = { makePack, modEntries }

if (require.main === module) {
    const opt = { type: 'string' }
    const { values } = parseArgs({ options: { client: opt, lock: opt, out: opt, server: opt } })
    for (const k of ['client', 'lock', 'out']) if (!values[k]) throw new Error(`--${k} 값이 필요해요`)
    makePack(values).then(pack => {
        const n = f => pack.files.filter(f).length
        console.log(`${pack.packVersion}: 전체 ${pack.files.length}개`)
        console.log(`  Modrinth에서 받기 ${n(f => f.url?.includes('modrinth.com'))}개`)
        console.log(`  CurseForge에서 받기 ${n(f => f.url?.includes('forgecdn.net'))}개`)
        console.log(`  직접 받아야 함 ${n(f => f.page)}개`)
        for (const f of pack.files) if (f.page) console.log(`    ${f.name} (${f.path})`)
    }).catch(e => { console.error(e.message); process.exitCode = 1 })
}
