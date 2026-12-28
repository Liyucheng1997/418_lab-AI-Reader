// 复制公式：PDF 转出来的 EPUB 里，每个公式都带着 LaTeX 源码（MathML 的 alttext、图片公式的 alt），
// 复制时换成 $$…$$（Ctrl+C）或 $…$（Ctrl+Shift+C，以及夹在文字里的公式），粘贴到 Markdown / Obsidian 里就是公式。
import { toast } from '../lib/ui.jsx'

const FORMULA = 'math, img.math-inline, img.math-display, code.math-src'

const texOf = el => {
  const s = el.localName === 'math'
    ? el.getAttribute('alttext') || el.querySelector('annotation[encoding="application/x-tex"]')?.textContent
    : el.localName === 'img' ? el.getAttribute('alt') : el.textContent
  return (s || '').replace(/\s+/g, ' ').trim() // 公式里不能有空行，$ 内侧也不能有空格
}

// 独占一行的公式（行间公式）；其余是夹在文字里的行内公式
const isBlock = el => el.getAttribute('display') === 'block' || el.classList.contains('math-display') || !!el.closest('.math-block')

// 选区是不是真的选到了这个公式里的内容（只是边界碰到不算）
function touches(range, el) {
  if (!range.intersectsNode(el)) return false
  if (el.localName === 'img') return true
  const r = el.ownerDocument.createRange()
  r.selectNodeContents(el)
  if (range.compareBoundaryPoints(Range.START_TO_START, r) > 0) r.setStart(range.startContainer, range.startOffset)
  if (range.compareBoundaryPoints(Range.END_TO_END, r) < 0) r.setEnd(range.endContainer, range.endOffset)
  return !!r.toString().trim()
}

/**
 * 选区的文字，公式换成 mark 包着的 LaTeX；选区里没有公式时返回 null。
 * 只选了公式的一部分，也给整个公式。
 * 只选了一个公式：按 mark；连着文字（或好几个公式）一起选：行内公式总是 $…$，独占一行的才按 mark。
 */
export function latexText(range, mark = '$$') {
  const top = range.commonAncestorContainer
  const root = top.nodeType === 1 ? top : top.parentElement
  if (!root) return null
  const wrap = (tex, m = mark) => m + tex + m
  const whole = root.closest(FORMULA)
  if (whole) return texOf(whole) ? wrap(texOf(whole)) : null

  const win = root.ownerDocument.defaultView
  const formulas = []
  let out = '', gap = 0 // gap：下一段文字前要空几行
  let extra = false // 除了公式和它的编号，还选了别的文字
  const put = s => {
    if (gap && out.trim()) { out = out.trimEnd() + '\n'.repeat(gap); s = s.trimStart() }
    gap = 0
    if (/\s$/.test(out)) s = s.replace(/^ +/, '')
    out += s
  }
  const walk = (node, pre, eqno) => {
    if (!range.intersectsNode(node)) return
    if (node.nodeType === 3) {
      let s = node.data.slice(node === range.startContainer ? range.startOffset : 0, node === range.endContainer ? range.endOffset : undefined)
      if (!pre) s = s.replace(/\s+/g, ' ')
      if (!s || (gap && !s.trim())) return
      if (s.trim() && !eqno) extra = true
      put(s)
      return
    }
    if (node.nodeType !== 1) return
    if (node.localName === 'br') { gap = Math.max(gap, 1); return }
    if (node.matches(FORMULA) && texOf(node)) {
      if (!touches(range, node)) return
      const s = wrap(texOf(node), isBlock(node) ? mark : '$')
      formulas.push(node)
      put((!gap && out.endsWith('$') ? ' ' : '') + s)
      return
    }
    const css = win.getComputedStyle(node)
    if (css.display === 'none') return
    const lines = eqno || /^(inline|contents|ruby|table-cell)/.test(css.display) || node.namespaceURI?.endsWith('MathML') ? 0
      : /^(li|dt|dd|tr)$/.test(node.localName) ? 1 : 2
    gap = Math.max(gap, lines)
    const kids = [...node.childNodes]
    // 编号在页面右侧，但在代码里排在公式前面：复制时放到公式后面
    const nums = node.classList.contains('math-block') ? kids.filter(k => k.classList?.contains('eqno')) : []
    for (const k of kids) if (!nums.includes(k)) walk(k, /^(pre|break-spaces)/.test(css.whiteSpace), eqno)
    for (const k of nums) if (range.intersectsNode(k)) { put(' '); walk(k, false, true) }
    if (css.display === 'table-cell') { gap = 0; put('\t') } else gap = Math.max(gap, lines)
  }
  walk(root, false, false)
  if (!formulas.length) return null
  // 只选了一个公式：顺带扫到的编号不要
  return formulas.length === 1 && !extra ? wrap(texOf(formulas[0])) : out.trim()
}

export const COPIED_TEX = '已复制，公式为 LaTeX 格式'

// 书页（iframe）里的位置 → 窗口里的位置
export const frameRect = (doc, rect) => {
  const frame = doc.defaultView?.frameElement
  if (!frame) return rect
  const fr = frame.getBoundingClientRect()
  const sx = fr.width / (frame.offsetWidth || fr.width) || 1
  const sy = fr.height / (frame.offsetHeight || fr.height) || 1
  return { left: fr.left + rect.left * sx, right: fr.left + rect.right * sx, top: fr.top + rect.top * sy, bottom: fr.top + rect.bottom * sy }
}

// ---------- 鼠标停在公式上：提示可以复制 ----------
// 当前提示的公式：{ el, rect }，由 FormulaTip 显示；rect 是窗口里的位置
let hovered = null, showTimer, hideTimer, waiting = null
const subs = new Set()
const setHovered = h => { hovered = h; subs.forEach(f => f()) }
export const subscribeFormula = f => { subs.add(f); return () => subs.delete(f) }
export const hoveredFormula = () => hovered

export function hideFormulaTip() {
  clearTimeout(showTimer)
  clearTimeout(hideTimer)
  waiting = null
  if (hovered) setHovered(null)
}
// 鼠标从公式移到按钮上要经过一点空隙，所以晚一点再收起
export const keepFormulaTip = () => clearTimeout(hideTimer)
export function leaveFormula() {
  clearTimeout(showTimer)
  waiting = null
  clearTimeout(hideTimer)
  if (hovered) hideTimer = setTimeout(hideFormulaTip, 350)
}

// 鼠标下面的公式。独占一行的公式，元素和正文一样宽，两侧空白处不算
function formulaAt(ev) {
  const el = ev.target.closest?.(FORMULA)
  if (!el || !texOf(el) || /^\^\s*(\{[^{}]*\}|.)$/.test(texOf(el))) return null // 只有一个上标的是注释号，不是公式
  let r = el.getBoundingClientRect()
  if (el.localName !== 'img') {
    const inner = el.ownerDocument.createRange()
    inner.selectNodeContents(el)
    r = inner.getBoundingClientRect()
  }
  if (ev.clientX < r.left - 6 || ev.clientX > r.right + 6 || ev.clientY < r.top - 6 || ev.clientY > r.bottom + 6) return null
  return { el, rect: r }
}

export async function copyFormula(mark) {
  if (!hovered) return
  try {
    await navigator.clipboard.writeText(mark + texOf(hovered.el) + mark)
    toast(`已复制，公式为 ${mark}…${mark} 格式`, 'success')
  } catch { toast('复制失败，请再试一次', 'error') }
}
const isCopyKey = e => (e.ctrlKey || e.metaKey) && !e.altKey && e.code === 'KeyC'
// 没选中文字时，快捷键复制鼠标停着的那个公式
export function onFormulaKey(e) {
  if (!hovered || !isCopyKey(e)) return
  e.preventDefault()
  copyFormula(e.shiftKey ? '$' : '$$')
}

// 书页里的公式：悬停提示、Ctrl+C / Ctrl+Shift+C；没选到公式时照常复制文字
export function attachFormulaCopy(doc) {
  const selected = () => {
    const sel = doc.getSelection()
    return sel && !sel.isCollapsed && sel.rangeCount ? sel : null
  }
  doc.addEventListener('copy', e => {
    const sel = selected()
    const text = sel && latexText(sel.getRangeAt(0), '$$')
    if (!text) return
    e.preventDefault()
    e.clipboardData.setData('text/plain', text)
    toast(COPIED_TEX)
  })
  doc.addEventListener('keydown', async e => {
    if (!isCopyKey(e)) return
    const sel = selected()
    if (!sel) return onFormulaKey(e)
    if (!e.shiftKey) return // 交给上面的 copy 事件
    e.preventDefault()
    const text = latexText(sel.getRangeAt(0), '$')
    try {
      await navigator.clipboard.writeText(text || sel.toString())
      toast(text ? COPIED_TEX : '已复制')
    } catch { toast('复制失败，请再试一次', 'error') }
  })
  doc.addEventListener('mousemove', ev => {
    if (ev.buttons || selected()) return hideFormulaTip()
    const at = formulaAt(ev)
    if (!at) return leaveFormula()
    if (at.el === hovered?.el) { clearTimeout(showTimer); waiting = null; return keepFormulaTip() }
    if (at.el === waiting) return
    clearTimeout(showTimer)
    waiting = at.el
    showTimer = setTimeout(() => {
      keepFormulaTip()
      waiting = null
      setHovered({ el: at.el, rect: frameRect(doc, at.rect) })
    }, 250) // 鼠标路过不提示
  })
  doc.documentElement.addEventListener('mouseleave', leaveFormula)
  doc.addEventListener('pointerdown', hideFormulaTip)
  doc.addEventListener('wheel', hideFormulaTip, { passive: true })
}
