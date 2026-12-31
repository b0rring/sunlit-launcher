const $ = id => document.getElementById(id)
const mb = n => `${Math.round(n / 1048576).toLocaleString()}MB`
let state = {}
let started = 0
let historyExpanded = true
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
    if ($('adminBtn')) $('adminBtn').hidden = !state.isAdmin
    if (name && name !== before) showHead(name)
    $('version').textContent = state.packVersion ?? ''
    showNotice(Array.isArray(state.notices) && state.notices.length ? state.notices : state.notice)
    $('playSub').textContent = !state.installed ? '처음 실행 시 모드를 설치합니다.'
        : packIsOld() ? `${state.packVersion} 업데이트 후 시작`
        : state.autoConnect ? '서버에 바로 접속합니다.' : ''
    showUpdate()
}

/* 업데이트: 새 런처, 새 모드팩 순서로 버튼 하나에 보여 준다. */

let readyLauncher = '', updateText = ''
const packIsOld = () => Boolean(state.installed && state.packVersion && state.installed !== state.packVersion)

function showUpdate() {
    $('launcherVersion').textContent = updateText || `런처 ${state.launcherVersion}`
    $('update').textContent = readyLauncher ? `런처 ${readyLauncher} 업데이트` : packIsOld() ? '모드팩 업데이트' : '업데이트 확인'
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

function renderNoticeHistory(older) {
    const wrap = $('noticeHistoryWrap')
    const list = $('noticeHistory')
    if (!older.length) {
        wrap.hidden = true
        list.replaceChildren()
        return
    }
    wrap.hidden = false
    $('noticeHistoryCount').textContent = `${older.length}개`
    $('noticeHistoryToggle').setAttribute('aria-expanded', String(historyExpanded))
    list.hidden = !historyExpanded
    list.replaceChildren(...older.map(item => {
        const li = document.createElement('li')
        const btn = document.createElement('button')
        btn.type = 'button'
        btn.className = 'notice-item-btn'
        btn.setAttribute('aria-expanded', 'false')

        const head = document.createElement('span')
        head.className = 'notice-item-head'
        head.textContent = item.head

        const date = document.createElement('span')
        date.className = 'notice-item-date'
        date.textContent = formatNoticeDate(item.createdAt, true)

        btn.append(head, date)

        const body = document.createElement('p')
        body.className = 'notice-item-body'
        body.textContent = item.body || '추가 내용 없음'
        body.hidden = true

        btn.onclick = () => {
            const open = body.hidden
            body.hidden = !open
            btn.setAttribute('aria-expanded', String(open))
        }

        li.append(btn, body)
        return li
    }))
}

$('noticeHistoryToggle').onclick = () => {
    historyExpanded = !historyExpanded
    $('noticeHistoryToggle').setAttribute('aria-expanded', String(historyExpanded))
    $('noticeHistory').hidden = !historyExpanded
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
        renderNoticeHistory([])
        return
    }
    const [latest, ...older] = list
    $('noticeHead').textContent = latest.head
    $('notice').textContent = latest.body ?? ''
    $('noticeDate').textContent = formatNoticeDate(latest.createdAt)
    if (allBtn) {
        const isPlainTextError = typeof input === 'string'
        allBtn.hidden = isPlainTextError
        allBtn.textContent = older.length ? `전체 공지 (${list.length})` : '이전 공지'
    }
    renderNoticeHistory(older)
}

function setBusy(on) {
    for (const id of ['play', 'settings', 'repair', 'login', 'account', 'update', 'adminBtn']) {
        if ($(id)) $(id).disabled = on
    }
    $('play').setAttribute('aria-busy', on)
    $('playTitle').textContent = on ? '준비 중' : '플레이'
    if (!on) $('bar').hidden = true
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
    $('autoConnect').checked = state.autoConnect
    const { host, port } = splitHostPort(state.customServer)
    $('customHost').value = host
    $('customPort').value = port === '25565' ? '' : port
    $('defaultServerHint').textContent = state.server ? `기본: ${state.server}` : ''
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
$('logout').onclick = () => { $('accountMenu').hidePopover(); changeAccount('logout') }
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
            autoConnect: $('autoConnect').checked,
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
    if (state.autoConnect) {
        $('play').disabled = true
        const on = await call('status').then(() => true, () => false)
        $('play').disabled = false
        if (!on && !await message('서버가 꺼져 있습니다', '지금 시작하면 접속하지 못합니다. 서버가 켜진 뒤에 시작해 주세요.', { ok: '그래도 시작' })) return
    }
    run('play')
}
$('settings').onclick = openSettings
$('folder').onclick = () => call('openFolder')
$('repair').onclick = repair

/* 관리자 전용 패널 (로컬 관리자 환경에서만 표시) */
let adminData = null
let adminEditNoticeId = ''
let adminActiveTab = 'notices'

function setAdminFeedback(text, isError = false) {
    const el = $('adminFeedback')
    if (!el) return
    el.textContent = text || ''
    el.className = isError ? 'admin-feedback error' : 'admin-feedback'
}

function switchAdminTab(tab) {
    adminActiveTab = tab
    const tabs = [
        ['notices', 'adminTabNotices', 'adminPaneNotices'],
        ['server', 'adminTabServer', 'adminPaneServer'],
        ['publish', 'adminTabPublish', 'adminPanePublish']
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

function renderAdminOverview(data) {
    adminData = data
    if ($('adminRepoHint')) $('adminRepoHint').textContent = data.repoSlug || ''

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
                const head = document.createElement('strong')
                head.textContent = idx === 0 ? `[최신] ${item.head}` : item.head
                const meta = document.createElement('span')
                meta.className = 'admin-sub'
                meta.textContent = formatNoticeDate(item.createdAt) || '날짜 없음'
                info.append(head, meta)

                const acts = document.createElement('div')
                acts.className = 'admin-list-actions'
                const editBtn = document.createElement('button')
                editBtn.type = 'button'
                editBtn.textContent = '수정'
                editBtn.onclick = () => {
                    adminEditNoticeId = item.id
                    $('adminNoticeFormTitle').textContent = '공지 수정'
                    $('adminNoticeSaveBtn').textContent = '수정 저장'
                    $('adminNoticeCancelEdit').hidden = false
                    $('adminNoticeHead').value = item.head
                    $('adminNoticeBody').value = item.body || ''
                    $('adminNoticeHead').focus()
                }
                const delBtn = document.createElement('button')
                delBtn.type = 'button'
                delBtn.className = 'danger-inline'
                delBtn.textContent = '삭제'
                delBtn.onclick = async () => {
                    if (!await message('공지를 삭제할까요?', `"${item.head}" 공지를 삭제합니다.`, { ok: '삭제' })) return
                    await runAdminAction('공지 삭제 중', async () => {
                        const res = await call('adminDeleteNotice', { id: item.id })
                        show(res.state)
                        if (adminEditNoticeId === item.id) resetNoticeEditor()
                        await loadAdminOverview()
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
    if ($('adminServerCurrent')) $('adminServerCurrent').textContent = data.server ? `현재 배포 주소: ${data.server}` : '설정된 서버 주소가 없습니다.'
    if ($('adminServerHost')) $('adminServerHost').value = host
    if ($('adminServerPort')) $('adminServerPort').value = port === '25565' ? '' : port

    const ln = data.launcher || {}
    if ($('adminLauncherBadge')) {
        $('adminLauncherBadge').textContent = ln.building ? '빌드 중'
            : ln.failed ? '빌드 실패'
            : ln.changed ? '배포 가능'
            : '최신'
    }
    if ($('adminLauncherSummary')) {
        $('adminLauncherSummary').textContent = ln.error
            ? `GitHub 확인 실패: ${ln.error}`
            : `최신 릴리스 v${ln.version || '-'} | ${ln.changed ? 'main에 새 변경 사항이 있습니다.' : '배포할 변경 사항이 없습니다.'}`
    }
    if ($('adminReleaseLauncherBtn')) {
        $('adminReleaseLauncherBtn').disabled = Boolean(ln.building)
    }

    const pk = data.pack || {}
    if ($('adminPackBadge')) $('adminPackBadge').textContent = pk.liveVersion || '미확인'
    if ($('adminPackSummary')) {
        const parts = []
        if (pk.liveVersion) parts.push(`런처: ${pk.liveVersion}`)
        if (pk.clientVersion) parts.push(`client zip: ${pk.clientVersion}`)
        if (pk.serverVersion) parts.push(`서버: ${pk.serverVersion}`)
        $('adminPackSummary').textContent = parts.join(' | ') || '로컬 모드팩 정보를 찾을 수 없습니다.'
    }
    if ($('adminApplyPackBtn')) {
        $('adminApplyPackBtn').disabled = !pk.hasPackTools
    }
}

async function loadAdminOverview() {
    setAdminFeedback('불러오는 중...')
    try {
        const data = await call('adminOverview')
        renderAdminOverview(data)
        setAdminFeedback('')
    } catch (e) {
        setAdminFeedback(e.message, true)
    }
}

async function runAdminAction(label, fn) {
    setAdminFeedback(label)
    const buttons = ['adminRefreshBtn', 'adminNoticeSaveBtn', 'adminServerSaveBtn', 'adminReleaseLauncherBtn', 'adminApplyPackBtn']
    for (const id of buttons) if ($(id)) $(id).disabled = true
    try {
        await fn()
    } catch (e) {
        setAdminFeedback(e.message, true)
    } finally {
        for (const id of buttons) if ($(id)) $(id).disabled = false
        if (adminData) renderAdminOverview(adminData)
    }
}

if (window.launcher.onAdminStatus) {
    window.launcher.onAdminStatus(text => setAdminFeedback(text))
}

if ($('adminBtn')) {
    $('adminBtn').onclick = async () => {
        resetNoticeEditor()
        switchAdminTab(adminActiveTab)
        $('adminDialog').showModal()
        await loadAdminOverview()
    }
}
if ($('adminCloseBtn')) $('adminCloseBtn').onclick = () => $('adminDialog').close()
if ($('adminRefreshBtn')) $('adminRefreshBtn').onclick = () => loadAdminOverview()
if ($('adminTabNotices')) $('adminTabNotices').onclick = () => switchAdminTab('notices')
if ($('adminTabServer')) $('adminTabServer').onclick = () => switchAdminTab('server')
if ($('adminTabPublish')) $('adminTabPublish').onclick = () => switchAdminTab('publish')
if ($('adminNoticeCancelEdit')) $('adminNoticeCancelEdit').onclick = resetNoticeEditor

if ($('adminNoticeSaveBtn')) {
    $('adminNoticeSaveBtn').onclick = async () => {
        const head = $('adminNoticeHead').value.trim()
        const body = $('adminNoticeBody').value.trim()
        if (!head) { setAdminFeedback('공지 제목을 입력해 주세요.', true); return }
        await runAdminAction(adminEditNoticeId ? '공지 수정 중...' : '공지 등록 중...', async () => {
            const res = adminEditNoticeId
                ? await call('adminUpdateNotice', { id: adminEditNoticeId, head, body })
                : await call('adminCreateNotice', { head, body })
            show(res.state)
            resetNoticeEditor()
            await loadAdminOverview()
            setAdminFeedback('공지가 반영되었습니다.')
        })
    }
}

if ($('adminServerSaveBtn')) {
    $('adminServerSaveBtn').onclick = async () => {
        const host = $('adminServerHost').value.trim()
        const port = $('adminServerPort').value.trim()
        if (!host) { setAdminFeedback('서버 IP 또는 도메인을 입력해 주세요.', true); return }
        await runAdminAction('서버 주소 저장 중...', async () => {
            const res = await call('adminSetServer', { host, port })
            show(res.state)
            showStatus()
            await loadAdminOverview()
            setAdminFeedback(`서버 주소를 ${res.address}로 저장했습니다.`)
        })
    }
}

if ($('adminReleaseLauncherBtn')) {
    $('adminReleaseLauncherBtn').onclick = async () => {
        if (!await message('런처 새 버전을 배포할까요?', 'GitHub에 새 버전 태그를 올려 자동 빌드를 시작합니다.', { ok: '배포' })) return
        await runAdminAction('런처 릴리스 태그 생성 중...', async () => {
            const { version } = await call('adminReleaseLauncher')
            await loadAdminOverview()
            setAdminFeedback(`런처 v${version} 배포를 시작했습니다.`)
        })
    }
}

if ($('adminOpenPackBtn')) {
    $('adminOpenPackBtn').onclick = () => call('adminOpenPackDir').catch(e => setAdminFeedback(e.message, true))
}

if ($('adminApplyPackBtn')) {
    $('adminApplyPackBtn').onclick = async () => {
        if (!await message('모드팩을 적용하고 게시할까요?', '서버와 게임이 꺼져 있는지 확인한 뒤 모드팩을 반영하고 런처에 게시합니다.', { ok: '적용 및 게시' })) return
        await runAdminAction('모드팩 상태 확인 중...', async () => {
            const status = await call('adminPackStatus')
            await call('adminApplyPack', { words: status.words })
            await loadAdminOverview()
            setAdminFeedback('모드팩 적용 및 게시를 완료했습니다.')
        })
    }
}

async function showStatus() {
    const el = $('server')
    try {
        const s = await call('status')
        el.textContent = `서버 켜짐, ${s.online} / ${s.max}명`
        el.title = s.server ? `${s.server} (다시 확인)` : '다시 확인'
        el.className = 'on'
    } catch {
        el.textContent = '서버 꺼짐'
        el.title = state.effectiveServer ? `${state.effectiveServer} (다시 확인)` : '다시 확인'
        el.className = ''
    }
}

(async () => {
    show(await call('state'))
    try {
        show(await call('refresh'))
    } catch (e) {
        showNotice(e.message)
    }
    await showStatus()
    $('server').onclick = () => { $('server').textContent = '서버 확인 중'; showStatus() }
    window.onfocus = showStatus
    setInterval(showStatus, 60000)
    setInterval(() => call('notice').then(showNotice, () => {}), 5 * 60000)
})()
