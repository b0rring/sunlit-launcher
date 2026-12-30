;(() => {
    const { $, make, call, toast, state } = window.AdminShared
    const MAX_COLLAPSED_LINES = 12
    const HEADER_RE = /^(\[\d{2}:\d{2}:\d{2}\]\s+\[[^/\]]+\/(?:TRACE|DEBUG|INFO|WARN|ERROR|FATAL)\])(.*)$/i

    let activeTarget = 'server'
    let activeFilter = 'ALL'
    let searchQuery = ''
    let autoScroll = true
    let unreadErrorWhilePaused = false
    const buffers = { server: [], bot: [] }
    const cmdHistory = []
    let historyIdx = -1

    function isNearBottom(el) {
        return el.scrollHeight - el.scrollTop - el.clientHeight <= 36
    }

    function updateCounts() {
        const list = buffers[activeTarget]
        let warns = 0
        let errors = 0
        for (const e of list) {
            if (e.level === 'WARN') warns++
            else if (e.level === 'ERROR') errors++
        }
        $('warnCountBadge').textContent = String(warns)
        $('errorCountBadge').textContent = String(errors)

        const totalErrors = buffers.server.filter(e => e.level === 'ERROR').length + buffers.bot.filter(e => e.level === 'ERROR').length
        const tabBadge = $('tabConsoleBadge')
        tabBadge.hidden = totalErrors === 0
        tabBadge.textContent = totalErrors > 99 ? '99+' : String(totalErrors)
    }

    function matchesFilter(entry) {
        if (activeFilter !== 'ALL' && entry.level !== activeFilter) return false
        if (searchQuery && !entry.text.toLowerCase().includes(searchQuery)) return false
        return true
    }

    function buildLogNode(entry) {
        const div = make('div', '', { className: `log-entry lvl-${entry.level}` })
        div.dataset.seq = String(entry.seq)

        const lines = entry.text.split('\n')
        const firstLine = lines[0]
        const hdrMatch = firstLine.match(HEADER_RE)
        if (hdrMatch) {
            div.append(make('span', hdrMatch[1], { className: 'log-hdr' }), document.createTextNode(hdrMatch[2]))
        } else {
            div.append(document.createTextNode(firstLine))
        }

        if (lines.length > 1) {
            const rest = lines.slice(1)
            if (rest.length > MAX_COLLAPSED_LINES) {
                const headPart = document.createTextNode('\n' + rest.slice(0, MAX_COLLAPSED_LINES).join('\n'))
                const tailSpan = make('span', '\n' + rest.slice(MAX_COLLAPSED_LINES).join('\n'), { hidden: true })
                const toggleBtn = make('button', `${rest.length - MAX_COLLAPSED_LINES}줄 더 보기`, {
                    type: 'button',
                    className: 'stack-toggle'
                })
                toggleBtn.onclick = () => {
                    const expanded = !tailSpan.hidden
                    tailSpan.hidden = expanded
                    toggleBtn.textContent = expanded ? `${rest.length - MAX_COLLAPSED_LINES}줄 더 보기` : '접기'
                }
                div.append(headPart, tailSpan, make('br'), toggleBtn)
            } else {
                div.append(document.createTextNode('\n' + rest.join('\n')))
            }
        }

        if (entry.level === 'ERROR' || entry.level === 'WARN') {
            const copyBtn = make('button', '복사', { type: 'button', className: 'log-copy-btn' })
            copyBtn.onclick = () => {
                navigator.clipboard?.writeText(entry.text).then(() => toast('로그를 복사했습니다.'))
            }
            div.append(copyBtn)
        }
        return div
    }

    function renderAll() {
        const out = $('consoleOutput')
        const list = buffers[activeTarget].filter(matchesFilter)
        if (list.length === 0) {
            const msg = buffers[activeTarget].length === 0
                ? (activeTarget === 'server' ? '아직 마인크래프트 서버 로그가 없습니다. 상단에서 서버를 시작해 주세요.' : '아직 디스코드 봇 로그가 없습니다. 상단에서 봇을 켜 주세요.')
                : '현재 필터 조건에 맞는 로그가 없습니다.'
            out.replaceChildren(make('div', msg, { className: 'console-empty' }))
        } else {
            const frag = document.createDocumentFragment()
            for (const e of list) frag.append(buildLogNode(e))
            out.replaceChildren(frag)
        }
        if (autoScroll) out.scrollTop = out.scrollHeight
        updateCounts()
    }

    function appendBatch(target, entries) {
        const buf = buffers[target]
        const out = $('consoleOutput')
        const shouldRender = target === activeTarget
        let sawError = false

        for (const entry of entries) {
            if (entry.level === 'ERROR') sawError = true
            const existingIdx = buf.length > 0 && buf[buf.length - 1].seq === entry.seq ? buf.length - 1 : -1
            if (existingIdx >= 0) {
                buf[existingIdx] = entry
                if (shouldRender) {
                    const prevEl = out.querySelector(`[data-seq="${entry.seq}"]`)
                    if (prevEl) prevEl.replaceWith(buildLogNode(entry))
                }
            } else {
                buf.push(entry)
                if (buf.length > 2000) buf.splice(0, buf.length - 2000)
                if (shouldRender && matchesFilter(entry)) {
                    const empty = out.querySelector('.console-empty')
                    if (empty) empty.remove()
                    out.append(buildLogNode(entry))
                    if (autoScroll) {
                        while (out.childElementCount > 2000) out.firstElementChild?.remove()
                    } else if (out.childElementCount > 2500) {
                        out.firstElementChild?.remove()
                    }
                }
            }
        }

        if (shouldRender) {
            if (autoScroll) {
                out.scrollTop = out.scrollHeight
            } else if (sawError) {
                unreadErrorWhilePaused = true
                $('scrollBottomBtn').classList.add('has-error')
            }
            updateCounts()
        } else if (sawError) {
            updateCounts()
        }
    }

    function renderCrashBanner() {
        const banner = $('crashBanner')
        const autoSaveBanner = $('autoSaveBanner')
        const slot = state.proc?.[activeTarget]
        autoSaveBanner.hidden = !(activeTarget === 'server' && state.proc?.server?.autoSavePaused)

        if (!slot || slot.status !== 'crashed') {
            banner.hidden = true
            banner.replaceChildren()
            return
        }

        const info = slot.crashInfo || {}
        const head = make('div', '', { className: 'crash-head' })
        const title = make('strong', `${activeTarget === 'server' ? '마인크래프트 서버' : '디스코드 봇'}가 예기치 않게 종료되었습니다 (코드 ${slot.exitCode ?? '?'})`)
        const actions = make('div', '', { className: 'crash-actions' })

        const copyBtn = make('button', '오류 복사', { type: 'button', className: 'plain small' })
        copyBtn.onclick = () => copyRecentErrors()
        actions.append(copyBtn)

        if (activeTarget === 'server' && info.crashReport) {
            const repBtn = make('button', '크래시 리포트 열기', { type: 'button', className: 'plain small' })
            repBtn.onclick = () => call('proc:openCrashReport', { fileName: info.crashReport }).catch(e => toast(e.message, 'error'))
            actions.append(repBtn)
        }

        const restartBtn = make('button', '다시 시작', { type: 'button', className: 'small' })
        restartBtn.onclick = () => call('proc:start', { target: activeTarget }).catch(e => toast(e.message, 'error'))
        actions.append(restartBtn)

        head.append(title, actions)
        banner.replaceChildren(head)

        if (info.hint) banner.append(make('div', info.hint))
        if (slot.crashLoopWarning) {
            banner.append(make('div', '2분 안에 3회 이상 반복 종료되었습니다. 바로 재시작하기 전에 아래 오류 원인을 먼저 확인해 주세요.'))
        }
        if (info.lastErrors?.length) {
            banner.append(make('pre', info.lastErrors.join('\n'), { className: 'crash-lines' }))
        }
        banner.hidden = false
    }

    function updateCmdBarVisibility() {
        const showCmd = activeTarget === 'server'
        $('consoleCmdBar').hidden = !showCmd
        const canSend = Boolean(state.proc?.server?.canSendCommand)
        $('consoleCmdInput').disabled = !canSend
        $('consoleCmdSend').disabled = !canSend
        $('quickSaveAll').disabled = !canSend
        $('quickList').disabled = !canSend
        if (!canSend && state.proc?.server?.status === 'external') {
            $('consoleCmdInput').placeholder = '외부 창에서 실행 중인 서버에는 명령어를 보낼 수 없습니다'
        } else {
            $('consoleCmdInput').placeholder = '서버 명령어 입력 (예: save-all, list, sunriffle status)'
        }
    }

    function copyRecentErrors() {
        const errs = buffers[activeTarget].filter(e => e.level === 'ERROR').slice(-3)
        if (!errs.length) {
            toast('복사할 오류 로그가 없습니다.', 'warn')
            return
        }
        const env = state.env || {}
        const header = `[Sunriffle ${activeTarget} 오류 요약 | Forge ${env.forgeVersion || '?'} | Java ${env.javaVersion || '?'}]`
        const text = header + '\n\n' + errs.map(e => e.text).join('\n\n---\n\n')
        navigator.clipboard?.writeText(text).then(() => toast('최근 오류 로그를 클립보드에 복사했습니다.'))
    }

    async function sendCmd(line) {
        try {
            await call('proc:command', { target: 'server', line })
            if (cmdHistory[0] !== line) cmdHistory.unshift(line)
            if (cmdHistory.length > 50) cmdHistory.pop()
            historyIdx = -1
        } catch (e) {
            toast(e.message, 'error')
        }
    }

    function init() {
        document.querySelectorAll('[data-console-target]').forEach(btn => {
            btn.onclick = () => {
                activeTarget = btn.dataset.consoleTarget
                document.querySelectorAll('[data-console-target]').forEach(b => b.classList.toggle('active', b === btn))
                autoScroll = true
                unreadErrorWhilePaused = false
                $('scrollBottomBtn').hidden = true
                $('scrollBottomBtn').classList.remove('has-error')
                renderCrashBanner()
                updateCmdBarVisibility()
                renderAll()
            }
        })

        document.querySelectorAll('[data-log-filter]').forEach(btn => {
            btn.onclick = () => {
                activeFilter = btn.dataset.logFilter
                document.querySelectorAll('[data-log-filter]').forEach(b => b.classList.toggle('active', b === btn))
                renderAll()
            }
        })

        $('consoleSearch').oninput = e => {
            searchQuery = e.target.value.trim().toLowerCase()
            renderAll()
        }

        $('copyRecentErrors').onclick = copyRecentErrors
        $('clearConsoleBtn').onclick = async () => {
            await call('proc:clearLogs', { target: activeTarget }).catch(() => {})
            buffers[activeTarget] = []
            renderAll()
        }
        $('openLogsBtn').onclick = () => call('proc:openLogs', { target: activeTarget }).catch(e => toast(e.message, 'error'))

        const out = $('consoleOutput')
        out.addEventListener('scroll', () => {
            const near = isNearBottom(out)
            autoScroll = near
            $('scrollBottomBtn').hidden = near
            if (near) {
                unreadErrorWhilePaused = false
                $('scrollBottomBtn').classList.remove('has-error')
            }
        })

        $('scrollBottomBtn').onclick = () => {
            autoScroll = true
            unreadErrorWhilePaused = false
            $('scrollBottomBtn').hidden = true
            $('scrollBottomBtn').classList.remove('has-error')
            out.scrollTop = out.scrollHeight
        }

        const cmdInput = $('consoleCmdInput')
        const submit = () => {
            const val = cmdInput.value.trim()
            if (!val) return
            cmdInput.value = ''
            sendCmd(val)
        }
        $('consoleCmdSend').onclick = submit
        cmdInput.addEventListener('keydown', e => {
            if (e.key === 'Enter') {
                e.preventDefault()
                submit()
            } else if (e.key === 'ArrowUp' && cmdHistory.length) {
                e.preventDefault()
                historyIdx = Math.min(cmdHistory.length - 1, historyIdx + 1)
                cmdInput.value = cmdHistory[historyIdx]
            } else if (e.key === 'ArrowDown') {
                e.preventDefault()
                historyIdx = Math.max(-1, historyIdx - 1)
                cmdInput.value = historyIdx >= 0 ? cmdHistory[historyIdx] : ''
            }
        })

        $('quickSaveAll').onclick = () => sendCmd('save-all')
        $('quickList').onclick = () => sendCmd('list')

        Promise.all([
            call('proc:logs', { target: 'server' }).then(l => { buffers.server = l || [] }),
            call('proc:logs', { target: 'bot' }).then(l => { buffers.bot = l || [] })
        ]).then(() => renderAll()).catch(() => {})
    }

    function onProcState() {
        renderCrashBanner()
        updateCmdBarVisibility()
    }

    window.AdminTabs.console = { init, onProcState, appendBatch }
})()
