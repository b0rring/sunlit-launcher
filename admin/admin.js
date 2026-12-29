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

const make = (tag, text = '', props = {}) => Object.assign(document.createElement(tag), { textContent: text }, props)

function list(title, items) {
    const ul = make('ul')
    ul.append(...items)
    return items.length ? [make('h3', title), ul] : []
}

function addedItem(a) {
    const li = make('li'), side = make('select', '', { ariaLabel: `${a.name}을(를) 넣을 곳` })
    side.append(new Option('서버와 게임', 'server,client'), new Option('게임만', 'client'), new Option('서버만', 'server'))
    side.value = a.sides.join()
    side.onchange = () => updatePack('note', { sha1: a.sha1, sides: side.value.split(',') })
    li.append(make('span', a.name, { title: a.file }), side)
    if (a.sides.includes('client') && !a.url) {
        if (a.page) li.append(make('p', '재배포를 확인할 수 없어서, 다른 사람은 CurseForge에서 직접 받아요.'))
        else {
            const row = make('div', '', { className: 'line' }), input = make('input', '', { placeholder: 'CurseForge 파일 주소', ariaLabel: `${a.name}의 CurseForge 파일 주소` })
            const save = make('button', '넣기', { onclick: () => updatePack('note', { sha1: a.sha1, page: input.value }) })
            row.append(input, save)
            li.append(make('p', 'Modrinth에 없는 파일이에요. 다른 사람이 받을 CurseForge 파일 주소를 넣어 주세요.'), row)
        }
    }
    return li
}

function removedItem(r) {
    const li = make('li')
    li.append(make('span', r.name, { title: r.file }), make('button', '다시 넣기', { className: 'plain', onclick: () => updatePack('putBack', r.file) }))
    return li
}

function problemItem(p) {
    const li = make('li', '', { className: 'bad' })
    li.append(make('span', p.text))
    if (p.need) li.append(make('button', '찾아보기', { onclick: () => call('findMod', p.need) }))
    return li
}

function showPack(next) {
    pack = next
    const { added, removed } = pack.change
    $('packVersion').textContent = `지금 ${pack.version}`
    $('changes').replaceChildren(
        ...list('확인이 필요해요', pack.problems.map(problemItem)),
        ...list('새 버전', pack.client === pack.base ? [] : [make('li', `Claude가 준비한 ${pack.client}`)]),
        ...list('추가한 모드', added.map(addedItem)),
        ...list('뺀 모드', removed.map(removedItem))
    )
    $('revert').hidden = !pack.canRevert
    $('applyPack').disabled = pack.done || pack.problems.length > 0 || added.some(a => a.sides.includes('client') && !a.url && !a.page)
    say('packState', pack.done ? '모두 적용됐어요. 서버와 런처가 같아요.' : '')
}

let working = false
async function updatePack(name, arg) {
    if (working) return
    working = true
    $('applyPack').disabled = $('revert').disabled = true
    try {
        const next = await call(name, arg)
        showPack(next)
        return next
    } catch (e) {
        say('packState', e.message, true)
        if (pack && name !== 'pack') await call('pack').then(p => { const text = e.message; showPack(p); say('packState', text, true) }).catch(() => {})
    } finally {
        $('revert').disabled = working = false
    }
}

$('openMods').onclick = () => call('openMods')
$('revert').onclick = async () => {
    if (await ask('이전 모드로 되돌릴까요?', '폴더가 마지막으로 적용하기 전의 모드로 돌아가요. 확인한 뒤 적용을 눌러야 서버와 런처도 바뀌어요.', '되돌리기')) updatePack('revert')
}
$('applyPack').onclick = async () => {
    const text = `서버와 게임을 먼저 꺼 주세요. 런처를 쓰는 모두가 다음에 켤 때 받아요.${pack.modsChanged ? '\n월드는 먼저 "월드 백업" 폴더에 복사해 둘게요.' : ''}${pack.lost.length ? `\n\n빠지는 모드의 블록과 아이템은 월드에서 사라져요: ${pack.lost.join(', ')}` : ''}`
    if (!await ask('서버와 런처에 적용할까요?', text, '적용', pack.words)) return
    const next = await updatePack('applyPack', $('words').value)
    if (next?.done) say('packState', `적용했어요. 서버를 켜고 런처로 접속하면 돼요.${next.dropped?.length ? `\n새 버전에 들어 있어서 원본을 써요: ${next.dropped.join(', ')}` : ''}`)
}
// 폴더에서 모드를 바꾸고 돌아오면 다시 확인한다.
window.onfocus = () => { if (pack && !$('ask').open && !document.activeElement?.closest('#changes')) updatePack('pack') }
window.admin.onSay(text => say('packState', text))

/* 런처 */

function showLauncher({ version, building, failed, changed }) {
    $('launcherVersion').textContent = version
    $('release').disabled = building || !changed
    if (building) say('launcherState', '새 버전을 만드는 중이에요. 3분쯤 걸려요.')
    else if (failed) say('launcherState', '배포하지 못했어요. Claude에게 알려 주세요.', true)
    else say('launcherState', changed ? '배포할 새 버전이 있어요.' : '최신 버전이 배포돼 있어요.')
    if (building) setTimeout(() => refreshLauncher(), 30000)
}

$('release').onclick = async () => {
    if (!await ask('런처 새 버전을 배포할까요?', '이미 설치한 사람도 런처를 켜면 자동으로 받아요.', '배포')) return
    $('release').disabled = true
    say('launcherState', '올리는 중')
    try {
        const version = await call('release')
        say('launcherState', `${version}을 만드는 중이에요. 3분쯤 걸려요.`)
        setTimeout(() => refreshLauncher(), 30000)
    } catch (e) {
        say('launcherState', e.message, true)
        $('release').disabled = false
    }
}

async function refreshLauncher() {
    try {
        showLauncher(await call('launcher'))
    } catch (e) {
        say('launcherState', e.message, true)
    }
}

loadNotice().catch(e => say('noticeState', e.message, true))
call('server').then(v => { $('address').value = address = v }).catch(e => say('serverState', e.message, true))
updatePack('pack')
refreshLauncher()
