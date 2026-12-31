const $ = id => document.getElementById(id)
const mb = n => `${Math.round(n / 1048576).toLocaleString()}MB`
let state = {}
let started = 0
let currentNotices = []

async function call(name, arg) {
    const res = await window.launcher[name](arg)
    if (!res.ok) throw new Error(res.error)
    return res.value
}

function show(next) {
    const before = state.accountName
    state = next
    const name = state.accountName
    $('login').hidden = !state.canLogin || Boolean(name)
    $('account').hidden = !state.canLogin || !name
    $('accountName').textContent = name ?? ''
    if ($('modeSwitch')) $('modeSwitch').hidden = !state.isAdmin
    if (!state.isAdmin && appMode === 'admin') switchAppMode('play')
    if (name && name !== before) showHead(name)
    $('version').textContent = state.packVersion || '확인 못 함'
    $('memoryNow').textContent = `메모리 ${state.memoryGb}GB`
    showNotice(Array.isArray(state.notices) && state.notices.length ? state.notices : state.notice)
    showPlayHint()
    $('playTitle').textContent = playLabel()
    showUpdate()
}

let serverOff = false
function showPlayHint() {
    $('playHint').textContent = !state.installed ? '처음이라 모드를 먼저 설치합니다.'
        : packIsOld() ? '새 모드팩을 받은 뒤 시작합니다.'
        : serverOff ? '서버가 켜지면 접속할 수 있습니다.' : '서버에 바로 접속합니다.'
}

/* 업데이트: 새 런처, 새 모드팩 순서로 버튼 하나에 보여 준다. */

let readyLauncher = '', updateText = ''
const packIsOld = () => Boolean(state.installed && state.packVersion && state.installed !== state.packVersion)
const playLabel = () => !state.installed ? '설치하고 시작' : packIsOld() ? '업데이트하고 시작' : '게임 시작'

function showUpdate() {
    $('launcherVersion').textContent = updateText || `런처 ${state.launcherVersion}`
    $('updateText').textContent = readyLauncher ? '런처 업데이트' : packIsOld() ? '모드팩 업데이트' : '업데이트 확인'
    $('update').className = readyLauncher || packIsOld() ? 'ready' : ''
}

function say(text) {
    updateText = text
    showUpdate()
}

window.launcher.onDownload(percent => say(`새 런처 받는 중 ${percent}%`))
window.launcher.onUpdate(version => { readyLauncher = version; say('') })
$('update').onclick = async () => {
    if (readyLauncher) return call('installUpdate')
    if (packIsOld()) { await run('updatePack'); if (!packIsOld()) say('최신 버전입니다'); return }
    $('update').disabled = true
    say('확인 중')
    try {
        const { launcherUpdate, ...next } = await call('checkUpdate')
        show(next)
        if (updateText === '확인 중') say(launcherUpdate ? '새 런처 받는 중' : packIsOld() ? '' : '최신 버전입니다')
    } catch (e) {
        say('')
        await message('업데이트를 확인하지 못했습니다', e.message, { log: true })
    } finally {
        $('update').disabled = false
    }
}

function formatNoticeDate(iso, short = false) {
    if (!iso) return ''
    const d = new Date(iso)
    if (Number.isNaN(d.getTime())) return ''
    const pad = n => String(n).padStart(2, '0')
    const ymd = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
    return short ? ymd : `${ymd} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function normalizeNoticeList(input) {
    if (Array.isArray(input)) return input.filter(n => n && n.head)
    if (input && typeof input === 'object') {
        if (Array.isArray(input.notices) && input.notices.length) return input.notices.filter(n => n && n.head)
        if (typeof input.notice === 'string') return normalizeNoticeList(input.notice)
        return []
    }
    if (typeof input === 'string') {
        const raw = input.trim()
        if (!raw) return []
        const [head, ...body] = raw.split('\n')
        return [{ id: 'text', head: head.trim(), body: body.join('\n').trim(), createdAt: '' }]
    }
    return []
}

function openNoticeDialog() {
    const dialog = $('noticeDialog')
    const listEl = $('noticeDialogList')
    const countEl = $('noticeDialogCount')
    if (!dialog || !listEl) return
    if (countEl) countEl.textContent = currentNotices.length ? `총 ${currentNotices.length}개` : ''
    if (!currentNotices.length) {
        const empty = document.createElement('li')
        empty.className = 'notice-dialog-empty'
        empty.textContent = '등록된 공지가 없습니다.'
        listEl.replaceChildren(empty)
    } else {
        listEl.replaceChildren(...currentNotices.map((item, idx) => {
            const li = document.createElement('li')
            li.className = idx === 0 ? 'notice-dialog-item latest' : 'notice-dialog-item'

            const top = document.createElement('div')
            top.className = 'notice-dialog-item-top'
            const title = document.createElement('strong')
            title.textContent = item.head
            top.append(title)
            if (idx === 0) {
                const badge = document.createElement('span')
                badge.className = 'notice-dialog-badge'
                badge.textContent = '최신'
                top.append(badge)
            }
            const dateStr = formatNoticeDate(item.createdAt)
            if (dateStr) {
                const date = document.createElement('span')
                date.className = 'notice-dialog-date'
                date.textContent = dateStr
                top.append(date)
            }

            const body = document.createElement('p')
            body.className = 'notice-dialog-body'
            body.textContent = item.body || '추가 내용 없음'

            li.append(top, body)
            return li
        }))
    }
    dialog.showModal()
}

if ($('noticeAllBtn')) $('noticeAllBtn').onclick = openNoticeDialog

// 공지 배열, { notice, notices }, 문자열 에러 폴백 모두 안전하게 처리한다.
function showNotice(input) {
    const list = normalizeNoticeList(input)
    currentNotices = list
    const allBtn = $('noticeAllBtn')
    if (!list.length) {
        $('noticeHead').textContent = '새 공지가 없습니다.'
        $('notice').textContent = ''
        $('noticeDate').textContent = ''
        if (allBtn) allBtn.hidden = true
        return
    }
    const [latest] = list
    $('noticeHead').textContent = latest.head
    $('notice').textContent = latest.body ?? ''
    $('noticeDate').textContent = formatNoticeDate(latest.createdAt)
    if (allBtn) allBtn.hidden = typeof input === 'string' // 문자열은 공지가 아니라 오류다
}

function setBusy(on) {
    for (const id of ['play', 'settings', 'repair', 'login', 'logout', 'update', 'modePlay', 'modeAdmin']) {
        if ($(id)) $(id).disabled = on
    }
    $('play').setAttribute('aria-busy', on)
    $('playTitle').textContent = on ? '준비 중' : playLabel()
    $('playHint').hidden = on
    $('playSub').textContent = ''
    $('bar').hidden = true
}

// 확인 버튼을 누르면 true.
function message(title, text, { ok, manual = [], log = false } = {}) {
    $('messageTitle').textContent = title
    $('messageText').textContent = text
    $('messageOk').textContent = ok ?? ''
    $('messageOk').hidden = !ok
    $('openLog').hidden = !log
    $('manual').replaceChildren(...manual.map(({ name, page, file }) => {
        const li = document.createElement('li')
        li.dataset.file = file
        const label = document.createElement('span')
        label.textContent = name
        label.title = file
        const button = document.createElement('button')
        button.type = 'button'
        button.textContent = '페이지 열기'
        button.setAttribute('aria-label', `${name} 페이지 열기`)
        button.onclick = () => call('openPage', page)
        li.append(label, button)
        return li
    }))
    const dialog = $('messageDialog')
    dialog.returnValue = ''
    dialog.showModal()
    return new Promise(r => dialog.addEventListener('close', () => r(dialog.returnValue === 'ok'), { once: true }))
}

window.launcher.onProgress(({ label, bytes, total, done, count }) => {
    let text = label
    if (total) {
        text += ` ${count ? `${done} / ${count}개, ` : ''}${mb(bytes)} / ${mb(total)}`
        started ||= Date.now()
        const sec = (Date.now() - started) / 1000
        if (sec > 5 && bytes > 0) {
            const left = sec * (total - bytes) / bytes
            text += left < 60 ? ', 곧 완료됩니다' : `, 약 ${Math.ceil(left / 60)}분 남음`
        }
    } else started = 0
    $('playSub').textContent = text
    $('bar').hidden = false
    $('bar').max = total || 1
    if (total) $('bar').value = bytes
    else $('bar').removeAttribute('value')
})

// 직접 받는 창이 열려 있는 동안 다운로드 폴더를 확인하고, 다 찾으면 창을 닫아 설치를 잇는다.
async function watchManual(closed) {
    const dialog = $('messageDialog')
    for (;;) {
        await Promise.race([closed, new Promise(r => setTimeout(r, 2000))])
        if (!dialog.open) return
        const left = await call('checkManual')
        for (const li of $('manual').children) {
            if (!left.includes(li.dataset.file)) li.querySelector('button')?.replaceWith('받기 완료')
        }
        if (!left.length && dialog.open) dialog.close('ok')
    }
}

// what: play는 맞춘 뒤 게임까지 켜고, updatePack은 모드팩만 맞춘다.
async function run(what) {
    let again
    do {
        again = false
        setBusy(true)
        started = 0
        try {
            const res = await call(what)
            if (res.manual) {
                setBusy(false)
                const closed = message(`모드 ${res.manual.length}개를 직접 받아 주세요`,
                    '받은 파일을 다운로드 폴더에 두면 자동으로 설치합니다.',
                    { ok: '다 받았음', manual: res.manual })
                await watchManual(closed).catch(() => {}) // 실패하면 "다 받았음" 버튼으로 잇는다
                again = await closed
            } else if (res.launched === 'official') {
                await message('공식 런처에서 플레이를 눌러 주세요', '"Sunriffle" 프로필을 고르면 됩니다.')
            }
        } catch (e) {
            setBusy(false)
            again = await message(what === 'play' ? '시작하지 못했습니다' : '업데이트하지 못했습니다', e.message, { ok: '다시 시도', log: true })
        }
    } while (again)
    setBusy(false)
    show(await call('state'))
}

async function repair() {
    if (!await message('파일을 복구할까요?', '모드 설정은 기본값으로 돌아갑니다. 월드와 스크린샷은 유지됩니다.', { ok: '복구' })) return
    try {
        await call('repair')
        await run('play')
    } catch (e) {
        await message('복구하지 못했습니다', e.message, { log: true })
    }
}

function splitHostPort(raw) {
    const text = String(raw ?? '').trim()
    const idx = text.lastIndexOf(':')
    if (idx > 0 && /^\d+$/.test(text.slice(idx + 1))) {
        return { host: text.slice(0, idx), port: text.slice(idx + 1) }
    }
    return { host: text, port: '' }
}

function openSettings() {
    $('memory').max = state.maxGb
    $('memory').value = state.memoryGb
    $('memoryOut').textContent = `${state.memoryGb}GB`
    const { host, port } = splitHostPort(state.customServer)
    $('customHost').value = host
    $('customPort').value = port === '25565' ? '' : port
    $('defaultServerHint').textContent = state.server ? `(${state.server})` : ''
    $('customServerBox').open = Boolean(host)
    $('settingsError').textContent = ''
    $('settingsDialog').returnValue = ''
    $('settingsDialog').showModal()
}

async function changeAccount(name) {
    $('login').disabled = true
    try {
        show(await call(name))
    } catch (e) {
        await message('로그인하지 못했습니다', e.message, { log: true })
    } finally {
        $('login').disabled = false
    }
}

// 스킨 그림에서 얼굴과 모자 부분만 겹쳐 보여 준다. 못 받으면 빈 칸으로 둔다.
async function showHead(name) {
    const el = $('head')
    el.style.backgroundImage = ''
    const skin = await call('skin').catch(() => null)
    if (!skin || state.accountName !== name) return
    const px = el.clientWidth / 8
    el.style.backgroundImage = `url(${skin}), url(${skin})`
    el.style.backgroundSize = `${64 * px}px`
    el.style.backgroundPosition = `${-40 * px}px ${-8 * px}px, ${-8 * px}px ${-8 * px}px`
}

$('login').onclick = () => changeAccount('login')
$('logout').onclick = () => changeAccount('logout')
$('memory').oninput = () => { $('memoryOut').textContent = `${$('memory').value}GB` }
$('customHost').oninput = () => {
    const match = $('customHost').value.match(/^([^:\s]+):(\d{1,5})$/)
    if (match) {
        $('customHost').value = match[1]
        $('customPort').value = match[2]
    }
    $('settingsError').textContent = ''
}
$('customPort').oninput = () => { $('settingsError').textContent = '' }
$('saveSettings').onclick = async e => {
    e.preventDefault()
    try {
        const next = await call('settings', {
            memoryGb: Number($('memory').value),
            customServerHost: $('customHost').value.trim(),
            customServerPort: $('customPort').value.trim()
        })
        $('settingsDialog').close('save')
        show(next)
        showStatus()
    } catch (err) {
        $('settingsError').textContent = err.message
    }
}
$('uninstall').onclick = async () => {
    $('settingsDialog').close()
    if (!await message('런처를 삭제할까요?', '게임, 싱글플레이 월드, 스크린샷, 설정, 로그인 정보까지 모두 지웁니다. 되돌릴 수 없습니다.', { ok: '모두 삭제' })) return
    try {
        await call('uninstall')
    } catch (e) {
        await message('삭제하지 못했습니다', e.message)
    }
}
$('openLog').onclick = () => call('openLog')
$('play').onclick = async () => {
    $('play').disabled = true
    const on = await call('status').then(() => true, () => false)
    $('play').disabled = false
    if (!on && !await message('서버가 꺼져 있습니다', '지금 시작하면 접속하지 못합니다. 서버가 켜진 뒤에 시작해 주세요.', { ok: '그래도 시작' })) return
    run('play')
}
$('settings').onclick = openSettings
$('folder').onclick = () => call('openFolder')
$('repair').onclick = repair

/* 통합 관리자 탭 (로컬 관리자 저장소가 확인된 PC에서만 표시) */
let appMode = 'play'
let adminData = null
let adminPack = null
let adminWorking = false
let adminEditNoticeId = ''
let adminActiveTab = 'pack'
let releasePollTimer = null

function setAdminFeedback(text, isError = false) {
    const el = $('adminFeedback')
    if (!el) return
    el.textContent = text || ''
    el.className = isError ? 'admin-feedback error' : 'admin-feedback'
}

function setAdminTabState(stateId, textId, text, tone) {
    const el = $(stateId)
    const label = $(textId)
    if (!el || !label) return
    if (!text) {
        el.hidden = true
        el.className = 'admin-tab-state'
        label.textContent = ''
        return
    }
    el.hidden = false
    el.className = tone ? `admin-tab-state ${tone}` : 'admin-tab-state'
    label.textContent = text
}

function setAdminHint(id, text, tone = '') {
    const el = $(id)
    if (!el) return
    el.textContent = text || ''
    el.className = tone ? `admin-action-hint ${tone}` : 'admin-action-hint'
}

function renderPackVersionDiff(entries) {
    const strip = $('adminPackVersions')
    const counts = new Map()
    for (const [, raw] of entries) {
        const val = raw && raw !== '-' ? String(raw) : ''
        if (val) counts.set(val, (counts.get(val) || 0) + 1)
    }
    const hasDiff = counts.size > 1
    if (strip) strip.className = hasDiff ? 'admin-versions has-diff' : 'admin-versions'

    let baseline = ''
    if (hasDiff) {
        let bestCount = 0
        for (const [, raw] of entries) {
            const val = raw && raw !== '-' ? String(raw) : ''
            if (!val) continue
            const c = counts.get(val) || 0
            if (c > bestCount) {
                bestCount = c
                baseline = val
            }
        }
    }

    for (const [cellId, raw] of entries) {
        const cell = $(cellId)
        if (!cell) continue
        const val = raw && raw !== '-' ? String(raw) : ''
        const isDiff = hasDiff && Boolean(val) && val !== baseline
        cell.className = isDiff ? 'admin-version-cell is-diff' : 'admin-version-cell'
    }
}

function scheduleReleasePoll(building) {
    if (releasePollTimer && typeof clearTimeout === 'function') {
        clearTimeout(releasePollTimer)
        releasePollTimer = null
    }
    if (building && appMode === 'admin') {
        releasePollTimer = setTimeout(() => {
            if (appMode === 'admin' && !adminWorking) loadAdminOverview({ keepFeedback: true })
        }, 30000)
    }
}

function switchAppMode(mode) {
    const next = mode === 'admin' && state.isAdmin ? 'admin' : 'play'
    appMode = next
    const isAdminMode = next === 'admin'
    if ($('playHero')) $('playHero').hidden = isAdminMode
    if ($('playNotice')) $('playNotice').hidden = isAdminMode
    if ($('adminView')) $('adminView').hidden = !isAdminMode
    if ($('modePlay')) {
        $('modePlay').className = isAdminMode ? 'mode-btn' : 'mode-btn active'
        $('modePlay').setAttribute('aria-selected', String(!isAdminMode))
    }
    if ($('modeAdmin')) {
        $('modeAdmin').className = isAdminMode ? 'mode-btn active' : 'mode-btn'
        $('modeAdmin').setAttribute('aria-selected', String(isAdminMode))
    }
    if (!isAdminMode) {
        scheduleReleasePoll(false)
    } else {
        switchAdminTab(adminActiveTab)
        loadAdminAll()
    }
}

function switchAdminTab(tab) {
    adminActiveTab = tab
    const tabs = [
        ['pack', 'adminTabPack', 'adminPanePack'],
        ['release', 'adminTabRelease', 'adminPaneRelease'],
        ['notices', 'adminTabNotices', 'adminPaneNotices'],
        ['server', 'adminTabServer', 'adminPaneServer']
    ]
    for (const [key, btnId, paneId] of tabs) {
        const active = key === tab
        const btn = $(btnId)
        const pane = $(paneId)
        if (btn) {
            btn.className = active ? 'admin-tab active' : 'admin-tab'
            btn.setAttribute('aria-selected', String(active))
        }
        if (pane) pane.hidden = !active
    }
}

function resetNoticeEditor() {
    adminEditNoticeId = ''
    if ($('adminNoticeFormTitle')) $('adminNoticeFormTitle').textContent = '새 공지 작성'
    if ($('adminNoticeSaveBtn')) $('adminNoticeSaveBtn').textContent = '공지 등록'
    if ($('adminNoticeCancelEdit')) $('adminNoticeCancelEdit').hidden = true
    if ($('adminNoticeHead')) $('adminNoticeHead').value = ''
    if ($('adminNoticeBody')) $('adminNoticeBody').value = ''
}

function makePackGroup(title, items) {
    if (!items.length) return null
    const wrap = document.createElement('div')
    wrap.className = 'admin-pack-group'
    const h4 = document.createElement('h4')
    h4.textContent = title
    const ul = document.createElement('ul')
    ul.className = 'admin-pack-list'
    ul.append(...items)
    wrap.append(h4, ul)
    return wrap
}

function makePackProblemItem(p) {
    const li = document.createElement('li')
    li.className = 'admin-pack-item bad'
    const row = document.createElement('div')
    row.className = 'admin-pack-item-row'
    const main = document.createElement('div')
    main.className = 'admin-pack-item-main'
    const tag = document.createElement('span')
    tag.className = 'admin-item-tag bad'
    tag.textContent = '문제'
    const span = document.createElement('span')
    span.className = 'admin-pack-problem-text'
    span.textContent = p.text
    main.append(tag, span)
    row.append(main)
    if (p.need) {
        const btn = document.createElement('button')
        btn.type = 'button'
        btn.className = 'admin-btn-sm'
        btn.textContent = '찾아보기'
        btn.onclick = () => call('adminFindMod', p.need).catch(e => setAdminFeedback(e.message, true))
        row.append(btn)
    }
    li.append(row)
    return li
}

function makePackAddedItem(a) {
    const li = document.createElement('li')
    li.className = 'admin-pack-item'
    const row = document.createElement('div')
    row.className = 'admin-pack-item-row'

    const main = document.createElement('div')
    main.className = 'admin-pack-item-main'
    const tag = document.createElement('span')
    tag.className = 'admin-item-tag ok'
    tag.textContent = '추가'
    const name = document.createElement('span')
    name.className = 'admin-pack-item-name'
    name.textContent = a.name
    name.title = a.file
    main.append(tag, name)

    const side = document.createElement('select')
    side.className = 'admin-pack-side'
    side.setAttribute('aria-label', `${a.name}을(를) 넣을 곳`)
    for (const [label, val] of [['서버와 게임', 'server,client'], ['게임만', 'client'], ['서버만', 'server']]) {
        const opt = document.createElement('option')
        opt.textContent = label
        opt.value = val
        side.append(opt)
    }
    side.value = Array.isArray(a.sides) ? a.sides.join() : 'server,client'
    side.onchange = () => runPackAction('모드 대상을 바꾸는 중입니다...', () => call('adminPackNote', { sha1: a.sha1, sides: side.value.split(',') }))

    row.append(main, side)
    li.append(row)

    if (Array.isArray(a.sides) && a.sides.includes('client') && !a.url) {
        if (a.page) {
            const p = document.createElement('p')
            p.className = 'admin-pack-note'
            p.textContent = '재배포를 확인할 수 없어 플레이어가 CurseForge에서 직접 받게 안내됩니다.'
            li.append(p)
        } else {
            const p = document.createElement('p')
            p.className = 'admin-pack-note'
            p.textContent = 'Modrinth에 없는 파일입니다. CurseForge 파일 주소를 넣어 주세요.'
            const urlRow = document.createElement('div')
            urlRow.className = 'admin-pack-url-row'
            const input = document.createElement('input')
            input.className = 'admin-input'
            input.placeholder = 'CurseForge 파일 주소'
            input.setAttribute('aria-label', `${a.name}의 CurseForge 파일 주소`)
            const saveBtn = document.createElement('button')
            saveBtn.type = 'button'
            saveBtn.className = 'admin-btn-soft'
            saveBtn.textContent = '넣기'
            saveBtn.onclick = () => runPackAction('CurseForge 주소를 저장하는 중입니다...', () => call('adminPackNote', { sha1: a.sha1, page: input.value }))
            urlRow.append(input, saveBtn)
            li.append(p, urlRow)
        }
    }
    return li
}

function makePackRemovedItem(r) {
    const li = document.createElement('li')
    li.className = 'admin-pack-item'
    const row = document.createElement('div')
    row.className = 'admin-pack-item-row'
    const main = document.createElement('div')
    main.className = 'admin-pack-item-main'
    const tag = document.createElement('span')
    tag.className = 'admin-item-tag bad'
    tag.textContent = '제외'
    const name = document.createElement('span')
    name.className = 'admin-pack-item-name'
    name.textContent = r.name
    name.title = r.file
    main.append(tag, name)
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'admin-btn-sm'
    btn.textContent = '다시 넣기'
    btn.onclick = () => runPackAction('모드를 되돌리는 중입니다...', () => call('adminPackPutBack', r.file))
    row.append(main, btn)
    li.append(row)
    return li
}

function renderAdminPack(packStatus) {
    adminPack = packStatus
    if (!packStatus) return
    const { added = [], removed = [] } = packStatus.change || {}
    const problems = packStatus.problems || []
    const missingPage = added.some(a => Array.isArray(a.sides) && a.sides.includes('client') && !a.url && !a.page)

    if ($('adminPackLive')) $('adminPackLive').textContent = packStatus.launcher || '-'
    if ($('adminPackClient')) $('adminPackClient').textContent = packStatus.client || '-'
    if ($('adminPackUpdate')) $('adminPackUpdate').textContent = packStatus.update || '-'
    if ($('adminPackServer')) $('adminPackServer').textContent = packStatus.version || '-'
    renderPackVersionDiff([
        ['adminPackMetricLive', packStatus.launcher],
        ['adminPackMetricClient', packStatus.client],
        ['adminPackMetricUpdate', packStatus.update],
        ['adminPackMetricServer', packStatus.version]
    ])

    const badge = $('adminPackBadge')
    if (problems.length > 0 || missingPage) {
        if (badge) { badge.textContent = '확인 필요'; badge.className = 'admin-badge bad' }
        setAdminTabState('adminTabPackState', 'adminTabPackStateText', '확인 필요', 'bad')
    } else if (packStatus.done) {
        if (badge) { badge.textContent = `적용 완료 (${packStatus.version})`; badge.className = 'admin-badge ok' }
        setAdminTabState('adminTabPackState', 'adminTabPackStateText', '', '')
    } else {
        if (badge) { badge.textContent = '적용 필요'; badge.className = 'admin-badge warn' }
        setAdminTabState('adminTabPackState', 'adminTabPackStateText', '적용 필요', 'warn')
    }

    if ($('adminPackWords') && document.activeElement !== $('adminPackWords')) {
        $('adminPackWords').value = packStatus.words ?? ''
    }
    if ($('adminPackRevertBtn')) $('adminPackRevertBtn').hidden = !packStatus.canRevert
    if ($('adminApplyPackBtn')) {
        $('adminApplyPackBtn').disabled = adminWorking || packStatus.done || problems.length > 0 || missingPage
    }

    if (adminWorking) {
        setAdminHint('adminApplyPackHint', '작업을 진행하는 중입니다.')
    } else if (problems.length > 0) {
        setAdminHint('adminApplyPackHint', '위 문제를 먼저 해결해야 적용할 수 있습니다.', 'bad')
    } else if (missingPage) {
        setAdminHint('adminApplyPackHint', 'CurseForge 파일 주소를 모두 넣어야 적용할 수 있습니다.', 'bad')
    } else if (packStatus.done) {
        setAdminHint('adminApplyPackHint', '바뀐 내용이 없어 적용할 것이 없습니다.')
    } else {
        setAdminHint('adminApplyPackHint', '적용 전 ServerDesk에서 마인크래프트 서버를 종료해 주세요.')
    }

    const box = $('adminPackChanges')
    if (box) {
        const groups = [
            makePackGroup('확인이 필요합니다', problems.map(makePackProblemItem)),
            makePackGroup('준비된 새 버전', packStatus.client && packStatus.client !== packStatus.base ? [(() => {
                const li = document.createElement('li')
                li.className = 'admin-pack-item'
                li.textContent = `새 모드팩 버전이 준비되었습니다: ${packStatus.client} (현재 기준 ${packStatus.base})`
                return li
            })()] : []),
            makePackGroup(`추가한 모드 (${added.length})`, added.map(makePackAddedItem)),
            makePackGroup(`뺀 모드 (${removed.length})`, removed.map(makePackRemovedItem))
        ].filter(Boolean)

        if (!groups.length) {
            const empty = document.createElement('div')
            empty.className = 'admin-pack-empty'
            empty.textContent = packStatus.done
                ? '모두 적용되었습니다. 서버와 런처가 같습니다.'
                : '감지된 모드 변경 사항이 없습니다.'
            box.replaceChildren(empty)
        } else {
            box.replaceChildren(...groups)
        }
    }
}

function renderAdminOverview(data) {
    adminData = data
    if ($('adminRepoHint')) {
        $('adminRepoHint').textContent = data.repoSlug || ''
        $('adminRepoHint').title = data.repoSlug || ''
    }

    const list = Array.isArray(data.notices) ? data.notices : []
    if ($('adminNoticeCount')) $('adminNoticeCount').textContent = `${list.length}개`
    const ul = $('adminNoticeList')
    if (ul) {
        if (!list.length) {
            const empty = document.createElement('li')
            empty.className = 'admin-empty'
            empty.textContent = '등록된 공지가 없습니다.'
            ul.replaceChildren(empty)
        } else {
            ul.replaceChildren(...list.map((item, idx) => {
                const li = document.createElement('li')
                li.className = 'admin-list-item'

                const info = document.createElement('div')
                info.className = 'admin-list-info'
                const headRow = document.createElement('div')
                headRow.className = 'admin-list-head-row'
                const head = document.createElement('strong')
                head.textContent = item.head
                head.title = item.head
                headRow.append(head)
                if (idx === 0) {
                    const latest = document.createElement('span')
                    latest.className = 'admin-badge-inline'
                    latest.textContent = '최신'
                    headRow.append(latest)
                }
                info.append(headRow)
                if (item.body) {
                    const preview = document.createElement('span')
                    preview.className = 'admin-list-preview'
                    preview.textContent = item.body.replace(/\s+/g, ' ').trim()
                    info.append(preview)
                }
                const meta = document.createElement('span')
                meta.className = 'admin-list-date'
                meta.textContent = formatNoticeDate(item.createdAt) || '날짜 없음'
                info.append(meta)

                const acts = document.createElement('div')
                acts.className = 'admin-list-actions'
                const editBtn = document.createElement('button')
                editBtn.type = 'button'
                editBtn.textContent = '수정'
                editBtn.onclick = () => {
                    adminEditNoticeId = item.id
                    if ($('adminNoticeFormTitle')) $('adminNoticeFormTitle').textContent = '공지 수정'
                    if ($('adminNoticeSaveBtn')) $('adminNoticeSaveBtn').textContent = '수정 저장'
                    if ($('adminNoticeCancelEdit')) $('adminNoticeCancelEdit').hidden = false
                    if ($('adminNoticeHead')) {
                        $('adminNoticeHead').value = item.head
                        $('adminNoticeHead').focus()
                    }
                    if ($('adminNoticeBody')) $('adminNoticeBody').value = item.body || ''
                }
                const delBtn = document.createElement('button')
                delBtn.type = 'button'
                delBtn.className = 'danger-inline'
                delBtn.textContent = '삭제'
                delBtn.onclick = async () => {
                    if (!await message('공지를 삭제할까요?', `"${item.head}" 공지를 삭제합니다.`, { ok: '삭제' })) return
                    await runAdminAction('공지를 삭제하는 중입니다...', async () => {
                        const res = await call('adminDeleteNotice', { id: item.id })
                        show(res.state)
                        if (adminEditNoticeId === item.id) resetNoticeEditor()
                        await loadAdminOverview({ keepFeedback: true })
                        setAdminFeedback('공지를 삭제했습니다.')
                    })
                }
                acts.append(editBtn, delBtn)
                li.append(info, acts)
                return li
            }))
        }
    }

    const { host, port } = splitHostPort(data.server || '')
    if ($('adminServerCurrent')) $('adminServerCurrent').textContent = data.server ? `현재 주소: ${data.server}` : '설정된 서버 주소가 없습니다.'
    if ($('adminServerHost') && document.activeElement !== $('adminServerHost')) $('adminServerHost').value = host
    if ($('adminServerPort') && document.activeElement !== $('adminServerPort')) $('adminServerPort').value = port === '25565' ? '' : port

    const ln = data.launcher || {}
    const lnBadge = $('adminLauncherBadge')
    if (ln.building) {
        if (lnBadge) { lnBadge.textContent = '빌드 중'; lnBadge.className = 'admin-badge warn' }
        setAdminTabState('adminTabReleaseState', 'adminTabReleaseStateText', '빌드 중', 'warn')
    } else if (ln.failed) {
        if (lnBadge) { lnBadge.textContent = '빌드 실패'; lnBadge.className = 'admin-badge bad' }
        setAdminTabState('adminTabReleaseState', 'adminTabReleaseStateText', '빌드 실패', 'bad')
    } else if (ln.changed) {
        if (lnBadge) { lnBadge.textContent = '배포 가능'; lnBadge.className = 'admin-badge warn' }
        setAdminTabState('adminTabReleaseState', 'adminTabReleaseStateText', '배포 가능', 'warn')
    } else {
        if (lnBadge) { lnBadge.textContent = '최신'; lnBadge.className = 'admin-badge ok' }
        setAdminTabState('adminTabReleaseState', 'adminTabReleaseStateText', '', '')
    }

    if ($('adminLauncherSummary')) {
        $('adminLauncherSummary').textContent = ln.error
            ? `GitHub 확인 실패: ${ln.error}`
            : ln.building ? `현재 v${ln.version || '-'} | 새 런처 설치 파일을 GitHub에서 빌드하는 중입니다.`
            : ln.failed ? `현재 v${ln.version || '-'} | 최근 빌드가 실패했습니다. Actions 로그를 확인해 주세요.`
            : ln.changed ? `현재 v${ln.version || '-'} | main 브랜치에 배포할 새 변경 사항이 있습니다.`
            : `현재 v${ln.version || '-'} | 최신 버전이 배포되어 있습니다.`
    }
    if ($('adminReleaseLauncherBtn')) {
        $('adminReleaseLauncherBtn').disabled = adminWorking || Boolean(ln.building) || (!ln.changed && !ln.failed)
    }
    if (adminWorking) {
        setAdminHint('adminReleaseLauncherHint', '작업을 진행하는 중입니다.')
    } else if (ln.building) {
        setAdminHint('adminReleaseLauncherHint', '지금 빌드하는 중이라 끝난 뒤 다시 배포할 수 있습니다.', 'warn')
    } else if (!ln.changed && !ln.failed) {
        setAdminHint('adminReleaseLauncherHint', ln.error ? 'GitHub 상태를 확인하지 못해 배포할 수 없습니다.' : '새로 배포할 변경 사항이 없습니다.')
    } else if (ln.failed) {
        setAdminHint('adminReleaseLauncherHint', '로그를 확인한 뒤 다시 배포할 수 있습니다.', 'bad')
    } else {
        setAdminHint('adminReleaseLauncherHint', '새 버전 태그를 올려 자동 빌드를 시작합니다.')
    }
    setAdminHint('adminNoticeSaveHint', adminWorking ? '작업을 진행하는 중입니다.' : '')
    scheduleReleasePoll(Boolean(ln.building))

    const pk = data.pack || {}
    if (!adminPack) {
        if ($('adminPackLive')) $('adminPackLive').textContent = pk.liveVersion || '-'
        if ($('adminPackClient')) $('adminPackClient').textContent = pk.clientVersion || '-'
        if ($('adminPackUpdate')) $('adminPackUpdate').textContent = pk.updateVersion || '-'
        if ($('adminPackServer')) $('adminPackServer').textContent = pk.serverVersion || '-'
        renderPackVersionDiff([
            ['adminPackMetricLive', pk.liveVersion],
            ['adminPackMetricClient', pk.clientVersion],
            ['adminPackMetricUpdate', pk.updateVersion],
            ['adminPackMetricServer', pk.serverVersion]
        ])
        if ($('adminPackBadge')) $('adminPackBadge').textContent = pk.liveVersion || '미확인'
        if ($('adminApplyPackBtn')) $('adminApplyPackBtn').disabled = adminWorking || !pk.hasPackTools
        if (!pk.hasPackTools) {
            setAdminHint('adminApplyPackHint', '모드팩 배포 도구를 찾을 수 없어 적용할 수 없습니다.', 'bad')
        }
    }

    const pathsList = $('adminPathsList')
    if (pathsList && data.paths) {
        const items = [
            ['mods', '모드팩 폴더 (추가/제거 jar)'],
            ['client', '클라이언트 zip 폴더'],
            ['update', '서버 업데이트 폴더'],
            ['server', '마인크래프트 서버 폴더'],
            ['backups', '월드 백업 폴더'],
            ['repo', '런처 Git 저장소']
        ]
        pathsList.replaceChildren(...items.map(([key, label]) => {
            const li = document.createElement('li')
            li.className = 'admin-path-item'
            const meta = document.createElement('div')
            meta.className = 'admin-path-meta'
            const title = document.createElement('strong')
            title.textContent = label
            const pathSpan = document.createElement('span')
            pathSpan.textContent = data.paths[key] || '-'
            pathSpan.title = data.paths[key] || ''
            meta.append(title, pathSpan)
            const btn = document.createElement('button')
            btn.type = 'button'
            btn.className = 'admin-btn-sm'
            btn.textContent = '열기'
            btn.onclick = () => call('adminOpenDir', key).catch(e => setAdminFeedback(e.message, true))
            li.append(meta, btn)
            return li
        }))
    }
}

async function loadAdminOverview({ keepFeedback = false } = {}) {
    if (!keepFeedback) setAdminFeedback('관리자 정보를 불러오는 중입니다...')
    try {
        const data = await call('adminOverview')
        renderAdminOverview(data)
        if (!keepFeedback) setAdminFeedback('')
        return data
    } catch (e) {
        setAdminFeedback(e.message, true)
        return null
    }
}

async function loadAdminPack({ keepFeedback = false } = {}) {
    try {
        const next = await call('adminPackStatus')
        renderAdminPack(next)
        if (!keepFeedback) setAdminFeedback('')
        return next
    } catch (e) {
        if ($('adminPackBadge')) {
            $('adminPackBadge').textContent = '확인 실패'
            $('adminPackBadge').className = 'admin-badge bad'
        }
        setAdminTabState('adminTabPackState', 'adminTabPackStateText', '확인 필요', 'bad')
        setAdminFeedback(e.message, true)
        return null
    }
}

async function loadAdminAll() {
    setAdminFeedback('관리자 정보를 불러오는 중입니다...')
    const [overview, pack] = await Promise.all([
        loadAdminOverview({ keepFeedback: true }),
        loadAdminPack({ keepFeedback: true })
    ])
    if (overview && pack) setAdminFeedback('')
}

function setAdminButtonsDisabled(disabled) {
    const ids = [
        'adminRefreshBtn', 'adminNoticeSaveBtn', 'adminServerSaveBtn', 'adminReleaseLauncherBtn',
        'adminApplyPackBtn', 'adminPackCheckBtn', 'adminPackRevertBtn'
    ]
    for (const id of ids) if ($(id)) $(id).disabled = disabled
    if (disabled) {
        setAdminHint('adminApplyPackHint', '작업을 진행하는 중입니다.')
        setAdminHint('adminReleaseLauncherHint', '작업을 진행하는 중입니다.')
        setAdminHint('adminNoticeSaveHint', '작업을 진행하는 중입니다.')
    }
}

async function runAdminAction(label, fn) {
    if (adminWorking) return
    adminWorking = true
    setAdminFeedback(label)
    setAdminButtonsDisabled(true)
    try {
        await fn()
    } catch (e) {
        setAdminFeedback(e.message, true)
    } finally {
        adminWorking = false
        setAdminButtonsDisabled(false)
        if (adminData) renderAdminOverview(adminData)
        if (adminPack) renderAdminPack(adminPack)
    }
}

async function runPackAction(label, fn) {
    await runAdminAction(label, async () => {
        const next = await fn()
        renderAdminPack(next)
        setAdminFeedback('')
    })
}

if (window.launcher.onAdminStatus) {
    window.launcher.onAdminStatus(text => setAdminFeedback(text))
}

if ($('modePlay')) $('modePlay').onclick = () => switchAppMode('play')
if ($('modeAdmin')) $('modeAdmin').onclick = () => switchAppMode('admin')
if ($('adminRefreshBtn')) $('adminRefreshBtn').onclick = () => loadAdminAll()
if ($('adminTabPack')) $('adminTabPack').onclick = () => switchAdminTab('pack')
if ($('adminTabRelease')) $('adminTabRelease').onclick = () => switchAdminTab('release')
if ($('adminTabNotices')) $('adminTabNotices').onclick = () => switchAdminTab('notices')
if ($('adminTabServer')) $('adminTabServer').onclick = () => switchAdminTab('server')
if ($('adminNoticeCancelEdit')) $('adminNoticeCancelEdit').onclick = resetNoticeEditor

if ($('adminServerHost')) {
    $('adminServerHost').oninput = () => {
        const match = $('adminServerHost').value.match(/^([^:\s]+):(\d{1,5})$/)
        if (match) {
            $('adminServerHost').value = match[1]
            $('adminServerPort').value = match[2]
        }
    }
}

if ($('adminNoticeSaveBtn')) {
    $('adminNoticeSaveBtn').onclick = async () => {
        const head = $('adminNoticeHead').value.trim()
        const body = $('adminNoticeBody').value.trim()
        if (!head) { setAdminFeedback('공지 제목을 입력해 주세요.', true); return }
        await runAdminAction(adminEditNoticeId ? '공지를 수정하는 중입니다...' : '공지를 등록하는 중입니다...', async () => {
            const res = adminEditNoticeId
                ? await call('adminUpdateNotice', { id: adminEditNoticeId, head, body })
                : await call('adminCreateNotice', { head, body })
            show(res.state)
            resetNoticeEditor()
            await loadAdminOverview({ keepFeedback: true })
            setAdminFeedback('공지를 반영했습니다.')
        })
    }
}

if ($('adminServerSaveBtn')) {
    $('adminServerSaveBtn').onclick = async () => {
        const host = $('adminServerHost').value.trim()
        const port = $('adminServerPort').value.trim()
        if (!host) { setAdminFeedback('서버 IP 또는 도메인을 입력해 주세요.', true); return }
        await runAdminAction('서버 주소를 저장하는 중입니다...', async () => {
            const res = await call('adminSetServer', { host, port })
            show(res.state)
            showStatus()
            await loadAdminOverview({ keepFeedback: true })
            setAdminFeedback(`서버 주소를 ${res.address}로 저장했습니다.`)
        })
    }
}

if ($('adminReleaseLauncherBtn')) {
    $('adminReleaseLauncherBtn').onclick = async () => {
        if (!await message('런처 새 버전을 배포할까요?', 'GitHub에 새 버전 태그를 올려 자동 빌드를 시작합니다. 이미 설치한 플레이어는 다음 실행 시 자동으로 업데이트됩니다.', { ok: '배포' })) return
        await runAdminAction('런처 릴리스 태그를 만드는 중입니다...', async () => {
            const { version } = await call('adminReleaseLauncher')
            await loadAdminOverview({ keepFeedback: true })
            setAdminFeedback(`런처 v${version} 배포를 시작했습니다. 약 3분 뒤 릴리스가 완료됩니다.`)
        })
    }
}

if ($('adminOpenReleasesBtn')) {
    $('adminOpenReleasesBtn').onclick = () => call('adminOpenRepoLink', 'releases').catch(e => setAdminFeedback(e.message, true))
}
if ($('adminOpenActionsBtn')) {
    $('adminOpenActionsBtn').onclick = () => call('adminOpenRepoLink', 'actions').catch(e => setAdminFeedback(e.message, true))
}
if ($('adminOpenPackBtn')) {
    $('adminOpenPackBtn').onclick = () => call('adminOpenPackDir').catch(e => setAdminFeedback(e.message, true))
}
if ($('adminPackCheckBtn')) {
    $('adminPackCheckBtn').onclick = () => runPackAction('바뀐 모드를 확인하는 중입니다...', () => call('adminPackStatus'))
}
if ($('adminPackRevertBtn')) {
    $('adminPackRevertBtn').onclick = async () => {
        if (!await message('이전 모드로 되돌릴까요?', '모드팩 폴더가 마지막 적용 전 상태로 돌아갑니다. 확인 후 적용을 눌러야 서버와 런처에도 반영됩니다.', { ok: '되돌리기' })) return
        await runAdminAction('이전 모드로 되돌리는 중입니다...', async () => {
            renderAdminPack(await call('adminPackRevert'))
            setAdminFeedback('이전 모드 목록으로 되돌렸습니다. 적용을 눌러 반영해 주세요.')
        })
    }
}
if ($('adminApplyPackBtn')) {
    $('adminApplyPackBtn').onclick = async () => {
        const cur = adminPack || await call('adminPackStatus').catch(() => null)
        const lines = ['ServerDesk에서 마인크래프트 서버와 게임을 먼저 종료해 주세요.']
        if (cur?.modsChanged) lines.push('모드가 바뀌어 월드는 먼저 "월드 백업" 폴더에 복사해 둡니다.')
        if (cur?.lost?.length) lines.push(`빠지는 모드의 블록과 아이템은 월드에서 사라집니다: ${cur.lost.join(', ')}`)
        if (!await message('서버와 런처에 적용할까요?', lines.join('\n'), { ok: '적용 및 게시' })) return

        const words = $('adminPackWords') ? $('adminPackWords').value : (cur?.words ?? '')
        await runAdminAction('모드팩을 적용하고 게시하는 중입니다...', async () => {
            const next = await call('adminApplyPack', { words })
            renderAdminPack(next)
            await loadAdminOverview({ keepFeedback: true })
            const droppedMsg = next?.dropped?.length ? `\n새 버전에 이미 들어 있어 원본을 사용합니다: ${next.dropped.join(', ')}` : ''
            setAdminFeedback(`모드팩 적용과 게시를 완료했습니다.${droppedMsg}`)
        })
    }
}

async function showStatus() {
    const el = $('server')
    try {
        const s = await call('status')
        $('serverState').textContent = '서버 온라인'
        $('serverDetail').textContent = `${s.online} / ${s.max}명`
        el.title = s.server ? `${s.server} (다시 확인)` : '다시 확인'
        el.className = 'on'
        serverOff = false
    } catch {
        $('serverState').textContent = '서버 오프라인'
        $('serverDetail').textContent = '다시 확인'
        el.title = state.effectiveServer ? `${state.effectiveServer} (다시 확인)` : '다시 확인'
        el.className = ''
        serverOff = true
    }
    showPlayHint()
}

(async () => {
    show(await call('state'))
    try {
        show(await call('refresh'))
    } catch (e) {
        showNotice(e.message)
    }
    await showStatus()
    $('server').onclick = () => { $('serverState').textContent = '서버 확인 중'; $('serverDetail').textContent = ''; showStatus() }
    window.onfocus = () => {
        showStatus()
        if (appMode === 'admin' && adminActiveTab === 'pack' && !adminWorking && !document.activeElement?.closest?.('#adminPackChanges')) {
            loadAdminPack({ keepFeedback: true })
        }
    }
    setInterval(showStatus, 60000)
    setInterval(() => call('notice').then(showNotice, () => {}), 5 * 60000)
})()
