const $ = id => document.getElementById(id)
const DEFAULT_PORT = 25565
let pack
let notices = []
let editingNoticeId = null
let noticeWorking = false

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

/* 공지: 누적 목록 관리 (최신 순, 최대 50개) */

function formatNoticeDate(iso) {
    if (!iso) return ''
    const d = new Date(iso)
    if (Number.isNaN(d.getTime())) return ''
    const pad = n => String(n).padStart(2, '0')
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function updateNoticeControls() {
    const head = $('head').value.trim()
    const body = $('body').value.trim()
    const editing = notices.find(n => n.id === editingNoticeId)
    $('cancelEditNotice').hidden = !editing
    $('saveNotice').textContent = editing ? '수정 저장' : '새 공지 올리기'
    if (noticeWorking) {
        $('saveNotice').disabled = true
        return
    }
    if (!head) {
        $('saveNotice').disabled = true
        return
    }
    if (editing) {
        $('saveNotice').disabled = editing.head === head && (editing.body || '') === body
    } else {
        $('saveNotice').disabled = false
    }
}

function startCreateNotice() {
    editingNoticeId = null
    $('head').value = ''
    $('body').value = ''
    renderNoticeList()
    updateNoticeControls()
}

function startEditNotice(item) {
    editingNoticeId = item.id
    $('head').value = item.head
    $('body').value = item.body ?? ''
    renderNoticeList()
    updateNoticeControls()
    $('head').focus()
}

function renderNoticeList() {
    $('noticeCount').textContent = notices.length ? `총 ${notices.length}개` : '없음'
    $('noticeList').replaceChildren(...notices.map((item, idx) => {
        const li = document.createElement('li')
        if (item.id === editingNoticeId) li.className = 'editing'

        const top = document.createElement('div')
        top.className = 'notice-row-top'
        const title = document.createElement('span')
        title.className = 'notice-row-title'
        title.textContent = item.head
        top.append(title)
        if (idx === 0) {
            const badge = document.createElement('span')
            badge.className = 'notice-badge'
            badge.textContent = '최신'
            top.append(badge)
        }
        li.append(top)

        if (item.body) {
            const body = document.createElement('p')
            body.className = 'notice-row-body'
            body.textContent = item.body
            li.append(body)
        }

        const bottom = document.createElement('div')
        bottom.className = 'notice-row-actions'
        const date = document.createElement('span')
        date.className = 'notice-date'
        date.textContent = formatNoticeDate(item.createdAt)

        const btns = document.createElement('div')
        btns.className = 'notice-row-btns'
        const editBtn = document.createElement('button')
        editBtn.type = 'button'
        editBtn.className = 'plain'
        editBtn.textContent = '수정'
        editBtn.disabled = noticeWorking
        editBtn.onclick = () => startEditNotice(item)

        const delBtn = document.createElement('button')
        delBtn.type = 'button'
        delBtn.className = 'danger-plain'
        delBtn.textContent = '삭제'
        delBtn.disabled = noticeWorking
        delBtn.onclick = () => removeNotice(item)

        btns.append(editBtn, delBtn)
        bottom.append(date, btns)
        li.append(bottom)
        return li
    }))
}

async function removeNotice(item) {
    if (noticeWorking) return
    if (!await ask('공지를 삭제할까요?', `"${item.head}" 공지를 목록에서 삭제합니다. 최신 공지를 삭제하면 다음 공지가 대표 공지가 됩니다.`, '삭제')) return
    noticeWorking = true
    updateNoticeControls()
    renderNoticeList()
    say('noticeState', '삭제 중')
    try {
        notices = await call('setNotice', { action: 'delete', id: item.id })
        if (editingNoticeId === item.id) startCreateNotice()
        say('noticeState', '삭제했습니다. 런처에는 10분 안에 반영됩니다.')
    } catch (e) {
        say('noticeState', e.message, true)
    } finally {
        noticeWorking = false
        renderNoticeList()
        updateNoticeControls()
    }
}

async function loadNotice() {
    const res = await call('notice')
    notices = Array.isArray(res) ? res : (res?.notices ?? [])
    renderNoticeList()
    updateNoticeControls()
}

$('head').oninput = $('body').oninput = updateNoticeControls
$('cancelEditNotice').onclick = startCreateNotice
$('saveNotice').onclick = async () => {
    const head = $('head').value.trim()
    const body = $('body').value.trim()
    if (!head || noticeWorking) return
    noticeWorking = true
    updateNoticeControls()
    renderNoticeList()
    say('noticeState', editingNoticeId ? '수정 중' : '올리는 중')
    try {
        const payload = editingNoticeId
            ? { action: 'update', id: editingNoticeId, head, body }
            : { action: 'create', head, body }
        notices = await call('setNotice', payload)
        startCreateNotice()
        say('noticeState', payload.action === 'update' ? '수정했습니다. 런처에는 10분 안에 반영됩니다.' : '새 공지를 올렸습니다. 런처에는 10분 안에 반영됩니다.')
    } catch (e) {
        say('noticeState', e.message, true)
    } finally {
        noticeWorking = false
        renderNoticeList()
        updateNoticeControls()
    }
}

/* 서버 주소 (IP/도메인 + 포트) */

let savedHost = ''
let savedPort = DEFAULT_PORT

function splitHostPort(raw) {
    const text = String(raw ?? '').trim()
    const idx = text.lastIndexOf(':')
    if (idx > 0 && /^\d+$/.test(text.slice(idx + 1))) {
        return { host: text.slice(0, idx), port: Number(text.slice(idx + 1)) }
    }
    return { host: text, port: DEFAULT_PORT }
}

function currentPortValue() {
    const raw = $('serverPort').value.trim()
    if (!raw) return DEFAULT_PORT
    if (!/^[1-9]\d{0,4}$/.test(raw)) return NaN
    const num = Number(raw)
    return num >= 1 && num <= 65535 ? num : NaN
}

function updateServerButton() {
    const host = $('serverHost').value.trim()
    const port = currentPortValue()
    const validPort = Number.isInteger(port) && port >= 1 && port <= 65535
    const changed = host !== savedHost || port !== savedPort
    $('saveServer').disabled = !host || !validPort || !changed
}

$('serverHost').oninput = () => {
    const val = $('serverHost').value
    const match = val.match(/^([^:\s]+):(\d{1,5})$/)
    if (match) {
        $('serverHost').value = match[1]
        $('serverPort').value = match[2]
    }
    updateServerButton()
}
$('serverPort').oninput = updateServerButton

$('saveServer').onclick = async () => {
    const host = $('serverHost').value.trim()
    const port = currentPortValue()
    $('saveServer').disabled = true
    say('serverState', '저장 중')
    try {
        const saved = await call('setServer', { host, port })
        const parsed = splitHostPort(saved)
        savedHost = parsed.host
        savedPort = parsed.port
        $('serverHost').value = savedHost
        $('serverPort').value = savedPort === DEFAULT_PORT ? '' : String(savedPort)
        say('serverState', `${saved} 주소로 저장했습니다. 런처에는 10분 안에 적용됩니다.`)
    } catch (e) {
        say('serverState', e.message, true)
    }
    updateServerButton()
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
        if (a.page) li.append(make('p', '재배포를 확인할 수 없어서, 다른 사람은 CurseForge에서 직접 받아야 합니다.'))
        else {
            const row = make('div', '', { className: 'line' }), input = make('input', '', { placeholder: 'CurseForge 파일 주소', ariaLabel: `${a.name}의 CurseForge 파일 주소` })
            const save = make('button', '넣기', { onclick: () => updatePack('note', { sha1: a.sha1, page: input.value }) })
            row.append(input, save)
            li.append(make('p', 'Modrinth에 없는 파일입니다. 다른 사람이 받을 CurseForge 파일 주소를 넣어 주세요.'), row)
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
        ...list('확인이 필요합니다', pack.problems.map(problemItem)),
        ...list('새 버전', pack.client === pack.base ? [] : [make('li', `준비된 버전 ${pack.client}`)]),
        ...list('추가한 모드', added.map(addedItem)),
        ...list('뺀 모드', removed.map(removedItem))
    )
    $('revert').hidden = !pack.canRevert
    $('applyPack').disabled = pack.done || pack.problems.length > 0 || added.some(a => a.sides.includes('client') && !a.url && !a.page)
    say('packState', pack.done ? '모두 적용됐습니다. 서버와 런처가 같습니다.' : '')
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
    if (await ask('이전 모드로 되돌릴까요?', '폴더가 마지막으로 적용하기 전의 모드로 돌아갑니다. 확인한 뒤 적용을 눌러야 서버와 런처도 바뀝니다.', '되돌리기')) updatePack('revert')
}
$('applyPack').onclick = async () => {
    const text = `서버와 게임을 먼저 꺼 주세요. 런처를 쓰는 모두가 다음에 켤 때 받습니다.${pack.modsChanged ? '\n월드는 먼저 "월드 백업" 폴더에 복사해 둡니다.' : ''}${pack.lost.length ? `\n\n빠지는 모드의 블록과 아이템은 월드에서 사라집니다: ${pack.lost.join(', ')}` : ''}`
    if (!await ask('서버와 런처에 적용할까요?', text, '적용', pack.words)) return
    const next = await updatePack('applyPack', $('words').value)
    if (next?.done) say('packState', `적용했습니다. 서버를 켜고 런처로 접속하면 됩니다.${next.dropped?.length ? `\n새 버전에 들어 있어서 원본을 씁니다: ${next.dropped.join(', ')}` : ''}`)
}
// 폴더에서 모드를 바꾸고 돌아오면 다시 확인한다.
window.onfocus = () => { if (pack && !$('ask').open && !document.activeElement?.closest('#changes')) updatePack('pack') }
window.admin.onSay(text => say('packState', text))

/* 런처 */

function showLauncher({ version, building, failed, changed }) {
    $('launcherVersion').textContent = version
    $('release').disabled = building || !changed
    if (building) say('launcherState', '새 버전을 만드는 중입니다. 약 3분 걸립니다.')
    else if (failed) say('launcherState', '배포하지 못했습니다. 로그를 확인해 주세요.', true)
    else say('launcherState', changed ? '배포할 새 버전이 있습니다.' : '최신 버전이 배포돼 있습니다.')
    if (building) setTimeout(() => refreshLauncher(), 30000)
}

$('release').onclick = async () => {
    if (!await ask('런처 새 버전을 배포할까요?', '이미 설치한 사람도 런처를 켜면 자동으로 받습니다.', '배포')) return
    $('release').disabled = true
    say('launcherState', '올리는 중')
    try {
        const version = await call('release')
        say('launcherState', `${version} 버전을 만드는 중입니다. 약 3분 걸립니다.`)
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
call('server').then(v => {
    const parsed = splitHostPort(v)
    savedHost = parsed.host
    savedPort = parsed.port
    $('serverHost').value = savedHost
    $('serverPort').value = savedPort === DEFAULT_PORT ? '' : String(savedPort)
    updateServerButton()
}).catch(e => say('serverState', e.message, true))
updatePack('pack')
refreshLauncher()
