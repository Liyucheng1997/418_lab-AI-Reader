// 对照阅读：在正文旁边并排打开同一本书的另一种格式（读 EPUB 时看原版 PDF，反过来也行），翻页跟着正文走
import { useEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, X, Link2, Unlink2, LocateFixed, Maximize, ArrowLeftRight } from 'lucide-react'
import { loadFoliate, openBookRecord } from '../lib/foliate.js'
import { FORMAT_LABEL } from '../library/model.js'
import { bookCSS, resolveTheme } from './theme.js'
import { pageMapOf, positionOf, goToPosition } from './pagemap.js'

const keyOf = pos => !pos ? '' : pos.page ? 'p' + pos.page : 'f' + (pos.fraction || 0).toFixed(4)

export default function ComparePane({ record, position, mainExact, onLocate, onSwitch, onClose, rs, appDark, width, setWidth }) {
  const stageRef = useRef()
  const paneRef = useRef()
  const viewRef = useRef()
  const mapRef = useRef(null)
  const [ready, setReady] = useState(false)
  const [error, setError] = useState(null)
  const [loc, setLoc] = useState(null)
  const [follow, setFollow] = useState(true)
  const [zoom, setZoom] = useState('fit-page')
  const [dragging, setDragging] = useState(false)
  const isPdf = record.format === 'pdf'
  const isFixed = isPdf || record.format === 'cbz'
  const theme = resolveTheme(rs.bg, appDark)
  const posRef = useRef(position)
  posRef.current = position
  const synced = useRef('')
  const wheelAt = useRef(0)
  const zoomRef = useRef(zoom)
  zoomRef.current = zoom

  const sync = () => {
    const pos = posRef.current
    if (!viewRef.current || !pos) return
    synced.current = keyOf(pos)
    goToPosition(viewRef.current, isPdf, mapRef.current, pos)
  }

  // ---------- 打开 ----------
  useEffect(() => {
    let view, book, disposed = false
    ;(async () => {
      await loadFoliate()
      book = await openBookRecord(record)
      if (disposed) return book.destroy?.()
      if (book.rendition?.layout === 'pre-paginated') book.rendition.spread = 'none' // 半边窗口只放一页
      view = document.createElement('foliate-view')
      viewRef.current = view
      stageRef.current.append(view)
      view.addEventListener('relocate', e => {
        const d = e.detail
        setLoc({
          fraction: d.fraction ?? 0, range: d.range, pageItem: d.pageItem,
          index: d.section?.current ?? view.renderer?.index ?? 0, total: d.section?.total,
        })
      })
      view.addEventListener('load', e => {
        const { doc } = e.detail
        doc.addEventListener('wheel', onWheel, { passive: false })
        doc.addEventListener('keydown', onKey)
      })
      await view.open(book)
      mapRef.current = pageMapOf(book)
      applyLayout()
      await view.init({ lastLocation: null, showTextStart: !posRef.current })
      if (disposed) return
      sync()
      setReady(true)
    })().catch(e => { console.error(e); setError(e.message || String(e)) })
    return () => {
      disposed = true
      view?.close?.()
      view?.remove()
      book?.destroy?.()
    }
  }, [])

  // ---------- 排版：PDF 适应页面 / 宽度；可重排的格式用和正文一样的字体、字号 ----------
  const applyLayout = () => {
    const view = viewRef.current
    if (!view?.renderer) return
    if (view.isFixedLayout) view.renderer.setAttribute('zoom', zoomRef.current)
    else {
      view.renderer.setStyles?.(bookCSS(rs, theme))
      view.renderer.setAttribute('flow', rs.flow)
      view.renderer.setAttribute('gap', '6%')
      view.renderer.setAttribute('margin', `${Math.min(rs.margin, 32)}px`)
      view.renderer.setAttribute('max-inline-size', `${rs.maxWidth}px`)
      view.renderer.setAttribute('max-column-count', '1')
    }
  }
  useEffect(() => { applyLayout() }, [rs, appDark, zoom])

  // ---------- 跟着正文翻页 ----------
  const posKey = keyOf(position)
  useEffect(() => {
    if (ready && follow && posKey !== synced.current) sync()
  }, [posKey, follow, ready])

  const turn = dir => dir > 0 ? viewRef.current?.goRight() : viewRef.current?.goLeft()
  const onWheel = e => {
    const view = viewRef.current
    if (!view) return
    if (view.isFixedLayout ? zoomRef.current === 'fit-width' : rs.flow === 'scrolled') return // 页内滚动
    e.preventDefault?.()
    const now = Date.now()
    if (now - wheelAt.current < 280 || Math.abs(e.deltaY) < 4) return
    wheelAt.current = now
    e.deltaY > 0 ? view.next() : view.prev()
  }
  const onKey = e => {
    if (e.ctrlKey || e.metaKey || e.altKey) return
    if (['ArrowLeft', 'PageUp', 'ArrowUp'].includes(e.key)) { e.preventDefault(); e.stopPropagation(); viewRef.current?.prev() }
    else if (['ArrowRight', 'PageDown', 'ArrowDown', ' '].includes(e.key)) { e.preventDefault(); e.stopPropagation(); viewRef.current?.next() }
  }

  // ---------- 拖动分隔条调宽度 ----------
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

  const fmt = FORMAT_LABEL[record.format] || record.format.toUpperCase()
  const here = loc && (isPdf ? `${loc.index + 1} / ${loc.total ?? '?'} 页` : `${Math.round(loc.fraction * 1000) / 10}%`)
  const exact = isPdf ? mainExact : !!mapRef.current // 能按原书页码精确对上，还是只能按进度大致对齐

  return (
    <div className="cmp-pane" ref={paneRef} style={{ flexBasis: `${width * 100}%` }}>
      <div className="cmp-divider" title="拖动调整宽度" onPointerDown={startDrag} onDoubleClick={() => setWidth(0.5)} />
      <div className="cmp-card">
      <div className="cmp-head">
        <span className="cmp-title">{isPdf ? '原文' : '对照'}<span className="fmt-tag">{fmt}</span></span>
        {ready && !exact && <span className="cmp-hint" title="这本 EPUB 里没有原书页码标记（不是用“转换为 EPUB”生成的），只能按阅读进度的比例大致对齐，再手动翻页微调">按进度大致对齐</span>}
        <span className="grow" />
        <button className="icon-btn mini" title="上一页" onClick={() => turn(-1)}><ChevronLeft size={16} /></button>
        <span className="cmp-page tabular">{here || '…'}</span>
        <button className="icon-btn mini" title="下一页" onClick={() => turn(1)}><ChevronRight size={16} /></button>
        <button className={`icon-btn mini ${follow ? 'on' : ''}`} title={follow ? '正在跟着正文翻页（点击取消）' : '跟着正文翻页'} onClick={() => setFollow(v => !v)}>
          {follow ? <Link2 size={15} strokeWidth={1.9} /> : <Unlink2 size={15} strokeWidth={1.9} />}
        </button>
        <button className="icon-btn mini" title="把正文翻到这一页" onClick={() => loc && onLocate(positionOf(loc, isPdf, mapRef.current))}><LocateFixed size={15} strokeWidth={1.9} /></button>
        {isFixed && (
          <button className={`icon-btn mini ${zoom === 'fit-width' ? 'on' : ''}`} title={zoom === 'fit-width' ? '适应页面' : '适应宽度（放大看细节）'}
            onClick={() => setZoom(z => z === 'fit-width' ? 'fit-page' : 'fit-width')}><Maximize size={14} strokeWidth={1.9} /></button>
        )}
        <button className="icon-btn mini" title={`换成读这个 ${fmt}（两边对调）`} onClick={() => onSwitch(loc && positionOf(loc, isPdf, mapRef.current))}><ArrowLeftRight size={14} strokeWidth={1.9} /></button>
        <button className="icon-btn mini" title="关闭对照" onClick={onClose}><X size={15} /></button>
      </div>
      <div className={`r-stage cmp-stage ${isFixed && theme.dark ? 'invert' : ''}`} ref={stageRef} onWheel={onWheel}
        style={isFixed ? { '--page-bg': theme.dark ? '#1c1c1e' : '#ffffff' } : null}>
        {!ready && !error && <div className="r-loading"><span className="spinner" />正在打开{record.cloud ? '（从 OneDrive 下载）' : ''}…</div>}
        {error && <div className="r-loading err">无法打开：{error}</div>}
      </div>
      </div>
      {dragging && <div className="cmp-shield" />}
    </div>
  )
}
