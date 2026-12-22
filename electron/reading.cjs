// 阅读记录：真正读了多久、每天读了什么，以及“在读 / 读完”该怎么判定
// data.reading.days = { '2026-01-31': { 书的 id: 秒数 } }；书的记录上另有 readSec（累计秒数）、readFrac（这些时间里读过的篇幅，用来算阅读速度）

const ENGAGED = 120 // 累计读够两分钟才算“在读”；点开翻一翻不改阅读状态
const DONE = 0.995

const isEngaged = b => (b.readSec || 0) >= ENGAGED || (b.readFrac || 0) >= 0.5

// 阅读器每隔一会儿报一次：{ location, fraction, seconds, advance }，seconds / advance 是上次报告以来新增的
function applyProgress(data, book, { location, fraction, seconds = 0, advance = 0 }, now, day) {
  seconds = Math.max(0, Math.min(3600, Math.round(seconds) || 0))
  if (seconds) {
    book.readSec = (book.readSec || 0) + seconds
    const today = ((data.reading ||= { days: {} }).days[day] ||= {})
    today[book.id] = (today[book.id] || 0) + seconds
  }
  if (advance > 0) book.readFrac = Math.min(5, (book.readFrac || 0) + advance)
  book.lastReadAt = now
  if (location) book.location = location
  // 读完的书再打开看一眼，还是读完的；想重读，右键改成“在读”
  if (book.status === 'finished') return book
  if (fraction != null) book.progress = fraction
  if (book.status !== 'reading' && isEngaged(book)) book.status = 'reading'
  if (book.status === 'reading' && fraction >= DONE) book.status = 'finished'
  return book
}

// 手动改回“未读 / 想读”：之前累计的时间不再作数，免得下次一打开又立刻变成“在读”（每天的阅读记录不受影响）
function applyPatch(book, patch) {
  if (['unread', 'wishlist'].includes(patch.status) && patch.status !== book.status) Object.assign(book, { readSec: 0, readFrac: 0 })
  return Object.assign(book, patch)
}

module.exports = { applyProgress, applyPatch, isEngaged, ENGAGED }
