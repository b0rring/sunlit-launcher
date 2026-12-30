;(() => {
    const { $, make, call, toast, ask, formatUptime, state } = window.AdminShared

    const STATUS_LABEL = {
        stopped: '꺼짐',
        starting: '시작 중',
        running: '실행 중',
        stopping: '종료 중',
        crashed: '오류 종료',
        external: '외부 실행 중',
        unavailable: '사용 불가'
    }

    let elapsedTimer = null

    function switchTab(tabId) {
        if (!['console', 'ops', 'settings', 'deploy'].includes(tabId)) return
        state.activeTab = tabId
        document.querySelectorAll('.tab-btn').forEach(btn => {
            const active = btn.dataset.tab === tabId
            btn.classList.toggle('active', active)
            btn.setAttribute('aria-selected', String(active))
        })
        document.querySelectorAll('.tab-panel').forEach(panel => {
            const active = panel.id === `tab-${tabId}`
            panel.hidden = !active
            panel.classList.toggle('active', active)
        })
        window.AdminTabs[tabId]?.onActivate?.()
    }

    function renderProcControls(target) {
        const slot = state.proc?.[target]
        if (!slot) return
        const dot = $(`${target}Dot`)
        const text = $(`${target}StatusText`)
        const actions = $(`${target}Actions`)
        const isServer = target === 'server'

        dot.className = `dot ${slot.status}`
        let label = STATUS_LABEL[slot.status] || slot.status
        if (slot.status === 'starting' && slot.startedAt) {
            const sec = Math.max(0, Math.floor((Date.now() - slot.startedAt) / 1000))
            label = `시작 중 (${sec}초)`
        }
        text.textContent = label
        text.title = slot.unavailableReason || ''

        const btns = []
        if (slot.status === 'stopped' || slot.status === 'crashed') {
            const startBtn = make('button', isServer ? '서버 시작' : '켜기', { type: 'button' })
            startBtn.onclick = () => call('proc:start', { target }).catch(e => toast(e.message, 'error'))
            btns.push(startBtn)
        } else if (slot.status === 'starting') {
            const stopBtn = make('button', '중지', { type: 'button', className: 'plain' })
            stopBtn.onclick = () => call('proc:stop', { target }).catch(e => toast(e.message, 'error'))
            btns.push(stopBtn)
        } else if (slot.status === 'running') {
            if (isServer) {
                const restartBtn = make('button', '재시작', { type: 'button', className: 'plain' })
                restartBtn.onclick = () => confirmServerRestart()
                btns.push(restartBtn)
            }
            const stopBtn = make('button', isServer ? '안전 종료' : '끄기', { type: 'button', className: 'danger-plain' })
            stopBtn.onclick = () => call('proc:stop', { target }).catch(e => toast(e.message, 'error'))
            btns.push(stopBtn)
        } else if (slot.status === 'stopping') {
            const waited = slot.stopRequestedAt ? Date.now() - slot.stopRequestedAt : 0
            if (waited >= 30000) {
                const killBtn = make('button', '강제 종료', { type: 'button', className: 'danger' })
                killBtn.onclick = async () => {
                    const r = await ask(
                        '강제 종료 확인',
                        '30초 이상 응답이 없습니다. 강제 종료하면 마지막 저장 이후 변경사항이 유실될 수 있습니다. 정말 강제 종료할까요?',
                        '강제 종료'
                    )
                    if (r.ok) call('proc:kill', { target, confirmed: true }).catch(e => toast(e.message, 'error'))
                }
                btns.push(killBtn)
            }
        }
        actions.replaceChildren(...btns)
    }

    async function confirmServerRestart() {
        const online = state.metrics?.connected ? Number(state.metrics.onlineCount || 0) : 0
        if (online > 0) {
            const r = await ask(
                '서버 재시작',
                `현재 ${online}명이 접속 중입니다. 안내 공지 후 재시작할까요?`,
                '10초 안내 후 재시작',
                { altLabel: '바로 재시작' }
            )
            if (r.result === 'cancel') return
            call('proc:restart', { target: 'server', announceSeconds: r.ok ? 10 : 0 }).catch(e => toast(e.message, 'error'))
        } else {
            call('proc:restart', { target: 'server' }).catch(e => toast(e.message, 'error'))
        }
    }

    function renderMetrics() {
        const bar = $('liveMetrics')
        const m = state.metrics
        const srv = state.proc?.server
        if (!m?.connected) {
            if (srv?.status === 'running' || srv?.status === 'external') {
                bar.replaceChildren(make('span', '브리지 미연결', { className: 'metric-chip' }))
            } else {
                bar.replaceChildren()
            }
            return
        }
        const tps = Number(m.tps ?? 0).toFixed(1)
        const mem = `${m.memoryUsedMb ?? 0}/${m.memoryMaxMb ?? 0}MB`
        bar.replaceChildren(
            make('span', `TPS ${tps}`, { className: 'metric-chip' }),
            make('span', `접속 ${m.onlineCount ?? 0}/${m.maxPlayers ?? 0}`, { className: 'metric-chip' }),
            make('span', mem, { className: 'metric-chip' }),
            make('span', formatUptime(m.uptimeMs), { className: 'metric-chip' })
        )
    }

    function handleProcState(next) {
        state.proc = next
        renderProcControls('server')
        renderProcControls('bot')
        renderMetrics()

        const pending = next.pendingRestarts || []
        const badge = $('restartNeededBadge')
        badge.hidden = pending.length === 0
        badge.onclick = () => switchTab('settings')

        const needTicker = ['server', 'bot'].some(t => next[t]?.status === 'starting' || next[t]?.status === 'stopping')
        if (needTicker && !elapsedTimer) {
            elapsedTimer = setInterval(() => {
                renderProcControls('server')
                renderProcControls('bot')
            }, 1000)
        } else if (!needTicker && elapsedTimer) {
            clearInterval(elapsedTimer)
            elapsedTimer = null
        }

        window.AdminTabs.console?.onProcState?.(next)
        window.AdminTabs.ops?.onStateOrMetrics?.()
        window.AdminTabs.settings?.onProcState?.(next)
    }

    function bootstrap() {
        document.querySelectorAll('.tab-btn').forEach(btn => {
            btn.onclick = () => switchTab(btn.dataset.tab)
        })

        window.AdminTabs.console.init()
        window.AdminTabs.ops.init()
        window.AdminTabs.settings.init()
        window.AdminTabs.deploy.init()

        window.admin.onProcState(handleProcState)
        window.admin.onLogBatch(({ target, entries }) => {
            window.AdminTabs.console.appendBatch(target, entries)
        })
        window.admin.onBridgeMetrics(m => {
            state.metrics = m || { connected: false }
            renderMetrics()
            window.AdminTabs.ops.onStateOrMetrics()
        })
        window.admin.onFocusTab(tabId => switchTab(tabId))
        window.admin.onToast(({ level, text }) => toast(text, level))

        call('app:env').then(env => {
            state.env = env
            const bits = [
                env.forgeVersion ? `Forge ${env.forgeVersion}` : '',
                env.totalRamGb ? `RAM ${env.totalRamGb}GB` : ''
            ].filter(Boolean)
            $('topEnvMeta').textContent = bits.join(' | ')
        }).catch(() => {})

        call('proc:state').then(handleProcState).catch(e => toast(e.message, 'error'))
    }

    bootstrap()
})()
