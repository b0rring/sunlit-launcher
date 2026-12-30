;(() => {
    const { $, make, call, toast, ask, state } = window.AdminShared

    let schema = []
    let saved = { values: {}, secrets: {}, files: {} }
    let drafts = {}
    let activeSectionId = 'basic'
    let saving = false

    function equalVal(a, b) {
        if (Array.isArray(a) && Array.isArray(b)) {
            return a.length === b.length && a.every((v, i) => v === b[i])
        }
        return a === b
    }

    function getDirtyEntries(sectionId = activeSectionId) {
        const sec = schema.find(s => s.id === sectionId)
        if (!sec) return []
        const dirty = []
        for (const f of sec.fields) {
            if (!(f.id in drafts)) continue
            if (f.type === 'secret') {
                if (String(drafts[f.id] ?? '').trim().length > 0) dirty.push([f.id, drafts[f.id]])
            } else if (!equalVal(drafts[f.id], saved.values[f.id])) {
                dirty.push([f.id, drafts[f.id]])
            }
        }
        return dirty
    }

    function totalDirtyCount() {
        return schema.reduce((acc, s) => acc + getDirtyEntries(s.id).length, 0)
    }

    function updateDirtyBar() {
        const dirtyHere = getDirtyEntries(activeSectionId)
        const total = totalDirtyCount()
        $('tabSettingsDot').hidden = total === 0
        $('settingsDirtyBar').hidden = dirtyHere.length === 0
        $('settingsDirtyText').textContent = `변경된 항목 ${dirtyHere.length}개`
        $('settingsSaveBtn').disabled = saving || dirtyHere.length === 0
        $('settingsResetBtn').disabled = saving
    }

    function updateRestartBanner() {
        const targets = state.proc?.pendingRestarts || []
        const banner = $('settingsRestartBanner')
        if (!targets.length) {
            banner.hidden = true
            return
        }
        const names = targets.map(t => t === 'server' ? '마인크래프트 서버' : '디스코드 봇').join(', ')
        $('settingsRestartText').textContent = `저장한 설정을 적용하려면 ${names} 재시작이 필요합니다.`
        const canRestartServer = targets.includes('server') && Boolean(state.proc?.server?.canSendCommand)
        const canRestartBot = targets.includes('bot') && state.proc?.bot?.status === 'running'
        $('settingsRestartNowBtn').hidden = !(canRestartServer || canRestartBot)
        banner.hidden = false
    }

    function currentValue(field) {
        if (field.id in drafts) return drafts[field.id]
        return field.type === 'secret' ? '' : saved.values[field.id]
    }

    function setDraft(field, val) {
        drafts[field.id] = val
        updateDirtyBar()
        const box = document.querySelector(`[data-field-id="${field.id}"]`)
        if (box) {
            const isDirty = field.type === 'secret'
                ? String(val ?? '').trim().length > 0
                : !equalVal(val, saved.values[field.id])
            box.classList.toggle('dirty', isDirty)
        }
    }

    function renderField(field) {
        const box = make('div', '', { className: 'setting-item' })
        box.dataset.fieldId = field.id
        const val = currentValue(field)

        if (field.type === 'boolean') {
            const label = make('label', '', { className: 'check-label' })
            const cb = make('input', '', { type: 'checkbox', checked: Boolean(val) })
            cb.onchange = () => setDraft(field, cb.checked)
            label.append(cb, make('span', field.label))
            box.append(label)
        } else if (field.type === 'select') {
            const label = make('label', field.label)
            const sel = make('select')
            for (const opt of field.options) sel.append(new Option(opt.label, opt.value))
            sel.value = String(val ?? field.options[0]?.value ?? '')
            sel.onchange = () => setDraft(field, sel.value)
            label.append(sel)
            box.append(label)
        } else if (field.type === 'weekdays') {
            box.append(make('span', field.label, { className: 'ctrl-label' }))
            const row = make('div', '', { className: 'weekday-row' })
            const selected = new Set(Array.isArray(val) ? val : [])
            for (const opt of field.options) {
                const btn = make('button', opt.label, {
                    type: 'button',
                    className: 'weekday-btn' + (selected.has(opt.value) ? ' active' : '')
                })
                btn.onclick = () => {
                    if (selected.has(opt.value)) selected.delete(opt.value)
                    else selected.add(opt.value)
                    btn.classList.toggle('active', selected.has(opt.value))
                    setDraft(field, field.options.map(o => o.value).filter(v => selected.has(v)))
                }
                row.append(btn)
            }
            box.append(row)
        } else if (field.type === 'ram') {
            const label = make('label', field.label)
            const input = make('input', '', { value: String(val ?? ''), placeholder: '4G', spellcheck: false })
            const presetRow = make('div', '', { className: 'preset-row' })
            const syncPresetActive = cur => {
                presetRow.querySelectorAll('button').forEach(b => b.classList.toggle('active', b.textContent === String(cur).toUpperCase()))
            }
            input.oninput = () => {
                setDraft(field, input.value.trim().toUpperCase())
                syncPresetActive(input.value.trim())
            }
            for (const p of field.presets || []) {
                const b = make('button', p, { type: 'button', className: 'preset-btn' + (String(val).toUpperCase() === p ? ' active' : '') })
                b.onclick = () => {
                    input.value = p
                    setDraft(field, p)
                    syncPresetActive(p)
                }
                presetRow.append(b)
            }
            label.append(input)
            box.append(label, presetRow)
        } else if (field.type === 'secret') {
            const secState = saved.secrets?.[field.id] || { configured: false, length: 0 }
            const statusText = secState.configured ? `설정됨 (${secState.length}자)` : '미설정'
            const label = make('label', field.label)
            const input = make('input', '', {
                type: 'password',
                value: String(val ?? ''),
                placeholder: secState.configured ? '변경할 때만 새 토큰 입력' : '새 토큰 입력',
                autocomplete: 'off',
                spellcheck: false
            })
            input.oninput = () => setDraft(field, input.value)
            label.append(input)
            box.append(label, make('span', statusText, { className: 'secret-status' + (secState.configured ? '' : ' empty') }))
        } else {
            const label = make('label', field.label)
            const isNum = field.type === 'int' || field.type === 'float' || field.type === 'voicePort'
            const input = make('input', '', {
                type: isNum ? 'number' : 'text',
                value: val == null ? '' : String(val),
                spellcheck: false
            })
            if (field.min != null) input.min = String(field.min)
            if (field.max != null) input.max = String(field.max)
            if (field.step != null) input.step = String(field.step)
            if (field.maxLength != null) input.maxLength = field.maxLength
            input.oninput = () => {
                setDraft(field, isNum ? (input.value === '' ? '' : Number(input.value)) : input.value)
            }
            label.append(input)
            box.append(label)
        }

        if (field.hint) box.append(make('span', field.hint, { className: 'setting-hint' }))
        const isDirty = field.type === 'secret'
            ? String(val ?? '').trim().length > 0
            : (field.id in drafts && !equalVal(drafts[field.id], saved.values[field.id]))
        box.classList.toggle('dirty', isDirty)
        return box
    }

    function renderSection() {
        const sec = schema.find(s => s.id === activeSectionId)
        if (!sec) return
        $('settingsSectionDesc').textContent = sec.description || ''
        $('openSettingFileBtn').hidden = !sec.openTarget
        $('settingsForm').replaceChildren(...sec.fields.map(renderField))
        updateDirtyBar()
        updateRestartBanner()
    }

    function renderCategories() {
        $('settingsCatBar').replaceChildren(...schema.map(sec => {
            const btn = make('button', sec.label, {
                type: 'button',
                className: 'seg-btn' + (sec.id === activeSectionId ? ' active' : '')
            })
            btn.onclick = () => {
                activeSectionId = sec.id
                renderCategories()
                renderSection()
            }
            return btn
        }))
    }

    async function reload() {
        try {
            if (!schema.length) schema = await call('config:schema')
            saved = await call('config:read')
            renderCategories()
            renderSection()
        } catch (e) {
            toast(e.message, 'error')
        }
    }

    async function saveActiveSection() {
        const entries = getDirtyEntries(activeSectionId)
        if (!entries.length || saving) return
        saving = true
        updateDirtyBar()
        try {
            const patch = Object.fromEntries(entries)
            const res = await call('config:write', { sectionId: activeSectionId, patch })
            for (const [k] of entries) delete drafts[k]
            saved = await call('config:read')
            renderSection()
            const note = res.activeRestartNeeded?.length
                ? '저장했습니다. 재시작하면 새 설정이 적용됩니다.'
                : '설정을 저장했습니다.'
            toast(note)
        } catch (e) {
            toast(e.message, 'error')
        } finally {
            saving = false
            updateDirtyBar()
        }
    }

    async function handleRestartNow() {
        const targets = state.proc?.pendingRestarts || []
        if (targets.includes('server') && state.proc?.server?.canSendCommand) {
            const online = state.metrics?.connected ? Number(state.metrics.onlineCount || 0) : 0
            if (online > 0) {
                const r = await ask(
                    '서버 재시작',
                    `현재 ${online}명이 접속 중입니다. 어떻게 재시작할까요?`,
                    '10초 안내 후 재시작',
                    { altLabel: '바로 재시작' }
                )
                if (r.result === 'cancel') return
                try {
                    await call('proc:restart', { target: 'server', announceSeconds: r.ok ? 10 : 0 })
                    toast('서버를 재시작했습니다.')
                } catch (e) {
                    toast(e.message, 'error')
                }
            } else {
                try {
                    await call('proc:restart', { target: 'server' })
                    toast('서버를 재시작했습니다.')
                } catch (e) {
                    toast(e.message, 'error')
                }
            }
        }
        if (targets.includes('bot') && state.proc?.bot?.status === 'running') {
            try {
                await call('proc:restart', { target: 'bot' })
                toast('디스코드 봇을 재시작했습니다.')
            } catch (e) {
                toast(e.message, 'error')
            }
        }
    }

    function init() {
        $('openSettingFileBtn').onclick = () => {
            const sec = schema.find(s => s.id === activeSectionId)
            if (!sec?.openTarget) return
            call('config:openFile', { fileId: sec.openTarget }).catch(e => toast(e.message, 'error'))
        }
        $('settingsResetBtn').onclick = () => {
            const sec = schema.find(s => s.id === activeSectionId)
            if (!sec) return
            for (const f of sec.fields) delete drafts[f.id]
            renderSection()
        }
        $('settingsSaveBtn').onclick = saveActiveSection
        $('settingsRestartNowBtn').onclick = handleRestartNow
        reload()
    }

    function onActivate() {
        updateRestartBanner()
    }

    function onProcState() {
        updateRestartBanner()
    }

    window.AdminTabs.settings = { init, onActivate, onProcState, reload }
})()
