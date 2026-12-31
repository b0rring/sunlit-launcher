// 게임이 켜지고 꺼지는 때를 알아낸다. 런처 창을 숨겼다가 다시 띄울 때 쓴다.
const fs = require('fs')
const path = require('path')
const { setTimeout: sleep } = require('timers/promises')

// 게임이 새 기록 파일을 쓰기 시작하면 true, 그 전에 giveUp()이 참이 되면 false.
async function untilGameStarts(gameDir, since, giveUp, every = 1000) {
    const file = path.join(gameDir, 'logs', 'latest.log')
    while (!giveUp()) {
        if ((fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0) >= since) return true
        await sleep(every)
    }
    return false
}

async function untilGameEnds(isRunning, every = 3000) {
    do await sleep(every)
    while (isRunning())
}

module.exports = { untilGameStarts, untilGameEnds }
