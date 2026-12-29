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

// 짧은 말은 거의 모든 파일에 들어 있어서 검사가 항상 멈춘다.
function checkWords() {
    const words = $('words').value.split('\n').map(w => w.trim()).filter(Boolean)
    $('words').setCustomValidity($('wordsRow').hidden || (words.length && words.every(w => w.length > 2)) ? '' : '한 줄에 세 글자 이상으로 적어 주세요.')
}
$('words').oninput = checkWords

function ask(title, text, ok, words = null) {
    $('askTitle').textContent = title
    $('askText').textContent = text
    $('askOk').textContent = ok
    $('wordsRow').hidden = words === null
    $('words').value = words ?? ''
    checkWords()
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

/* 서버 주소 */

let address = ''
$('address').oninput = () => { $('saveServer').disabled = !$('address').value.trim() || $('address').value.trim() === address }
$('saveServer').onclick = async () => {
    const next = $('address').value.trim()
    $('saveServer').disabled = true
    say('serverState', '바꾸는 중')
    try {
        await call('setServer', next)
        address = next
        say('serverState', '바꿨어요. 런처에는 10분 안에 적용돼요.')
    } catch (e) {
        say('serverState', e.message, true)
    }
    $('address').oninput()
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
    if (!await ask(`${pack.client}을 적용할까요?`, '서버와 게임을 먼저 꺼 주세요. 런처를 쓰는 모두가 다음에 켤 때 이 버전을 받아요.', '적용', pack.words)) return
    $('applyPack').disabled = true
    try {
        showPack(await call('applyPack', $('words').value))
        say('packState', '적용했어요. 서버를 켜고 런처로 접속하면 돼요.')
    } catch (e) {
        say('packState', e.message, true)
        await call('pack').then(showPack).catch(() => { $('applyPack').disabled = false })
    }
}
window.admin.onSay(text => say('packState', text))

/* 런처 */

function showLauncher({ version, building, failed, changed }) {
    $('launcherVersion').textContent = version
    $('launcherChanges').textContent = changed ? '있음' : '없음'
    $('release').disabled = building || !changed
    if (building) say('launcherState', '새 버전을 만드는 중이에요. 3분쯤 걸려요.')
    else if (failed) say('launcherState', '배포하지 못했어요. Claude에게 알려 주세요.', true)
    else say('launcherState', changed ? '' : '모두 배포됐어요.')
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
call('server').then(v => { $('address').value = address = v }).catch(e => say('serverState', e.message, true))
refresh('pack')
refresh('launcher')
