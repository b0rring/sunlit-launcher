// client 폴더의 가장 새 모드팩 zip을 런처에 올린다. "모드팩 올리기.bat"이 실행한다.
const fs = require('fs')
const os = require('os')
const path = require('path')
const readline = require('readline/promises')
const { execFileSync } = require('child_process')
const StreamZip = require('node-stream-zip')
const { packUrl } = require('../launcher.config.json')
const { makePack } = require('./make-pack')
const { publish } = require('./publish-pack')

const root = path.join(__dirname, '..')

function newest(names) {
    const nums = n => n.match(/-sv-(\d+)\.(\d+)\.(\d+)\.zip$/)?.slice(1).map(Number)
    return names.filter(nums).sort((a, b) => {
        const [x, y] = [nums(a), nums(b)]
        return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]
    }).at(-1)
}

// 공개되면 되돌리기 어려우니, 이 PC의 사용자 폴더 경로, 이메일, private.txt에 적은 말이 든 파일이 있으면 멈춘다.
async function findPrivate(file, words) {
    const needles = words.filter(Boolean).flatMap(w => [w, w.replaceAll('\\', '/'), w.replaceAll('\\', '\\\\')]).map(w => Buffer.from(w).toString('latin1').toLowerCase())
    const zip = new StreamZip.async({ file })
    try {
        const hits = []
        for (const e of Object.values(await zip.entries())) {
            if (e.isDirectory) continue
            const text = (await zip.entryData(e.name)).toString('latin1').toLowerCase()
            if (needles.some(n => text.includes(n))) hits.push(e.name)
        }
        return hits
    } finally {
        await zip.close()
    }
}

async function main() {
    const dir = path.join(root, '..', 'client')
    const name = newest(fs.readdirSync(dir))
    if (!name) throw new Error(`${dir}에 모드팩 zip이 없어요.`)
    const res = await fetch(packUrl, { cache: 'no-store' })
    if (!res.ok) throw new Error(`지금 올라간 팩을 확인하지 못했어요. (HTTP ${res.status})`)
    const live = await res.json()
    console.log(`지금 런처의 팩: ${live.packVersion}\n올릴 파일: ${name}\n`)
    if (newest([name, `-${live.packVersion}.zip`]) !== name || name.endsWith(`-${live.packVersion}.zip`)) return console.log('새로 올릴 버전이 없어요.')

    const client = path.join(dir, name)
    const emails = [[], ['--global']].map(scope => execFileSync('git', ['config', ...scope, '--default', '', 'user.email'], { cwd: root, encoding: 'utf8' }).trim())
    const list = path.join(root, 'private.txt')
    const words = fs.existsSync(list) ? fs.readFileSync(list, 'utf8').split(/\r?\n/).map(w => w.trim()) : []
    const hits = await findPrivate(client, [os.homedir(), ...emails, ...words])
    if (hits.length) throw new Error(`개인 정보가 들어 있을 수 있어서 멈췄어요. 이 파일을 확인해 주세요.\n${hits.join('\n')}`)

    const out = path.join(root, 'pack-out')
    const pack = await makePack({ client, lock: path.join(root, '..', 'pack', 'pakku-lock.json'), out, server: live.server })
    console.log(`검사를 마쳤어요. 파일 ${pack.files.length}개, 직접 받아야 하는 모드 ${pack.files.filter(f => f.page).length}개`)
    console.log('올리면 런처를 쓰는 모두가 다음에 켤 때 이 버전을 받아요. 서버도 같은 버전이어야 접속돼요.')
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
    const yes = (await rl.question(`${pack.packVersion}을 올릴까요? 올리려면 y를 누르고 Enter: `)).trim().toLowerCase() === 'y'
    rl.close()
    if (!yes) return console.log('올리지 않았어요.')
    publish({ pack: out, remote: execFileSync('git', ['remote', 'get-url', 'origin'], { cwd: root, encoding: 'utf8' }).trim() })
    console.log(`${pack.packVersion}을 올렸어요. 런처에는 몇 분 뒤에 나와요.`)
}

module.exports = { newest, findPrivate }

if (require.main === module) main().catch(e => { console.error(`\n올리지 못했어요. ${e.message}`); process.exitCode = 1 })
