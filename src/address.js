// 도메인이나 IPv4 주소, 뒤에 :포트(1..65535)를 붙일 수 있다.
const DEFAULT_PORT = 25565
const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i
const OCTET = /^(?:0|[1-9]\d{0,2})$/
const PORT = /^[1-9]\d{0,4}$/

function isValidHost(host) {
    if (typeof host !== 'string' || !host || host.length > 253) return false
    const labels = host.split('.')
    if (labels.some(l => !LABEL.test(l))) return false
    if (/^\d+$/.test(labels[labels.length - 1])) {
        return labels.length === 4 && labels.every(l => OCTET.test(l) && Number(l) <= 255)
    }
    return true
}

function isValidPort(port) {
    if (typeof port === 'number') return Number.isInteger(port) && port >= 1 && port <= 65535
    if (typeof port !== 'string' || !PORT.test(port)) return false
    const n = Number(port)
    return n >= 1 && n <= 65535
}

function splitAddress(text) {
    if (typeof text !== 'string') return null
    const raw = text.trim()
    if (!raw) return null
    const parts = raw.split(':')
    if (parts.length > 2) return null
    const [host, portStr] = parts
    if (!isValidHost(host)) return null
    if (portStr !== undefined && !isValidPort(portStr)) return null
    const port = portStr !== undefined ? Number(portStr) : DEFAULT_PORT
    return { host, port, hasPort: portStr !== undefined }
}

function joinAddress(host, port = DEFAULT_PORT) {
    const cleanHost = typeof host === 'string' ? host.trim() : ''
    if (!isValidHost(cleanHost)) return null
    const rawPort = port === undefined || port === null || port === '' ? DEFAULT_PORT : port
    const portStr = typeof rawPort === 'string' ? rawPort.trim() : rawPort
    if (!isValidPort(portStr)) return null
    const portNum = Number(portStr)
    return portNum === DEFAULT_PORT ? cleanHost : `${cleanHost}:${portNum}`
}

const isAddress = text => typeof text === 'string' && text === text.trim() && splitAddress(text) !== null

module.exports = {
    DEFAULT_PORT,
    isAddress,
    splitAddress,
    joinAddress,
    parseAddress: splitAddress,
    formatAddress: joinAddress
}
