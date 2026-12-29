const $ = id => document.getElementById(id)
const mb = n => `${Math.round(n / 1048576).toLocaleString()}MB`
let state = {}
let started = 0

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
    if (name && name !== before) showHead(name)
    $('version').textContent = state.packVersion ?? ''
    $('launcherVersion').textContent = `런처 ${state.launcherVersion}`
    showNotice(state.notice)
    $('playSub').textContent = !state.installed ? '처음엔 모드를 설치해요'
        : '업데이트 후 시작'
}

// 공지 첫 줄은 제목, 나머지는 본문.
function showNotice(text) {
    const [head, ...body] = (text || '새 공지가 없어요.').trim().split('\n')
    $('noticeHead').textContent = head
    $('notice').textContent = body.join('\n').trim()
}

function setBusy(on) {
    for (const id of ['play', 'settings', 'repair', 'login', 'account', 'update']) $(id).disabled = on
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
            text += left < 60 ? ', 곧 끝나요' : `, 약 ${Math.ceil(left / 60)}분 남음`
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
            if (!left.includes(li.dataset.file)) li.querySelector('button')?.replaceWith('받았어요')
        }
        if (!left.length && dialog.open) dialog.close('ok')
    }
}

async function play() {
    let again
    do {
        again = false
        setBusy(true)
        started = 0
        try {
            const res = await call('play')
            if (res.manual) {
                setBusy(false)
                const closed = message(`모드 ${res.manual.length}개를 직접 받아 주세요`,
                    '받은 파일을 다운로드 폴더에 두면 자동으로 설치해요.',
                    { ok: '다 받았어요', manual: res.manual })
                await watchManual(closed).catch(() => {}) // 실패하면 "다 받았어요" 버튼으로 잇는다
                again = await closed
            } else if (res.launched === 'official') {
                await message('공식 런처에서 플레이를 눌러 주세요', '"Sunriffle" 프로필을 고르면 돼요.')
            }
        } catch (e) {
            setBusy(false)
            again = await message('시작하지 못했어요', e.message, { ok: '다시 시도', log: true })
        }
    } while (again)
    setBusy(false)
    show(await call('state'))
}

async function repair() {
    if (!await message('파일을 복구할까요?', '모드 설정은 기본값으로 돌아가요. 월드와 스크린샷은 그대로예요.', { ok: '복구' })) return
    try {
        await call('repair')
        await play()
    } catch (e) {
        await message('복구하지 못했어요', e.message, { log: true })
    }
}

function openSettings() {
    $('memory').max = state.maxGb
    $('memory').value = state.memoryGb
    $('memoryOut').textContent = `${state.memoryGb}GB`
    $('autoConnect').checked = state.autoConnect
    $('settingsDialog').returnValue = ''
    $('settingsDialog').showModal()
}

async function changeAccount(name) {
    $('login').disabled = true
    try {
        show(await call(name))
    } catch (e) {
        await message('로그인하지 못했어요', e.message, { log: true })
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

window.launcher.onUpdate(version => {
    $('update').textContent = `런처 ${version} 업데이트`
    $('update').hidden = false
})
$('update').onclick = () => call('installUpdate')
$('login').onclick = () => changeAccount('login')
$('logout').onclick = () => { $('accountMenu').hidePopover(); changeAccount('logout') }
$('memory').oninput = () => { $('memoryOut').textContent = `${$('memory').value}GB` }
$('settingsDialog').addEventListener('close', async () => {
    if ($('settingsDialog').returnValue !== 'save') return
    show(await call('settings', { memoryGb: Number($('memory').value), autoConnect: $('autoConnect').checked }))
})
$('openLog').onclick = () => call('openLog')
$('play').onclick = play
$('settings').onclick = openSettings
$('folder').onclick = () => call('openFolder')
$('repair').onclick = repair

async function showStatus() {
    const el = $('server')
    if (!state.hasServer) { el.textContent = '서버 준비 중'; return }
    try {
        const s = await call('status')
        el.textContent = `접속 ${s.online} / ${s.max}명`
        el.className = 'on'
    } catch {
        el.textContent = '서버 꺼짐'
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
    setInterval(showStatus, 60000)
    setInterval(async () => showNotice(await call('notice')), 5 * 60000)
})()
