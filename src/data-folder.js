const fs = require('fs')
const path = require('path')

// 0.4.0까지 쓰던 "Sunlit Launcher" 폴더를 새 이름으로 옮겨서 게임, 월드, 로그인을 잇는다.
function dataFolder(appData) {
    const now = path.join(appData, 'Sunriffle Launcher'), old = path.join(appData, 'Sunlit Launcher')
    if (fs.existsSync(now) || !fs.existsSync(old)) return now
    const state = name => path.join(old, 'game', name)
    try {
        if (fs.existsSync(state('.sunlit-state.json'))) fs.renameSync(state('.sunlit-state.json'), state('.sunriffle-state.json'))
        fs.renameSync(old, now)
        const java = path.join(now, 'java-path.txt') // 받아 둔 Java의 전체 경로가 적혀 있다
        if (fs.existsSync(java)) fs.writeFileSync(java, fs.readFileSync(java, 'utf8').replace(old, now))
        return now
    } catch {
        return old // 옛 런처나 게임이 켜져 있어서 못 옮기면 이번에는 옛 폴더를 쓴다.
    }
}

module.exports = { dataFolder }
