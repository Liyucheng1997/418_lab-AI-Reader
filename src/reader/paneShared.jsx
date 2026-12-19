// 对照栏的公共部分：功能切换（原文 / 翻译）、拖动分隔条调宽度
import { useState } from 'react'

// modes：[[id, 名称, 图标], …]
export function PaneTabs({ modes, mode, setMode }) {
  if (modes.length < 2) {
    const [, label, Icon] = modes[0]
    return <span className="cmp-title">{Icon && <Icon size={14} strokeWidth={1.9} />}{label}</span>
  }
  return (
    <div className="seg small cmp-tabs">
      {modes.map(([id, label, Icon]) => (
        <button key={id} className={mode === id ? 'active' : ''} onClick={() => setMode(id)}>
          {Icon && <Icon size={13} strokeWidth={1.9} />}{label}
        </button>
      ))}
    </div>
  )
}

// 分隔条：按住拖动改变对照栏占的比例；拖动时盖一层透明遮罩，免得书页（iframe）把鼠标事件吃掉
export function usePaneResize(paneRef, setWidth) {
  const [dragging, setDragging] = useState(false)
  const startDrag = e => {
    e.preventDefault()
    const body = paneRef.current.parentElement.getBoundingClientRect()
    const right = paneRef.current.getBoundingClientRect().right
    setDragging(true)
    const move = ev => setWidth(Math.max(0.25, Math.min(0.7, (right - ev.clientX) / body.width)))
    const up = () => {
      setDragging(false)
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }
  const divider = <div className="cmp-divider" title="拖动调整宽度，双击恢复对半" onPointerDown={startDrag} onDoubleClick={() => setWidth(0.5)} />
  const shield = dragging ? <div className="cmp-shield" /> : null
  return { divider, shield }
}
