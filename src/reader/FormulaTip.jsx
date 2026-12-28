import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Copy } from 'lucide-react'
import { subscribeFormula, hoveredFormula, hideFormulaTip, keepFormulaTip, leaveFormula, copyFormula, onFormulaKey } from './formula.js'

// 鼠标停在公式上时：公式浅浅亮起，旁边浮出“复制公式”
export default function FormulaTip() {
  const hover = useSyncExternalStore(subscribeFormula, hoveredFormula)
  const ref = useRef()
  const [pos, setPos] = useState(null)

  useLayoutEffect(() => {
    if (!hover) return setPos(null)
    const { offsetWidth: w, offsetHeight: h } = ref.current
    const r = hover.rect
    const left = Math.max(10, Math.min(innerWidth - w - 10, (r.left + r.right) / 2 - w / 2))
    const above = r.top - h - 8
    setPos({ left, top: above < 56 ? r.bottom + 8 : above })
  }, [hover])

  useEffect(() => {
    // 焦点不在书页里时（比如刚点过工具栏），快捷键也有效
    const onKey = e => {
      if (e.target.closest?.('input, textarea, [contenteditable]') || !getSelection().isCollapsed) return
      onFormulaKey(e)
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('resize', hideFormulaTip)
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('resize', hideFormulaTip); hideFormulaTip() }
  }, [])

  if (!hover) return null
  const r = hover.rect
  const copy = mark => { copyFormula(mark); hideFormulaTip() }
  return (
    <>
      <div className="formula-halo" style={{ left: r.left - 5, top: r.top - 4, width: r.right - r.left + 10, height: r.bottom - r.top + 8 }} />
      <div ref={ref} className="formula-tip" style={pos || { visibility: 'hidden' }} onMouseEnter={keepFormulaTip} onMouseLeave={leaveFormula}>
        <button className="pop-btn accent" title="复制成 LaTeX：$$…$$，单独占一行（Ctrl + C）" onClick={() => copy('$$')}><Copy size={14} />复制公式</button>
        <button className="pop-btn" title="复制成 LaTeX：$…$，放在一行文字里（Ctrl + Shift + C）" onClick={() => copy('$')}>行内 $…$</button>
      </div>
    </>
  )
}
