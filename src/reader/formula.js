// 复制公式：PDF 转出来的 EPUB 里，每个公式都带着 LaTeX 源码（MathML 的 alttext、图片公式的 alt），
// 复制时换成 $$…$$（Ctrl+C）或 $…$（Ctrl+Shift+C，以及夹在文字里的公式），粘贴到 Markdown / Obsidian 里就是公式。
import { toast } from '../lib/ui.jsx'

export const FORMULA = 'math, img.math-inline, img.math-display, code.math-src'

export const texOf = el => {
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

export const isCopyKey = e => (e.ctrlKey || e.metaKey) && !e.altKey && e.code === 'KeyC'

// 书页里选中内容后的 Ctrl+C / Ctrl+Shift+C；没选到公式时照常复制文字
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
    if (!isCopyKey(e) || !e.shiftKey) return // Ctrl+C 交给上面的 copy 事件
    const sel = selected()
    if (!sel) return
    e.preventDefault()
    const text = latexText(sel.getRangeAt(0), '$')
    try {
      await navigator.clipboard.writeText(text || sel.toString())
      toast(text ? COPIED_TEX : '已复制')
    } catch { toast('复制失败，请再试一次', 'error') }
  })
}
