// 点一下书页里的公式或图片：弹出复制按钮（界面在 CopyTip.jsx）
import { toast } from '../lib/ui.jsx'
import { FORMULA, texOf, isCopyKey } from './formula.js'

// 书页（iframe）里的位置 → 窗口里的位置
export const frameRect = (doc, rect) => {
  const frame = doc.defaultView?.frameElement
  if (!frame) return rect
  const fr = frame.getBoundingClientRect()
  const sx = fr.width / (frame.offsetWidth || fr.width) || 1
  const sy = fr.height / (frame.offsetHeight || fr.height) || 1
  return { left: fr.left + rect.left * sx, right: fr.left + rect.right * sx, top: fr.top + rect.top * sy, bottom: fr.top + rect.bottom * sy }
}

// 现在点中的：{ kind: 'formula' | 'image', el, rect, at }；rect、at（点的位置）都是窗口里的坐标
let tip = null
const subs = new Set()
const setTip = t => { tip = t; subs.forEach(f => f()) }
export const subscribeTip = f => { subs.add(f); return () => subs.delete(f) }
export const currentTip = () => tip
export function hideCopyTip() { // 返回刚才是不是开着
  if (!tip) return false
  setTip(null)
  return true
}

// 鼠标下面能复制的东西；没有就返回 null
export function copyTargetAt(ev) {
  const hit = ev.target.closest?.(FORMULA + ', img')
  if (!hit || hit.closest('a[href]')) return null
  const { clientX: x, clientY: y } = ev
  let r = hit.getBoundingClientRect()
  if (hit.matches(FORMULA) && texOf(hit)) {
    if (/^\^\s*(\{[^{}]*\}|.)$/.test(texOf(hit))) return null // 只有一个上标的是注释号，不是公式
    if (hit.localName !== 'img') { // 独占一行的公式，元素和正文一样宽，两侧空白处不算
      const inner = hit.ownerDocument.createRange()
      inner.selectNodeContents(hit)
      r = inner.getBoundingClientRect()
      if (x < r.left - 6 || x > r.right + 6 || y < r.top - 6 || y > r.bottom + 6) return null
    }
    return { kind: 'formula', el: hit, rect: r }
  }
  if (hit.localName !== 'img' || !hit.naturalWidth || r.width < 48 || r.height < 32) return null // 太小的是图标、生僻字
  // 占满一页的插图：两侧仍然用来翻页，点中间才算点图片
  if (r.height > innerHeight * 0.75 && Math.abs(x - (r.left + r.right) / 2) > r.width / 4) return null
  return { kind: 'image', el: hit, rect: r }
}

// 剪贴板只认 PNG：按原图尺寸重画一遍；透明的地方垫白，贴到深色笔记里线条才看得见
async function pngOf(img) {
  await img.decode?.().catch(() => {})
  const canvas = document.createElement('canvas')
  canvas.width = img.naturalWidth
  canvas.height = img.naturalHeight
  const g = canvas.getContext('2d')
  g.fillStyle = '#fff'
  g.fillRect(0, 0, canvas.width, canvas.height)
  g.drawImage(img, 0, 0, canvas.width, canvas.height)
  return new Promise((ok, fail) => canvas.toBlob(b => b ? ok(b) : fail(new Error('图片转换失败')), 'image/png'))
}

// mark：公式用 $$ 还是 $
export async function copyTip(mark = '$$') {
  if (!tip) return
  const { kind, el } = tip
  hideCopyTip()
  try {
    if (kind === 'image') await navigator.clipboard.write([new ClipboardItem({ 'image/png': await pngOf(el) })])
    else await navigator.clipboard.writeText(mark + texOf(el) + mark)
    toast(kind === 'image' ? '图片已复制' : `已复制，公式为 ${mark}…${mark} 格式`, 'success')
  } catch (e) { console.warn('复制失败', e); toast('复制失败，请再试一次', 'error') }
}
// 复制按钮开着、又没选中文字时，快捷键复制点中的公式或图片
export function onTipKey(e) {
  if (!tip || !isCopyKey(e)) return
  e.preventDefault()
  copyTip(e.shiftKey ? '$' : '$$')
}

export function attachCopyTip(doc) {
  const selecting = () => doc.getSelection()?.isCollapsed === false
  let before = null // 按下鼠标前就开着的那个：再点一次是收起
  doc.addEventListener('pointerdown', () => { before = tip?.el; hideCopyTip() })
  doc.addEventListener('click', ev => {
    const hit = !selecting() && copyTargetAt(ev)
    if (!hit || hit.el === before) return
    const p = frameRect(doc, { left: ev.clientX, right: ev.clientX, top: ev.clientY, bottom: ev.clientY })
    setTip({ ...hit, rect: frameRect(doc, hit.rect), at: { x: p.left, y: p.top } })
  })
  doc.addEventListener('keydown', e => { if (!selecting()) onTipKey(e) })
  doc.addEventListener('wheel', hideCopyTip, { passive: true })
  // 能点的地方只换成手形光标，不弹东西
  let hand = false
  doc.addEventListener('mousemove', ev => {
    const on = !ev.buttons && !!copyTargetAt(ev)
    if (on !== hand) { hand = on; doc.documentElement.style.cursor = on ? 'pointer' : '' }
  })
}
