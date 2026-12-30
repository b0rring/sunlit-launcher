// 런처를 지울 때 제거 프로그램이 실행한다 (build/installer.nsh). 런처가 만든 것만 지우고, 게임이 켜져 있으면 아무것도 지우지 않고 1로 끝난다.
const fs = require('fs')
const path = require('path')

const PROFILE_FILES = ['launcher_profiles.json', 'launcher_profiles_microsoft_store.json']
const PROFILES = ['sunriffle', 'sunlit-valley']

// Windows는 쓰고 있는 폴더의 이름을 바꾸지 못하게 한다.
function gameRunning(dataDir) {
    const game = path.join(dataDir, 'game')
    if (!fs.existsSync(game)) return false
    try {
        fs.renameSync(game, game + '.check')
    } catch {
        return true
    }
    fs.renameSync(game + '.check', game)
    return false
}

function cleanup(appData, localAppData) {
    const data = ['Sunriffle Launcher', 'Sunlit Launcher'].map(n => path.join(appData, n))
    if (data.some(gameRunning)) return false
    const remove = p => fs.rmSync(p, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })

    // 공식 런처에는 우리가 만든 프로필만 뺀다. 다른 프로필과 Forge는 함께 쓰는 것이라 그대로 둔다.
    const mc = path.join(appData, '.minecraft')
    for (const file of PROFILE_FILES.map(f => path.join(mc, f)).filter(f => fs.existsSync(f))) {
        try {
            const json = JSON.parse(fs.readFileSync(file, 'utf8'))
            if (!PROFILES.some(id => json.profiles?.[id])) continue
            for (const id of PROFILES) delete json.profiles[id]
            fs.writeFileSync(file + '.sunriffle-tmp', JSON.stringify(json, null, 2))
            fs.renameSync(file + '.sunriffle-tmp', file)
        } catch { /* 읽을 수 없는 파일은 건드리지 않는다 */ }
    }
    for (const id of PROFILES) remove(path.join(mc, 'versions', id))
    if (fs.existsSync(path.join(mc, 'versions'))) {
        for (const v of fs.readdirSync(path.join(mc, 'versions'))) {
            for (const f of ['.sunriffle-installed', '.sunlit-installed']) remove(path.join(mc, 'versions', v, f))
        }
    }
    for (const name of ['sunriffle-launcher-updater', 'sunlit-launcher-updater']) remove(path.join(localAppData, name))
    // 비ASCII 계정에서 만든 ASCII 디렉터리 정션 링크만 정리한다 (타깃 폴더 내용은 건드리지 않음).
    for (const base of [
        path.join(process.env.ProgramData || 'C:\\ProgramData', 'Sunriffle', 'links'),
        path.join(process.env.PUBLIC || 'C:\\Users\\Public', 'Sunriffle', 'links')
    ]) {
        if (!fs.existsSync(base)) continue
        try {
            for (const entry of fs.readdirSync(base)) {
                const link = path.join(base, entry)
                try {
                    if (!fs.lstatSync(link).isSymbolicLink()) continue
                    const target = path.resolve(fs.readlinkSync(link).replace(/^\\\\\?\\/, '')).toLowerCase()
                    if (data.some(d => target === d.toLowerCase() || target.startsWith(d.toLowerCase() + path.sep))) {
                        fs.unlinkSync(link)
                    }
                } catch { /* 이미 지워졌거나 권한이 없는 다른 유저의 링크는 건드리지 않는다 */ }
            }
        } catch { /* 무시 */ }
    }
    for (const dir of data) remove(dir)
    return true
}

module.exports = { cleanup, gameRunning }

if (require.main === module) process.exit(cleanup(process.env.APPDATA, process.env.LOCALAPPDATA) ? 0 : 1)
