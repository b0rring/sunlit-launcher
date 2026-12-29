// 간단한 무압축 zip. 테스트용 묶음 파일을 만들 때만 쓴다.
function zip(entries) {
    const crc = buf => require('zlib').crc32(buf)
    const locals = [], central = []
    let offset = 0
    for (const [name, text] of Object.entries(entries)) {
        const n = Buffer.from(name), d = Buffer.from(text)
        const common = Buffer.alloc(26)
        common.writeUInt16LE(20, 0); common.writeUInt32LE(crc(d), 10)
        common.writeUInt32LE(d.length, 14); common.writeUInt32LE(d.length, 18); common.writeUInt16LE(n.length, 22)
        const local = Buffer.concat([Buffer.from('PK\x03\x04'), common, n, d])
        const tail = Buffer.alloc(14); tail.writeUInt32LE(offset, 10)
        central.push(Buffer.concat([Buffer.from('PK\x01\x02'), Buffer.from([20, 0]), common, tail, n]))
        locals.push(local); offset += local.length
    }
    const dir = Buffer.concat(central), end = Buffer.alloc(18)
    end.writeUInt16LE(central.length, 4); end.writeUInt16LE(central.length, 6)
    end.writeUInt32LE(dir.length, 8); end.writeUInt32LE(offset, 12)
    return Buffer.concat([...locals, dir, Buffer.from('PK\x05\x06'), end])
}

module.exports = zip
