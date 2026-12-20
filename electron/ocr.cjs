// 以前内置 OCR 识别出的扫描页文字（只读）：识别引擎已去掉（扫描版改走“转换为 EPUB”），
// 已识别过的书仍按 library/ocr/<书 id>.json 铺文字层：{ total, pages: { 页序号: { paras: [[{ t: 文字, b: [左,上,右,下] }]] } } }
const path = require('path')
const fs = require('fs')

class OcrStore {
  constructor({ dir }) { this.dir = dir }
  file(bookId) { return path.join(this.dir, bookId + '.json') }
  get(bookId) {
    try { return JSON.parse(fs.readFileSync(this.file(bookId), 'utf8')) } catch { return { total: 0, pages: {} } }
  }
  remove(bookId) { fs.rmSync(this.file(bookId), { force: true }) }
}

module.exports = { OcrStore }
