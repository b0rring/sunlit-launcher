const crypto = require('crypto')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { CONFIG_SECTIONS, getSection } = require('./config-schema')
const { resolveSafeTokenFile } = require('./paths')

const MAX_CONFIG_BACKUPS = 20

function sleepSync(ms) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

function detectEol(text) {
    return text.includes('\r\n') ? '\r\n' : '\n'
}

function writeFileAtomicSync(targetPath, content) {
    const dir = path.dirname(targetPath)
    fs.mkdirSync(dir, { recursive: true })
    const base = path.basename(targetPath)
    const tmp = path.join(dir, `.${base}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`)
    const clean = String(content).replace(/^\uFEFF/, '')
    let fd
    try {
        fd = fs.openSync(tmp, 'w')
        fs.writeFileSync(fd, clean, 'utf8')
        fs.fsyncSync(fd)
        fs.closeSync(fd)
        fd = null
        const delays = [50, 100, 200, 400, 800]
        for (let i = 0; ; i++) {
            try {
                fs.renameSync(tmp, targetPath)
                return
            } catch (err) {
                if ((err.code === 'EPERM' || err.code === 'EBUSY' || err.code === 'EACCES') && i < delays.length) {
                    sleepSync(delays[i])
                    continue
                }
                throw err
            }
        }
    } finally {
        if (fd != null) try { fs.closeSync(fd) } catch {}
        if (fs.existsSync(tmp)) try { fs.unlinkSync(tmp) } catch {}
    }
}

/* ---------- Java .properties ---------- */

function unescapePropValue(raw) {
    let out = ''
    for (let i = 0; i < raw.length; i++) {
        const c = raw[i]
        if (c !== '\\' || i + 1 >= raw.length) {
            out += c
            continue
        }
        const n = raw[++i]
        if (n === 't') out += '\t'
        else if (n === 'n') out += '\n'
        else if (n === 'r') out += '\r'
        else if (n === 'u' && i + 4 < raw.length) {
            const hex = raw.slice(i + 1, i + 5)
            if (/^[0-9a-fA-F]{4}$/.test(hex)) {
                out += String.fromCharCode(parseInt(hex, 16))
                i += 4
            } else out += '\\u'
        } else {
            out += n
        }
    }
    return out
}

function escapePropValue(val) {
    const s = String(val ?? '')
    if (/[\r\n\0]/.test(s)) throw new Error('설정 값에 줄바꿈 문자를 넣을 수 없습니다.')
    let out = s.replaceAll('\\', '\\\\')
    if (out.startsWith(' ')) out = '\\' + out
    return out
}

function parseProperties(text) {
    const map = {}
    for (const rawLine of String(text ?? '').split(/\r?\n/)) {
        const trimmed = rawLine.trim()
        if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('!')) continue
        const m = rawLine.match(/^\s*([^=:\s]+)\s*[=:]\s*(.*)$/)
        if (!m) continue
        map[m[1]] = unescapePropValue(m[2])
    }
    return map
}

function updatePropertiesText(text, patch) {
    const eol = detectEol(text)
    const lines = String(text ?? '').split(/\r?\n/)
    const remaining = new Map(Object.entries(patch))
    const out = lines.map(line => {
        const trimmed = line.trim()
        if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('!')) return line
        const m = line.match(/^(\s*)([^=:\s]+)(\s*[=:]\s*)(.*)$/)
        if (!m || !remaining.has(m[2])) return line
        const nextVal = escapePropValue(remaining.get(m[2]))
        remaining.delete(m[2])
        return `${m[1]}${m[2]}=${nextVal}`
    })
    for (const [key, val] of remaining.entries()) {
        if (out.length && out[out.length - 1] === '') out.splice(out.length - 1, 0, `${key}=${escapePropValue(val)}`)
        else out.push(`${key}=${escapePropValue(val)}`)
    }
    return out.join(eol)
}

/* ---------- Section-aware TOML ---------- */

function stripTomlInlineComment(raw) {
    let inStr = false
    let esc = false
    for (let i = 0; i < raw.length; i++) {
        const c = raw[i]
        if (inStr) {
            if (esc) { esc = false; continue }
            if (c === '\\') { esc = true; continue }
            if (c === '"') inStr = false
        } else {
            if (c === '"') inStr = true
            else if (c === '#') return raw.slice(0, i).trim()
        }
    }
    return raw.trim()
}

function parseTomlValue(raw) {
    const s = stripTomlInlineComment(raw)
    if (s === 'true') return true
    if (s === 'false') return false
    if (s.startsWith('"') && s.endsWith('"')) {
        try { return JSON.parse(s) } catch { return s.slice(1, -1) }
    }
    if (s.startsWith('[') && s.endsWith(']')) {
        try { return JSON.parse(s) } catch {
            const inner = s.slice(1, -1).trim()
            if (!inner) return []
            return inner.split(',').map(p => parseTomlValue(p.trim()))
        }
    }
    if (/^-?\d+$/.test(s)) return Number(s)
    if (/^-?\d+\.\d+$/.test(s)) return Number(s)
    return s
}

function formatTomlValue(val, type) {
    if (type === 'boolean') return val ? 'true' : 'false'
    if (type === 'int') return String(Math.trunc(Number(val)))
    if (type === 'float') {
        const n = Number(val)
        return Number.isInteger(n) ? `${n}.0` : String(n)
    }
    if (type === 'weekdays' || type === 'stringArray') {
        const arr = Array.isArray(val) ? val : []
        return `[${arr.map(v => JSON.stringify(String(v))).join(', ')}]`
    }
    const s = String(val ?? '')
    if (/[\r\n\0]/.test(s)) throw new Error('TOML 값에 줄바꿈을 넣을 수 없습니다.')
    return JSON.stringify(s)
}

function parseTomlSections(text) {
    const lines = String(text ?? '').split(/\r?\n/)
    const sections = { '': {} }
    let current = ''
    for (let i = 0; i < lines.length; i++) {
        const trimmed = lines[i].trim()
        if (!trimmed || trimmed.startsWith('#')) continue
        const sec = trimmed.match(/^\[([^\]]+)\]\s*(?:#.*)?$/)
        if (sec) {
            current = sec[1].trim()
            sections[current] ??= {}
            continue
        }
        const kv = lines[i].match(/^\s*([A-Za-z0-9_.-]+)\s*=\s*(.*)$/)
        if (!kv) continue
        let rawVal = kv[2]
        const stripped = stripTomlInlineComment(rawVal)
        if (stripped.startsWith('[') && !stripped.endsWith(']')) {
            let combined = stripped
            while (i + 1 < lines.length && !combined.endsWith(']')) {
                i++
                combined += ' ' + stripTomlInlineComment(lines[i])
            }
            rawVal = combined
        }
        sections[current][kv[1]] = parseTomlValue(rawVal)
    }
    return sections
}

function updateTomlText(text, updates) {
    const eol = detectEol(text)
    const lines = String(text ?? '').split(/\r?\n/)
    const byTarget = new Map()
    for (const u of updates) {
        byTarget.set(`${u.section || ''}\0${u.key}`, u)
    }
    const applied = new Set()
    const out = []
    let current = ''

    for (let i = 0; i < lines.length; i++) {
        const line = lines[i]
        const trimmed = line.trim()
        const sec = trimmed.match(/^\[([^\]]+)\]\s*(?:#.*)?$/)
        if (sec) {
            current = sec[1].trim()
            out.push(line)
            continue
        }
        if (trimmed && !trimmed.startsWith('#')) {
            const kv = line.match(/^(\s*)([A-Za-z0-9_.-]+)(\s*=\s*)(.*)$/)
            if (kv) {
                const targetId = `${current}\0${kv[2]}`
                const u = byTarget.get(targetId)
                if (u) {
                    const stripped = stripTomlInlineComment(kv[4])
                    if (stripped.startsWith('[') && !stripped.endsWith(']')) {
                        let combined = stripped
                        while (i + 1 < lines.length && !combined.endsWith(']')) {
                            i++
                            combined += ' ' + stripTomlInlineComment(lines[i])
                        }
                    }
                    out.push(`${kv[1]}${kv[2]} = ${formatTomlValue(u.value, u.type)}`)
                    applied.add(targetId)
                    continue
                }
            }
        }
        out.push(line)
    }

    // Append any missing keys inside their target section (or create section at EOF).
    for (const [targetId, u] of byTarget.entries()) {
        if (applied.has(targetId)) continue
        const secName = u.section || ''
        const formatted = `${secName ? '\t' : ''}${u.key} = ${formatTomlValue(u.value, u.type)}`
        if (!secName) {
            out.push(formatted)
            continue
        }
        const secIdx = out.findIndex(l => l.trim().match(/^\[([^\]]+)\]\s*(?:#.*)?$/)?.[1]?.trim() === secName)
        if (secIdx >= 0) {
            let insertAt = secIdx + 1
            while (insertAt < out.length && !/^\[[^\]]+\]/.test(out[insertAt].trim())) insertAt++
            while (insertAt > secIdx + 1 && out[insertAt - 1].trim() === '') insertAt--
            out.splice(insertAt, 0, formatted)
        } else {
            if (out.length && out[out.length - 1].trim() !== '') out.push('')
            out.push(`[${secName}]`, formatted)
        }
    }

    const result = out.join(eol)
    // Round-trip sanity check so broken TOML is never written.
    const reparsed = parseTomlSections(result)
    for (const u of updates) {
        const sec = reparsed[u.section || '']
        if (!sec || !(u.key in sec)) {
            throw new Error(`TOML 저장 검증 실패: [${u.section}] ${u.key}`)
        }
    }
    return result
}

/* ---------- user_jvm_args.txt ---------- */

function parseRamMb(raw) {
    const m = String(raw ?? '').trim().toUpperCase().match(/^(\d+)([MG])$/)
    if (!m) return null
    const num = Number(m[1])
    if (!Number.isFinite(num) || num <= 0) return null
    return m[2] === 'G' ? num * 1024 : num
}

function parseJvmArgs(text) {
    let xms = '4G'
    let xmx = '8G'
    for (const line of String(text ?? '').split(/\r?\n/)) {
        const trimmed = line.trim()
        if (!trimmed || trimmed.startsWith('#')) continue
        for (const tok of trimmed.split(/\s+/)) {
            const ms = tok.match(/^-Xms(\d+[MG])$/i)
            const mx = tok.match(/^-Xmx(\d+[MG])$/i)
            if (ms) xms = ms[1].toUpperCase()
            if (mx) xmx = mx[1].toUpperCase()
        }
    }
    return { xms, xmx }
}

function updateJvmArgsText(text, { xms, xmx }, totalMemBytes = os.totalmem()) {
    const msStr = String(xms ?? '').trim().toUpperCase()
    const mxStr = String(xmx ?? '').trim().toUpperCase()
    const msMb = parseRamMb(msStr)
    const mxMb = parseRamMb(mxStr)
    if (msMb == null || mxMb == null) throw new Error('메모리는 4G 또는 4096M 형식으로 입력해 주세요.')
    if (msMb < 512 || mxMb < 512) throw new Error('메모리는 최소 512M 이상이어야 합니다.')
    if (msMb > mxMb) throw new Error('최소 메모리(-Xms)는 최대 메모리(-Xmx)보다 클 수 없습니다.')
    const maxAllowedMb = Math.max(2048, Math.floor((totalMemBytes / (1024 * 1024)) * 0.85))
    if (mxMb > maxAllowedMb) {
        throw new Error(`최대 메모리가 PC 물리 메모리 허용 한도(${Math.floor(maxAllowedMb / 1024)}G)를 초과합니다.`)
    }

    const eol = detectEol(text)
    const lines = String(text ?? '').split(/\r?\n/)
    let placedMs = false
    let placedMx = false
    const out = []

    for (const line of lines) {
        const trimmed = line.trim()
        if (!trimmed || trimmed.startsWith('#')) {
            out.push(line)
            continue
        }
        const tokens = trimmed.split(/\s+/)
        const nextTokens = []
        for (const tok of tokens) {
            if (/^-Xms\d+[MG]$/i.test(tok)) {
                if (!placedMs) { nextTokens.push(`-Xms${msStr}`); placedMs = true }
            } else if (/^-Xmx\d+[MG]$/i.test(tok)) {
                if (!placedMx) { nextTokens.push(`-Xmx${mxStr}`); placedMx = true }
            } else {
                nextTokens.push(tok)
            }
        }
        if (nextTokens.length) out.push(nextTokens.join(' '))
    }
    if (!placedMx) out.unshift(`-Xmx${mxStr}`)
    if (!placedMs) out.unshift(`-Xms${msStr}`)
    return out.join(eol)
}

/* ---------- .env (discord-bot/.env) ---------- */

function parseEnvText(text) {
    const out = {}
    for (const rawLine of String(text ?? '').split(/\r?\n/)) {
        const line = rawLine.trim()
        if (!line || line.startsWith('#')) continue
        const eq = line.indexOf('=')
        if (eq <= 0) continue
        const key = line.slice(0, eq).trim()
        let val = line.slice(eq + 1).trim()
        if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
            val = val.slice(1, -1)
        } else {
            const hashIdx = val.indexOf(' #')
            if (hashIdx >= 0) val = val.slice(0, hashIdx).trim()
        }
        out[key] = val
    }
    return out
}

function formatEnvValue(val) {
    const s = String(val ?? '')
    if (/[\r\n\0]/.test(s)) throw new Error('.env 값에 줄바꿈을 넣을 수 없습니다.')
    if (/[\s#]/.test(s)) return `"${s.replaceAll('"', '')}"`
    return s
}

function updateEnvText(text, patch) {
    const eol = detectEol(text)
    const lines = String(text ?? '').split(/\r?\n/)
    const remaining = new Map(Object.entries(patch))
    const out = lines.map(line => {
        const trimmed = line.trim()
        if (!trimmed || trimmed.startsWith('#')) return line
        const eq = line.indexOf('=')
        if (eq <= 0) return line
        const key = line.slice(0, eq).trim()
        if (!remaining.has(key)) return line
        const val = formatEnvValue(remaining.get(key))
        remaining.delete(key)
        return `${key}=${val}`
    })
    for (const [key, val] of remaining.entries()) {
        if (out.length && out[out.length - 1] === '') out.splice(out.length - 1, 0, `${key}=${formatEnvValue(val)}`)
        else out.push(`${key}=${formatEnvValue(val)}`)
    }
    return out.join(eol)
}

/* ---------- ConfigStore Service ---------- */

class ConfigStore {
    constructor(paths, options = {}) {
        this.paths = paths
        this.totalMemBytes = options.totalMemBytes ?? os.totalmem()
    }

    getSchema() {
        return CONFIG_SECTIONS
    }

    _readFileSafe(filePath) {
        return fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : ''
    }

    _resolveBridgeTokenPath() {
        const toml = parseTomlSections(this._readFileSafe(this.paths.files.bridgeConfig))
        const rawRel = toml.bridge?.tokenFile || 'config/sunrifflecore-bridge.token'
        return resolveSafeTokenFile(this.paths.serverDir, rawRel)
    }

    readBridgeRuntimeInfo() {
        const toml = parseTomlSections(this._readFileSafe(this.paths.files.bridgeConfig))
        const enabled = Boolean(toml.bridge?.enabled)
        const port = Number.isInteger(toml.bridge?.port) ? toml.bridge.port : 25580
        let token = ''
        let tokenError = null
        try {
            const tokenPath = this._resolveBridgeTokenPath()
            if (fs.existsSync(tokenPath)) token = fs.readFileSync(tokenPath, 'utf8').trim()
        } catch (err) {
            tokenError = err.message
        }
        if (!token && process.env.SUNRIFFLE_BRIDGE_TOKEN) {
            token = process.env.SUNRIFFLE_BRIDGE_TOKEN.trim()
        }
        return { enabled, port, token, tokenError }
    }

    readAll() {
        const props = parseProperties(this._readFileSafe(this.paths.files.serverProperties))
        const vc = parseProperties(this._readFileSafe(this.paths.files.voicechatConfig))
        const jvm = parseJvmArgs(this._readFileSafe(this.paths.files.jvmArgs))
        const bridge = parseTomlSections(this._readFileSafe(this.paths.files.bridgeConfig))
        const common = parseTomlSections(this._readFileSafe(this.paths.files.commonConfig))
        const botEnv = parseEnvText(this._readFileSafe(this.paths.files.botEnv))

        let bridgeToken = ''
        try {
            const tp = this._resolveBridgeTokenPath()
            if (fs.existsSync(tp)) bridgeToken = fs.readFileSync(tp, 'utf8').trim()
        } catch {}

        const values = {
            'server.port': Number(props['server-port'] ?? 25565),
            'server.maxPlayers': Number(props['max-players'] ?? 20),
            'server.motd': String(props.motd ?? ''),
            'server.difficulty': String(props.difficulty ?? 'normal'),
            'server.viewDistance': Number(props['view-distance'] ?? 10),
            'server.simDistance': Number(props['simulation-distance'] ?? 10),
            'server.pvp': String(props.pvp ?? 'true') === 'true',
            'server.whitelist': String(props['white-list'] ?? 'false') === 'true',

            'jvm.xms': jvm.xms,
            'jvm.xmx': jvm.xmx,

            'vc.port': Number(vc.port ?? 24454),
            'vc.bindAddress': String(vc.bind_address ?? ''),
            'vc.voiceHost': String(vc.voice_host ?? ''),
            'vc.distance': Number(vc.max_voice_distance ?? 48),

            'bridge.enabled': Boolean(bridge.bridge?.enabled ?? false),
            'bridge.port': Number(bridge.bridge?.port ?? 25580),
            'bot.pollInterval': Number(botEnv.POLL_INTERVAL_MS ?? 1500),

            'common.pauseSeconds': Number(common.dayLength?.pauseSeconds ?? 1200),
            'common.demandEnabled': Boolean(common.demand?.enabled ?? true),
            'common.contestEnabled': Boolean(common.contest?.enabled ?? true),
            'common.maxBet': Number(common.gambling?.maxBet ?? 1024),
            'common.dailyLimit': Number(common.gambling?.dailyLimit ?? 10240),
            'common.nickPrice': Number(common.social?.nicknamePrice ?? 4096),
            'common.marketMax': Number(common.market?.maxListings ?? 10),
            'common.auctionFee': Number(common.auction?.feePercent ?? 5),
            'common.nightDays': Array.isArray(common.nightMarket?.days) ? common.nightMarket.days : []
        }

        const secrets = {
            'bridge.token': { configured: bridgeToken.length >= 16, length: bridgeToken.length },
            'bot.discordToken': { configured: Boolean(botEnv.DISCORD_BOT_TOKEN && !botEnv.DISCORD_BOT_TOKEN.startsWith('replace_with_')), length: (botEnv.DISCORD_BOT_TOKEN || '').length }
        }

        const files = {
            serverProperties: { exists: fs.existsSync(this.paths.files.serverProperties) },
            jvmArgs: { exists: fs.existsSync(this.paths.files.jvmArgs) },
            voicechatConfig: { exists: fs.existsSync(this.paths.files.voicechatConfig) },
            bridgeConfig: { exists: fs.existsSync(this.paths.files.bridgeConfig) },
            commonConfig: { exists: fs.existsSync(this.paths.files.commonConfig) },
            botEnv: { exists: fs.existsSync(this.paths.files.botEnv) }
        }

        return { values, secrets, files }
    }

    _backupNonSecretFile(filePath, stampDir) {
        if (!fs.existsSync(filePath)) return
        const rel = path.relative(this.paths.serverDir, filePath)
        if (rel.startsWith('..') || path.isAbsolute(rel)) return
        if (/\.env$|\.token$/i.test(filePath)) return
        const dest = path.join(stampDir, rel)
        fs.mkdirSync(path.dirname(dest), { recursive: true })
        fs.copyFileSync(filePath, dest)
    }

    _pruneBackups() {
        const dir = this.paths.configBackupsDir
        if (!fs.existsSync(dir)) return
        const entries = fs.readdirSync(dir, { withFileTypes: true })
            .filter(d => d.isDirectory())
            .map(d => d.name)
            .sort()
        for (const old of entries.slice(0, -MAX_CONFIG_BACKUPS)) {
            fs.rmSync(path.join(dir, old), { recursive: true, force: true })
        }
    }

    _validateField(field, raw) {
        if (field.type === 'boolean') return Boolean(raw)
        if (field.type === 'int') {
            const n = Number(raw)
            if (!Number.isInteger(n)) throw new Error(`${field.label}: 정수를 입력해 주세요.`)
            if (field.min != null && n < field.min) throw new Error(`${field.label}: ${field.min} 이상이어야 합니다.`)
            if (field.max != null && n > field.max) throw new Error(`${field.label}: ${field.max} 이하여야 합니다.`)
            return n
        }
        if (field.type === 'voicePort') {
            const n = Number(raw)
            if (!Number.isInteger(n) || (n !== -1 && (n < 1 || n > 65535))) {
                throw new Error(`${field.label}: -1 또는 1~65535 사이의 숫자를 입력해 주세요.`)
            }
            return n
        }
        if (field.type === 'float') {
            const n = Number(raw)
            if (!Number.isFinite(n)) throw new Error(`${field.label}: 숫자를 입력해 주세요.`)
            if (field.min != null && n < field.min) throw new Error(`${field.label}: ${field.min} 이상이어야 합니다.`)
            if (field.max != null && n > field.max) throw new Error(`${field.label}: ${field.max} 이하여야 합니다.`)
            return n
        }
        if (field.type === 'select') {
            const s = String(raw ?? '')
            if (!field.options.some(o => o.value === s)) throw new Error(`${field.label}: 허용되지 않은 값입니다.`)
            return s
        }
        if (field.type === 'weekdays') {
            if (!Array.isArray(raw)) throw new Error(`${field.label}: 요일 목록 형식이 올바르지 않습니다.`)
            const allowed = new Set(field.options.map(o => o.value))
            const clean = [...new Set(raw.map(String).filter(v => allowed.has(v)))]
            return clean
        }
        if (field.type === 'ram') {
            const s = String(raw ?? '').trim().toUpperCase()
            if (parseRamMb(s) == null) throw new Error(`${field.label}: 4G 또는 4096M 형식으로 입력해 주세요.`)
            return s
        }
        if (field.type === 'secret') {
            const s = String(raw ?? '').trim()
            if (!s) return null // Keep existing secret
            if (/[\s"'`\r\n\0]/.test(s)) throw new Error(`${field.label}: 공백이나 따옴표를 포함할 수 없습니다.`)
            if (field.minLength && s.length < field.minLength) {
                throw new Error(`${field.label}: 최소 ${field.minLength}자 이상 입력해 주세요.`)
            }
            if (field.maxLength && s.length > field.maxLength) {
                throw new Error(`${field.label}: ${field.maxLength}자 이하로 입력해 주세요.`)
            }
            return s
        }
        const s = String(raw ?? '')
        if (/[\r\n\0]/.test(s)) throw new Error(`${field.label}: 줄바꿈을 포함할 수 없습니다.`)
        if (field.maxLength && s.length > field.maxLength) {
            throw new Error(`${field.label}: ${field.maxLength}자 이하로 입력해 주세요.`)
        }
        return s
    }

    writeSection(sectionId, patch) {
        const section = getSection(sectionId)
        if (!section) throw new Error(`알 수 없는 설정 섹션입니다: ${sectionId}`)
        if (!patch || typeof patch !== 'object') throw new Error('저장할 설정 데이터가 없습니다.')

        const validated = {}
        const restartTargets = new Set()
        for (const field of section.fields) {
            if (!(field.id in patch)) continue
            const val = this._validateField(field, patch[field.id])
            if (field.type === 'secret' && val === null) continue
            validated[field.id] = val
            if (field.restartScope === 'server') restartTargets.add('server')
            else if (field.restartScope === 'bot') restartTargets.add('bot')
            else if (field.restartScope === 'both') { restartTargets.add('server'); restartTargets.add('bot') }
        }
        if (Object.keys(validated).length === 0) {
            return { backupDir: null, restartTargets: [], updatedFiles: [] }
        }

        const stamp = new Date().toISOString().replaceAll(':', '-').replace(/\..+$/, '')
        const stampDir = path.join(this.paths.configBackupsDir, stamp)
        const updatedFiles = []
        let createdBackup = false

        const backupOnce = filePath => {
            if (!fs.existsSync(filePath)) return
            const rel = path.relative(this.paths.serverDir, filePath)
            if (rel.startsWith('..') || path.isAbsolute(rel) || /\.env$|\.token$/i.test(filePath)) return
            this._backupNonSecretFile(filePath, stampDir)
            createdBackup = true
        }

        if (sectionId === 'basic' || sectionId === 'voicechat') {
            const targetFile = this.paths.files[section.fileId]
            const propPatch = {}
            for (const f of section.fields) {
                if (f.id in validated) propPatch[f.key] = String(validated[f.id])
            }
            const before = this._readFileSafe(targetFile)
            const next = updatePropertiesText(before, propPatch)
            backupOnce(targetFile)
            writeFileAtomicSync(targetFile, next)
            updatedFiles.push(path.basename(targetFile))
        } else if (sectionId === 'memory') {
            const targetFile = this.paths.files.jvmArgs
            const before = this._readFileSafe(targetFile)
            const cur = parseJvmArgs(before)
            const next = updateJvmArgsText(before, {
                xms: validated['jvm.xms'] ?? cur.xms,
                xmx: validated['jvm.xmx'] ?? cur.xmx
            }, this.totalMemBytes)
            backupOnce(targetFile)
            writeFileAtomicSync(targetFile, next)
            updatedFiles.push(path.basename(targetFile))
        } else if (sectionId === 'gameplay') {
            const targetFile = this.paths.files.commonConfig
            const before = this._readFileSafe(targetFile)
            const updates = section.fields
                .filter(f => f.id in validated)
                .map(f => ({ section: f.section, key: f.key, value: validated[f.id], type: f.type }))
            const next = updateTomlText(before, updates)
            backupOnce(targetFile)
            writeFileAtomicSync(targetFile, next)
            updatedFiles.push(path.basename(targetFile))
        } else if (sectionId === 'discord') {
            const bridgeUpdates = []
            if ('bridge.enabled' in validated) bridgeUpdates.push({ section: 'bridge', key: 'enabled', value: validated['bridge.enabled'], type: 'boolean' })
            if ('bridge.port' in validated) bridgeUpdates.push({ section: 'bridge', key: 'port', value: validated['bridge.port'], type: 'int' })
            if (bridgeUpdates.length) {
                const bf = this.paths.files.bridgeConfig
                const next = updateTomlText(this._readFileSafe(bf), bridgeUpdates)
                backupOnce(bf)
                writeFileAtomicSync(bf, next)
                updatedFiles.push(path.basename(bf))
            }

            if ('bridge.token' in validated) {
                const tokenPath = this._resolveBridgeTokenPath()
                writeFileAtomicSync(tokenPath, validated['bridge.token'] + '\n')
                updatedFiles.push(path.basename(tokenPath))
            }

            const envPatch = {}
            if ('bridge.port' in validated) envPatch.BRIDGE_URL = `http://127.0.0.1:${validated['bridge.port']}`
            if ('bridge.token' in validated) envPatch.BRIDGE_TOKEN = validated['bridge.token']
            if ('bot.discordToken' in validated) envPatch.DISCORD_BOT_TOKEN = validated['bot.discordToken']
            if ('bot.pollInterval' in validated) envPatch.POLL_INTERVAL_MS = String(validated['bot.pollInterval'])

            if (Object.keys(envPatch).length && fs.existsSync(this.paths.botDir)) {
                const ef = this.paths.files.botEnv
                const baseText = fs.existsSync(ef)
                    ? this._readFileSafe(ef)
                    : this._readFileSafe(path.join(this.paths.botDir, '.env.example'))
                const nextEnv = updateEnvText(baseText, envPatch)
                writeFileAtomicSync(ef, nextEnv)
                updatedFiles.push('discord-bot/.env')
            }
        }

        if (createdBackup) this._pruneBackups()
        return {
            backupDir: createdBackup ? stampDir : null,
            restartTargets: [...restartTargets],
            updatedFiles
        }
    }
}

module.exports = {
    writeFileAtomicSync,
    parseProperties,
    updatePropertiesText,
    parseTomlSections,
    updateTomlText,
    parseRamMb,
    parseJvmArgs,
    updateJvmArgsText,
    parseEnvText,
    updateEnvText,
    ConfigStore
}
