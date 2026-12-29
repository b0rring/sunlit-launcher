const $ = id => document.getElementById(id)
let saved = '', pack

async function call(name, arg) {
    const res = await window.admin[name](arg)
    if (!res.ok) throw new Error(res.error)
    return res.value
}

function say(id, text, bad = false) {
    $(id).textContent = text
    $(id).className = bad ? 'bad' : ''
}

function ask(title, text, ok, words = false) {
    $('askTitle').textContent = title
    $('askText').textContent = text
    $('askOk').textContent = ok
    $('wordsRow').hidden = !words
    $('words').required = words
    $('ask').returnValue = ''
    $('ask').showModal()
    return new Promise(r => $('ask').addEventListener('close', () => r($('ask').returnValue === 'ok'), { once: true }))
}

/* 공지: 첫 줄이 제목, 나머지가 내용 */

const written = () => `${$('head').value.trim()}\n${$('body').value.trim()}`.trim()
const noticeButton = () => { $('saveNotice').disabled = !$('head').value.trim() || written() === saved }

async function loadNotice() {
    const [head, ...body] = (await call('notice')).trim().split('\n')
    $('head').value = head
    $('body').value = body.join('\n').trim()
    saved = written()
}

$('head').oninput = $('body').oninput = noticeButton
$('saveNotice').onclick = async () => {
    const text = written()
    $('saveNotice').disabled = true
    say('noticeState', '올리는 중')
    try {
        await call('setNotice', text)
        saved = text
        say('noticeState', '올렸어요. 런처에는 10분 안에 나와요.')
    } catch (e) {
        say('noticeState', e.message, true)
    }
    noticeButton()
}

/* 모드팩 */

function showPack(next) {
    pack = next
    $('packLauncher').textContent = pack.launcher
    $('packServer').textContent = pack.server
    $('packClient').textContent = pack.client ?? '없음'
    const done = !pack.half && [pack.launcher, pack.server, pack.game].every(v => v === pack.client)
    $('applyPack').disabled = !pack.client || done
    if (done) say('packState', '서버와 런처가 같은 버전이에요.')
}

$('applyPack').onclick = async () => {
    if (!await ask(`${pack.client}을 적용할까요?`, '서버와 게임을 먼저 꺼 주세요. 런처를 쓰는 모두가 다음에 켤 때 이 버전을 받아요.', '적용', pack.needPrivate)) return
    $('applyPack').disabled = true
    try {
        showPack(await call('applyPack', pack.needPrivate ? $('words').value : ''))
        say('packState', '적용했어요. 서버를 켜고 런처로 접속하면 돼요.')
    } catch (e) {
        say('packState', e.message, true)
        await call('pack').then(showPack).catch(() => { $('applyPack').disabled = false })
    }
}
window.admin.onSay(text => say('packState', text))

/* 런처 */

function showLauncher({ version, building, failed, changes }) {
    $('launcherVersion').textContent = version
    $('launcherChanges').textContent = changes ? `${changes}개` : '없음'
    $('release').disabled = building || !changes
    if (building) say('launcherState', '새 버전을 만드는 중이에요. 3분쯤 걸려요.')
    else if (failed) say('launcherState', '배포하지 못했어요. Claude에게 알려 주세요.', true)
    else say('launcherState', changes ? '' : '모두 배포됐어요.')
    if (building) setTimeout(() => refresh('launcher'), 30000)
}

$('release').onclick = async () => {
    if (!await ask('런처 새 버전을 배포할까요?', '이미 설치한 사람도 런처를 켜면 자동으로 받아요.', '배포')) return
    $('release').disabled = true
    say('launcherState', '올리는 중')
    try {
        const version = await call('release')
        say('launcherState', `${version}을 만드는 중이에요. 3분쯤 걸려요.`)
        setTimeout(() => refresh('launcher'), 30000)
    } catch (e) {
        say('launcherState', e.message, true)
        $('release').disabled = false
    }
}

async function refresh(name) {
    const show = { launcher: showLauncher, pack: showPack }[name]
    try {
        show(await call(name))
    } catch (e) {
        say(`${name}State`, e.message, true)
    }
}

loadNotice().catch(e => say('noticeState', e.message, true))
refresh('pack')
refresh('launcher')
