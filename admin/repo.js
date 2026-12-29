// 저장소의 main을 임시 폴더에 받아 고치고 바로 올린다. PC의 작업 폴더는 건드리지 않는다.
const { execFile } = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { promisify } = require('util')

const run = async (cwd, ...args) => (await promisify(execFile)('git', args, { cwd, windowsHide: true, maxBuffer: 64 * 1024 * 1024 })).stdout.trim()

// 유저가 받는 파일 (package.json의 build.files와 같은 목록)
const SHIPPED = /^(main\.js|preload\.js|launcher\.config\.json|package(-lock)?\.json|(src|ui|build)\/)/

async function editMain(remote, edit) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sunriffle-main-'))
    const git = (...args) => run(dir, ...args)
    try {
        await git('init', '-q')
        await git('config', 'core.autocrlf', 'false')
        // 공개되는 커밋이라 실제 이메일 대신 GitHub 비공개용 주소를 쓴다.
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

function setNotice(remote, text) {
    return editMain(remote, dir => {
        fs.writeFileSync(path.join(dir, 'notice.txt'), text.trim() + '\n')
        return { message: '공지 바꾸기' }
    })
}

// 태그를 올리면 GitHub가 설치 파일을 만들어 릴리스에 올린다 (.github/workflows/release.yml).
async function releaseLauncher(remote) {
    let version
    await editMain(remote, async (dir, git) => {
        const read = name => JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'))
        const write = (name, json) => fs.writeFileSync(path.join(dir, name), JSON.stringify(json, null, 2) + '\n')
        const pkg = read('package.json'), lock = read('package-lock.json')
        const tags = (await git('ls-remote', '--tags', 'origin')).split('\n').map(l => l.split('refs/tags/')[1])
        // GitHub의 빌드 목록은 늦게 바뀌어서, 만드는 중에 또 누르면 내용이 같은 버전이 하나 더 나간다.
        if (tags.includes(`v${pkg.version}`)) {
            await git('fetch', '-q', '--depth', '1', 'origin', `refs/tags/v${pkg.version}`)
            const changed = (await git('diff', '--name-only', 'FETCH_HEAD', 'HEAD')).split('\n')
            if (!changed.some(f => SHIPPED.test(f))) throw new Error(`${pkg.version}을 이미 배포했어요. 만드는 데 3분쯤 걸려요.`)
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

function setServer(remote, address) {
    return editMain(remote, dir => {
        fs.writeFileSync(path.join(dir, 'server.txt'), address + '\n')
        return { message: '서버 주소 바꾸기' }
    })
}

module.exports = { SHIPPED, run, setNotice, setServer, releaseLauncher }
