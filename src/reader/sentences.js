// 逐句对照：译文和原文已经逐段对应，这里在一段之内把句子对上（不用 AI，译好的书直接能用）。
// 一句可能译成两句，两句也可能并成一句，所以按“长度比例 + 标点 + 数字和专名”找整段最合理的配法。

const ABBR = /(?:^|[\s"“‘'(—-])(?:mr|mrs|ms|dr|prof|st|jr|sr|vs|etc|fig|figs|eq|eqs|eqn|eqns|no|vol|pp|p|ch|sec|cf|al|ed|eds|dept|gen|col|capt|lt|sgt|rev|hon|inc|ltd|co|corp|approx|e\.g|i\.e|a\.m|p\.m|u\.s|[a-z])\.$/i
const CLOSE = /["”’』」）)\]»]/

// → [[起, 止], …]：每句在原字符串里的范围（不含句间空白）
export function sentenceSpans(text) {
  const out = []
  let start = -1
  const push = end => { if (start >= 0 && end > start) out.push([start, end]); start = -1 }
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (start < 0) { if (/\s/.test(ch)) continue; start = i }
    if (!/[。！？!?….]/.test(ch)) continue
    let j = i + 1
    while (j < text.length && /[。！？!?….]/.test(text[j])) j++
    while (j < text.length && CLOSE.test(text[j])) j++
    const rest = text.slice(j)
    const next = rest.trimStart()[0] || ''
    if (/[，、；：,;:]/.test(next)) { i = j - 1; continue } // ‘消灭人类！’，一口咬住…… 句子还没完
    if (/[.!?…]/.test(ch)) {
      // 西文：后面要有空白才算句末，“!” cried he 这种小写接着的不算；3.14、Mr.、J. D. 不算
      const cjk = /[\p{Script=Han}\u3040-\u30ff]/u.test(next) || ch === '…'
      if (next && !cjk && !/^\s/.test(rest)) { i = j - 1; continue }
      if (/\p{Ll}/u.test(next)) { i = j - 1; continue }
      if (ch === '.' && j === i + 1 && ABBR.test(text.slice(Math.max(start, i - 8), j))) continue
    }
    // 中文：引号后面紧跟“他说”“某某喊道”，还是同一句；省略号后面接着说也不断开
    if (/[。！？!?…]/.test(ch) && next) {
      if (text.slice(i + 1, j).match(/[”’』」]/) && /^[^“”。！？]{0,12}(说|道|问|喊|叫|答|嚷|想|念|写)/.test(rest)) { i = j - 1; continue }
      if (ch === '…' && !/[“”。！？]/.test(text.slice(i + 1, j)) && !/^\s/.test(rest)) { i = j - 1; continue }
    }
    push(j)
    i = j - 1
  }
  push(text.trimEnd().length)
  return out
}

// 西文按字母数算长度，中文一个字约顶两三个字母；比例按整段实际的来，这里只管把空白和标点去掉
const weight = s => s.replace(/[\s\p{P}]/gu, '').length || 1
const marks = s => new Set(s.match(/\d+(?:[.,]\d+)*|[A-Za-z][A-Za-z-]{2,}/g) || [])
const ending = s => { const m = s.match(/[。！？!?….:：;；][”"’'』」）)\]]*$/); return !m ? '' : /[!！]/.test(m[0]) ? '!' : /[?？]/.test(m[0]) ? '?' : '.' }
const hanShare = list => { const s = list.join(''); return (s.match(/\p{Script=Han}/gu)?.length || 0) / (s.length || 1) }
const quoted = s => /^["“‘「『']/.test(s)

// 整本翻译时定的译名表：原文里有“Squealer”，译文里就该有“尖嗓”，是对句子最可靠的线索
let names = []
export function setNames(glossary) {
  names = (glossary || []).filter(([from, to]) => from.length > 2 && to).map(([from, to]) => [from.toLowerCase(), to])
}
const namesIn = (s, k) => { const low = k ? s : s.toLowerCase(), out = new Set(); names.forEach((n, i) => { if (low.includes(n[k])) out.add(i) }); return out }

// 几句对几句，和它们的代价（1 对 1 最常见）
const BEADS = [[1, 1, 0], [1, 2, 1.6], [2, 1, 1.6], [1, 3, 3.4], [3, 1, 3.4], [2, 2, 3], [1, 0, 6], [0, 1, 6]]

/**
 * a、b：两边的句子（字符串数组）→ [{ a: [第几句…], b: [第几句…] }, …]
 */
export function alignSentences(a, b) {
  if (!a.length || !b.length) return []
  if (a.length === 1 || b.length === 1) return [{ a: a.map((_, i) => i), b: b.map((_, i) => i) }]
  // 原文可能在 a 也可能在 b
  const zhIsB = hanShare(b) >= hanShare(a)
  const na = a.map(s => namesIn(s, zhIsB ? 0 : 1)), nb = b.map(s => namesIn(s, zhIsB ? 1 : 0))
  const union = (list, i, n) => { const u = new Set(); for (let k = i; k < i + n; k++) for (const x of list[k]) u.add(x); return u }
  const wa = a.map(weight), wb = b.map(weight)
  const ratio = wb.reduce((x, y) => x + y, 0) / wa.reduce((x, y) => x + y, 0)
  const ma = a.map(marks), mb = b.map(marks)
  const cost = (i, j, m, n) => {
    if (!m || !n) return 0
    let la = 0, lb = 0
    for (let k = i; k < i + m; k++) la += wa[k] * ratio
    for (let k = j; k < j + n; k++) lb += wb[k]
    // 长度差：按 Gale-Church 的思路，允许的偏差随长度的平方根增长
    let c = (la - lb) ** 2 / ((la + lb) / 2 + 2) / 2.2
    const ea = ending(a[i + m - 1]), eb = ending(b[j + n - 1])
    if (ea !== eb) c += ea === '?' || eb === '?' ? 1.6 : 0.8
    if (quoted(a[i]) !== quoted(b[j])) c += 0.9
    // 两边都出现的数字、没翻译的专名：对上了是强证据
    const inB = new Set()
    for (let k = j; k < j + n; k++) for (const x of mb[k]) inB.add(x)
    let hit = 0, digits = 0
    for (let k = i; k < i + m; k++) for (const x of ma[k]) { if (inB.has(x)) hit++; else if (/\d/.test(x)) digits++ }
    if (names.length) {
      const ua = union(na, i, m), ub = union(nb, j, n)
      let same = 0
      for (const x of ua) if (ub.has(x)) same++
      hit += Math.min(2, same) * 0.6
      c += Math.min(3, ua.size + ub.size - same * 2) * 0.45
    }
    return Math.max(0, c + Math.min(2, digits) * 0.8) - Math.min(3, hit) * 1.2
  }
  const N = a.length, M = b.length
  const best = Array.from({ length: N + 1 }, () => new Array(M + 1).fill(Infinity))
  const from = Array.from({ length: N + 1 }, () => new Array(M + 1))
  best[0][0] = 0
  for (let i = 0; i <= N; i++) for (let j = 0; j <= M; j++) {
    if (best[i][j] === Infinity) continue
    for (const [m, n, prior] of BEADS) {
      if (i + m > N || j + n > M) continue
      const c = best[i][j] + prior + cost(i, j, m, n)
      if (c < best[i + m][j + n]) { best[i + m][j + n] = c; from[i + m][j + n] = [m, n] }
    }
  }
  const out = []
  for (let i = N, j = M; i || j;) {
    const [m, n] = from[i][j]
    i -= m
    j -= n
    out.unshift({ a: Array.from({ length: m }, (_, k) => i + k), b: Array.from({ length: n }, (_, k) => j + k) })
  }
  return out
}

// ---------- 页面上的一段文字 ----------
// part：'src' = 双语版里附的原文，'main' = 正文（双语版里不含附的原文）
const cache = new WeakMap()
export function passage(el, part = 'main') {
  let c = cache.get(el)
  if (!c || c.size !== el.textContent.length) cache.set(el, c = { size: el.textContent.length })
  if (c[part]) return c[part]
  const nodes = []
  let text = ''
  const walk = el.ownerDocument.createTreeWalker(el, NodeFilter.SHOW_TEXT)
  for (let n; (n = walk.nextNode());) {
    const host = n.parentElement
    if (host.closest('rt, rp, script, style') || !!host.closest('.air-src') !== (part === 'src')) continue
    nodes.push({ node: n, at: text.length })
    text += n.data
  }
  const spans = sentenceSpans(text)
  return (c[part] = { el, part, nodes, text, spans, sents: spans.map(([s, e]) => text.slice(s, e).replace(/\s+/g, ' ')), pairs: new WeakMap() })
}

// 鼠标位置落在第几句；不在这段文字上返回 -1
export function sentenceAt(p, x, y) {
  const doc = p.el.ownerDocument
  const caret = doc.caretRangeFromPoint?.(x, y)
  const hit = caret && p.nodes.find(n => n.node === caret.startContainer)
  if (!hit) return -1
  const at = hit.at + caret.startOffset
  const i = p.spans.findIndex(([, e]) => at < e)
  return i < 0 ? p.spans.length - 1 : i
}

export function rangeOf(p, list) {
  if (!list.length) return null
  const from = p.spans[list[0]][0], to = p.spans[list.at(-1)][1]
  const r = p.el.ownerDocument.createRange()
  const a = p.nodes.findLast(n => n.at <= from), b = p.nodes.findLast(n => n.at < to)
  r.setStart(a.node, from - a.at)
  r.setEnd(b.node, to - b.at)
  return r
}

// 第 i 句在另一段里对应哪几句 → { own: 本边一起亮的句子, other: 对面的句子 }
export function matchOf(p, i, q) {
  let beads = p.pairs.get(q)
  if (!beads) p.pairs.set(q, beads = alignSentences(p.sents, q.sents))
  const bead = beads.find(b => b.a.includes(i))
  return { own: bead?.a || [i], other: bead?.b || [] }
}

// ---------- 鼠标悬停 ----------
let last = null // { el, part, i }
export function clearPair() { last = null; lightUp([]) }

/**
 * 鼠标停在 el 这一段的 (x, y)：这句话和对面对应的句子一起亮。
 * other：对面的那一段（没有就传 null）；双语版里附的原文自动算一边
 * onPair(range)：对面那句的位置（只在换了一句时调用一次）
 */
export function hoverPair({ el, target, x, y, other, onPair }) {
  const bi = !!el.querySelector('.air-src')
  const part = target?.closest?.('.air-src') ? 'src' : 'main'
  const p = passage(el, part)
  const i = sentenceAt(p, x, y)
  if (i < 0) return clearPair()
  if (last && last.el === el && last.part === part && last.i === i && last.other === other) return
  last = { el, part, i, other }
  const sides = []
  if (bi) sides.push(passage(el, part === 'src' ? 'main' : 'src'))
  if (other) sides.push(passage(other))
  if (!sides.length) return lightUp([])
  const ranges = []
  let own = [i]
  for (const q of sides) {
    const m = matchOf(p, i, q)
    if (m.own.length > own.length) own = m.own
    const r = rangeOf(q, m.other)
    ranges.push(r)
    if (r && q.el === other) onPair?.(r)
  }
  lightUp([rangeOf(p, own), ...ranges].filter(Boolean))
}

// ---------- 高亮（CSS Custom Highlight，不改动书页内容） ----------
const NAME = 'air-pair'
let lit = new Set() // 有高亮的窗口
export function lightUp(ranges) {
  const byWin = new Map()
  for (const r of ranges) {
    const win = r?.startContainer.ownerDocument.defaultView
    if (!win?.Highlight) continue
    if (!byWin.has(win)) byWin.set(win, [])
    byWin.get(win).push(r)
  }
  for (const win of lit) if (!byWin.has(win)) try { win.CSS.highlights.delete(NAME) } catch {}
  for (const [win, list] of byWin) {
    const doc = win.document
    if (!doc.getElementById('air-pair-style')) {
      const st = doc.createElement('style')
      st.id = 'air-pair-style'
      st.textContent = `::highlight(${NAME}) { background-color: rgba(255, 149, 0, 0.34); }`
      ;(doc.head || doc.documentElement).append(st)
    }
    win.CSS.highlights.set(NAME, new win.Highlight(...list))
  }
  lit = new Set(byWin.keys())
}
