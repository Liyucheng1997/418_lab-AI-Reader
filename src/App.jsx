import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { ShieldCheck } from 'lucide-react'
import { UIHost, toast, confirmDialog } from './lib/ui.jsx'
import { extractMeta } from './lib/foliate.js'
import Library from './library/Library.jsx'
import Reader from './reader/Reader.jsx'
import SettingsDialog from './settings/SettingsDialog.jsx'
import { UpdateBanner } from './settings/update.jsx'
import MindMap from './mindmap/MindMap.jsx'
import { groupBooks } from './library/model.js'

const JUNK_META = /^(administrator|admin|user|unknown|anonymous|untitled|microsoft|作者|无标题|未知)\b|crack|^document\d*$|\.(docx?|pdf|indd|tex)$/i

const LibCtx = createContext(null)
export const useLib = () => useContext(LibCtx)

export default function App() {
  const [lib, setLib] = useState(null)
  const [readingId, setReadingId] = useState(null)
  const [readStart, setReadStart] = useState(null) // 打开时跳到哪里：{ page, fraction, compare }（换格式、对照阅读时用）
  const [conversions, setConversions] = useState([]) // PDF 转 EPUB 的任务
  const [settingsTab, setSettingsTab] = useState(null)
  const [mindMapId, setMindMapId] = useState(null) // 从书库打开的思维导图
  const [parsing, setParsing] = useState(0)
  const queue = useRef([])
  const busy = useRef(false)

  useEffect(() => {
    window.api.getLibrary().then(data => {
      setLib({ books: data.books, folders: data.folders, settings: data.settings })
    })
    // 关联文件夹在后台重新扫描后，书库跟着更新
    window.api.onLibChanged(snap => setLib(l => ({ ...l, books: snap.books, folders: snap.folders })))
    // 后台联网找到封面后，单本更新
    window.api.onBookUpdated(book => setLib(l => ({ ...l, books: l.books.map(b => b.id === book.id ? book : b) })))
    // PDF 转 EPUB：任务进度；转好的 EPUB 放到 PDF 旁边后书库会跟着更新（lib:changed）
    window.api.convertList().then(setConversions)
    window.api.onConvertJobs(setConversions)
    window.api.onConvertDone(ev => toast(ev.error ? `《${ev.title}》转换好了，但保存 EPUB 失败：${ev.error}` : `《${ev.title}》已转换为 EPUB`, ev.error ? 'error' : 'success'))
  }, [])

  // 上次索引损坏、启动时自动恢复过：告诉用户（要等界面出来，弹窗才有地方显示）
  const loaded = !!lib
  useEffect(() => {
    if (!loaded) return
    window.api.backupRecovered().then(r => {
      if (!r) return
      confirmDialog(r.from === 'none'
        ? { title: '书库索引损坏了', message: '没有可用的备份，只能从空书库开始。\n损坏的文件已另存在数据目录（library.damaged-…json），重新关联文件夹可以找回图书列表。', danger: true, okText: '知道了', info: true }
        : { title: '书库索引损坏，已自动恢复', message: `上次可能是断电或异常退出，索引文件没写完整。\n已从${r.from === 'tmp' ? '最后一次保存的内容' : `${new Date(r.at).toLocaleString('zh-CN', { month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' })} 的备份`}恢复，共 ${r.books} 本书。`, okText: '知道了', icon: ShieldCheck, info: true })
    })
  }, [loaded])

  // ---------- 主题 ----------
  const theme = lib?.settings.theme
  useEffect(() => {
    if (!theme) return
    const mq = matchMedia('(prefers-color-scheme: dark)')
    const apply = () => {
      const dark = theme === 'dark' || (theme === 'system' && mq.matches)
      document.documentElement.dataset.theme = dark ? 'dark' : 'light'
    }
    apply()
    mq.addEventListener('change', apply)
    return () => mq.removeEventListener('change', apply)
  }, [theme])

  // ---------- 后台解析书名/作者/封面 ----------
  const runQueue = useCallback(async () => {
    if (busy.current) return
    busy.current = true
    while (queue.current.length) {
      setParsing(queue.current.length)
      const id = queue.current.shift()
      const book = await window.api.getBook(id)
      if (!book || book.metaParsed || book.cloud) continue // 云端的书一读就会触发下载，等打开过再解析
      try {
        // 个别损坏的大 PDF 可能一直解析不完，别让一本书卡住后面所有的书
        const meta = await Promise.race([
          extractMeta(book),
          new Promise((_, reject) => setTimeout(() => reject(new Error('解析超时')), 90000)),
        ])
        const patch = { metaParsed: true }
        // PDF 元数据常是“Administrator”“Crack by …”这类无效信息，此时保留文件名
        const cjk = s => /[一-龥]/.test(s)
        const titleOk = meta.title && !JUNK_META.test(meta.title) && !(cjk(book.title) && !cjk(meta.title) && book.format === 'pdf')
        if (titleOk) patch.title = meta.title
        if (meta.author && !JUNK_META.test(meta.author)) patch.author = meta.author
        let updated = await window.api.patchBook(id, patch)
        if (meta.cover) updated = await window.api.saveCover(id, meta.cover)
        setLib(l => ({ ...l, books: l.books.map(b => b.id === id ? updated : b) }))
      } catch (e) {
        console.warn('解析失败', book.fileName, e)
        // 超时可能只是一时卡住，下次启动再试一次；两次都不行或文件本身解析失败就算了
        const tries = (book.metaTries || 0) + 1
        const done = e.message !== '解析超时' || tries >= 2
        const updated = await window.api.patchBook(id, done ? { metaParsed: true } : { metaTries: tries })
        setLib(l => ({ ...l, books: l.books.map(b => b.id === id ? updated : b) }))
      }
    }
    setParsing(0)
    busy.current = false
  }, [])

  // 书库里凡是在本地、还没解析过的书都排进队列：不管是导入、关联文件夹、重新扫描、
  // 从云端下载还是打开过一次，都不用各处单独通知
  const queued = useRef(new Set())
  const books = lib?.books
  useEffect(() => {
    if (!books) return
    const ids = books.filter(b => !b.metaParsed && !b.cloud && !queued.current.has(b.id)).map(b => b.id)
    if (!ids.length) return
    for (const id of ids) queued.current.add(id)
    queue.current.push(...ids)
    runQueue()
  }, [books, runQueue])

  const afterImport = useCallback(res => {
    if (!res) return
    setLib(l => ({ ...l, books: res.books, folders: res.folders }))
    const n = res.added.length
    if (n) toast(`已导入 ${n} 本书${res.duplicates ? `，${res.duplicates} 本已存在` : ''}`, 'success')
    else if (res.duplicates) toast(`${res.duplicates} 本书已在书库中`)
    else toast('没有找到支持的电子书文件', 'error')
    return res
  }, [])

  // 双击文件 / 命令行打开
  useEffect(() => {
    const open = async files => {
      const res = afterImport(await window.api.importPaths(files, null))
      const id = res?.added[0]?.id ?? res?.books.find(b => files.some(f => f.endsWith(b.fileName)))?.id
      if (id) setReadingId(id)
    }
    window.api.pendingFiles().then(f => f.length && open(f))
    window.api.onOpenFiles(open)
  }, [afterImport])

  // 同一本书的多种格式并成一个条目
  const grouped = useMemo(() => groupBooks(books || []), [books])
  const convByBook = useMemo(() => new Map(conversions.filter(c => !c.delivered).map(c => [c.bookId, c])), [conversions])

  const api = useMemo(() => ({
    ...lib,
    works: grouped.works,
    workOf: id => grouped.byId.get(id),
    conversions,
    convOf: id => convByBook.get(id),
    setBooks: books => setLib(l => ({ ...l, books })),
    setFolders: folders => setLib(l => ({ ...l, folders })),
    // 只刷新一本书的记录（读完一段回到书库时），其余几千本不动
    async refreshBook(id) {
      const book = await window.api.getBook(id)
      if (book) setLib(l => ({ ...l, books: l.books.map(b => b.id === id ? book : b) }))
    },
    async updateSettings(patch) {
      const settings = await window.api.setSettings(patch)
      setLib(l => ({ ...l, settings }))
      return settings
    },
    async updateBooks(ids, patch) {
      const books = await window.api.updateBooks(ids, patch)
      setLib(l => ({ ...l, books }))
    },
    afterImport,
    parsing,
    openBook: (id, start = null) => { setReadStart(start); setReadingId(id) },
    openMindMap: id => setMindMapId(id),
    openSettings: (tab = 'general') => setSettingsTab(tab),
  }), [lib, afterImport, parsing, grouped, conversions, convByBook])

  if (!lib) return null
  const reading = readingId && lib.books.find(b => b.id === readingId)
  const mindBook = mindMapId && !reading && lib.books.find(b => b.id === mindMapId)
  return (
    <LibCtx.Provider value={api}>
      <div className="app">
        {reading
          ? <Reader key={reading.id} book={reading} start={readStart} onClose={() => { setReadStart(null); setReadingId(null) }} />
          : <Library />}
      </div>
      {mindBook && (
        <MindMap key={mindBook.id} record={mindBook} onClose={() => setMindMapId(null)}
          onOpenBook={() => { setMindMapId(null); setReadingId(mindBook.id) }} />
      )}
      {settingsTab && <SettingsDialog tab={settingsTab} onClose={() => setSettingsTab(null)} />}
      <UpdateBanner />
      <UIHost />
    </LibCtx.Provider>
  )
}
