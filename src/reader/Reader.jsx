import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft, List, Search, Bookmark, BookmarkCheck, NotebookPen, Type, Sparkles, Volume2, Square,
  Maximize, Minimize, ChevronLeft, ChevronRight, ChevronDown, Network, Columns2, FileOutput, Languages, FileText, Undo2, History, X,
} from 'lucide-react'
import { useLib } from '../App.jsx'
import { loadFoliate, openBookRecord } from '../lib/foliate.js'
import { toast, openMenu } from '../lib/ui.jsx'
import { formatsOf, editionLabel, isTwin, translationOf, translationSource, looksForeign, pct as pctText } from '../library/model.js'
import { convertBooks } from '../library/actions.js'
import { pageMapOf, positionOf, goToPosition } from './pagemap.js'
import ComparePane from './ComparePane.jsx'
import TranslatePane from './TranslatePane.jsx'
import { visibleSegments, blockTextOf, clean, blockUnder, twinBlock } from './segments.js'
import { hoverPair, clearPair, setNames } from './sentences.js'
import { bookCSS, resolveTheme, colorOf, isAppDark } from './theme.js'
import { Narrator, sentencesFromRange, splitSentences, itemsFrom } from './tts.js'
import { applyOcrLayer, usableText, ocrPageText } from './ocrLayer.js'
import SidePanel from './SidePanel.jsx'
import SearchPanel from './SearchPanel.jsx'
import AIPanel from './AIPanel.jsx'
import TypeSettings from './TypeSettings.jsx'
import SelectionPopup from './SelectionPopup.jsx'
import MindMap from '../mindmap/MindMap.jsx'
import { attachFormulaCopy } from './formula.js'
import { attachCopyTip, copyTargetAt, frameRect, hideCopyTip } from './copyTip.js'
import CopyTip from './CopyTip.jsx'
import { createEdgeWheel } from './edgeWheel.js'
import { createClock, timeLeft, durationText } from './clock.js'

const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36)

export default function Reader({ book: record, start, onClose }) {
  const lib = useLib()
  const rs = lib.settings.reader
  const stageRef = useRef()
  const viewRef = useRef()
  const bookRef = useRef()
  const modsRef = useRef()
  const [ready, setReady] = useState(false)
  const [error, setError] = useState(null)
  const [loc, setLoc] = useState(null)
  const [toc, setToc] = useState([])
  const [left, setLeft] = useState(null) // toc | bookmarks | notes
  const [right, setRight] = useState(null) // ai | search
  const [typeOpen, setTypeOpen] = useState(false)
  const [popup, setPopup] = useState(null)
  const [anns, setAnns] = useState([])
  const [aiRequest, setAiRequest] = useState(null)
  const [speaking, setSpeaking] = useState(false)
  const [full, setFull] = useState(false)
  const [scrub, setScrub] = useState(null)
  const [mindOpen, setMindOpen] = useState(false)
  const annsRef = useRef([])
  const rsRef = useRef(rs)
  const locRef = useRef(null)
  const annClickAt = useRef(0)
  const narrator = useRef(null)
  const isFixed = ['pdf', 'cbz'].includes(record.format)
  rsRef.current = rs
  const ttsRef = useRef(lib.settings.tts)
  ttsRef.current = lib.settings.tts
  useEffect(() => { narrator.current?.setRate(lib.settings.tts.rate) }, [lib.settings.tts.rate])

  const isPdf = record.format === 'pdf'

  // ---------- 同一本书的其他格式：换着读、两栏对照 ----------
  const siblings = formatsOf(lib.workOf(record.id) || record).filter(m => m.id !== record.id)
  const work = lib.workOf(record.id) || record
  // 对照的另一边：译本对原书（逐段对应），EPUB 对原版 PDF，PDF 对中文版或 EPUB；有几种可选时能在对照栏里换
  const choices = [
    ...siblings.filter(m => isTwin(m, record)),
    ...siblings.filter(m => isPdf ? !['pdf', 'cbz'].includes(m.format) && m.translatedFrom : m.format === 'pdf'),
    ...siblings.filter(m => isPdf && !['pdf', 'cbz'].includes(m.format) && !m.translatedFrom),
  ].filter((m, i, a) => a.indexOf(m) === i)
  const [cmpId, setCmpId] = useState(null)
  const counterpart = choices.find(m => m.id === cmpId) || choices[0]
  const zhEdition = record.translatedFrom ? null : translationOf(work) // 这本外文书已有的中文版
  const transJob = lib.transOf(record.id)
  const canTranslate = !record.translatedFrom && !!translationSource(work)
  // 对照栏：source = 并排打开另一种格式（原版 PDF）；translate = 这一页的 AI 译文 + 选中词句的讲解
  const [cmp, setCmpRaw] = useState(null)
  const cmpRef = useRef(null)
  cmpRef.current = cmp
  const setCmp = mode => { setCmpRaw(mode); if (mode) localStorage.setItem('cmp-mode', mode) }
  const togglePane = mode => setCmp(cmpRef.current === mode ? null : mode)
  const paneModes = [
    counterpart && ['source', counterpart.translatedFrom ? editionLabel(counterpart) : `${isPdf ? '对照' : '原文'}${choices.length > 1 ? '' : ' ' + editionLabel(counterpart)}`, FileText],
    ['translate', '翻译', Languages],
  ].filter(Boolean)
  const [autoLookup, setAutoLookupRaw] = useState(() => localStorage.getItem('tr-autolookup') !== '0') // 选中词句就在对照栏里讲解
  const autoLookupRef = useRef(autoLookup)
  autoLookupRef.current = autoLookup
  const setAutoLookup = v => { setAutoLookupRaw(v); localStorage.setItem('tr-autolookup', v ? '1' : '0') }
  const [lookup, setLookup] = useState(null) // { id, text, context, cfi, index }
  // 逐句对照：鼠标停在哪一句，原文和译文里对应的那句一起亮
  const [pairOn, setPairOnRaw] = useState(() => localStorage.getItem('pair-hover') !== '0')
  const pairOnRef = useRef(pairOn)
  pairOnRef.current = pairOn
  const setPairOn = v => { setPairOnRaw(v); localStorage.setItem('pair-hover', v ? '1' : '0'); if (!v) clearPair() }
  const partner = useRef(null) // 对照栏登记的：{ find(正文里的一段, 第几章) → 对照栏里的那一段, show(range) }
  useEffect(() => {
    window.api.bookTransNames(record.translatedFrom || record.id).then(setNames)
    return () => { clearPair(); setNames([]) }
  }, [record.id])
  const onHoverSentence = (ev, doc, index) => {
    if (!pairOnRef.current || ev.buttons || viewRef.current?.isFixedLayout) return
    const el = blockUnder(doc, ev.target)
    if (!el) return clearPair()
    const p = partner.current
    hoverPair({ el, target: ev.target, x: ev.clientX, y: ev.clientY, other: p?.find(el, index) || null, onPair: r => p?.show(r) })
  }
  const mainDoc = index => viewRef.current?.renderer?.getContents?.().find(c => c.index === index)?.doc
  const [hoverKey, setHoverKey] = useState(null)
  const [segTick, setSegTick] = useState(0)
  const hoverMap = useRef(new Map()) // 原文段落元素 → 译文段落的 key
  const [cmpWidth, setCmpWidthRaw] = useState(() => +localStorage.getItem('cmp-width') || 0.5)
  const setCmpWidth = w => { setCmpWidthRaw(w); localStorage.setItem('cmp-width', String(w)) }
  const pageMapRef = useRef(null) // 原书页码表（PDF 转出来的 EPUB 才有）
  const here = () => positionOf(locRef.current, isPdf, pageMapRef.current)
  const conv = lib.convOf(record.id) // 这本 PDF 正在转 EPUB

  // ---------- 阅读计时 ----------
  const clock = useRef(null)
  clock.current ||= createClock()
  const pace = useRef({ readSec: record.readSec || 0, readFrac: record.readFrac || 0 }) // 读这本书累计的时间和篇幅

  // ---------- 跳转后回到原处 ----------
  // 点目录、书内链接、搜索结果、拖进度条之后，底部留一个“回到原处”；连着跳几次，回的是最初在读的地方
  const [back, setBack] = useState(null) // { cfi, label }
  const backRef = useRef(null)
  const backTimer = useRef()
  const markJump = () => {
    clock.current.jump()
    setRecapTip(false)
    const l = locRef.current
    if (!l?.cfi || backRef.current?.show) return
    backRef.current = { show: true, cfi: l.cfi, label: `${isFixed ? `第 ${l.index + 1} 页` : l.tocItem?.label?.trim() || '刚才的位置'} · ${pctText(l.fraction)}` }
    setBack(backRef.current)
    clearTimeout(backTimer.current)
    backTimer.current = setTimeout(hideBack, 60000)
  }
  const hideBack = () => { clearTimeout(backTimer.current); if (backRef.current) backRef.current.show = false; setBack(null) }
  const goBack = () => {
    const b = backRef.current
    if (!b) return
    hideBack()
    backRef.current = null
    clock.current.jump()
    setPopup(null)
    viewRef.current?.goTo(b.cfi)
  }
  useEffect(() => () => clearTimeout(backTimer.current), [])

  // 隔了几天才回来接着读：问要不要前情提要
  const awayDays = useRef(record.lastReadAt ? Math.floor((Date.now() - record.lastReadAt) / 864e5) : 0).current
  const [recapTip, setRecapTip] = useState(() => awayDays >= 3 && record.status !== 'finished' && record.progress >= 0.03 && record.format !== 'cbz')
  useEffect(() => {
    if (!recapTip || !ready) return
    const t = setTimeout(() => setRecapTip(false), 20000)
    return () => clearTimeout(t)
  }, [recapTip, ready])

  // 专心读的时候，工具栏和进度条自己淡下去；动一下鼠标就回来（书页在 iframe 里，要另外监听）
  const [idle, setIdle] = useState(false)
  const idleTimer = useRef()
  const wake = useCallback(() => {
    clock.current.touch()
    setIdle(false)
    clearTimeout(idleTimer.current)
    idleTimer.current = setTimeout(() => setIdle(true), 4000)
  }, [])
  useEffect(() => {
    wake()
    window.addEventListener('mousemove', wake)
    return () => { window.removeEventListener('mousemove', wake); clearTimeout(idleTimer.current) }
  }, [wake])

  // 扫描版 PDF：以前内置 OCR 识别好的页铺一层透明文字（可选中、复制、高亮、朗读、搜索）；
  // 内置识别已去掉，不再识别新页，扫描版请“转换为 EPUB”
  const ocrRef = useRef({ pages: {} })
  useEffect(() => {
    if (!isPdf || !ready) return
    let alive = true
    window.api.ocrGet(record.id).then(({ pages }) => {
      if (!alive || !pages || !Object.keys(pages).length) return
      ocrRef.current.pages = pages
      setSegTick(t => t + 1) // 翻译对照可能在等这一页的文字
      redrawPdfHighlights()
    })
    return () => { alive = false }
  }, [ready])

  // ---------- 标注持久化 ----------
  const saveAnns = useCallback(list => {
    annsRef.current = list
    setAnns(list)
    window.api.setAnnotations(record.id, list)
  }, [record.id])

  // ---------- 打开图书 ----------
  useEffect(() => {
    let view, book, disposed = false
    ;(async () => {
      const mods = await loadFoliate()
      modsRef.current = mods
      const list = await window.api.getAnnotations(record.id)
      annsRef.current = list
      setAnns(list)
      if (record.cloud) toast(`正在从 OneDrive 下载《${record.title}》（${(record.size / 1048576).toFixed(1)} MB）…`)
      book = await openBookRecord(record)
      if (record.cloud) window.api.patchBook(record.id, { cloud: false }) // 读过一次就已下载到本地
      if (disposed) return book.destroy?.()
      bookRef.current = book
      if (book.rendition?.layout === 'pre-paginated') book.rendition.spread = rsRef.current.columns === 2 ? 'auto' : 'none'
      view = document.createElement('foliate-view')
      viewRef.current = view
      window.__airView = view // 便于在开发者工具里调试
      stageRef.current.append(view)
      view.addEventListener('relocate', onRelocate)
      view.addEventListener('link', markJump) // 书里的链接、注释
      view.addEventListener('load', onLoad)
      view.addEventListener('create-overlay', e => {
        for (const a of annsRef.current) if (a.type === 'highlight' && a.index === e.detail.index) view.addAnnotation({ value: a.cfi })
      })
      view.addEventListener('draw-annotation', e => {
        const a = annsRef.current.find(x => x.cfi === e.detail.annotation.value)
        if (!a) return
        const { Overlayer } = modsRef.current
        e.detail.draw(a.style === 'underline' ? Overlayer.underline : Overlayer.highlight, { color: colorOf(a.color), width: 2 })
      })
      view.addEventListener('show-annotation', e => {
        annClickAt.current = Date.now()
        const a = annsRef.current.find(x => x.cfi === e.detail.value)
        if (a) showPopupFor({ kind: 'annotation', ann: a, range: e.detail.range })
      })
      await view.open(book)
      setToc(book.toc || [])
      applyLayout()
      pageMapRef.current = pageMapOf(book)
      // 从另一种格式换过来：跳到那边读到的位置，而不是这种格式上次读到的地方
      const jump = start && (start.page || start.fraction != null)
      await view.init({ lastLocation: jump ? null : record.location || null, showTextStart: !jump && !record.location })
      if (jump) await goToPosition(view, isPdf, pageMapRef.current, start, start.twin)
      if (disposed) return
      setReady(true)
      if (start?.compare) setCmp(counterpart ? 'source' : 'translate')
    })().catch(e => { console.error(e); setError(e.message || String(e)) })
    return () => {
      disposed = true
      narrator.current?.stop()
      flushProgress()
      view?.close?.()
      view?.remove()
      book?.destroy?.()
      lib.refreshBook(record.id)
    }
  }, [])

  // ---------- 排版 ----------
  const appDark = isAppDark(lib.settings.theme)
  const darkRef = useRef(appDark)
  darkRef.current = appDark
  const theme = resolveTheme(rs.bg, appDark)
  const applyLayout = useCallback(() => {
    const view = viewRef.current
    if (!view?.renderer) return
    const r = rsRef.current
    const th = resolveTheme(r.bg, darkRef.current)
    if (view.isFixedLayout) {
      view.renderer.setAttribute('zoom', r.pdfZoom)
      for (const c of view.renderer.getContents?.() || []) if (c.doc) tintPdfPage(c.doc)
    } else {
      view.renderer.setStyles?.(bookCSS(r, th))
      view.renderer.setAttribute('flow', r.flow)
      view.renderer.setAttribute('gap', '6%')
      view.renderer.setAttribute('margin', `${r.margin}px`)
      view.renderer.setAttribute('max-inline-size', `${r.maxWidth}px`)
      view.renderer.setAttribute('max-column-count', String(r.columns))
    }
  }, [])
  useEffect(() => { applyLayout() }, [rs, applyLayout, appDark])

  // PDF 页面是画在白纸上的图片：在页面里用“正片叠底”把白纸染成所选的背景色，文字不变
  // （夜间模式另外整体反色，这里不染）
  function tintPdfPage(doc) {
    const th = resolveTheme(rsRef.current.bg, darkRef.current)
    let st = doc.getElementById('air-paper')
    if (!st) {
      st = doc.createElement('style')
      st.id = 'air-paper'
      ;(doc.head || doc.documentElement).append(st)
    }
    st.textContent = th.dark || th.bg.toLowerCase() === '#ffffff' ? ''
      : `html, body { background: ${th.bg} !important; } canvas { mix-blend-mode: multiply; }`
  }

  // ---------- 位置与进度 ----------
  const progressTimer = useRef()
  const flushProgress = () => {
    clearTimeout(progressTimer.current)
    const l = locRef.current
    if (!l) return
    const { seconds, advance } = clock.current.take()
    pace.current.readSec += seconds
    pace.current.readFrac += advance
    window.api.reportReading(record.id, { location: l.cfi, fraction: l.fraction, seconds, advance })
  }
  useEffect(() => {
    let n = 0
    const beat = setInterval(() => {
      clock.current.tick({ focused: document.hasFocus(), speaking: !!narrator.current?.playing })
      if (++n % 6 === 0) flushProgress() // 半分钟存一次，停在一页上慢慢读也算数
    }, 5000)
    window.addEventListener('beforeunload', flushProgress) // 直接关窗口时，最后翻的这一页也要记住
    return () => { clearInterval(beat); window.removeEventListener('beforeunload', flushProgress) }
  }, [])
  const onRelocate = e => {
    hideCopyTip()
    const d = e.detail
    const l = {
      fraction: d.fraction ?? 0, cfi: d.cfi, range: d.range,
      index: d.section?.current ?? viewRef.current?.renderer?.index ?? 0,
      sectionTotal: d.section?.total, location: d.location, tocItem: d.tocItem, pageItem: d.pageItem, time: d.time,
    }
    locRef.current = l
    clock.current.page({ fraction: l.fraction, left: d.time?.total ?? 0 })
    setLoc(l)
    clearTimeout(progressTimer.current)
    progressTimer.current = setTimeout(flushProgress, 800)
    if (viewRef.current?.isFixedLayout) setTimeout(redrawPdfHighlights, 60)
  }

  // ---------- 书页内事件 ----------
  const onLoad = e => {
    const { doc, index } = e.detail
    doc.addEventListener('keydown', onKey)
    attachFormulaCopy(doc)
    if (!viewRef.current?.isFixedLayout) attachCopyTip(doc) // PDF、漫画整页都是图，点击留给翻页
    doc.addEventListener('wheel', onWheel, { passive: false })
    doc.addEventListener('pointerup', () => setTimeout(() => checkSelection(doc, index), 20))
    doc.addEventListener('click', ev => onDocClick(ev, doc))
    doc.addEventListener('dblclick', ev => onDocDblClick(ev, doc))
    doc.addEventListener('mouseover', onHoverBlock)
    doc.addEventListener('mousemove', wake)
    doc.addEventListener('mousemove', ev => onHoverSentence(ev, doc, index))
    doc.documentElement.addEventListener('mouseleave', clearPair)
    doc.addEventListener('contextmenu', ev => { if (!doc.getSelection()?.isCollapsed) ev.preventDefault() })
    if (viewRef.current?.isFixedLayout) {
      tintPdfPage(doc)
      setTimeout(() => drawPdfHighlights(doc, index), 80)
    }
  }

  const showPopupFor = ({ kind, ann, range, text, cfi, index }) => {
    const doc = range?.startContainer?.ownerDocument
    let rect = null
    if (range && doc) {
      const rects = [...range.getClientRects()].filter(r => r.width > 0)
      const first = rects[0] || range.getBoundingClientRect()
      const last = rects.at(-1) || first
      const a = frameRect(doc, first), b = frameRect(doc, last)
      rect = { left: Math.min(a.left, b.left), right: Math.max(a.right, b.right), top: a.top, bottom: b.bottom }
    }
    setPopup({ kind, ann, text: text ?? ann?.text, cfi: cfi ?? ann?.cfi, index: index ?? ann?.index, rect, range })
  }

  const checkSelection = (doc, index) => {
    const sel = doc.getSelection()
    if (!sel || sel.isCollapsed || !sel.rangeCount) return
    const range = sel.getRangeAt(0)
    const text = sel.toString().trim()
    if (!text) return
    let cfi = null
    try { cfi = viewRef.current.getCFI(index, range) } catch {}
    showPopupFor({ kind: 'select', range, text, cfi, index })
    if (cmpRef.current === 'translate' && autoLookupRef.current && text.length <= 1200) requestLookup(text, range, cfi, index)
  }

  // ---------- 翻译对照 ----------
  // 选中的词句交给对照栏翻译、讲解；上下文取它所在的那一段（PDF 的文字层是一行一行的，取整页）
  const lookupAt = useRef('')
  const requestLookup = (text, range, cfi, index) => {
    if (lookupAt.current === text) return // 同一处选区（比如点了两次）不重复问
    lookupAt.current = text
    const doc = range?.startContainer?.ownerDocument
    const context = viewRef.current?.isFixedLayout
      ? clean([...(doc?.querySelectorAll('.textLayer') || [])].filter(x => x.style.display !== 'none').map(x => x.textContent).join(' ')).slice(0, 1500)
      : blockTextOf(range)
    setLookup({ id: uid(), text, context, cfi, index })
  }
  // 这一屏的段落：可重排的书按段落取；PDF 一页算一段（文字层，扫描页用 OCR 结果），顺便带上下一页提前译
  const pdfPageText = async i => {
    const pdf = bookRef.current?.pdf
    if (!pdf || i < 0 || i >= pdf.numPages) return ''
    try {
      const tc = await (await pdf.getPage(i + 1)).getTextContent()
      const t = tc.items.map(x => x.str + (x.hasEOL ? '\n' : '')).join('').trim()
      if (usableText(t)) return t
    } catch {}
    return ocrPageText(ocrRef.current.pages?.[i]) || ''
  }
  const getSegments = async () => {
    const view = viewRef.current
    const l = locRef.current
    hoverMap.current = new Map()
    if (!view || !l) return { segs: [], ahead: [] }
    if (!view.isFixedLayout) {
      const res = visibleSegments(l.range)
      for (const s of res.segs) if (s.el) hoverMap.current.set(s.el, s.text)
      return res
    }
    const shown = (view.renderer.getContents?.() || []).map(c => c.index).filter(i => i != null).sort((a, b) => a - b)
    const page = async (i, many) => { const text = await pdfPageText(i); return text ? { text, kind: 'page', label: many ? `第 ${i + 1} 页` : '' } : null }
    const segs = (await Promise.all(shown.map(i => page(i, shown.length > 1)))).filter(Boolean)
    const next = shown.length ? await page(shown.at(-1) + 1, false) : null
    return { segs, ahead: next ? [next] : [] }
  }
  // 鼠标停在原文的某一段上：对照栏里对应的译文亮起来
  const onHoverBlock = ev => {
    if (cmpRef.current !== 'translate') return
    let el = ev.target
    while (el && !hoverMap.current.has(el)) el = el.parentElement
    setHoverKey(el ? hoverMap.current.get(el) : null)
  }

  // 鼠标下面确实是文字时，返回对应的文本位置（点在页边空白处返回 null）
  const textPointAt = (doc, x, y) => {
    const caret = doc.caretRangeFromPoint?.(x, y)
    const node = caret?.startContainer
    if (!node || node.nodeType !== 3) return null
    const offset = caret.startOffset
    const r = doc.createRange()
    for (const [a, b] of [[offset, offset + 1], [offset - 1, offset]]) {
      if (a < 0 || b > node.length) continue
      r.setStart(node, a)
      r.setEnd(node, b)
      const box = r.getBoundingClientRect()
      if (x >= box.left - 4 && x <= box.right + 4 && y >= box.top - 4 && y <= box.bottom + 4) return { node, offset }
    }
    return null
  }

  // 朗读中双击文字：从这一句开始读（不选中词、不弹工具条）
  const onDocDblClick = (ev, doc) => {
    if (!narrator.current?.playing) return
    const at = textPointAt(doc, ev.clientX, ev.clientY)
    if (!at) return
    doc.getSelection()?.removeAllRanges()
    readFrom(at.node, at.offset)
  }

  const onDocClick = (ev, doc) => {
    if (!doc.getSelection()?.isCollapsed) return
    if (ev.target.closest?.('a[href]')) return
    if (!viewRef.current?.isFixedLayout && copyTargetAt(ev)) { // 点的是公式或图片：弹复制按钮，不翻页
      if (Date.now() - annClickAt.current >= 400) setPopup(null)
      setTypeOpen(false)
      return
    }
    setTimeout(() => {
      if (Date.now() - annClickAt.current < 400) return
      setPopup(null)
      setTypeOpen(false)
      // 朗读中单击文字不翻页，免得双击跳转时连翻两页
      if (narrator.current?.playing && textPointAt(doc, ev.clientX, ev.clientY)) return
      if (rsRef.current.flow === 'scrolled' && !viewRef.current?.isFixedLayout) return
      const stage = stageRef.current.getBoundingClientRect()
      const x = frameRect(doc, { left: ev.clientX, right: ev.clientX, top: ev.clientY, bottom: ev.clientY }).left
      const rel = (x - stage.left) / stage.width
      if (rel < 0.22) viewRef.current.goLeft()
      else if (rel > 0.78) viewRef.current.goRight()
    }, 30)
  }

  const wheelAt = useRef(0)
  const edgeWheel = useRef(createEdgeWheel()).current
  const onWheel = e => {
    const view = viewRef.current
    if (!view) return
    if (rsRef.current.flow === 'scrolled' && !view.isFixedLayout) {
      // 页内滚动交给浏览器；滚到章末/章首还继续推，就接着翻到下一章/上一章
      const dir = edgeWheel(view.renderer, e.deltaY)
      if (dir) { setPopup(null); dir > 0 ? view.next() : view.prev() }
      return
    }
    if (view.isFixedLayout && rsRef.current.pdfZoom === 'fit-width') return
    e.preventDefault?.()
    const now = Date.now()
    if (now - wheelAt.current < 280 || Math.abs(e.deltaY) < 4) return
    wheelAt.current = now
    setPopup(null)
    e.deltaY > 0 ? view.next() : view.prev()
  }

  // ---------- 快捷键 ----------
  const keyRef = useRef()
  keyRef.current = e => {
    const view = viewRef.current
    if (!view) return
    const typing = e.target.closest?.('input, textarea, [contenteditable]')
    const mod = e.ctrlKey || e.metaKey
    if (mod && e.key === 'f') { e.preventDefault(); setRight('search'); return }
    if (mod && e.key === 'j') { e.preventDefault(); setRight(r => r === 'ai' ? null : 'ai'); return }
    if (mod && e.key === 'd') { e.preventDefault(); setLeft(l => l === 'toc' ? null : 'toc'); return }
    if (mod && e.key === 'b') { e.preventDefault(); toggleBookmark(); return }
    if (mod && e.key === '\\') { // 开 / 关对照栏：回到上次用的功能
      e.preventDefault()
      const last = localStorage.getItem('cmp-mode')
      setCmp(cmp ? null : paneModes.some(m => m[0] === last) ? last : paneModes[0][0])
      return
    }
    if (mod && e.key === 't') { e.preventDefault(); togglePane('translate'); return }
    if (e.altKey && e.key === 'ArrowLeft') { e.preventDefault(); goBack(); return }
    if (e.key === 'F11') { e.preventDefault(); toggleFull(); return }
    if (typing) return
    if (e.key === 'Escape') {
      if (hideCopyTip()) return
      if (popup) setPopup(null)
      else if (typeOpen) setTypeOpen(false)
      else if (right || left) { setRight(null); setLeft(null) }
      else if (cmp) setCmp(null)
      else onClose()
      return
    }
    if (['ArrowLeft', 'PageUp'].includes(e.key) || (e.key === ' ' && e.shiftKey)) { e.preventDefault(); setPopup(null); view.goLeft() }
    else if (['ArrowRight', 'PageDown', ' '].includes(e.key)) { e.preventDefault(); setPopup(null); view.goRight() }
    else if (e.key === 'ArrowUp' && view.isFixedLayout) { e.preventDefault(); view.prev() }
    else if (e.key === 'ArrowDown' && view.isFixedLayout) { e.preventDefault(); view.next() }
  }
  const onKey = e => keyRef.current(e)
  useEffect(() => {
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // ---------- PDF 高亮（固定版式没有 overlayer，自己画） ----------
  const drawPdfHighlights = (doc, index, tries = 0) => {
    // 扫描页：先铺 OCR 文字，高亮才找得到位置；页面还没画完就稍后再来
    if (!applyOcrLayer(doc, ocrRef.current.pages?.[index])) {
      if (tries < 20) setTimeout(() => { if (doc.defaultView) drawPdfHighlights(doc, index, tries + 1) }, 250)
      return
    }
    doc.getElementById('air-hl')?.remove()
    const list = annsRef.current.filter(a => a.type === 'highlight' && a.index === index)
    if (!list.length || !doc.body) return
    const html = doc.documentElement
    const hr = html.getBoundingClientRect()
    const s = hr.width / (html.offsetWidth || hr.width) || 1
    const layer = doc.createElement('div')
    layer.id = 'air-hl'
    layer.style.cssText = 'position:absolute;left:0;top:0;width:0;height:0;z-index:5;pointer-events:none'
    for (const a of list) {
      let range
      try { range = viewRef.current.resolveCFI(a.cfi).anchor(doc) } catch {}
      if (!range) continue
      for (const r of range.getClientRects()) {
        if (!r.width) continue
        const d = doc.createElement('div')
        const under = a.style === 'underline'
        const top = (r.top - hr.top) / s + (under ? r.height / s - 2 / s : 0)
        d.style.cssText = `position:absolute;left:${(r.left - hr.left) / s}px;top:${top}px;width:${r.width / s}px;height:${under ? 2 / s : r.height / s}px;background:${colorOf(a.color)};opacity:${under ? 0.9 : 0.32};mix-blend-mode:multiply;pointer-events:auto;cursor:pointer;border-radius:2px`
        d.addEventListener('click', ev => {
          ev.stopPropagation()
          annClickAt.current = Date.now()
          showPopupFor({ kind: 'annotation', ann: a, range })
        })
        layer.append(d)
      }
    }
    doc.body.append(layer)
  }
  const redrawPdfHighlights = () => {
    const view = viewRef.current
    if (!view?.isFixedLayout) return
    for (const c of view.renderer.getContents?.() || []) if (c.doc) drawPdfHighlights(c.doc, c.index)
  }
  useEffect(() => {
    if (!isFixed) return
    let t
    const onResize = () => { clearTimeout(t); t = setTimeout(redrawPdfHighlights, 400) }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])
  // 打开 / 关闭对照、拖动分隔条后页面大小变了，PDF 上的高亮要重画
  useEffect(() => {
    if (!isFixed || !ready) return
    const t = setTimeout(redrawPdfHighlights, 450)
    return () => clearTimeout(t)
  }, [cmp, cmpWidth])

  // ---------- 标注操作 ----------
  const chapterLabel = () => locRef.current?.tocItem?.label || ''
  const addHighlight = (color, style = 'highlight', note = '') => {
    if (!popup?.cfi) return
    const view = viewRef.current
    const existing = annsRef.current.find(a => a.cfi === popup.cfi)
    if (existing) return updateAnn(existing.id, { color, style })
    const ann = {
      id: uid(), type: 'highlight', style, color, cfi: popup.cfi, index: popup.index,
      text: popup.text, note, chapter: chapterLabel(), createdAt: Date.now(),
    }
    saveAnns([...annsRef.current, ann])
    if (view.isFixedLayout) redrawPdfHighlights()
    else view.addAnnotation({ value: ann.cfi })
    view.deselect()
    return ann
  }
  const updateAnn = (id, patch) => {
    const list = annsRef.current.map(a => a.id === id ? { ...a, ...patch } : a)
    saveAnns(list)
    const a = list.find(x => x.id === id)
    if (a?.type === 'highlight') {
      if (viewRef.current.isFixedLayout) redrawPdfHighlights()
      else viewRef.current.addAnnotation({ value: a.cfi })
    }
    return a
  }
  const removeAnn = id => {
    const a = annsRef.current.find(x => x.id === id)
    saveAnns(annsRef.current.filter(x => x.id !== id))
    if (a?.type === 'highlight') {
      if (viewRef.current.isFixedLayout) redrawPdfHighlights()
      else viewRef.current.deleteAnnotation({ value: a.cfi })
    }
  }

  // 书签：当前页是否已有书签
  const pageBookmark = useMemo(() => {
    if (!loc?.cfi || !modsRef.current) return null
    const { CFI } = modsRef.current
    const bms = anns.filter(a => a.type === 'bookmark')
    if (isFixed) return bms.find(b => b.index === loc.index) || null
    try {
      const start = CFI.collapse(loc.cfi), end = CFI.collapse(loc.cfi, true)
      return bms.find(b => CFI.compare(b.cfi, start) >= 0 && CFI.compare(b.cfi, end) <= 0) || null
    } catch { return null }
  }, [loc, anns])

  const toggleBookmark = () => {
    const l = locRef.current
    if (!l?.cfi) return
    if (pageBookmarkRef.current) { removeAnn(pageBookmarkRef.current.id); toast('已删除书签'); return }
    const { CFI } = modsRef.current
    const text = (l.range?.toString() || '').replace(/\s+/g, ' ').trim().slice(0, 80)
    saveAnns([...annsRef.current, {
      id: uid(), type: 'bookmark', cfi: isFixed ? l.cfi : CFI.collapse(l.cfi), index: l.index,
      text, chapter: chapterLabel(), fraction: l.fraction, createdAt: Date.now(),
    }])
    toast('已添加书签', 'success')
  }
  const pageBookmarkRef = useRef()
  pageBookmarkRef.current = pageBookmark

  // ---------- 取文本（给 AI 和朗读用） ----------
  const getPageText = async () => {
    const view = viewRef.current
    const l = locRef.current
    if (l?.range) return l.range.toString()
    return (view?.renderer.getContents?.() || [])
      .map(c => [...(c.doc?.querySelectorAll('.textLayer') || [])].filter(x => x.style.display !== 'none').map(x => x.textContent).join('') // 含 OCR 文字层
        || ocrPageText(ocrRef.current.pages?.[c.index]) || c.doc?.body?.textContent || '').join('\n')
  }
  const getChapterText = async limit => {
    const view = viewRef.current
    const book = bookRef.current
    const l = locRef.current
    if (!view || !l) return ''
    if (book.pdf) {
      const pages = []
      let total = 0
      for (let i = Math.max(0, l.index - 1); i < book.pdf.numPages && total < limit; i++) {
        const tc = await (await book.pdf.getPage(i + 1)).getTextContent()
        const t = tc.items.map(x => x.str + (x.hasEOL ? '\n' : '')).join('').trim() || ocrPageText(ocrRef.current.pages?.[i]) // 扫描页用 OCR 结果
        pages.push(`[第 ${i + 1} 页]\n${t}`)
        total += t.length
        if (i > l.index + 6) break
      }
      return pages.join('\n\n').slice(0, limit)
    }
    const section = book.sections[l.index]
    if (!section?.createDocument) return getPageText()
    const doc = await section.createDocument()
    const text = (doc.body?.textContent || '').replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim()
    if (text.length <= limit) return text
    const page = (l.range?.toString() || '').replace(/\s+/g, ' ').trim().slice(0, 24)
    const at = page ? text.replace(/\s+/g, ' ').indexOf(page) : 0
    const start = Math.max(0, Math.min(text.length - limit, (at > 0 ? at : 0) - limit / 2))
    return text.slice(start, start + limit)
  }

  // 前情提要用的原文：只取当前位置之前的，后面的内容不能给 AI 看（免得剧透）
  const getBeforeText = async limit => {
    const view = viewRef.current, book = bookRef.current, l = locRef.current
    if (!view || !l) return ''
    const parts = []
    let total = 0
    const add = t => { t = t.trim(); if (t) { parts.unshift(t); total += t.length } }
    if (view.isFixedLayout) {
      for (let i = l.index - 1; i >= 0 && total < limit && l.index - i <= 40; i--) {
        const t = await pdfPageText(i)
        if (t) add(`[第 ${i + 1} 页]\n${t}`)
      }
    } else {
      const tidy = s => s.replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n')
      const doc = l.range?.startContainer?.ownerDocument
      if (doc?.body) {
        const r = doc.createRange()
        r.setStart(doc.body, 0)
        r.setEnd(l.range.startContainer, l.range.startOffset)
        add(tidy(r.toString()))
      }
      for (let i = l.index - 1; i >= 0 && total < limit; i--) {
        const s = book.sections[i]
        if (s.linear === 'no' || !s.createDocument) continue
        const d = await s.createDocument()
        add(tidy(d.body?.textContent || ''))
      }
    }
    return parts.join('\n\n').slice(-limit)
  }
  const askRecap = () => {
    setRecapTip(false)
    setRight('ai')
    setAiRequest({ id: uid(), action: 'recap' })
  }

  // ---------- 朗读 ----------
  // ---------- 朗读内容来源 ----------
  // 可重排的书（EPUB/TXT/MOBI…）按章连续朗读，页面跟着正在读的句子翻，翻页不停顿；
  // PDF 按页读（用文本层），拿不到文本层时退回纯文本
  const sectionItems = doc => {
    const r = doc.createRange()
    r.selectNodeContents(doc.body)
    return sentencesFromRange(r)
  }
  const nextSectionIndex = index => {
    const sections = bookRef.current?.sections || []
    for (let i = index + 1; i < sections.length; i++) if (sections[i]?.linear !== 'no') return i
    return null
  }
  const pageItems = async () => {
    const view = viewRef.current
    if (view?.isFixedLayout) {
      const out = []
      for (const c of view.renderer.getContents?.() || []) {
        for (const layer of c.doc?.querySelectorAll('.textLayer') || []) { // PDF 自带的文字层，或 OCR 文字层
          if (!layer.textContent.trim() || layer.style.display === 'none') continue // 被 OCR 替换掉的乱码层不读
          const r = c.doc.createRange()
          r.selectNodeContents(layer)
          out.push(...sentencesFromRange(r, { openTail: true }))
        }
      }
      if (out.length) return out
    }
    return splitSentences(await getPageText()).map(text => ({ text }))
  }
  const narrationSource = {
    async first(from) {
      const view = viewRef.current
      const vis = locRef.current?.range
      if (!view.isFixedLayout && vis) {
        const { doc, index } = view.renderer.getContents()[0]
        const at = from || { node: vis.startContainer, offset: vis.startOffset }
        return { section: true, index, items: itemsFrom(sectionItems(doc), at) }
      }
      return { items: itemsFrom(await pageItems(), from) }
    },
    async next(chunk) {
      const view = viewRef.current
      if (chunk.section) {
        const index = nextSectionIndex(chunk.index)
        if (index == null) return null
        await view.renderer.goTo({ index })
        const c = view.renderer.getContents()[0]
        if (c?.index !== index) return null
        return { section: true, index, items: sectionItems(c.doc) }
      }
      if (locRef.current?.fraction >= 0.999) return null
      await view.next()
      await new Promise(r => setTimeout(r, 400))
      return { items: await pageItems() }
    },
    async peek(chunk) {
      if (!chunk.section) return null
      const index = nextSectionIndex(chunk.index)
      const section = index != null && bookRef.current.sections[index]
      if (!section?.createDocument) return null
      return sectionItems(await section.createDocument())
    },
    // 正在读的句子翻出了屏幕（读到下一页了，或用户自己翻走了）就把页面翻过去
    follow(range) {
      const vis = locRef.current?.range
      const view = viewRef.current
      if (!vis || view.isFixedLayout || vis.startContainer.ownerDocument !== range.startContainer.ownerDocument) return
      const { startContainer: sn, startOffset: so, endContainer: en, endOffset: eo } = range
      const startPos = vis.comparePoint(sn, so)
      const after = startPos > 0 || (startPos === 0 && sn === vis.endContainer && so >= vis.endOffset)
      const before = vis.comparePoint(en, eo) < 0
      if (after || before) view.renderer.scrollToAnchor(range)
    },
  }

  const ensureNarrator = () => {
    if (!narrator.current) {
      narrator.current = new Narrator({
        source: narrationSource,
        onState: setSpeaking,
        getSettings: () => ttsRef.current,
        onNotice: (msg, type) => toast(msg, type),
        getMeta: () => ({ title: record.title, author: record.author, chapter: chapterLabel() }),
      })
    }
    return narrator.current
  }
  const toggleSpeak = () => {
    if (speaking) ensureNarrator().stop()
    else ensureNarrator().start()
  }
  const readFrom = (node, offset) => {
    setPopup(null)
    viewRef.current?.deselect()
    ensureNarrator().start({ node, offset })
  }

  const toggleFull = async () => setFull(await window.api.toggleFullscreen())

  // ---------- AI 入口 ----------
  const askAI = (action, text, cfi, index) => {
    if (cmpRef.current === 'translate') { // 翻译对照开着：就在对照栏里翻译、讲解，不另开 AI 助手
      lookupAt.current = ''
      requestLookup(text, popup?.range, cfi, index)
      setPopup(null)
      return
    }
    setRight('ai')
    setAiRequest({ id: uid(), action, text, cfi, index })
    setPopup(null)
    viewRef.current?.deselect()
  }
  const saveAINote = (content, quote, cfi, index) => {
    if (cfi) {
      const existing = annsRef.current.find(a => a.cfi === cfi)
      if (existing) updateAnn(existing.id, { note: (existing.note ? existing.note + '\n\n' : '') + content })
      else {
        saveAnns([...annsRef.current, {
          id: uid(), type: 'highlight', style: 'highlight', color: 'blue', cfi, index,
          text: quote, note: content, chapter: chapterLabel(), createdAt: Date.now(),
        }])
        if (viewRef.current.isFixedLayout) redrawPdfHighlights()
        else viewRef.current.addAnnotation({ value: cfi })
      }
    } else {
      const l = locRef.current
      saveAnns([...annsRef.current, {
        id: uid(), type: 'note', cfi: l?.cfi, index: l?.index, text: quote || '', note: content,
        chapter: chapterLabel(), createdAt: Date.now(),
      }])
    }
    toast('已保存到笔记', 'success')
  }

  const goTo = async target => {
    setPopup(null)
    markJump()
    await viewRef.current?.goTo(target)
  }

  const pct = loc ? Math.round((scrub ?? loc.fraction) * 1000) / 10 : 0
  const title = record.title
  const left_ = useMemo(() => timeLeft(pace.current, loc), [loc])
  const release = () => { if (scrub != null) { markJump(); viewRef.current?.goToFraction(scrub); setScrub(null) } }
  const mainPos = useMemo(() => positionOf(loc, isPdf, pageMapRef.current), [loc])
  // 换一种格式接着读：跳到现在读到的位置
  const switchTo = (m, pos = here(), extra) => lib.openBook(m.id, { ...pos, twin: isTwin(m, record), ...extra })
  const formatMenu = e => {
    const r = e.currentTarget.getBoundingClientRect()
    openMenu({ clientX: r.left, clientY: r.bottom + 6 }, [
      { header: '换一种格式接着读' },
      { label: `${editionLabel(record)}（正在读）`, check: true, disabled: true },
      ...siblings.map(m => ({
        label: `${editionLabel(m)}${m.progress > 0 ? ` · 上次读到 ${pctText(m.progress)}` : ''}`,
        onClick: () => switchTo(m),
      })),
      canTranslate && !zhEdition && { sep: true },
      canTranslate && !zhEdition && { label: transJob ? '正在翻译成中文版…' : '翻译成中文版…', icon: Languages, disabled: !!transJob, onClick: () => lib.openTranslate(work) },
    ].filter(Boolean))
  }

  return (
    <div className={`reader ${full ? 'is-full' : ''} ${idle && !left && !right && !typeOpen && !popup ? 'idle' : ''}`} style={{ '--page-bg': theme.bg, '--page-fg': theme.fg }}>
      <header className="r-top drag">
        <button className="icon-btn" title="返回书库 (Esc)" onClick={onClose}><ArrowLeft size={18} /></button>
        <div className="r-tools">
          <button className={`icon-btn ${left === 'toc' ? 'on' : ''}`} title="目录 (Ctrl+D)" onClick={() => setLeft(l => l === 'toc' ? null : 'toc')}><List size={18} strokeWidth={1.75} /></button>
          <button className={`icon-btn ${left === 'notes' || left === 'bookmarks' ? 'on' : ''}`} title="书签与笔记" onClick={() => setLeft(l => l === 'notes' ? null : 'notes')}><NotebookPen size={17} strokeWidth={1.75} /></button>
        </div>
        <div className="r-title">
          <span className="t">{title}</span>
          {(siblings.length > 0 || (canTranslate && looksForeign(record))) && (
            <button className="fmt-pill no-drag" title={siblings.length ? '这本书还有其他格式，点击换一种接着读' : '翻译成中文版'} onClick={formatMenu}>
              {editionLabel(record)}<ChevronDown size={12} strokeWidth={2.2} />
            </button>
          )}
          {loc?.tocItem?.label && <span className="c">{loc.tocItem.label}</span>}
        </div>
        <div className="r-tools">
          <button className={`icon-btn ${right === 'search' ? 'on' : ''}`} title="搜索 (Ctrl+F)" onClick={() => setRight(r => r === 'search' ? null : 'search')}><Search size={17} strokeWidth={1.75} /></button>
          <button className={`icon-btn ${pageBookmark ? 'on' : ''}`} title="书签 (Ctrl+B)" onClick={toggleBookmark}>
            {pageBookmark ? <BookmarkCheck size={17} strokeWidth={1.75} /> : <Bookmark size={17} strokeWidth={1.75} />}
          </button>
          <button className={`icon-btn type-toggle ${typeOpen ? 'on' : ''}`} title="排版与主题" onClick={() => setTypeOpen(v => !v)}><Type size={17} strokeWidth={1.75} /></button>
          <button className={`icon-btn ${speaking ? 'on' : ''}`} title={speaking ? '停止朗读' : '朗读（右键：音色与语速）'} onClick={toggleSpeak}
            onContextMenu={e => { e.preventDefault(); lib.openSettings('tts') }}>
            {speaking ? <Square size={15} fill="currentColor" /> : <Volume2 size={17} strokeWidth={1.75} />}
          </button>
          {counterpart && (
            <button className={`icon-btn ${cmp === 'source' ? 'on' : ''}`} title={`对照${counterpart.translatedFrom ? '' : '原文 '}${editionLabel(counterpart)}：两栏并排，翻页同步 (Ctrl+\\)`} onClick={() => togglePane('source')}><Columns2 size={17} strokeWidth={1.75} /></button>
          )}
          <button className={`icon-btn ${cmp === 'translate' ? 'on' : ''}`} title={`翻译对照：这一页译成${lib.settings.ai.targetLang}并排显示，选中词句直接讲解 (Ctrl+T)`} onClick={() => togglePane('translate')}><Languages size={17} strokeWidth={1.75} /></button>
          {isPdf && !siblings.some(m => m.format === 'epub' && !m.translatedFrom) && (
            <button className={`icon-btn ${conv ? 'on' : ''}`} title={conv ? '正在转换为 EPUB，可以在书库的“转换与翻译”里看进度' : '转换为 EPUB：可调字体、可复制做笔记，转好后能和原文两栏对照'}
              onClick={() => conv ? toast('正在转换，可以在书库左侧“转换与翻译”里看进度') : convertBooks(lib, [record])}><FileOutput size={17} strokeWidth={1.75} /></button>
          )}
          <button className={`icon-btn ${mindOpen ? 'on' : ''}`} title="思维导图：人物、关系、概念" onClick={() => setMindOpen(true)}><Network size={17} strokeWidth={1.75} /></button>
          <button className="icon-btn" title="全屏 (F11)" onClick={toggleFull}>{full ? <Minimize size={17} strokeWidth={1.75} /> : <Maximize size={17} strokeWidth={1.75} />}</button>
          <button className={`ai-btn ${right === 'ai' ? 'on' : ''}`} title="AI 助手 (Ctrl+J)" onClick={() => setRight(r => r === 'ai' ? null : 'ai')}>
            <Sparkles size={15} strokeWidth={2} />AI 助手
          </button>
        </div>
      </header>

      <div className="r-body">
        {left && (
          <SidePanel tab={left} setTab={setLeft} toc={toc} loc={loc} anns={anns} book={record}
            goTo={goTo} removeAnn={removeAnn} updateAnn={updateAnn} onClose={() => setLeft(null)} />
        )}
        <div className="r-stage-wrap">
          <div className={`r-stage ${isFixed && theme.dark ? 'invert' : ''} ${rs.flow === 'scrolled' ? 'scrolled' : ''}`} ref={stageRef}
            onWheel={onWheel}>
            {!ready && !error && <div className="r-loading"><span className="spinner" />正在打开…</div>}
            {error && <div className="r-loading err">无法打开这本书：{error}</div>}
          </div>
          {ready && rs.flow !== 'scrolled' && (
            <>
              <button className="turn prev" onClick={() => viewRef.current.goLeft()}><ChevronLeft size={22} /></button>
              <button className="turn next" onClick={() => viewRef.current.goRight()}><ChevronRight size={22} /></button>
            </>
          )}
          {ready && (back || recapTip) && (
            <div className="r-tip" key={back ? 'back' : 'recap'}>
              {back
                ? <button className="go" title="Alt + ←" onClick={goBack}><Undo2 size={14} strokeWidth={2} />回到 <span className="w">{back.label}</span></button>
                : <button className="go" title="让 AI 按你读过的部分回顾一下，不会剧透" onClick={askRecap}><History size={14} strokeWidth={2} />隔了 {awayDays} 天，先看前情提要？</button>}
              <button className="x" title="不用了" onClick={() => back ? hideBack() : setRecapTip(false)}><X size={13} /></button>
            </div>
          )}
          {typeOpen && <TypeSettings isFixed={isFixed} onClose={() => setTypeOpen(false)} />}
        </div>
        {cmp === 'translate' && (
          <TranslatePane record={record} partner={partner} pairOn={pairOn} setPairOn={setPairOn} getSegments={getSegments} locKey={`${loc?.cfi}|${loc?.index}|${segTick}`} hoverText={hoverKey}
            lookup={lookup} autoLookup={autoLookup} setAutoLookup={setAutoLookup} onSaveNote={saveAINote}
            modes={paneModes} setMode={setCmp} rs={rs} theme={theme} chapter={loc?.tocItem?.label}
            whole={canTranslate && { done: !!zhEdition, job: transJob, open: () => zhEdition ? switchTo(zhEdition) : lib.openTranslate(work) }}
            width={cmpWidth} setWidth={setCmpWidth} onClose={() => setCmp(null)} />
        )}
        {cmp === 'source' && counterpart && (
          <ComparePane key={counterpart.id} record={counterpart} partner={partner} mainDoc={mainDoc} pairOn={pairOn} setPairOn={setPairOn} twin={isTwin(counterpart, record)} choices={choices} onChoose={m => setCmpId(m.id)} position={mainPos} mainExact={isPdf || !!pageMapRef.current} rs={rs} appDark={appDark}
            modes={paneModes} setMode={setCmp}
            width={cmpWidth} setWidth={setCmpWidth}
            onLocate={pos => { markJump(); goToPosition(viewRef.current, isPdf, pageMapRef.current, pos, isTwin(counterpart, record)) }}
            onSwitch={pos => switchTo(counterpart, pos || here(), { compare: true })}
            onClose={() => setCmp(null)} />
        )}
        {right === 'search' && (
          <SearchPanel view={viewRef.current} book={bookRef.current} goTo={goTo} onClose={() => setRight(null)}
            ocrText={i => ocrPageText(ocrRef.current.pages?.[i])} />
        )}
        {right === 'ai' && (
          <AIPanel record={record} request={aiRequest} onRequestHandled={() => setAiRequest(null)} getPageText={getPageText} getChapterText={getChapterText} getBeforeText={getBeforeText}
            chapter={loc?.tocItem?.label} onSaveNote={saveAINote} onClose={() => setRight(null)} />
        )}
      </div>

      <footer className="r-bottom">
        <span className="r-chapter">{loc?.tocItem?.label || ' '}</span>
        <input type="range" className="r-slider" min={0} max={1} step={0.0005}
          value={scrub ?? loc?.fraction ?? 0}
          style={{ '--p': `${(scrub ?? loc?.fraction ?? 0) * 100}%` }}
          onChange={e => setScrub(+e.target.value)}
          onPointerUp={release} onKeyUp={release} />
        {conv && (
          <span className="ocr-status tabular" title={conv.message}>
            <span className="spinner" />转为 EPUB · {conv.status === 'running' ? `${Math.round(conv.percent || 0)}%` : conv.status === 'queued' ? '排队中' : '已暂停'}
          </span>
        )}
        <span className="r-pct tabular">
          {isFixed && loc ? `${loc.index + 1} / ${loc.sectionTotal ?? '?'} 页 · ` : mainPos?.page ? `原书第 ${mainPos.page} 页 · ` : loc?.location ? `${loc.location.current + 1} / ${loc.location.total} · ` : ''}
          {pct}%
        </span>
        {left_?.book >= 1 && (
          <span className="r-left tabular" title={`按你读这本书的速度估计，读完全书还要约 ${durationText(left_.book)}`}>
            {!isFixed && left_.section != null ? `本章${left_.section < 1 ? '' : '约'}剩${durationText(left_.section).replace(/^(?=\d)/, ' ')}` : `约 ${durationText(left_.book)}读完`}
          </span>
        )}
      </footer>

      {mindOpen && (
        <MindMap record={record} onClose={() => setMindOpen(false)}
          onLocate={text => {
            setMindOpen(false)
            setRight('search')
            setTimeout(() => window.dispatchEvent(new CustomEvent('air-search', { detail: text })), 50)
          }} />
      )}

      {!popup && <CopyTip />}
      {popup && (
        <SelectionPopup popup={popup} onClose={() => setPopup(null)}
          addHighlight={addHighlight} updateAnn={updateAnn} removeAnn={removeAnn}
          askAI={askAI}
          onReadFrom={range => readFrom(range.startContainer, range.startOffset)}
          onSearch={text => { setRight('search'); setPopup(null); setTimeout(() => window.dispatchEvent(new CustomEvent('air-search', { detail: text })), 50) }}
          onCopied={msg => { toast(msg); setPopup(null) }} />
      )}
    </div>
  )
}
