const ACCOUNT_REGEX = /^[A-Za-z0-9_]{1,16}$/
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function cleanSingleLine(raw, maxLen) {
    const s = String(raw ?? '').replace(/[\r\n\0\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim()
    return s.length <= maxLen ? s : s.slice(0, maxLen).trim()
}

class BridgeApi {
    constructor(configStore, options = {}) {
        this.configStore = configStore
        this.fetchImpl = options.fetchImpl ?? globalThis.fetch
        this.timeoutMs = options.timeoutMs ?? 2000
    }

    _runtime() {
        return this.configStore.readBridgeRuntimeInfo()
    }

    async _request(method, endpoint, body = undefined) {
        const info = this._runtime()
        if (!info.enabled) {
            const err = new Error('로컬 브리지가 꺼져 있습니다.')
            err.code = 'BRIDGE_DISABLED'
            throw err
        }
        if (!info.token || info.token.length < 16) {
            const err = new Error(info.tokenError || '브리지 토큰이 설정되지 않았습니다.')
            err.code = 'BRIDGE_NO_TOKEN'
            throw err
        }
        const url = `http://127.0.0.1:${info.port}${endpoint}`
        const headers = {
            Authorization: `Bearer ${info.token}`,
            Accept: 'application/json'
        }
        const init = {
            method,
            headers,
            signal: AbortSignal.timeout(this.timeoutMs)
        }
        if (body !== undefined) {
            headers['Content-Type'] = 'application/json'
            init.body = JSON.stringify(body)
        }
        const res = await this.fetchImpl(url, init)
        const text = await res.text()
        let parsed = null
        if (text) {
            try { parsed = JSON.parse(text) } catch { parsed = { raw: text } }
        }
        if (!res.ok || parsed?.ok === false) {
            const err = new Error(parsed?.error || `HTTP ${res.status}`)
            err.status = res.status
            err.code = parsed?.error || `HTTP_${res.status}`
            throw err
        }
        return parsed
    }

    async status() {
        try {
            const s = await this._request('GET', '/api/v1/status')
            return { connected: true, ...s }
        } catch (err) {
            return { connected: false, code: err.code || 'UNREACHABLE', error: err.message }
        }
    }

    async players() {
        try {
            const p = await this._request('GET', '/api/v1/players')
            return {
                connected: true,
                onlineCount: Number(p.onlineCount ?? 0),
                maxPlayers: Number(p.maxPlayers ?? 0),
                players: Array.isArray(p.players) ? p.players : []
            }
        } catch (err) {
            return { connected: false, code: err.code || 'UNREACHABLE', error: err.message, onlineCount: 0, maxPlayers: 0, players: [] }
        }
    }

    async announce(input, processManager) {
        const title = cleanSingleLine(input?.title, 120)
        if (!title) throw new Error('공지 제목을 입력해 주세요.')
        const subtitle = cleanSingleLine(input?.subtitle, 240)
        const rawSec = Number(input?.durationSeconds ?? 8)
        const durationSeconds = Number.isFinite(rawSec) ? Math.max(2, Math.min(30, Math.round(rawSec))) : 8
        const accentColor = Number.isFinite(Number(input?.accentColor)) ? (Number(input.accentColor) & 0xFFFFFF) : 0xFFC94D
        const playSound = input?.playSound !== false
        const relayDiscord = input?.relayDiscord !== false

        try {
            const res = await this._request('POST', '/api/v1/announce', {
                adminName: 'console',
                title,
                subtitle,
                durationSeconds,
                accentColor,
                playSound,
                relayDiscord
            })
            return { via: 'http', onlineCount: Number(res.onlineCount ?? 0) }
        } catch (err) {
            // Never fallback on auth/input/rate-limit errors from a live bridge.
            if (err.status === 400 || err.status === 401 || err.status === 429) {
                if (err.status === 401) throw new Error('브리지 토큰이 일치하지 않습니다. 설정 탭에서 브리지 토큰을 확인해 주세요.')
                if (err.status === 429) throw new Error('공지를 너무 빠르게 보냈습니다. 잠시 후 다시 시도해 주세요.')
                throw new Error(`공지 요청 오류: ${err.message}`)
            }

            // Fallback to console command ONLY when endpoint is missing (404/405) or bridge is off/unreachable AND managed server is running.
            const srvState = processManager?.getState?.('server')
            if (srvState?.canSendCommand && (err.status === 404 || err.status === 405 || !err.status)) {
                const safeTitle = title.replaceAll('|', '/')
                const safeSub = subtitle.replaceAll('|', '/')
                const cmdText = safeSub ? `${safeTitle} | ${safeSub}` : safeTitle
                processManager.sendCommand('server', `sunriffle announce ${durationSeconds} ${cmdText}`)
                return {
                    via: 'console-fallback',
                    note: '콘솔 호환 모드로 발송했습니다 (기본 금빛 색상, 알림음 및 디스코드 연동 켜짐).'
                }
            }
            if (srvState?.status === 'external') {
                throw new Error('외부 서버의 로컬 브리지에 연결할 수 없습니다. 설정 탭에서 브리지를 켜고 서버를 재시작해 주세요.')
            }
            throw new Error('서버가 실행 중이 아니거나 브리지에 연결할 수 없습니다.')
        }
    }

    async playerAction(input, processManager) {
        const action = String(input?.action ?? '')
        const account = String(input?.account ?? '').trim()
        if (!ACCOUNT_REGEX.test(account) && !UUID_REGEX.test(account)) {
            throw new Error('올바른 플레이어 계정명 또는 UUID가 아닙니다.')
        }
        const srvState = processManager?.getState?.('server')
        if (!srvState?.canSendCommand) {
            throw new Error('관리 창에서 실행 중인 서버에서만 빠른 유저 관리 명령을 보낼 수 있습니다.')
        }

        if (action === 'unmute') {
            processManager.sendCommand('server', `sunriffle unmute ${account}`)
            return { sent: true }
        }
        if (action === 'mute') {
            const mins = Number(input?.minutes ?? 60)
            if (!Number.isInteger(mins) || mins < 0 || mins > 525600) {
                throw new Error('채팅금지 시간은 0(영구) ~ 525600분 사이여야 합니다.')
            }
            const reason = cleanSingleLine(input?.reason, 80)
            const cmd = reason ? `sunriffle mute ${account} ${mins} ${reason}` : `sunriffle mute ${account} ${mins}`
            processManager.sendCommand('server', cmd)
            return { sent: true }
        }
        if (action === 'kick') {
            const reason = cleanSingleLine(input?.reason, 80)
            const cmd = reason ? `kick ${account} ${reason}` : `kick ${account}`
            processManager.sendCommand('server', cmd)
            return { sent: true }
        }
        throw new Error(`지원하지 않는 유저 관리 작업입니다: ${action}`)
    }
}

module.exports = { BridgeApi, cleanSingleLine }
