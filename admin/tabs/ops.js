;(() => {
    const { $, make, call, say, toast, ask, state } = window.AdminShared

    const DURATION_PRESETS = [3, 5, 8, 15, 30]
    const ACCENT_SWATCHES = [
        { hex: '#FFC94D', rgb: 0xFFC94D, name: '금빛' },
        { hex: '#7FE0C8', rgb: 0x7FE0C8, name: '민트' },
        { hex: '#8FD3FF', rgb: 0x8FD3FF, name: '하늘' },
        { hex: '#FF9FCF', rgb: 0xFF9FCF, name: '분홍' },
        { hex: '#B9E4A0', rgb: 0xB9E4A0, name: '연두' },
        { hex: '#FFA08C', rgb: 0xFFA08C, name: '코랄' },
        { hex: '#C9A7FF', rgb: 0xC9A7FF, name: '보라' },
        { hex: '#F6F4EA', rgb: 0xF6F4EA, name: '아이보리' }
    ]
    const TEMPLATES = {
        maintenance: { title: '서버 점검 안내', subtitle: '잠시 후 서버 점검을 진행합니다. 안전한 곳에 이동해 주세요.', sec: 15, rgb: 0xFFA08C },
        restart: { title: '서버 재시작 안내', subtitle: '잠시 후 서버를 재시작합니다. 재시작 후 다시 접속해 주세요.', sec: 10, rgb: 0xFFC94D },
        event: { title: '이벤트가 시작되었습니다', subtitle: '채팅과 우편함을 확인해 주세요.', sec: 8, rgb: 0x7FE0C8 }
    }

    let selectedDur = 8
    let selectedSwatch = ACCENT_SWATCHES[0]
    let sendingAnn = false
    let notices = []
    let editingNoticeId = null
    let noticeWorking = false
    let playersData = { connected: false, players: [], onlineCount: 0, maxPlayers: 0 }

    function isConsoleFallbackMode() {
        const srv = state.proc?.server
        return Boolean(srv?.canSendCommand && !state.metrics?.connected)
    }

    function updateAnnounceUi() {
        const title = $('annTitle').value.replace(/[\r\n]/g, ' ').trim()
        const sub = $('annSubtitle').value.replace(/[\r\n]/g, ' ').trim()
        $('annTitleCount').textContent = `${$('annTitle').value.length} / 120`
        $('annSubCount').textContent = `${$('annSubtitle').value.length} / 240`

        const srv = state.proc?.server
        const bridgeOn = Boolean(state.metrics?.connected)
        const fallback = isConsoleFallbackMode()
        const canSend = bridgeOn || fallback

        const effectiveHex = fallback ? '#FFC94D' : selectedSwatch.hex
        $('annPreviewCard').style.setProperty('--ann-accent', effectiveHex)
        $('annPreviewTitle').textContent = title || '여기에 큰 제목이 표시됩니다'
        $('annPreviewSub').textContent = sub
        $('annPreviewSub').hidden = !sub

        const badge = $('announceModeBadge')
        if (bridgeOn) {
            badge.hidden = false
            badge.className = 'mode-pill ok'
            badge.textContent = '브리지 연결됨'
        } else if (fallback) {
            badge.hidden = false
            badge.className = 'mode-pill'
            badge.textContent = '콘솔 호환 모드 (기본 색상/소리/디스코드 고정)'
        } else {
            badge.hidden = true
        }

        $('annSound').disabled = fallback
        $('annDiscord').disabled = fallback
        document.querySelectorAll('#annColorSwatches .swatch-btn').forEach(b => { b.disabled = fallback })

        if (!canSend) {
            const msg = srv?.status === 'external'
                ? '외부 서버의 로컬 브리지에 연결할 수 없습니다. 설정 탭에서 브리지를 켜고 서버를 재시작해 주세요.'
                : '서버가 실행 중일 때 공지를 발송할 수 있습니다.'
            say('annState', msg, false)
        } else if (bridgeOn && $('annDiscord').checked && state.proc?.bot?.status !== 'running' && state.proc?.bot?.status !== 'external') {
            say('annState', '디스코드 봇이 꺼져 있어 인게임에만 표시됩니다.', false)
        } else if (!sendingAnn && $('annState').textContent.includes('실행 중일 때')) {
            say('annState', '')
        }

        $('sendAnnounceBtn').disabled = sendingAnn || !canSend || !title
    }

    function renderAnnouncePresets() {
        const durRow = $('annDurPresets')
        durRow.replaceChildren(...DURATION_PRESETS.map(sec => {
            const b = make('button', `${sec}초`, { type: 'button', className: 'preset-btn' + (sec === selectedDur ? ' active' : '') })
            b.onclick = () => {
                selectedDur = sec
                renderAnnouncePresets()
            }
            return b
        }))

        const swatchRow = $('annColorSwatches')
        swatchRow.replaceChildren(...ACCENT_SWATCHES.map(sw => {
            const b = make('button', '', {
                type: 'button',
                className: 'swatch-btn' + (sw.rgb === selectedSwatch.rgb ? ' active' : ''),
                title: sw.name,
                ariaLabel: sw.name
            })
            b.style.backgroundColor = sw.hex
            b.onclick = () => {
                selectedSwatch = sw
                renderAnnouncePresets()
                updateAnnounceUi()
            }
            return b
        }))
    }

    async function sendAnnounce() {
        if (sendingAnn) return
        sendingAnn = true
        updateAnnounceUi()
        say('annState', '공지 발송 중...')
        try {
            const res = await call('bridge:announce', {
                title: $('annTitle').value,
                subtitle: $('annSubtitle').value,
                durationSeconds: selectedDur,
                accentColor: selectedSwatch.rgb,
                playSound: $('annSound').checked,
                relayDiscord: $('annDiscord').checked
            })
            if (res.via === 'http') {
                const countMsg = res.onlineCount === 0
                    ? '발송 완료 (현재 접속자 0명)'
                    : `접속 중인 ${res.onlineCount}명에게 공지를 발송했습니다.`
                say('annState', countMsg)
                toast(countMsg)
            } else {
                say('annState', res.note || '콘솔 명령으로 공지를 발송했습니다.')
                toast('콘솔 호환 모드로 공지를 발송했습니다.')
            }
        } catch (e) {
            say('annState', e.message, true)
        } finally {
            sendingAnn = false
            updateAnnounceUi()
        }
    }

    /* ---------- Live Online Players ---------- */

    function renderPlayers() {
        const listEl = $('playersList')
        const canControl = Boolean(state.proc?.server?.canSendCommand)
        if (!playersData.connected) {
            $('playersCount').textContent = ''
            listEl.replaceChildren(make('div', '로컬 브리지에 연결되면 실시간 접속자 목록이 표시됩니다.', { className: 'about' }))
            return
        }
        $('playersCount').textContent = `${playersData.onlineCount} / ${playersData.maxPlayers}명`
        if (!playersData.players.length) {
            listEl.replaceChildren(make('div', '현재 접속 중인 플레이어가 없습니다.', { className: 'about' }))
            return
        }

        listEl.replaceChildren(...playersData.players.map(p => {
            const row = make('div', '', { className: 'player-row' })
            const info = make('div', '', { className: 'player-info' })
            const display = p.name && p.name !== p.account ? `${p.name} (${p.account})` : (p.account || p.name)
            info.append(make('span', display, { className: 'player-name' }))
            const tags = [p.rankLabel, p.title, p.afk ? '자리 비움' : ''].filter(Boolean)
            if (tags.length) info.append(make('span', tags.join(' | '), { className: 'player-meta' }))

            const actions = make('div', '', { className: 'player-actions' })
            const muteBtn = make('button', '채팅금지', { type: 'button', className: 'plain', disabled: !canControl })
            muteBtn.onclick = () => promptMute(p)
            const unmuteBtn = make('button', '해제', { type: 'button', className: 'plain', disabled: !canControl })
            unmuteBtn.onclick = () => runPlayerAction('unmute', p)
            const kickBtn = make('button', '추방', { type: 'button', className: 'danger-plain', disabled: !canControl })
            kickBtn.onclick = () => promptKick(p)

            actions.append(muteBtn, unmuteBtn, kickBtn)
            row.append(info, actions)
            return row
        }))
    }

    async function promptMute(p) {
        const box = make('div', '', { className: 'ctrl-block' })
        const sel = make('select', '', { ariaLabel: '채팅금지 시간' })
        sel.append(
            new Option('10분', '10'),
            new Option('1시간', '60'),
            new Option('1일', '1440'),
            new Option('영구 (0분)', '0')
        )
        sel.value = '60'
        const reasonInput = make('input', '', { placeholder: '사유 (선택)', maxLength: 80 })
        box.append(make('label', '채팅금지 기간'), sel, make('label', '사유'), reasonInput)
        const r = await ask('채팅금지', `${p.name || p.account} 유저의 채팅을 제한할까요?`, '채팅금지', { extra: box })
        if (!r.ok) return
        await runPlayerAction('mute', p, { minutes: Number(sel.value), reason: reasonInput.value })
    }

    async function promptKick(p) {
        const reasonInput = make('input', '', { placeholder: '추방 사유 (선택)', maxLength: 80 })
        const r = await ask('플레이어 추방', `${p.name || p.account} 유저를 서버에서 추방할까요?`, '추방', { extra: reasonInput })
        if (!r.ok) return
        await runPlayerAction('kick', p, { reason: reasonInput.value })
    }

    async function runPlayerAction(action, player, extra = {}) {
        try {
            await call('bridge:playerAction', { action, account: player.account, ...extra })
            say('playersState', `${player.name || player.account} 명령을 실행했습니다.`)
            setTimeout(refreshPlayers, 600)
        } catch (e) {
            say('playersState', e.message, true)
        }
    }

    async function refreshPlayers() {
        try {
            playersData = await call('bridge:players')
            renderPlayers()
        } catch (e) {
            say('playersState', e.message, true)
        }
    }

    /* ---------- Launcher Accumulated Notices (existing feature preserved) ---------- */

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
        if (noticeWorking || !head) {
            $('saveNotice').disabled = true
            return
        }
        $('saveNotice').disabled = editing ? (editing.head === head && (editing.body || '') === body) : false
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
            const li = make('li')
            if (item.id === editingNoticeId) li.className = 'editing'

            const top = make('div', '', { className: 'notice-row-top' })
            top.append(make('span', item.head, { className: 'notice-row-title' }))
            if (idx === 0) top.append(make('span', '최신', { className: 'notice-badge' }))
            li.append(top)

            if (item.body) li.append(make('p', item.body, { className: 'notice-row-body' }))

            const bottom = make('div', '', { className: 'notice-row-actions' })
            bottom.append(make('span', formatNoticeDate(item.createdAt), { className: 'notice-date' }))
            const btns = make('div', '', { className: 'notice-row-btns' })

            const editBtn = make('button', '수정', { type: 'button', className: 'plain', disabled: noticeWorking })
            editBtn.onclick = () => startEditNotice(item)
            const delBtn = make('button', '삭제', { type: 'button', className: 'danger-plain', disabled: noticeWorking })
            delBtn.onclick = () => removeNotice(item)

            btns.append(editBtn, delBtn)
            bottom.append(btns)
            li.append(bottom)
            return li
        }))
    }

    async function removeNotice(item) {
        if (noticeWorking) return
        const r = await ask('공지를 삭제할까요?', `"${item.head}" 공지를 목록에서 삭제합니다. 최신 공지를 삭제하면 다음 공지가 대표 공지가 됩니다.`, '삭제')
        if (!r.ok) return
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
        try {
            const res = await call('notice')
            notices = Array.isArray(res) ? res : (res?.notices ?? [])
            renderNoticeList()
            updateNoticeControls()
        } catch (e) {
            say('noticeState', e.message, true)
        }
    }

    function init() {
        document.querySelectorAll('[data-ops-sub]').forEach(btn => {
            btn.onclick = () => {
                const sub = btn.dataset.opsSub
                document.querySelectorAll('[data-ops-sub]').forEach(b => b.classList.toggle('active', b === btn))
                $('ops-ingame').hidden = sub !== 'ingame'
                $('ops-launcher').hidden = sub !== 'launcher'
                if (sub === 'ingame') refreshPlayers()
            }
        })

        document.querySelectorAll('[data-ann-tpl]').forEach(btn => {
            btn.onclick = () => {
                const tpl = TEMPLATES[btn.dataset.annTpl]
                if (!tpl) return
                $('annTitle').value = tpl.title
                $('annSubtitle').value = tpl.subtitle
                selectedDur = DURATION_PRESETS.includes(tpl.sec) ? tpl.sec : 8
                selectedSwatch = ACCENT_SWATCHES.find(s => s.rgb === tpl.rgb) || ACCENT_SWATCHES[0]
                renderAnnouncePresets()
                updateAnnounceUi()
            }
        })

        $('annTitle').oninput = updateAnnounceUi
        $('annSubtitle').oninput = updateAnnounceUi
        $('annSound').onchange = updateAnnounceUi
        $('annDiscord').onchange = updateAnnounceUi
        $('sendAnnounceBtn').onclick = sendAnnounce
        $('refreshPlayersBtn').onclick = refreshPlayers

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

        renderAnnouncePresets()
        updateAnnounceUi()
        loadNotice()
    }

    function onActivate() {
        updateAnnounceUi()
        refreshPlayers()
    }

    function onStateOrMetrics() {
        updateAnnounceUi()
        if (state.activeTab === 'ops' && !$('ops-ingame').hidden) {
            refreshPlayers()
        }
    }

    window.AdminTabs.ops = { init, onActivate, onStateOrMetrics }
})()
