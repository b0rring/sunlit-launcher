// "모드팩" 폴더와 팩 원본을 견줘서 보링이 바꾼 모드를 찾고, 서버와 게임 폴더에 얹거나 원본으로 되돌린다.
// 원본(base)은 Claude가 낸 팩 그대로의 상태다. 새 팩은 항상 원본 위에 적용하고, 그다음 바뀐 모드를 다시 얹는다.
const crypto = require('crypto')
const fs = require('fs')
const fsp = require('fs/promises')
const path = require('path')
const { readMod, problems } = require('./jar')

const sha1 = async file => crypto.createHash('sha1').update(await fsp.readFile(file)).digest('hex')
const jars = dir => fs.existsSync(dir) ? fs.readdirSync(dir).filter(n => n.toLowerCase().endsWith('.jar')) : []

class ModFolder {
    // dirs: 실제로 쓰이는 mods 폴더. client는 이 PC에 게임이 있을 때만 있다.
    constructor({ folder, store, dirs }) {
        Object.assign(this, { folder, store, dirs, seen: new Map() })
        this.file = path.join(store, 'state.json')
        this.state = fs.existsSync(this.file) ? JSON.parse(fs.readFileSync(this.file, 'utf8'))
            : { base: null, mods: {}, rev: 0, applied: { added: [], removed: [] }, previous: null, touched: [], notes: {} }
        this.info = fs.existsSync(path.join(store, 'jars.json')) ? JSON.parse(fs.readFileSync(path.join(store, 'jars.json'), 'utf8')) : {}
    }

    save() {
        fs.mkdirSync(this.store, { recursive: true })
        for (const [file, data] of [[this.file, this.state], [path.join(this.store, 'jars.json'), this.info]]) {
            fs.writeFileSync(file + '.tmp', JSON.stringify(data))
            fs.renameSync(file + '.tmp', file)
        }
    }

    async hash(file) {
        const st = await fsp.stat(file)
        const key = `${file}|${st.size}|${st.mtimeMs}`
        if (!this.seen.has(key)) this.seen.set(key, await sha1(file))
        return this.seen.get(key)
    }

    async mod(hash, file) {
        return this.info[hash] ??= await readMod(file).catch(() => ({ ids: {}, own: [], deps: [], name: null, forge: false }))
    }

    kept(hash) { return path.join(this.store, 'jars', `${hash}.jar`) }

    async keep(hash, file) {
        if (fs.existsSync(this.kept(hash))) return
        await fsp.mkdir(path.join(this.store, 'jars'), { recursive: true })
        await fsp.copyFile(file, this.kept(hash) + '.tmp')
        await fsp.rename(this.kept(hash) + '.tmp', this.kept(hash))
    }

    // 원본 상태를 기록한다. 게임 쪽은 런처가 받는 목록(pack.json)이 기준이다. 되돌릴 때 쓰게 jar도 모두 보관한다.
    // 이 PC에 없는 jar는 fetchJar(파일 정보, 저장할 곳)로 받고, 받을 수 없는 것은 한꺼번에 알린다.
    async readBase(version, packFiles, fetchJar) {
        await fsp.mkdir(this.folder, { recursive: true })
        const mods = {}, missing = []
        for (const name of jars(this.dirs.server)) {
            const file = path.join(this.dirs.server, name), hash = await this.hash(file)
            mods[name] = { sha1: hash, sides: ['server'] }
            await this.keep(hash, file)
        }
        const places = [...Object.values(this.dirs), this.folder]
        for (const f of packFiles.filter(f => /^mods\/[^/]+\.jar$/.test(f.path))) {
            const name = path.basename(f.path)
            if (mods[name] && mods[name].sha1 !== f.sha1) throw new Error(`서버와 게임의 ${name}이(가) 서로 달라요. Claude에게 알려 주세요.`)
            mods[name] = { sha1: f.sha1, sides: [...mods[name]?.sides ?? [], 'client'] }
            if (fs.existsSync(this.kept(f.sha1))) continue
            let found = null
            for (const file of places.map(d => path.join(d, name))) if (!found && fs.existsSync(file) && await this.hash(file) === f.sha1) found = file
            if (found) await this.keep(f.sha1, found)
            else if (!f.url) missing.push(`${name} ${f.page ?? ''}`.trim())
            else {
                await fsp.mkdir(path.join(this.store, 'jars'), { recursive: true })
                await fetchJar(f, this.kept(f.sha1))
            }
        }
        if (missing.length) throw new Error(`이 모드는 직접 받아야 해요. 모드팩 폴더에 넣고 창을 다시 열어 주세요.\n${missing.join('\n')}`)
        Object.assign(this.state, { base: version, mods })
    }

    // 폴더를 "원본 + 바뀐 모드"로 맞춘다.
    async fill({ added, removed }) {
        await fsp.mkdir(this.folder, { recursive: true })
        const want = new Map(Object.entries(this.state.mods).filter(([name]) => !removed.some(r => r.file === name)).map(([name, m]) => [name, m.sha1]))
        for (const a of added) want.set(a.file, a.sha1)
        for (const name of jars(this.folder)) if (!want.has(name)) await fsp.rm(path.join(this.folder, name))
        for (const [name, hash] of want) {
            const file = path.join(this.folder, name)
            if (!fs.existsSync(file) || await this.hash(file) !== hash) await fsp.copyFile(this.kept(hash), file)
        }
    }

    // 폴더에서 바뀐 모드. 같은 이름인데 내용이 다르면 빼고 넣은 것으로 본다.
    async diff() {
        const added = [], removed = [], names = new Set(jars(this.folder))
        for (const name of names) {
            const file = path.join(this.folder, name), hash = await this.hash(file), base = this.state.mods[name]
            if (base?.sha1 === hash) continue
            const info = await this.mod(hash, file)
            added.push({ file: name, sha1: hash, size: fs.statSync(file).size, name: info.name ?? name, forge: info.forge, own: info.own })
        }
        for (const [name, m] of Object.entries(this.state.mods)) {
            if (names.has(name) && !added.some(a => a.file === name)) continue
            const info = await this.mod(m.sha1, this.kept(m.sha1))
            removed.push({ file: name, sha1: m.sha1, name: info.name ?? name, own: info.own, sides: m.sides })
        }
        return { added, removed }
    }

    // 바뀐 뒤에 새로 생기는 문제만 돌려준다.
    async check({ added, removed }) {
        const base = await Promise.all(Object.entries(this.state.mods).map(async ([file, m]) => ({ file, sides: m.sides, ...await this.mod(m.sha1, this.kept(m.sha1)) })))
        const next = base.filter(m => !removed.some(r => r.file === m.file))
        for (const a of added) next.push({ ...await this.mod(a.sha1, path.join(this.folder, a.file)), file: a.file, sides: a.sides })
        const old = new Set(problems(base).map(p => p.key))
        return problems(next).filter(p => !old.has(p.key))
    }

    // 새 원본에 맞춘 변경. 원본에 같은 모드가 새로 들어왔으면 원본을 쓰고, 뺀 모드는 파일 이름이 바뀌어도 계속 뺀다.
    async carry({ added, removed }) {
        const base = await Promise.all(Object.entries(this.state.mods).map(async ([file, m]) => ({ file, ...m, ...await this.mod(m.sha1, this.kept(m.sha1)) })))
        const same = (a, b) => a.own.some(id => b.own.includes(id))
        const stillAdded = [], dropped = []
        for (const a of added) {
            const old = removed.find(r => same(r, a)) // 보링이 다른 버전으로 바꾼 모드
            const now = base.find(m => same(m, a))
            if (now && (!old || now.sha1 !== old.sha1)) dropped.push(a)
            else stillAdded.push(a)
        }
        const stillRemoved = base.filter(m => removed.some(r => r.sha1 === m.sha1 || same(r, m)) && !dropped.some(a => same(a, m)))
            .map(m => ({ file: m.file, sha1: m.sha1, name: m.name ?? m.file, own: m.own, sides: m.sides }))
        return { change: { added: stillAdded, removed: stillRemoved }, dropped }
    }

    // 서버와 게임의 mods를 원본으로 되돌린다. 우리가 넣은 적 있는 파일과 원본 파일만 건드린다.
    async restore() {
        for (const [side, dir] of Object.entries(this.dirs)) {
            const want = Object.entries(this.state.mods).filter(([, m]) => m.sides.includes(side))
            for (const name of jars(dir)) {
                if (this.state.touched.includes(name) && !want.some(([n]) => n === name)) await fsp.rm(path.join(dir, name))
            }
            for (const [name, m] of want) {
                const file = path.join(dir, name)
                if (!fs.existsSync(file) || await this.hash(file) !== m.sha1) await fsp.copyFile(this.kept(m.sha1), file)
            }
        }
    }

    // 더 쓰지 않는 보관본을 지운다.
    prune() {
        const { mods, applied, previous } = this.state
        const use = new Set([...Object.values(mods), ...[applied, previous].filter(Boolean).flatMap(c => [...c.added, ...c.removed])].map(m => `${m.sha1}.jar`))
        const dir = path.join(this.store, 'jars')
        for (const name of fs.readdirSync(dir)) if (!use.has(name)) fs.rmSync(path.join(dir, name), { force: true })
    }

    // 넣을 파일을 먼저 적어 둔다. 중간에 멈춰도 무엇을 넣었는지 알아야 restore가 지울 수 있다.
    touch(names) {
        this.state.touched = [...new Set([...this.state.touched, ...names])]
        this.save()
    }

    // 원본 상태에 바뀐 모드를 얹는다.
    async overlay({ added, removed }) {
        this.touch(added.map(a => a.file))
        for (const [side, dir] of Object.entries(this.dirs)) {
            for (const r of removed) await fsp.rm(path.join(dir, r.file), { force: true })
            for (const a of added.filter(a => a.sides.includes(side))) await fsp.copyFile(this.kept(a.sha1), path.join(dir, a.file))
        }
    }
}

// 런처가 받는 목록(pack.json)에 바뀐 모드를 얹는다. config는 새 버전이 적힌 접속 확인 설정이다.
function overlayPack(pack, { added, removed }, version, config) {
    const drop = new Set([...removed.map(r => `mods/${r.file}`), ...added.map(a => `mods/${a.file}`), config.path])
    return {
        ...pack, packVersion: version,
        files: [
            ...pack.files.filter(f => !drop.has(f.path)),
            ...added.filter(a => a.sides.includes('client')).map(a => ({
                path: `mods/${a.file}`, sha1: a.sha1, size: a.size, strict: true, ...(a.url ? { url: a.url } : { name: a.name, page: a.page })
            })),
            config
        ]
    }
}

module.exports = { ModFolder, overlayPack }
