// 도메인이나 IPv4 주소, 뒤에 :포트를 붙일 수 있다.
const isAddress = text => /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:\d{1,5})?$/i.test(text)

module.exports = { isAddress }
