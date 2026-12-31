// pack-out의 파일을 GitHub 저장소의 pack 브랜치에 올린다. 브랜치는 항상 커밋 하나라서 저장소가 계속 커지지 않는다.
// 사용법: node tools/publish-pack.js [--pack pack-out] [--remote 저장소 주소]
const { execFileSync } = require('child_process')
const crypto = require('crypto')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { parseArgs } = require('util')

const REF = 'refs/heads/pack'
const MAX = 100 * 1000 * 1000 // GitHub은 100MB가 넘는 파일을 받지 않는다.
const README = `런처가 자동으로 받는 파일이에요. Society: Sunlit Valley 4.2.2 (GPL-3.0, https://github.com/Chakyl/society-sunlit-valley) 기반이에요.\n`
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).trim()

function readBundle(text) {
    const { packVersion, bundle } = JSON.parse(text)
    if (!/^[\w.-]+\.zip$/.test(bundle.url)) throw new Error(`잘못된 zip 이름: ${bundle.url}`)
    return { packVersion, ...bundle }
}

function publish({ pack, remote }) {
    const next = readBundle(fs.readFileSync(path.join(pack, 'pack.json'), 'utf8'))
    const zip = path.join(pack, next.url)
    if (crypto.createHash('sha1').update(fs.readFileSync(zip)).digest('hex') !== next.sha1) throw new Error(`${next.url}이 pack.json과 달라요. make-pack을 다시 실행해 주세요.`)

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sunriffle-pack-'))
    try {
        git(dir, 'init', '-q')
        git(dir, 'config', 'core.autocrlf', 'false')
        git(dir, 'config', 'http.postBuffer', '157286400') // 나눠 보내면 GitHub가 401로 거절해서 한 번에 보낸다.
        git(dir, 'remote', 'add', 'origin', remote)
        const old = git(dir, 'ls-remote', 'origin', REF).split('\t')[0]
        let kept = null
        if (old) {
            git(dir, 'fetch', '-q', '--depth', '1', 'origin', old)
            const live = readBundle(git(dir, 'show', `${old}:pack.json`))
            const config = /config-[0-9a-f]{40}\.toml/.exec(git(dir, 'show', `${old}:pack.json`))?.[0]
            if (config) git(dir, 'checkout', old, '--', config)
            // 잠깐 캐시된 pack.json을 본 유저도 받을 수 있게 직전 zip을 남긴다.
            if (live.url !== next.url) {
                kept = live.url
                git(dir, 'checkout', old, '--', kept)
            } else if (live.sha1 !== next.sha1) {
                throw new Error(`${next.url}은 이미 다른 내용으로 올라가 있어요. 팩 버전을 올려 주세요.`)
            }
        }
        fs.copyFileSync(path.join(pack, 'pack.json'), path.join(dir, 'pack.json'))
        fs.copyFileSync(zip, path.join(dir, next.url))
        const config = /config-[0-9a-f]{40}\.toml/.exec(fs.readFileSync(path.join(pack, 'pack.json'), 'utf8'))?.[0]
        if (config) fs.copyFileSync(path.join(pack, config), path.join(dir, config))
        fs.writeFileSync(path.join(dir, 'README.md'), README)
        for (const f of fs.readdirSync(dir)) {
            if (f !== '.git' && fs.statSync(path.join(dir, f)).size > MAX) throw new Error(`${f}이 100MB를 넘어서 GitHub에 올릴 수 없어요.`)
        }
        git(dir, 'add', '-A')
        // 공개되는 커밋이라 실제 이메일 대신 GitHub 비공개용 주소를 쓴다.
        git(dir, '-c', 'user.name=b0rring', '-c', 'user.email=128016497+b0rring@users.noreply.github.com', 'commit', '-q', '-m', next.packVersion)
        git(dir, 'push', '-q', `--force-with-lease=${REF}:${old}`, 'origin', `HEAD:${REF}`)
        return { version: next.packVersion, kept }
    } finally {
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
    }
}

module.exports = { publish }

if (require.main === module) {
    const root = path.join(__dirname, '..')
    const { values } = parseArgs({ options: { pack: { type: 'string', default: path.join(root, 'pack-out') }, remote: { type: 'string' } } })
    try {
        const { version, kept } = publish({ pack: values.pack, remote: values.remote ?? git(root, 'remote', 'get-url', 'origin') })
        console.log(`${version} 올림${kept ? `, 직전 파일 ${kept} 유지` : ''}`)
    } catch (e) {
        console.error(e.message)
        process.exitCode = 1
    }
}
