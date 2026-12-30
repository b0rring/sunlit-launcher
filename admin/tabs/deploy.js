;(() => {
    const { $, make, call, say, toast, ask, formatBytes, state } = window.AdminShared
    const DEFAULT_PORT = 25565

    let pack = null
    let working = false
    let savedHost = ''
    let savedPort = DEFAULT_PORT

    /* ---------- Server Address (server.txt) ---------- */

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
        $('saveServer').disabled = !host || !validPort || (host === savedHost && port === savedPort)
    }

    /* ---------- Modepack ---------- */

    function list(title, items) {
        const ul = make('ul')
        ul.append(...items)
        return items.length ? [make('h3', title), ul] : []
    }

    function addedItem(a) {
        const li = make('li')
        const side = make('select', '', { ariaLabel: `${a.name}을(를) 넣을 곳` })
        side.append(new Option('서버와 게임', 'server,client'), new Option('게임만', 'client'), new Option('서버만', 'server'))
        side.value = a.sides.join()
        side.onchange = () => updatePack('note', { sha1: a.sha1, sides: side.value.split(',') })
        li.append(make('span', a.name, { title: a.file }), side)
        if (a.sides.includes('client') && !a.url) {
            if (a.page) {
                li.append(make('p', '재배포를 확인할 수 없어 다른 사람은 CurseForge에서 직접 받아야 합니다.'))
            } else {
                const row = make('div', '', { className: 'line' })
                const input = make('input', '', { placeholder: 'CurseForge 파일 주소', ariaLabel: `${a.name}의 CurseForge 파일 주소` })
                const save = make('button', '넣기', { type: 'button', onclick: () => updatePack('note', { sha1: a.sha1, page: input.value }) })
                row.append(input, save)
                li.append(make('p', 'Modrinth에 없는 파일입니다. CurseForge 파일 주소를 넣어 주세요.'), row)
            }
        }
        return li
    }

    function removedItem(r) {
        const li = make('li')
        const btn = make('button', '다시 넣기', { type: 'button', className: 'plain' })
        btn.onclick = () => updatePack('putBack', r.file)
        li.append(make('span', r.name, { title: r.file }), btn)
        return li
    }

    function problemItem(p) {
        const li = make('li', '', { className: 'bad' })
        li.append(make('span', p.text))
        if (p.need) {
            const btn = make('button', '찾아보기', { type: 'button' })
            btn.onclick = () => call('findMod', p.need)
            li.append(btn)
        }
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
            if (pack && name !== 'pack') {
                await call('pack').then(p => { showPack(p); say('packState', e.message, true) }).catch(() => {})
            }
        } finally {
            $('revert').disabled = working = false
        }
    }

    /* ---------- Launcher Release ---------- */

    function showLauncher({ version, building, failed, changed }) {
        $('launcherVersion').textContent = `v${version}`
        $('release').disabled = building || !changed
        $('release').hidden = !building && !changed && !failed
        if (building) say('launcherState', '새 버전을 만드는 중입니다. 약 3분 걸립니다.')
        else if (failed) say('launcherState', '배포하지 못했습니다. GitHub 로그를 확인해 주세요.', true)
        else say('launcherState', changed ? '배포할 새 버전이 있습니다.' : '최신 버전이 배포돼 있습니다.')
        if (building) setTimeout(refreshLauncher, 30000)
    }

    async function refreshLauncher() {
        try {
            showLauncher(await call('launcher'))
        } catch (e) {
            say('launcherState', e.message, true)
        }
    }

    /* ---------- World Backups ---------- */

    async function refreshBackups() {
        try {
            const data = await call('backup:list')
            const listEl = $('backupList')
            if (!data.items.length) {
                listEl.replaceChildren(make('li', '아직 생성된 수동 백업이 없습니다.'))
                return
            }
            listEl.replaceChildren(...data.items.map(b => {
                const li = make('li')
                li.append(make('span', b.name), make('span', formatBytes(b.sizeBytes), { className: 'count' }))
                return li
            }))
        } catch (e) {
            say('backupState', e.message, true)
        }
    }

    async function createBackup() {
        const srv = state.proc?.server
        if (srv?.status === 'external') {
            say('backupState', '외부 창에서 실행 중인 서버는 백업 전에 먼저 종료해 주세요.', true)
            return
        }
        $('createBackupBtn').disabled = true
        say('backupState', srv?.status === 'running' ? '자동 저장을 잠시 멈추고 월드를 백업하는 중...' : '월드를 백업하는 중...')
        try {
            const res = await call('backup:create')
            if (res.warning) {
                say('backupState', `백업 완료 (${res.name}) - ${res.warning}`, true)
            } else {
                say('backupState', `백업을 완료했습니다: ${res.name}`)
                toast(`월드 백업 완료: ${res.name}`)
            }
            await refreshBackups()
        } catch (e) {
            say('backupState', e.message, true)
        } finally {
            $('createBackupBtn').disabled = false
        }
    }

    function init() {
        $('serverHost').oninput = () => {
            const match = $('serverHost').value.match(/^([^:\s]+):(\d{1,5})$/)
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

        $('openMods').onclick = () => call('openMods')
        $('revert').onclick = async () => {
            const r = await ask('이전 모드로 되돌릴까요?', '폴더가 마지막 적용 전 상태로 돌아갑니다. 확인 후 적용을 눌러야 서버와 런처도 바뀝니다.', '되돌리기')
            if (r.ok) updatePack('revert')
        }
        $('applyPack').onclick = async () => {
            const srv = state.proc?.server
            if (srv?.status === 'external') {
                say('packState', '외부 창에서 실행 중인 서버를 먼저 종료해 주세요.', true)
                return
            }
            const managedRunning = srv?.status === 'running' || srv?.status === 'starting'
            const online = state.metrics?.connected ? Number(state.metrics.onlineCount || 0) : 0
            const headLine = managedRunning
                ? `적용을 위해 실행 중인 서버를 안전하게 종료합니다.${online > 0 ? ` (현재 접속자 ${online}명)` : ''}`
                : '서버와 게임을 먼저 꺼 주세요. 런처를 쓰는 모두가 다음에 켤 때 받습니다.'
            const text = `${headLine}${pack.modsChanged ? '\n월드는 먼저 "월드 백업" 폴더에 복사해 둡니다.' : ''}${pack.lost.length ? `\n\n빠지는 모드의 블록과 아이템은 월드에서 사라집니다: ${pack.lost.join(', ')}` : ''}`
            const r = await ask(
                '서버와 런처에 적용할까요?',
                text,
                managedRunning ? '서버 종료 후 적용' : '적용',
                {
                    words: pack.words,
                    checkLabel: managedRunning ? '적용이 끝나면 서버 자동으로 다시 켜기' : null,
                    checkDefault: true
                }
            )
            if (!r.ok) return
            const next = await updatePack('applyPack', {
                words: r.words,
                autoStop: managedRunning,
                autoRestart: managedRunning && r.checked
            })
            if (next?.done) {
                const msg = next.restarted
                    ? '적용을 완료하고 서버를 다시 시작했습니다.'
                    : '적용했습니다. 서버를 켜고 런처로 접속하면 됩니다.'
                say('packState', `${msg}${next.dropped?.length ? `\n새 버전에 들어 있어서 원본을 씁니다: ${next.dropped.join(', ')}` : ''}`)
                refreshBackups()
            }
        }

        $('release').onclick = async () => {
            const r = await ask('런처 새 버전을 배포할까요?', '이미 설치한 사람도 런처를 켜면 자동으로 받습니다.', '배포')
            if (!r.ok) return
            $('release').disabled = true
            say('launcherState', '올리는 중')
            try {
                const version = await call('release')
                say('launcherState', `${version} 버전을 만드는 중입니다. 약 3분 걸립니다.`)
                setTimeout(refreshLauncher, 30000)
            } catch (e) {
                say('launcherState', e.message, true)
                $('release').disabled = false
            }
        }

        $('createBackupBtn').onclick = createBackup
        $('openBackupsBtn').onclick = () => call('backup:openDir').catch(e => toast(e.message, 'error'))

        window.admin.onSay(text => say('packState', text))
        window.addEventListener('focus', () => {
            if (state.activeTab === 'deploy' && pack && !$('ask').open && !document.activeElement?.closest('#changes')) {
                updatePack('pack')
            }
        })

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
        refreshBackups()
    }

    function onActivate() {
        refreshBackups()
        if (pack && !working) updatePack('pack')
    }

    window.AdminTabs.deploy = { init, onActivate }
})()
