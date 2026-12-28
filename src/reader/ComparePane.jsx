// 对照阅读：在正文旁边并排打开同一本书的另一种格式（读 EPUB 时看原版 PDF，反过来也行），翻页跟着正文走
import { useEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, ChevronDown, X, Highlighter, Link2, Unlink2, LocateFixed, Maximize, ArrowLeftRight } from 'lucide-react'
import { loadFoliate, openBookRecord } from '../lib/foliate.js'
import { openMenu } from '../lib/ui.jsx'
import { attachFormulaCopy } from './formula.js'
import { attachCopyTip, hideCopyTip } from './copyTip.js'
import { editionLabel } from '../library/model.js'
import { PaneTabs, usePaneResize } from './paneShared.jsx'
import { bookCSS, resolveTheme } from './theme.js'
import { pageMapOf, positionOf, goToPosition } from './pagemap.js'
import { createEdgeWheel } from './edgeWheel.js'
import { blockUnder, twinBlock } from './segments.js'
import { hoverPair, clearPair } from './sentences.js'

const keyOf = (pos, twin) => !pos ? '' : twin && pos.block ? `b${pos.block.index}:${pos.block.n}:${pos.block.at.toFixed(2)}` : pos.page ? 'p' + pos.page : 'f' + (pos.fraction || 0).toFixed(4)

export default function ComparePane({ record, partner, mainDoc, pairOn, setPairOn, twin, choices, onChoose, position, mainExact, onLocate, onSwitch, onClose, modes, setMode, rs, appDark, width, setWidth }) {
  const stageRef = useRef()
  const paneRef = useRef()
  const viewRef = useRef()
  const mapRef = useRef(null)
  const [ready, setReady] = useState(false)
  const [error, setError] = useState(null)
  const [loc, setLoc] = useState(null)
  const [follow, setFollow] = useState(true)
  const [zoom, setZoom] = useState('fit-page')
  const { divider, shield } = usePaneResize(paneRef, setWidth)
  const isPdf = record.format === 'pdf'
  const isFixed = isPdf || record.format === 'cbz'
  const theme = resolveTheme(rs.bg, appDark)
  const posRef = useRef(position)
  posRef.current = position
  const synced = useRef('')
  const wheelAt = useRef(0)
  const edgeWheel = useRef(createEdgeWheel()).current
  const zoomRef = useRef(zoom)
  zoomRef.current = zoom

  // ---------- 逐句对照 ----------
  const pairRef = useRef(pairOn)
  pairRef.current = pairOn && twin
  const showTimer = useRef()
  useEffect(() => {
    if (!twin) return
    const mine = {
      find: (el, index) => twinBlock(el, viewRef.current?.renderer?.getContents?.().find(c => c.index === index)?.doc),
      // 对应的句子不在眼前（两种语言长短不同，常常差半页）：停一小会儿就把对照栏翻过去；正文这边从不自己动
      show: range => {
        clearTimeout(showTimer.current)
        showTimer.current = setTimeout(() => {
          const stage = stageRef.current?.getBoundingClientRect()
          const frame = range.startContainer.ownerDocument.defaultView?.frameElement?.getBoundingClientRect()
          const r = [...range.getClientRects()].find(x => x.width > 0)
          if (!stage || !frame || !r) return
          const x = frame.left + r.left + 2, y = frame.top + r.top + r.height / 2
          if (x < stage.left || x > stage.right || y < stage.top + 8 || y > stage.bottom - 8) viewRef.current?.renderer?.scrollToAnchor(range)
        }, 350)
      },
    }
    partner.current = mine
    return () => { clearTimeout(showTimer.current); if (partner.current === mine) partner.current = null; clearPair() }
  }, [twin])
  const onHover = (ev, doc, index) => {
    if (!pairRef.current || ev.buttons) return
    const el = blockUnder(doc, ev.target)
    if (!el) return clearPair()
    hoverPair({ el, target: ev.target, x: ev.clientX, y: ev.clientY, other: twinBlock(el, mainDoc(index)) })
  }

  const sync = () => {
    const pos = posRef.current
    if (!viewRef.current || !pos) return
    synced.current = keyOf(pos, twin)
    goToPosition(viewRef.current, isPdf, mapRef.current, pos, twin)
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
        hideCopyTip()
        const d = e.detail
        setLoc({
          fraction: d.fraction ?? 0, range: d.range, pageItem: d.pageItem,
          index: d.section?.current ?? view.renderer?.index ?? 0, total: d.section?.total,
        })
      })
      view.addEventListener('load', e => {
        const { doc, index } = e.detail
        doc.addEventListener('mousemove', ev => onHover(ev, doc, index))
        doc.documentElement.addEventListener('mouseleave', clearPair)
        doc.addEventListener('wheel', onWheel, { passive: false })
        doc.addEventListener('keydown', onKey)
        attachFormulaCopy(doc)
        if (!view.isFixedLayout) attachCopyTip(doc)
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
  const posKey = keyOf(position, twin)
  useEffect(() => {
    if (ready && follow && posKey !== synced.current) sync()
  }, [posKey, follow, ready])

  const turn = dir => dir > 0 ? viewRef.current?.goRight() : viewRef.current?.goLeft()
  const onWheel = e => {
    const view = viewRef.current
    if (!view) return
    if (view.isFixedLayout ? zoomRef.current === 'fit-width' : rs.flow === 'scrolled') { // 页内滚动
      // 滚到章末/章首还继续推，就接着翻到下一章/上一章
      const dir = view.isFixedLayout ? 0 : edgeWheel(view.renderer, e.deltaY)
      if (dir) dir > 0 ? view.next() : view.prev()
      return
    }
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

  const fmt = editionLabel(record)
  const here = loc && (isPdf ? `${loc.index + 1} / ${loc.total ?? '?'} 页` : `${Math.round(loc.fraction * 1000) / 10}%`)
  const exact = twin || (isPdf ? mainExact : !!mapRef.current) // 能按原书页码精确对上，还是只能按进度大致对齐

  return (
    <div className="cmp-pane" ref={paneRef} style={{ flexBasis: `${width * 100}%` }}>
      {divider}
      <div className="cmp-card">
      <div className="cmp-head">
        <PaneTabs modes={modes} mode="source" setMode={setMode} />
        {choices.length > 1 && (
          <button className="fmt-pill" title="换一种来对照" onClick={e => {
            const r = e.currentTarget.getBoundingClientRect()
            openMenu({ clientX: r.left, clientY: r.bottom + 6 }, choices.map(m => ({ label: editionLabel(m), check: m.id === record.id, onClick: () => onChoose(m) })))
          }}>{fmt}<ChevronDown size={12} strokeWidth={2.2} /></button>
        )}
        {ready && !exact && <span className="cmp-hint" title="这本 EPUB 里没有原书页码标记（不是用“转换为 EPUB”生成的），只能按阅读进度的比例大致对齐，再手动翻页微调">按进度大致对齐</span>}
        <span className="grow" />
        <button className="icon-btn mini" title="上一页" onClick={() => turn(-1)}><ChevronLeft size={16} /></button>
        <span className="cmp-page tabular">{here || '…'}</span>
        <button className="icon-btn mini" title="下一页" onClick={() => turn(1)}><ChevronRight size={16} /></button>
        {twin && (
          <button className={`icon-btn mini ${pairOn ? 'on' : ''}`} title={pairOn ? '鼠标停在一句上，两边对应的句子一起亮（点击关闭）' : '逐句对照：鼠标停在一句上，两边对应的句子一起亮'} onClick={() => setPairOn(!pairOn)}><Highlighter size={14} strokeWidth={1.9} /></button>
        )}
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
      {shield}
    </div>
  )
}
