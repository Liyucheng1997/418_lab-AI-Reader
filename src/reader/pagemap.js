// 原书页码：用本机转换引擎从 PDF 转出来的 EPUB，正文里埋着“从这里开始是原书第 N 页”的标记
// （nav 里的 page-list，锚点是 secNNNN.xhtml#pg-N）。靠它把 EPUB 的位置和 PDF 的页一一对上；
// 别处来的 EPUB 没有这个标记，只能按全书进度的比例大致对齐。
import { leafBlocks } from './segments.js'
const OURS = /sec\d{4}\.xhtml#pg-(\d+)$/

// → [[页码, href], …]（按页码排序）；不是这种 EPUB 返回 null
export function pageMapOf(book) {
  const list = book?.pageList
  if (!list?.length) return null
  const pages = []
  for (const it of list) {
    const m = OURS.exec(it.href || '')
    if (!m) return null // 别的书自带的页码表是纸书页码，和 PDF 的第几页对不上
    pages.push([+m[1], it.href])
  }
  return pages.sort((a, b) => a[0] - b[0])
}

// 第 n 页的锚点；这一页没有标记（空白页、整页被去掉的目录页）就用它前面最近的一页
function hrefOfPage(map, n) {
  let lo = 0, hi = map.length - 1, hit = 0
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (map[mid][0] <= n) { hit = mid; lo = mid + 1 } else hi = mid - 1
  }
  return map[hit][1]
}

// ---------- 译本 ⇄ 原书：段落一一对应，按“第几章第几段、段内多少”定位 ----------
export function blockOf(loc) {
  const r = loc?.range, doc = r?.startContainer?.ownerDocument
  if (!doc?.body) return null
  const all = leafBlocks(doc)
  const n = all.findIndex(el => r.intersectsNode(el) && !(r.startContainer === el && r.startOffset === el.childNodes.length))
  if (n < 0) return null
  let at = 0
  const total = all[n].textContent.length
  try {
    const before = doc.createRange()
    before.selectNodeContents(all[n])
    if (before.comparePoint(r.startContainer, r.startOffset) === 0) { before.setEnd(r.startContainer, r.startOffset); at = before.toString().length / (total || 1) }
  } catch {}
  // 屏幕开头只剩上一段的最后几个字：算下一段
  return at > 0.985 && all[n + 1] ? { index: loc.index, n: n + 1, at: 0 } : { index: loc.index, n, at }
}
function blockAnchor(doc, { n, at }) {
  const el = leafBlocks(doc)[n]
  if (!el) return doc.body
  if (!at) return el
  let left = Math.floor(el.textContent.length * at)
  const walk = doc.createTreeWalker(el, NodeFilter.SHOW_TEXT)
  for (let t; (t = walk.nextNode());) {
    if (left < t.length) { const r = doc.createRange(); r.setStart(t, left); r.setEnd(t, Math.min(t.length, left + 1)); return r }
    left -= t.length
  }
  return el
}

// 阅读位置 → { page: 原书第几页（知道的话）, fraction: 全书进度 }
export function positionOf(loc, isPdf, map) {
  if (!loc) return null
  if (isPdf) return { page: loc.index + 1, fraction: loc.fraction }
  const block = blockOf(loc)
  const m = map && /#pg-(\d+)$/.exec(loc.pageItem?.href || '')
  // 有页码表但还没到第一个标记（封面、扉页）：算作有标记的第一页
  if (!m) return { page: map ? map[0][0] : null, fraction: loc.fraction, block }
  let page = +m[1]
  // 屏幕上同时有两页的内容时，以屏幕开头的那一页为准：页码标记前面还有一大段正文，说明开头属于上一页
  try {
    const doc = loc.range?.startContainer?.ownerDocument
    const el = doc?.getElementById('pg-' + page)
    if (el && page > 1 && !el.closest('h1, h2, h3, h4, h5, h6')) {
      const gap = doc.createRange()
      gap.setStart(loc.range.startContainer, loc.range.startOffset)
      gap.setEndBefore(el)
      if (!gap.collapsed && gap.toString().trim().length > 30) page -= 1
    }
  } catch {}
  return { page, fraction: loc.fraction, block }
}

// twin：位置来自这本书的译本 / 原书，可以精确到段
export async function goToPosition(view, isPdf, map, pos, twin) {
  if (!view || !pos) return
  if (twin && pos.block && view.book.sections[pos.block.index]) return view.renderer.goTo({ index: pos.block.index, anchor: doc => blockAnchor(doc, pos.block) })
  if (isPdf) {
    const n = view.book.sections.length
    if (pos.page) return view.goTo(Math.max(0, Math.min(n - 1, pos.page - 1)))
    return view.goToFraction(Math.max(0, Math.min(0.9999, pos.fraction || 0)))
  }
  if (pos.page && map) return view.goTo(hrefOfPage(map, pos.page))
  return view.goToFraction(Math.max(0, Math.min(1, pos.fraction || 0)))
}
