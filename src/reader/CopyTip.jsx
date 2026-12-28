import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Copy } from 'lucide-react'
import { subscribeTip, currentTip, hideCopyTip, copyTip, onTipKey } from './copyTip.js'

// 点了公式或图片之后：标出点中的是哪个，旁边弹出复制按钮
export default function CopyTip() {
  const tip = useSyncExternalStore(subscribeTip, currentTip)
  const ref = useRef()
  const [pos, setPos] = useState(null)

  useLayoutEffect(() => {
    if (!tip) return setPos(null)
    const { offsetWidth: w, offsetHeight: h } = ref.current
    // 公式：贴着公式上方；图片可能很大：贴着点的位置
    const box = tip.kind === 'image' ? { left: tip.at.x, right: tip.at.x, top: tip.at.y - 6, bottom: tip.at.y + 14 } : tip.rect
    const left = Math.max(10, Math.min(innerWidth - w - 10, (box.left + box.right) / 2 - w / 2))
    const above = box.top - h - 8
    setPos({ left, top: above < 56 ? box.bottom + 8 : above })
  }, [tip])

  useEffect(() => {
    // 焦点不在书页里时，快捷键也有效；点别处就收起
    const onKey = e => {
      if (e.target.closest?.('input, textarea, [contenteditable]') || !getSelection().isCollapsed) return
      onTipKey(e)
    }
    const onDown = e => { if (!ref.current?.contains(e.target)) hideCopyTip() }
    window.addEventListener('keydown', onKey)
    window.addEventListener('pointerdown', onDown)
    window.addEventListener('resize', hideCopyTip)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('pointerdown', onDown)
      window.removeEventListener('resize', hideCopyTip)
      hideCopyTip()
    }
  }, [])

  if (!tip) return null
  const r = tip.rect
  return (
    <>
      <div className={`copy-halo ${tip.kind}`} style={{ left: r.left - 5, top: r.top - 4, width: r.right - r.left + 10, height: r.bottom - r.top + 8 }} />
      <div ref={ref} className="copy-tip" style={pos || { visibility: 'hidden' }}>
        {tip.kind === 'image'
          ? <button className="pop-btn accent" title="复制图片，可以直接粘贴到笔记里（Ctrl + C）" onClick={() => copyTip()}><Copy size={14} />复制图片</button>
          : <>
              <button className="pop-btn accent" title="复制成 LaTeX：$$…$$，单独占一行（Ctrl + C）" onClick={() => copyTip('$$')}><Copy size={14} />复制公式</button>
              <button className="pop-btn" title="复制成 LaTeX：$…$，放在一行文字里（Ctrl + Shift + C）" onClick={() => copyTip('$')}>行内 $…$</button>
            </>}
      </div>
    </>
  )
}
