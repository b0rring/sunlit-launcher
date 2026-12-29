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

const lines = text => text.split(/\r?\n/).map(w => w.trim()).filter(Boolean)

// 한두 글자는 거의 모든 파일에 들어 있어서 검사가 항상 멈춘다.
function saveWords(file, text) {
    const words = lines(text)
    if (!words.length || words.some(w => w.length < 3)) throw new Error('공개하면 안 되는 말은 한 줄에 세 글자 이상으로 적어 주세요.')
    fs.writeFileSync(file, words.join('\n') + '\n')
}

// 공개되면 되돌리기 어려우니, 이 PC의 사용자 폴더 경로, 이메일, private.txt에 적은 말이 든 파일이 있으면 멈춘다.
// 결과는 { 찾은 말: 파일 이름들 }
async function findPrivate(file, words) {
    const needles = [...new Set(words.filter(Boolean))].map(word => [word, [word, word.replaceAll('\\', '/'), word.replaceAll('\\', '\\\\')].map(w => Buffer.from(w).toString('latin1').toLowerCase())])
    const zip = new StreamZip.async({ file })
    try {
        const hits = {}
        for (const e of Object.values(await zip.entries())) {
            if (e.isDirectory) continue
            const text = (await zip.entryData(e.name)).toString('latin1').toLowerCase()
            for (const [word, forms] of needles) if (forms.some(n => text.includes(n))) (hits[word] ??= []).push(e.name)
        }
        return hits
    } finally {
        await zip.close()
    }
}

async function prepare({ name }) {
    const client = path.join(root, '..', 'client', name)
    const list = path.join(root, 'private.txt')
    const words = lines(fs.readFileSync(list, 'utf8'))
    // 런처에 로그인한 닉네임도 찾는다.
    for (const dir of ['Sunriffle Launcher', 'Sunlit Launcher']) {
        const settings = path.join(process.env.APPDATA ?? '', dir, 'settings.json')
        if (fs.existsSync(settings)) words.push(JSON.parse(fs.readFileSync(settings, 'utf8')).account?.name)
    }
    const hits = await findPrivate(client, [os.homedir(), ...words])
    const found = Object.entries(hits).map(([word, files]) => `"${word}": 파일 ${files.length}개 (${files.slice(0, 3).join(', ')}${files.length > 3 ? ' 등' : ''})`)
    if (found.length) throw new Error(`개인 정보가 들어 있을 수 있어서 멈췄어요. 잘못 적은 말이면 적용을 다시 눌러 고쳐 주세요.\n${found.join('\n')}`)
    const pack = await makePack({ client, lock: path.join(root, '..', 'pack', 'pakku-lock.json'), out })
    return pack.packVersion
}

const out = path.join(root, 'pack-out')
const steps = { prepare, publish: ({ remote }) => publish({ pack: out, remote }) }

module.exports = { newest, findPrivate, saveWords }

if (require.main === module) {
    Promise.resolve().then(() => steps[process.argv[2]](JSON.parse(process.argv[3])))
        .then(value => process.send({ value }), e => process.send({ error: e.message }))
}
