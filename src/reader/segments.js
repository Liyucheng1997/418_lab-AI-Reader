// 把正在看的这一屏拆成段落，给“翻译对照”用：逐段翻译、逐段缓存，
// 换了字号重新分页、翻回上一页，同一段都不用再译一遍
export const BLOCKS = 'p, li, h1, h2, h3, h4, h5, h6, blockquote, dd, dt, figcaption, td, th, pre, div, section'
const leafCache = new WeakMap()
export const clean = s => (s || '').replace(/\s+/g, ' ').trim()

// 一章里所有“叶子”文字块（里面不再套别的块）
export function leafBlocks(doc) {
  let list = leafCache.get(doc)
  if (!list) {
    list = [...doc.body.querySelectorAll(BLOCKS)]
      .filter(el => !el.querySelector(BLOCKS) && clean(el.textContent) && !el.closest('nav, aside, [hidden]'))
    leafCache.set(doc, list)
  }
  return list
}

// 鼠标下面是哪一段
export function blockUnder(doc, target) {
  const all = leafBlocks(doc)
  let el = target
  while (el && !all.includes(el)) el = el.parentElement
  return el || null
}
// 这一章里的一段，在另一种语言的同一章里是哪一段（两边段落数一致才算对得上）
export function twinBlock(el, otherDoc) {
  if (!otherDoc?.body) return null
  const mine = leafBlocks(el.ownerDocument), theirs = leafBlocks(otherDoc)
  return mine.length === theirs.length ? theirs[mine.indexOf(el)] || null : null
}

// 段落指纹（FNV-1a）：同样的文字得到同样的 key
export function fingerprint(text) {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193) }
  return (h >>> 0).toString(36) + '.' + text.length.toString(36)
}

const segOf = el => ({
  el, text: clean(el.textContent),
  kind: /^h[1-6]$/.test(el.localName) ? 'h' : el.localName === 'pre' ? 'code' : 'p',
})

// 可重排的书（EPUB 等）：屏幕上看得见的段落，外加后面一小段（提前译好，翻页不用等）
export function visibleSegments(range, aheadChars = 1200) {
  const doc = range?.startContainer?.ownerDocument
  if (!doc?.body) return { segs: [], ahead: [] }
  const all = leafBlocks(doc)
  let first = -1, last = -1
  for (let i = 0; i < all.length; i++) {
    if (range.intersectsNode(all[i])) { if (first < 0) first = i; last = i } else if (first >= 0) break
  }
  if (first < 0) {
    const text = clean(range.toString())
    return { segs: text ? [{ text, kind: 'p' }] : [], ahead: [] }
  }
  const ahead = []
  for (let i = last + 1, n = 0; i < all.length && n < aheadChars; i++) {
    const s = segOf(all[i])
    ahead.push(s)
    n += s.text.length
  }
  return { segs: all.slice(first, last + 1).map(segOf), ahead }
}

// 选中文字所在的那一段，给查词、讲解做上下文
export function blockTextOf(range, limit = 900) {
  let el = range?.startContainer
  if (el?.nodeType === 3) el = el.parentElement
  const block = el?.closest?.(BLOCKS) || el
  return clean(block?.textContent).slice(0, limit)
}

export const hasLetters = text => /\p{L}/u.test(text)

// 这段文字本来就是目标语言（目前只判断中文），不用翻译
export function alreadyIn(lang, text) {
  if (lang !== '中文') return false
  const letters = text.match(/\p{L}/gu)
  if (!letters || letters.length < 6) return false
  if (/[\u3040-\u30ff\uac00-\ud7af]/.test(text)) return false // 日文假名、韩文
  return (text.match(/\p{Script=Han}/gu)?.length || 0) / letters.length > 0.6
}

// 模型按“[[编号]] 译文”逐段输出：边收边拆。返回 { map: 编号 → 译文, last: 还在输出的那一段的编号 }
export function parseNumbered(text) {
  const map = new Map()
  const re = /(?:^|\n)[ \t]*\[\[(\d+)\]\][ \t]*/g
  let m, prev = null
  while ((m = re.exec(text))) {
    if (prev) map.set(prev.n, text.slice(prev.end, m.index).trim())
    prev = { n: +m[1], end: re.lastIndex }
  }
  if (prev) map.set(prev.n, text.slice(prev.end).trim())
  return { map, last: prev?.n ?? null }
}
