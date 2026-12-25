// 最小的 ZIP 读写：EPUB 就是一个 zip。改写一本书时，没动过的文件（图片、字体）直接搬压缩好的原始数据，不解压再压
const zlib = require('zlib')

const EOCD = 0x06054b50, CENTRAL = 0x02014b50, LOCAL = 0x04034b50

// → Map：文件名 → { method, crc, size, raw（压缩后的数据） }
function readZip(buf) {
  let end = -1
  for (let i = buf.length - 22; i >= 0 && i >= buf.length - 22 - 0xffff; i--) if (buf.readUInt32LE(i) === EOCD) { end = i; break }
  if (end < 0) throw new Error('文件不完整，不是有效的 EPUB')
  const count = buf.readUInt16LE(end + 10)
  const entries = new Map()
  let p = buf.readUInt32LE(end + 16)
  for (let i = 0; i < count; i++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== CENTRAL) throw new Error('EPUB 的文件目录已损坏')
    const flags = buf.readUInt16LE(p + 8)
    const method = buf.readUInt16LE(p + 10)
    const crc = buf.readUInt32LE(p + 16)
    const packed = buf.readUInt32LE(p + 20), size = buf.readUInt32LE(p + 24)
    const nameLen = buf.readUInt16LE(p + 28), extraLen = buf.readUInt16LE(p + 30), noteLen = buf.readUInt16LE(p + 32)
    const at = buf.readUInt32LE(p + 42)
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen)
    p += 46 + nameLen + extraLen + noteLen
    if (name.endsWith('/')) continue
    if (flags & 1) throw new Error('这本 EPUB 有加密，没法翻译')
    if (at + 30 > buf.length || buf.readUInt32LE(at) !== LOCAL) throw new Error('EPUB 里的文件已损坏：' + name)
    const start = at + 30 + buf.readUInt16LE(at + 26) + buf.readUInt16LE(at + 28)
    entries.set(name, { method, crc, size, raw: buf.subarray(start, start + packed) })
  }
  return entries
}

function unpack(entry) {
  if (entry.method === 0) return entry.raw
  if (entry.method === 8) return zlib.inflateRawSync(entry.raw)
  throw new Error('不支持的压缩方式')
}

function pack(data, store = false) {
  const buf = Buffer.isBuffer(data) ? data : typeof data === 'string' ? Buffer.from(data, 'utf8') : Buffer.from(data)
  return { method: store ? 0 : 8, crc: zlib.crc32(buf), size: buf.length, raw: store ? buf : zlib.deflateRawSync(buf) }
}

// entries：Map（同 readZip 的结果）。EPUB 规定 mimetype 必须排第一、不压缩
function writeZip(entries) {
  const list = [['mimetype', pack('application/epub+zip', true)], ...[...entries].filter(([n]) => n !== 'mimetype')]
  const out = [], dir = []
  let offset = 0
  for (const [name, e] of list) {
    const n = Buffer.from(name, 'utf8')
    const head = Buffer.alloc(30)
    head.writeUInt32LE(LOCAL, 0)
    head.writeUInt16LE(20, 4)
    head.writeUInt16LE(0x800, 6) // 文件名是 UTF-8
    head.writeUInt16LE(e.method, 8)
    head.writeUInt16LE(0x21, 12) // 日期：1980-01-01
    head.writeUInt32LE(e.crc, 14)
    head.writeUInt32LE(e.raw.length, 18)
    head.writeUInt32LE(e.size, 22)
    head.writeUInt16LE(n.length, 26)
    out.push(head, n, e.raw)
    const c = Buffer.alloc(46)
    c.writeUInt32LE(CENTRAL, 0)
    c.writeUInt16LE(20, 4)
    head.copy(c, 6, 4, 28) // 版本、标志、压缩方式、时间、校验、大小、名字长度
    c.writeUInt32LE(offset, 42)
    dir.push(c, n)
    offset += 30 + n.length + e.raw.length
  }
  const dirSize = dir.reduce((s, b) => s + b.length, 0)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(EOCD, 0)
  end.writeUInt16LE(list.length, 8)
  end.writeUInt16LE(list.length, 10)
  end.writeUInt32LE(dirSize, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...out, ...dir, end])
}

module.exports = { readZip, unpack, pack, writeZip }
