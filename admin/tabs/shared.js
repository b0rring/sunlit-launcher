;(() => {
    const $ = id => document.getElementById(id)
    const make = (tag, text = '', props = {}) => Object.assign(document.createElement(tag), { textContent: text }, props)

    async function call(channel, arg) {
        const res = await window.admin.invoke(channel, arg)
        if (!res.ok) throw new Error(res.error)
        return res.value
    }

    function say(id, text, bad = false) {
        const el = $(id)
        if (!el) return
        el.textContent = text
        el.classList.toggle('bad', Boolean(bad))
    }

    let toastTimer = null
    function toast(text, level = 'info') {
        const el = $('toast')
        if (!el) return
        el.textContent = text
        el.className = 'toast' + (level === 'warn' ? ' warn' : level === 'error' ? ' error' : '')
        el.hidden = false
        clearTimeout(toastTimer)
        toastTimer = setTimeout(() => { el.hidden = true }, 4000)
    }

    function checkWords() {
        const wordsEl = $('words')
        const row = $('wordsRow')
        if (!wordsEl || !row) return
        const words = wordsEl.value.split('\n').map(w => w.trim()).filter(Boolean)
        wordsEl.setCustomValidity(row.hidden || (words.length && words.every(w => w.length > 2)) ? '' : '한 줄에 세 글자 이상으로 적어 주세요.')
    }

    if ($('words')) $('words').oninput = checkWords

    function ask(title, text, okLabel, options = {}) {
        const { words = null, checkLabel = null, checkDefault = true, altLabel = null, extra = null } = options
        $('askTitle').textContent = title
        $('askText').textContent = text
        $('askOk').textContent = okLabel
        $('wordsRow').hidden = words === null
        $('words').value = words ?? ''
        checkWords()

        const checkRow = $('askCheckRow')
        checkRow.hidden = !checkLabel
        $('askCheckLabel').textContent = checkLabel ?? ''
        $('askCheck').checked = Boolean(checkDefault)

        const altBtn = $('askAlt')
        altBtn.hidden = !altLabel
        altBtn.textContent = altLabel ?? ''

        const extraRow = $('askExtraRow')
        extraRow.replaceChildren()
        if (extra) {
            extraRow.append(extra)
            extraRow.hidden = false
        } else {
            extraRow.hidden = true
        }

        const dlg = $('ask')
        dlg.returnValue = ''
        dlg.showModal()
        return new Promise(resolve => {
            dlg.addEventListener('close', () => {
                resolve({
                    result: dlg.returnValue || 'cancel',
                    ok: dlg.returnValue === 'ok',
                    alt: dlg.returnValue === 'alt',
                    words: $('words').value,
                    checked: $('askCheck').checked
                })
            }, { once: true })
        })
    }

    function formatBytes(bytes) {
        const n = Number(bytes || 0)
        if (n < 1024) return `${n} B`
        if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
        if (n < 1024 ** 3) return `${(n / (1024 * 1024)).toFixed(1)} MB`
        return `${(n / (1024 ** 3)).toFixed(2)} GB`
    }

    function formatUptime(ms) {
        const s = Math.max(0, Math.floor(Number(ms || 0) / 1000))
        const h = Math.floor(s / 3600)
        const m = Math.floor((s % 3600) / 60)
        if (h > 0) return `${h}시간 ${m}분`
        return `${m}분`
    }

    window.AdminTabs = window.AdminTabs || {}
    window.AdminShared = {
        $,
        make,
        call,
        say,
        toast,
        ask,
        formatBytes,
        formatUptime,
        state: {
            env: null,
            proc: null,
            metrics: { connected: false },
            activeTab: 'console'
        }
    }
})()
