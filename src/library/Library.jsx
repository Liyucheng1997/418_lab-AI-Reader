import { memo, useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  Search, LayoutGrid, List, Plus, ChevronDown, FolderInput, Download, Folder, ChevronRight,
  BookOpen, Heart, Check, X, FolderPlus, Trash2, Library as LibIcon, Cloud, HardDrive, FolderSync, FileOutput, Columns2, Network, Sparkles, Languages,
} from 'lucide-react'
import { useLib } from '../App.jsx'
import { openMenu, Modal, confirmDialog, toast } from '../lib/ui.jsx'
import { coverURL } from '../lib/foliate.js'
import Sidebar from './Sidebar.jsx'
import Discover from './Discover.jsx'
import Conversions from './Conversions.jsx'
import Footprint from './Footprint.jsx'
import LibraryAssistant from './LibraryAssistant.jsx'
import {
  filterBooks, sortBooks, folderPath, childrenOf, countIn, formatLabel, formatsOf, formatDate, pct, isReading, isGlanced, translationSource, translationOf, looksForeign,
} from './model.js'
import { bookMenu, folderMenu, newFolder, folderTreeItems, addToFolder, deleteBooks, purgeBooks, toggleWishlist, linkFolder, convertBooks, convertible } from './actions.js'
import { drag, startBookDrag, endDrag, hasFiles } from './dnd.js'

const VIEW_TITLE = { all: '全部图书', recent: '最近阅读', unfiled: '未分类', assistant: '管家选书' }
const STATUS_TITLE = { wishlist: '心愿清单', reading: '在读', finished: '已读完' }
const CONV_SHORT = { queued: '排队中', paused: '已暂停', error: '转换出错', canceled: '已取消', done: '正在保存' }
const TRANS_SHORT = { converting: '等待转换', queued: '等待翻译', paused: '翻译已暂停', error: '翻译出错' }
// 读完一本书回到书库，还停在原来的地方：搜索词和滚动位置（视图另外记在 sessionStorage）
const kept = { key: '', query: '', top: 0 }
const viewKey = v => JSON.stringify([v.type, v.value, v.ids])

const SORTS = [['lastRead', '最近阅读'], ['added', '添加时间'], ['title', '书名'], ['author', '作者'], ['progress', '阅读进度']]

export default function Library() {
  const lib = useLib()
  const { folders, settings } = lib
  const books = lib.works // 同一本书的多种格式并成一个条目
  const [view, setViewRaw] = useState(() => {
    try { return JSON.parse(sessionStorage.getItem('lib-view')) || { type: 'all' } } catch { return { type: 'all' } }
  })
  const [query, setQuery] = useState(kept.query)
  const q = useDeferredValue(query) // 输入框马上响应，几千本书的筛选稍后跟上
  const [sel, setSel] = useState([])
  const [anchor, setAnchor] = useState(null)
  const [fileDrop, setFileDrop] = useState(false)
  const [editing, setEditing] = useState(null)
  const [aiOpen, setAiOpenRaw] = useState(() => localStorage.getItem('lib-ai-open') === '1')
  const [aiRequest, setAiRequest] = useState(null) // 右键“问 AI”：{ id, kind, works }
  const searchRef = useRef()
  const setAiOpen = v => { setAiOpenRaw(v); localStorage.setItem('lib-ai-open', v ? '1' : '0') }
  const askAI = (kind, works) => { setAiOpen(true); setAiRequest({ id: Math.random(), kind, works }) }

  const setView = useCallback(v => { setViewRaw(v); setSel([]); sessionStorage.setItem('lib-view', JSON.stringify(v)) }, [])
  const showWorks = works => {
    const back = view.type === 'assistant' ? view.back : { view, query }
    setQuery('')
    setView({ type: 'assistant', ids: works.map(w => w.id), back })
  }
  useEffect(() => {
    if (view.type === 'folder' && !folders.some(f => f.id === view.value)) setView({ type: 'all' })
  }, [folders])

  const list = useMemo(
    () => sortBooks(filterBooks(books, folders, view, { query: q, showSub: settings.showSubfolderItems }), settings.sort, view),
    [books, folders, view, q, settings.sort, settings.showSubfolderItems],
  )
  const selSet = useMemo(() => new Set(sel), [sel])
  const selBooks = useMemo(() => list.filter(b => selSet.has(b.id)), [list, selSet])

  useEffect(() => {
    const k = e => {
      if (e.target.closest('.lib-ai, .modal')) return
      if (e.target.closest('input, textarea')) { if (e.key === 'Escape') e.target.blur(); return }
      if ((e.ctrlKey || e.metaKey) && e.key === 'f') { e.preventDefault(); searchRef.current?.focus() }
      if ((e.ctrlKey || e.metaKey) && e.key === 'a') { e.preventDefault(); setSel(list.map(b => b.id)) }
      if (e.key === 'Escape') setSel([])
      if (e.key === 'Delete' && sel.length) (e.shiftKey ? purgeBooks : deleteBooks)(lib, sel, () => setSel([]))
      if (e.key === 'Enter' && sel.length === 1) lib.openBook(sel[0])
    }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [list, sel, lib])

  // 点击 = 打开；Ctrl/⌘ 点击 = 多选；Shift 点击 = 连选
  const onBookClick = (e, book) => {
    if (e.ctrlKey || e.metaKey) {
      setSel(s => s.includes(book.id) ? s.filter(x => x !== book.id) : [...s, book.id])
      setAnchor(book.id)
    } else if (e.shiftKey) {
      const a = list.findIndex(b => b.id === (anchor ?? sel[0] ?? book.id))
      const b = list.findIndex(x => x.id === book.id)
      setSel(list.slice(Math.min(a, b), Math.max(a, b) + 1).map(x => x.id))
    } else if (sel.length) {
      setSel(s => s.includes(book.id) ? s.filter(x => x !== book.id) : [...s, book.id])
    } else lib.openBook(book.id)
  }
  const onBookContext = (e, book) => {
    const targets = sel.includes(book.id) ? selBooks : [book]
    if (!sel.includes(book.id)) setSel([])
    openMenu(e, bookMenu(lib, targets, view, { onEdit: setEditing, clearSel: () => setSel([]), onAsk: askAI }))
  }
  // 从 AI 回答里点书名“在书库中定位”：打开它所在的文件夹并选中
  const locate = work => {
    setQuery('')
    const f = work.folders.find(id => folders.some(x => x.id === id))
    setView(f ? { type: 'folder', value: f } : { type: 'all' })
    setSel([work.id])
    setAnchor(work.id)
    setReveal(work.id)
    setTimeout(() => document.querySelector(`[data-book="${CSS.escape(work.id)}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 160)
  }
  const onBookDragStart = (e, book) => startBookDrag(e, sel.includes(book.id) ? sel : [book.id])

  // 卡片只在自己的书、选中状态、转换进度变了时才重画，所以事件处理函数要保持不变
  const live = useRef()
  live.current = { onBookClick, onBookContext, onBookDragStart }
  const on = useRef({
    click: (e, b) => live.current.onBookClick(e, b),
    context: (e, b) => live.current.onBookContext(e, b),
    drag: (e, b) => live.current.onBookDragStart(e, b),
  }).current

  // ---------- 几千本书：先画看得见的，往下滚再接着画 ----------
  const bodyRef = useRef()
  const [reveal, setReveal] = useState(null) // “在书库中定位”的书：至少画到它为止
  const listKey = viewKey(view) + '|' + q + '|' + settings.sort + '|' + settings.view
  const grow = useGrow(list.length, listKey, bodyRef, reveal ? list.findIndex(b => b.id === reveal) + 1 : 0)
  const shown = grow.count < list.length ? list.slice(0, grow.count) : list
  useLayoutEffect(() => {
    const el = bodyRef.current
    if (!el) return
    if (kept.key === listKey) el.scrollTop = kept.top
    else kept.top = 0
    kept.key = listKey
    kept.query = q
  }, [listKey])

  // ---------- 标题 ----------
  let title = VIEW_TITLE[view.type], crumbs = []
  if (view.type === 'folder') {
    const path = folderPath(folders, view.value)
    title = path.at(-1)?.name
    crumbs = path.slice(0, -1)
  } else if (view.type === 'format') title = view.value
  else if (view.type === 'status') title = STATUS_TITLE[view.value]
  else if (view.type === 'storage') title = view.value === 'cloud' ? '仅在云端' : '本地'
  const subfolders = view.type === 'folder' ? childrenOf(folders, view.value) : []
  // “全部图书”顶上的继续阅读：最近在读、还没读完的几本
  const reading = useMemo(() => view.type === 'all' && !q
    ? books.filter(b => b.lastReadAt > 0 && isReading(b)).sort((a, b) => b.lastReadAt - a.lastReadAt).slice(0, 5)
    : [], [books, view, q])
  const glanced = useMemo(() => view.type === 'status' && view.value === 'reading' && !q ? books.filter(isGlanced) : [], [books, view, q])
  const tidyGlanced = async () => {
    const ok = await confirmDialog({
      title: `把这 ${glanced.length} 本移出“在读”？`,
      message: '它们只翻了个开头（进度不到 5%）。\n改回未读，翻到的位置还留着，真正读起来会自动回到“在读”。',
      okText: '移出在读', icon: BookOpen,
    })
    if (!ok) return
    await lib.updateBooks(glanced.flatMap(b => formatsOf(b).filter(m => m.status === 'reading').map(m => m.id)), { status: 'unread' })
    toast(`已移出 ${glanced.length} 本`, 'success')
  }
  const currentFolder = view.type === 'folder' ? view.value : null

  const importMenu = e => {
    const r = e.currentTarget.getBoundingClientRect()
    openMenu({ clientX: r.right - 200, clientY: r.bottom + 6 }, [
      { label: '导入图书…', icon: Download, shortcut: 'Ctrl+O', onClick: async () => lib.afterImport(await window.api.importDialog(currentFolder, 'files')) },
      { label: '导入文件夹（保留结构）…', icon: FolderInput, onClick: async () => lib.afterImport(await window.api.importDialog(currentFolder, 'directory')) },
      { label: '关联文件夹（OneDrive 等，不复制）…', icon: FolderSync, onClick: () => linkFolder(lib) },
      { sep: true },
      { label: currentFolder ? '新建子文件夹' : '新建文件夹', icon: FolderPlus, onClick: () => newFolder(lib, currentFolder) },
    ])
  }
  useEffect(() => {
    const k = async e => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'o') { e.preventDefault(); lib.afterImport(await window.api.importDialog(currentFolder, 'files')) }
    }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [currentFolder, lib])

  // ---------- 从资源管理器拖入 ----------
  const dropProps = {
    onDragOver: e => { if (hasFiles(e)) { e.preventDefault(); setFileDrop(true) } },
    onDragLeave: e => { if (!e.currentTarget.contains(e.relatedTarget)) setFileDrop(false) },
    onDrop: async e => {
      setFileDrop(false)
      if (!hasFiles(e)) return
      e.preventDefault()
      const paths = [...e.dataTransfer.files].map(f => window.api.pathForFile(f)).filter(Boolean)
      lib.afterImport(await window.api.importPaths(paths, currentFolder))
    },
  }

  return (
    <>
      <Sidebar view={view} setView={setView} />
      <main className="main" {...dropProps}>
        <div className="topbar drag">
          <label className="search-pill">
            <Search size={15} />
            <input ref={searchRef} value={query} placeholder="搜索书名、作者" onChange={e => setQuery(e.target.value)} />
            {query && <X size={14} style={{ cursor: 'pointer' }} onClick={() => setQuery('')} />}
          </label>
          <span className="grow" />
          {lib.parsing > 0 && <span className="parse-tip"><span className="spinner" />正在读取封面…</span>}
          <button className={`ai-btn no-drag ${aiOpen ? 'on' : ''}`} title="书库管家 · 检索、查重、比较版本和整理书库" onClick={() => setAiOpen(!aiOpen)}>
            <Sparkles size={14} strokeWidth={2.2} />书库管家
          </button>
        </div>

        <div className="lib-row">
        <div className="lib-col">

        {view.type === 'discover' ? <Discover /> : view.type === 'convert' ? <Conversions /> : view.type === 'footprint' ? <Footprint /> : <>
        <div className="lib-head">
          <div className="titles">
            <div className="crumbs">
              {view.type === 'assistant' && <button className="link" onClick={() => {
                setQuery(view.back.query)
                setView(view.back.view)
              }}>← 返回{VIEW_TITLE[view.back.view.type] || '原列表'}</button>}
              {view.type === 'folder' && (
                <>
                  <span className="link" onClick={() => setView({ type: 'all' })}>全部图书</span>
                  {crumbs.map(c => (
                    <span key={c.id} style={{ display: 'contents' }}>
                      <ChevronRight size={12} />
                      <span className="link" onClick={() => setView({ type: 'folder', value: c.id })}>{c.name}</span>
                    </span>
                  ))}
                </>
              )}
            </div>
            <div className="lib-title">{title}</div>
            <div className="lib-sub">
              {list.length} 本书
              {view.type === 'folder' && subfolders.length > 0 && ` · ${subfolders.length} 个子文件夹`}
              {view.type === 'folder' && settings.showSubfolderItems && subfolders.length > 0 && '（含子文件夹中的书）'}
            </div>
          </div>
          <div className="lib-tools">
            <select className="select-pill" value={settings.sort} onChange={e => lib.updateSettings({ sort: e.target.value })}
              disabled={view.type === 'recent'}>
              {SORTS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
            <div className="seg icons">
              <button className={settings.view === 'grid' ? 'active' : ''} title="封面视图" onClick={() => lib.updateSettings({ view: 'grid' })}><LayoutGrid size={15} /></button>
              <button className={settings.view === 'list' ? 'active' : ''} title="列表视图" onClick={() => lib.updateSettings({ view: 'list' })}><List size={15} /></button>
            </div>
            <button className="btn btn-primary" onClick={importMenu}><Plus size={16} strokeWidth={2.2} />导入<ChevronDown size={14} /></button>
          </div>
        </div>

        <div className="lib-body" ref={bodyRef} key={listKey} onScroll={e => { kept.top = e.currentTarget.scrollTop; grow.check() }} onClick={e => { if (e.target === e.currentTarget) setSel([]) }}>
          {subfolders.length > 0 && (
            <div className="subfolders">
              {subfolders.map(f => <FolderChip key={f.id} folder={f} setView={setView} />)}
            </div>
          )}
          {reading.length > 0 && <ReadingNow books={reading} />}
          {glanced.length > 0 && (
            <div className="glance-bar"><BookOpen size={15} strokeWidth={1.75} /><span>其中 {glanced.length} 本只翻了个开头，进度不到 5%</span><button className="btn btn-sm" onClick={tidyGlanced}>移出在读</button></div>
          )}
          {reading.length > 0 && list.length > 0 && (
            <div className="shelf-head"><span className="h">书架</span><span className="n">{list.length} 本</span></div>
          )}
          {list.length === 0 ? (
            <Empty view={view} query={q} currentFolder={currentFolder} />
          ) : settings.view === 'grid' ? (
            <div className="grid" data-grow>
              {shown.map((b, i) => (
                <BookCard key={b.id} book={b} index={i} selected={selSet.has(b.id)} on={on}
                  conv={lib.conversions.length ? formatsOf(b).map(m => lib.convOf(m.id)).find(Boolean) : undefined}
                  trans={lib.bookTrans.length ? formatsOf(b).map(m => lib.transOf(m.id)).find(Boolean) : undefined} />
              ))}
            </div>
          ) : (
            <BookList list={shown} selSet={selSet} on={on} sort={settings.sort} setSort={s => lib.updateSettings({ sort: s })} />
          )}
          {grow.pad > 0 && <div style={{ height: grow.pad }} />}
        </div>

        {sel.length > 0 && (
          <div className="sel-bar">
            <span className="n">已选 {sel.length} 本</span>
            <button className="btn btn-sm" onClick={e => openMenu(e, [
              ...folderTreeItems(folders, f => addToFolder(lib, sel, f)),
              { sep: true },
              { label: '新建文件夹…', icon: FolderPlus, onClick: () => newFolder(lib, null, f => addToFolder(lib, sel, f)) },
            ])}><Folder size={14} />添加到文件夹</button>
            <button className="btn btn-sm" onClick={() => toggleWishlist(lib, selBooks)}><Heart size={14} />{selBooks.every(b => b.status === 'wishlist') ? '移出心愿清单' : '心愿清单'}</button>
            {convertible(selBooks).length > 0 && (
              <button className="btn btn-sm" onClick={() => convertBooks(lib, convertible(selBooks))}><FileOutput size={14} />转为 EPUB</button>
            )}
            {selBooks.some(b => looksForeign(b) && translationSource(b) && !translationOf(b)) && (
              <button className="btn btn-sm" onClick={() => lib.openTranslate(selBooks.filter(b => translationSource(b) && !translationOf(b)))}><Languages size={14} />翻译成中文</button>
            )}
            <button className="btn btn-sm btn-danger" onClick={() => deleteBooks(lib, sel, () => setSel([]))}><Trash2 size={14} />删除</button>
            <button className="icon-btn" title="取消选择" onClick={() => setSel([])}><X size={16} /></button>
          </div>
        )}
        </>}
        </div>
        {aiOpen && (
          <LibraryAssistant view={view} title={title} list={list} selected={selBooks}
            request={aiRequest} onRequestHandled={() => setAiRequest(null)}
            locate={locate} showWorks={showWorks} openFolder={id => { setQuery(''); setView({ type: 'folder', value: id }) }} onClose={() => setAiOpen(false)} />
        )}
        </div>
        {fileDrop && (
          <div className="drop-overlay"><Download size={30} />松开即可导入{title && view.type === 'folder' ? `到“${title}”` : ''}</div>
        )}
      </main>
      {editing && <EditBook book={editing} onClose={() => setEditing(null)} />}
    </>
  )
}

// 列表只渲染前 count 个，滚到哪画到哪；没画的部分用等高的空白占位（pad），滚动条长度不变，可以直接拖到底
const STEP = 90
function useGrow(total, key, bodyRef, atLeast) {
  const [state, setState] = useState({ key: '', count: STEP, pad: 0 })
  // 刚回到这个列表、之前滚到过下面：先多画一些，再恢复滚动位置（卡片每行至少约 250 像素高、最多 12 列）
  const start = kept.key === key && kept.top ? STEP + Math.ceil(kept.top / 56) * (kept.grid ? 3 : 1) : STEP
  const count = Math.min(total, Math.max(state.key === key ? state.count : start, atLeast ? atLeast + STEP : 0))
  const pad = state.key === key && count < total ? state.pad : 0
  const measure = () => {
    const body = bodyRef.current, box = body?.querySelector('[data-grow]')
    if (!box) return
    const cols = box.classList.contains('grid') ? getComputedStyle(box).gridTemplateColumns.split(' ').length : 1
    kept.grid = cols > 1
    const rowH = box.offsetHeight / Math.ceil(count / cols) || 1
    const top = box.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop
    const need = Math.ceil((body.scrollTop + body.clientHeight * 2 - top) / rowH) * cols
    const next = need > count ? Math.min(total, need + STEP) : count
    const nextPad = Math.ceil((total - next) / cols) * rowH
    if (next !== count || Math.abs(nextPad - pad) > rowH) setState({ key, count: next, pad: nextPad })
  }
  useLayoutEffect(() => { if (count < total) measure() }, [key, total, count])
  return { count, pad, check: () => { if (count < total) measure() } }
}

function FolderChip({ folder, setView }) {
  const lib = useLib()
  const [over, setOver] = useState(false)
  return (
    <div className={`folder-chip ${over ? 'drop-into' : ''}`}
      onClick={() => setView({ type: 'folder', value: folder.id })}
      onContextMenu={e => openMenu(e, folderMenu(lib, folder, setView))}
      onDragOver={e => { if (drag.kind === 'books') { e.preventDefault(); setOver(true) } }}
      onDragLeave={() => setOver(false)}
      onDrop={async e => {
        setOver(false)
        if (drag.kind !== 'books') return
        e.preventDefault(); e.stopPropagation()
        await addToFolder(lib, drag.ids, folder)
        endDrag()
      }}>
      <Folder size={17} strokeWidth={1.75} className="ico" />
      {folder.name}
      <span className="count">{countIn(lib.works, lib.folders, folder.id, lib.settings.showSubfolderItems)}</span>
    </div>
  )
}

// 没有封面的书：按书名生成一张“布面精装”的封面，颜色由书名决定（每本书固定）
const CLOTH = ['#2f4a3c', '#22405f', '#6a2f33', '#7a5a2b', '#3d4058', '#4d3c31', '#2c5560', '#584866']
const clothOf = s => { let h = 0; for (const ch of s || '') h = (h * 31 + ch.codePointAt(0)) >>> 0; return CLOTH[h % CLOTH.length] }

export function Cover({ book, mini }) {
  if (book.cover) return <img src={coverURL(book.coverId || book.id, book.cover)} alt="" draggable={false} loading="lazy" />
  if (mini) return <span>{formatLabel(book)}</span>
  return (
    <div className="cover-ph" style={{ '--cloth': clothOf(book.title) }}>
      <div className="ph-title">{book.title}</div>
      <div className="ph-rule" />
      {book.author && <div className="ph-author">{book.author}</div>}
    </div>
  )
}

// 继续阅读：最近在读的那本放大显示，旁边是另外几本在读的书
function ReadingNow({ books }) {
  const lib = useLib()
  const [cur, ...rest] = books
  return (
    <section className="now">
      <div className="now-cover" onClick={() => lib.openBook(cur.id)}><div className="cover"><Cover book={cur} /></div></div>
      <div className="now-info">
        <div className="now-eyebrow"><span className="pulse" />继续阅读<span className="mono">READING NOW</span></div>
        <div className="now-title" title={cur.title} onClick={() => lib.openBook(cur.id)}>{cur.title}</div>
        <div className="now-author">{cur.author || '佚名'} · {formatLabel(cur)}</div>
        <div className="now-progress">
          <div className="track"><i style={{ width: pct(cur.progress) }} /></div>
          <span className="tabular">{pct(cur.progress)}</span>
          <span className="muted">上次阅读 {formatDate(cur.lastReadAt)}</span>
        </div>
        <div className="now-actions">
          <button className="btn btn-primary glow" onClick={() => lib.openBook(cur.id)}><BookOpen size={15} />继续阅读</button>
          <button className="btn" title="并排打开原文或 AI 译文" onClick={() => lib.openBook(cur.id, { compare: true })}><Columns2 size={15} />对照阅读</button>
          <button className="btn" onClick={() => lib.openMindMap(cur.id)}><Network size={15} />思维导图</button>
        </div>
      </div>
      {rest.length > 0 && (
        <div className="now-rest">
          <div className="now-rest-h">最近在读</div>
          <div className="now-row">
            {rest.map(b => (
              <div key={b.id} className="now-mini" title={`${b.title} · ${pct(b.progress)}`} onClick={() => lib.openBook(b.id)}>
                <div className="cover"><Cover book={b} />{b.progress > 0 && <div className="bar"><i style={{ width: pct(b.progress) }} /></div>}</div>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  )
}

// 关联文件夹里的书：标出在本地还是只在云端
function Where({ book, inline }) {
  return book.cloud
    ? <span className={inline ? 'where-inline cloud' : 'where cloud'} title="仅在 OneDrive 云端，打开时自动下载"><Cloud size={11} strokeWidth={2.2} />云端</span>
    : <span className={inline ? 'where-inline' : 'where'} title="已在本地，可离线阅读"><HardDrive size={11} strokeWidth={2.2} />本地</span>
}

const BookCard = memo(function BookCard({ book, selected, index, conv, trans, on }) {
  return (
    <div className={`book-card ${selected ? 'selected' : ''}`} data-book={book.id} draggable onDragEnd={endDrag}
      style={{ animationDelay: Math.min(index, 24) * 18 + 'ms' }}
      onClick={e => on.click(e, book)} onContextMenu={e => on.context(e, book)} onDragStart={e => on.drag(e, book)}>
      <div className="cover">
        <Cover book={book} />
        {conv && <span className="conv-tag" title={conv.message}><span className="spinner" />{conv.status === 'running' ? `转换中 ${Math.round(conv.percent)}%` : CONV_SHORT[conv.status] || '转换'}</span>}
        {!conv && trans && <span className="conv-tag" title={trans.message || trans.error}><span className="spinner" />{trans.status === 'running' ? `翻译中 ${trans.total ? Math.round(trans.done / trans.total * 100) : 0}%` : TRANS_SHORT[trans.status]}</span>}
        {book.status === 'wishlist' && <span className="fav" title="心愿清单"><Heart size={12} fill="currentColor" /></span>}
        {selected && <span className="check"><Check size={14} strokeWidth={3} /></span>}
        {book.progress > 0 && book.status !== 'finished' && <div className="bar"><i style={{ width: pct(book.progress) }} /></div>}
      </div>
      <div className="book-meta">
        <div className="book-title" title={book.title}>{book.title}</div>
        <div className="book-sub"><span className="author">{book.author || '佚名'}</span></div>
        <div className="book-foot">
          <span className="fmt">{formatLabel(book)}</span>
          {book.cloud && <span title="仅在 OneDrive 云端，打开时自动下载" style={{ display: 'flex' }}><Cloud size={12} strokeWidth={2.2} className="cloud" /></span>}
          <span className="grow" />
          {book.status === 'finished'
            ? <span className="status-dot done">已读完</span>
            : book.status === 'wishlist' && !(book.progress > 0) ? <span className="status-dot wish">想读</span>
            : book.progress > 0 ? <span className="pct">{pct(book.progress)}</span> : null}
        </div>
      </div>
    </div>
  )
})

function BookList({ list, selSet, on, sort, setSort }) {
  const H = ({ k, children }) => (
    <span className="sortable" style={sort === k ? { color: 'var(--primary)' } : null} onClick={() => setSort(k)}>{children}</span>
  )
  return (
    <div className="list">
      <div className="list-head">
        <span />
        <H k="title">书名</H>
        <H k="author">作者</H>
        <span>格式</span>
        <H k="progress">进度</H>
        <H k="lastRead">最近阅读</H>
        <H k="added">添加时间</H>
      </div>
      <div data-grow>{list.map(b => <BookRow key={b.id} book={b} selected={selSet.has(b.id)} on={on} />)}</div>
    </div>
  )
}

const BookRow = memo(function BookRow({ book: b, selected, on }) {
  return (
        <div className={`list-row ${selected ? 'selected' : ''}`} data-book={b.id} draggable
          onDragStart={e => on.drag(e, b)} onDragEnd={endDrag}
          onClick={e => on.click(e, b)} onContextMenu={e => on.context(e, b)}>
          <div className="mini-cover"><Cover book={b} mini /></div>
          <div className="t" title={b.title}>{b.status === 'wishlist' && <Heart size={12} fill="#ff375f" color="#ff375f" />}{b.title}{b.linked && <Where book={b} inline />}</div>
          <div className="c">{b.author || '—'}</div>
          <div className="c">{formatLabel(b)}</div>
          <div className="c">
            {b.status === 'finished' ? <span className="status-dot done">已读完</span> : b.status === 'wishlist' && !(b.progress > 0) ? <span className="status-dot wish">想读</span> : (
              <>
                {pct(b.progress)}
                <div className="mini-bar"><i style={{ width: pct(b.progress) }} /></div>
              </>
            )}
          </div>
          <div className="c">{formatDate(b.lastReadAt)}</div>
          <div className="c">{formatDate(b.addedAt)}</div>
        </div>
  )
})

function Empty({ view, query, currentFolder }) {
  const lib = useLib()
  if (query) return <div className="empty"><Search size={34} strokeWidth={1.4} className="ico" />没有找到“{query}”相关的书</div>
  if (view.type === 'folder') return (
    <div className="empty">
      <Folder size={34} strokeWidth={1.4} className="ico" />
      <div>这个文件夹还是空的。<br />把左侧或书库里的书拖到这里，或直接导入。</div>
      <div className="btns">
        <button className="btn btn-primary" onClick={async () => lib.afterImport(await window.api.importDialog(currentFolder, 'files'))}><Download size={15} />导入图书</button>
        <button className="btn" onClick={() => newFolder(lib, currentFolder)}><FolderPlus size={15} />新建子文件夹</button>
      </div>
    </div>
  )
  if (view.type === 'all') return (
    <div className="empty">
      <LibIcon size={40} strokeWidth={1.3} className="ico" />
      <div className="big">开始建立你的书库</div>
      <div>支持 EPUB、PDF、TXT、MOBI、AZW3、FB2、CBZ。<br />可以直接把文件或文件夹拖进窗口。</div>
      <div className="btns">
        <button className="btn btn-primary" onClick={async () => lib.afterImport(await window.api.importDialog(null, 'files'))}><Download size={15} />导入图书</button>
        <button className="btn" onClick={async () => lib.afterImport(await window.api.importDialog(null, 'directory'))}><FolderInput size={15} />导入文件夹</button>
      </div>
    </div>
  )
  return <div className="empty"><BookOpen size={34} strokeWidth={1.4} className="ico" />这里还没有书</div>
}

function EditBook({ book, onClose }) {
  const lib = useLib()
  const [title, setTitle] = useState(book.title)
  const [author, setAuthor] = useState(book.author)
  const save = async () => { await lib.updateBooks(book.id, { title: title.trim() || book.title, author: author.trim() }); onClose() }
  return (
    <Modal title="编辑图书信息" onClose={onClose} width={420}
      footer={<><button className="btn" onClick={onClose}>取消</button><button className="btn btn-primary" onClick={save}>保存</button></>}>
      <div className="form-body" onKeyDown={e => e.key === 'Enter' && save()}>
        <label>书名<input className="input" autoFocus value={title} onChange={e => setTitle(e.target.value)} /></label>
        <label>作者<input className="input" value={author} onChange={e => setAuthor(e.target.value)} /></label>
        <div className="muted" style={{ fontSize: 12 }}>文件：{book.fileName} · {(book.size / 1048576).toFixed(1)} MB</div>
      </div>
    </Modal>
  )
}
