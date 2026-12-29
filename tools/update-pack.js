// 모드팩 zip을 검사해서 pack-out에 준비하고(prepare) 런처에 올린다(publish). 관리 창(admin)이 따로 띄워서 쓴다.
const fs = require('fs')
const os = require('os')
const path = require('path')
const StreamZip = require('node-stream-zip')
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

async function prepare({ name, server }) {
    const client = path.join(root, '..', 'client', name)
    const list = path.join(root, 'private.txt')
    const words = fs.readFileSync(list, 'utf8').split(/\r?\n/).map(w => w.trim())
    // 런처에 로그인한 닉네임도 찾는다.
    for (const dir of ['Sunriffle Launcher', 'Sunlit Launcher']) {
        const settings = path.join(process.env.APPDATA ?? '', dir, 'settings.json')
        if (fs.existsSync(settings)) words.push(JSON.parse(fs.readFileSync(settings, 'utf8')).account?.name)
    }
    const hits = await findPrivate(client, [os.homedir(), ...words])
    if (hits.length) throw new Error(`개인 정보가 들어 있을 수 있어서 멈췄어요.\n${hits.join('\n')}`)
    const pack = await makePack({ client, lock: path.join(root, '..', 'pack', 'pakku-lock.json'), out, server })
    return pack.packVersion
}

const out = path.join(root, 'pack-out')
const steps = { prepare, publish: ({ remote }) => publish({ pack: out, remote }) }

module.exports = { newest, findPrivate }

if (require.main === module) {
    Promise.resolve().then(() => steps[process.argv[2]](JSON.parse(process.argv[3])))
        .then(value => process.send({ value }), e => process.send({ error: e.message }))
}
