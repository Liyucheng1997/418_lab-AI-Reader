// 书库 AI 助手能用的“工具”：都在本地算，AI 通过文字协议调用（三种 AI 接入方式都能用）
//   · 只读工具（search / book / read / versions / similar …）由助手自动执行，结果再交给 AI
//   · 会改动书库的操作（归类、改状态、改书名、合并、删除）只由 AI 提出，用户在卡片上确认后才执行
import { formatsOf, formatLabel, FORMAT_LABEL, childrenOf, descendants, folderPath, countIn, pct, formatDate } from '../model.js'
import { openBookRecord } from '../../lib/foliate.js'

// ---------- 短编号：AI 用它指代书和文件夹（真实 id 太长，浪费上下文） ----------
const B36 = '0123456789abcdefghijklmnopqrstuvwxyz'
function hash5(s) {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0 }
  let out = ''
  for (let i = 0; i < 5; i++) { out += B36[h % 36]; h = Math.floor(h / 36) }
  return out
}

let refCache = { books: null, folders: null }
// 每个文件记录一个 b 开头的编号、每个文件夹一个 f 开头的编号；条目（同书多格式）用主文件的编号，任一格式的编号都能找回条目
export function refs(lib) {
  if (refCache.books === lib.books && refCache.folders === lib.folders) return refCache
  const toId = new Map(), toRef = new Map()
  const put = (prefix, id) => {
    let r = prefix + hash5(id), n = 0
    while (toId.has(r) && toId.get(r) !== id) r = prefix + hash5(id + '#' + ++n)
    toId.set(r, id); toRef.set(id, r)
  }
  for (const b of lib.books) put('b', b.id)
  for (const f of lib.folders) put('f', f.id)
  refCache = { books: lib.books, folders: lib.folders, toId, toRef }
  return refCache
}
export const bookRef = (lib, work) => refs(lib).toRef.get(work.id) || ''
export const folderRef = (lib, folder) => refs(lib).toRef.get(folder.id) || ''
export function workByRef(lib, ref) {
  const id = refs(lib).toId.get(String(ref || '').trim().replace(/^#/, '').toLowerCase())
  return id ? lib.workOf(id) || null : null
}
export function folderByRef(lib, ref) {
  const id = refs(lib).toId.get(String(ref || '').trim().replace(/^#/, '').toLowerCase())
  return id ? lib.folders.find(f => f.id === id) || null : null
}

// ---------- 文字处理 ----------
export function cleanTitle(title) {
  let t = String(title || '')
    .replace(/\.(pdf|epub|mobi|azw3?|txt|fb2|cbz)$/i, '')
    .replace(/(sobooks(\.cc)?|z-?library|1lib|zlib|www\.[\w.]+|epub\s*掌上书苑|精排|高清|扫描版|文字版|彩色|完整版|中文版|副本|copy)/gi, ' ')
    .replace(/\d{10,13}/g, ' ')
    .replace(/^\s*([【[（(][^】\]）)]{0,10}[】\]）)][\s\-_]*)+/, '')
    .replace(/^[^\p{L}\p{N}]+/u, '')
    .replace(/^[\d._\-、\s]+(?=\D)/, '')
  t = t.split(/[(（【[《》]/)[0] || t
  t = t.split(/\s+-\s+/)[0]
  return t.replace(/[_+]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60)
}
const norm = s => String(s || '').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '')
const grams = s => { const m = new Map(); for (let i = 0; i < s.length - 1; i++) { const g = s.slice(i, i + 2); m.set(g, (m.get(g) || 0) + 1) } return m }
export function similar(a, b) {
  a = norm(a); b = norm(b)
  if (!a || !b) return 0
  if (a.includes(b) || b.includes(a)) return Math.min(a.length, b.length) / Math.max(a.length, b.length) >= 0.4 ? 1 : 0.5
  const A = grams(a), B = grams(b)
  let hit = 0
  for (const [g, n] of A) hit += Math.min(n, B.get(g) || 0)
  return (2 * hit) / (Math.max(1, a.length - 1) + Math.max(1, b.length - 1))
}
function authorKeys(a) {
  return String(a || '')
    .replace(/[[【(（〔][^\]】)）〕]{1,8}[\]】)）〕]/g, ' ')
    .split(/[,，、;；&/|]|\s+and\s+|\s{2,}/i)
    .map(s => s.replace(/(编著|主编|编绘|编译|译注|著|编|译|绘|撰|等)$/, '').replace(/[\s·.•]/g, '').toLowerCase())
    .filter(s => s.length >= 2 && !/^(佚名|unknown|anonymous|作者|未知|author|editor|translator)$/.test(s))
}

const STATUS = { wishlist: '心愿清单', reading: '在读', finished: '已读完', unread: '未读' }
const statusOf = b => b.status === 'finished' ? '已读完' : b.status === 'wishlist' && !(b.progress > 0) ? '心愿清单' : b.progress > 0 ? `在读 ${pct(b.progress)}` : '未读'
const folderLabel = (lib, b) => {
  const f = b.folders[0]
  if (!f) return '未分类'
  return folderPath(lib.folders, f).map(x => x.name).slice(-2).join('/')
}
const mb = n => n >= 1048576 ? (n / 1048576).toFixed(1) + 'MB' : Math.max(1, Math.round(n / 1024)) + 'KB'

// 一行书目：编号、书名、作者、格式、状态、文件夹
export function bookLine(lib, b, { folder = true } = {}) {
  return [
    `[#${bookRef(lib, b)}] 《${b.title}》`,
    b.author ? b.author : '佚名',
    formatLabel(b),
    statusOf(b),
    folder && folderLabel(lib, b),
    b.cloud && '云端',
  ].filter(Boolean).join(' ｜ ')
}

// ---------- 只读工具 ----------
function search(lib, { query = '', author = '', folder = '', status = '', format = '', limit = 30 }) {
  let list = lib.works
  if (folder) {
    const f = folderByRef(lib, folder)
    if (!f) return `找不到文件夹 ${folder}`
    const ids = new Set(descendants(lib.folders, f.id))
    list = list.filter(b => b.folders.some(x => ids.has(x)))
  }
  if (status) list = list.filter(b => (b.status || 'unread') === status)
  if (format) list = list.filter(b => formatsOf(b).some(m => (FORMAT_LABEL[m.format] || m.format).toLowerCase() === String(format).toLowerCase()))
  const ak = authorKeys(author)
  if (author) list = list.filter(b => { const k = authorKeys(b.author); return ak.some(a => k.some(x => x.includes(a) || a.includes(x))) || norm(b.author).includes(norm(author)) })
  const words = String(query).split(/[\s,，、]+/).map(norm).filter(Boolean)
  let scored = list.map(b => ({ b, s: 0 }))
  if (words.length) {
    scored = list.map(b => {
      const hay = norm(formatsOf(b).map(m => `${m.title} ${m.author} ${m.fileName}`).join(' '))
      let s = 0
      for (const w of words) {
        if (hay.includes(w)) s += 2 + w.length * 0.1
        else if (w.length >= 3) s += Math.max(0, similar(w, cleanTitle(b.title)) - 0.45) * 2
      }
      return { b, s }
    }).filter(x => x.s > 0).sort((x, y) => y.s - x.s)
  }
  const n = Math.min(Number(limit) || 30, 80)
  if (!scored.length) return '没有找到符合条件的书。可以换个关键词（比如更短的词、同义词、英文原名）再搜。'
  return `共 ${scored.length} 本${scored.length > n ? `，列出前 ${n} 本` : ''}：\n` + scored.slice(0, n).map(x => bookLine(lib, x.b)).join('\n')
}

let annCache = null
async function annotationsCount() {
  if (!annCache) annCache = window.api.allAnnotations().catch(() => ({})).then(a => { setTimeout(() => { annCache = null }, 60000); return a })
  const all = await annCache
  return id => (Array.isArray(all) ? all.filter(a => a.bookId === id) : all?.[id] || []).filter(a => a.type !== 'bookmark').length
}

async function bookInfo(lib, { book }) {
  const w = workByRef(lib, book)
  if (!w) return `找不到书 ${book}`
  const notes = await annotationsCount()
  const lines = [
    `[#${bookRef(lib, w)}] 《${w.title}》`,
    `作者：${w.author || '佚名'}`,
    `阅读状态：${statusOf(w)}${w.lastReadAt ? `，上次阅读 ${formatDate(w.lastReadAt)}` : ''}`,
    `加入书库：${formatDate(w.addedAt)}`,
    `所在文件夹：${w.folders.length ? w.folders.map(f => folderPath(lib.folders, f).map(x => x.name).join(' / ')).join('；') : '未分类'}`,
    '文件：',
    ...formatsOf(w).map(m => `  - [#${refs(lib).toRef.get(m.id)}] ${FORMAT_LABEL[m.format] || m.format} ${mb(m.size || 0)} ｜ 文件名：${m.fileName}${m.cloud ? ' ｜ 仅在云端' : ''}${m.convertedFrom ? ' ｜ 由 PDF 转换而来' : ''}${m.progress > 0 ? ` ｜ 读到 ${pct(m.progress)}` : ''}${notes(m.id) ? ` ｜ ${notes(m.id)} 条标注` : ''}`),
  ]
  return lines.join('\n')
}

// 目录 + 开头正文样本（跳过版权页之类很短的部分），同一本书只读一次
const sampleCache = new Map()
const flatToc = (items, depth = 0, out = []) => {
  for (const it of items || []) { out.push('  '.repeat(depth) + (it.label || '').trim()); flatToc(it.subitems, depth + 1, out) }
  return out
}
const clean = t => (t || '').replace(/[ \t\u00a0\u3000]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim()

export async function sampleBook(record, chars = 8000) {
  const key = record.id + ':' + chars
  if (sampleCache.has(key)) return sampleCache.get(key)
  const job = (async () => {
    const book = await openBookRecord(record)
    try {
      const meta = book.metadata || {}
      const info = []
      const lang = [].concat(meta.language || []).join('、')
      if (meta.publisher) info.push(`出版社：${typeof meta.publisher === 'string' ? meta.publisher : meta.publisher.name || ''}`)
      if (meta.published) info.push(`出版日期：${meta.published}`)
      if (lang) info.push(`语言：${lang}`)
      if (meta.description) info.push(`简介（书内元数据）：${clean(String(meta.description).replace(/<[^>]+>/g, '')).slice(0, 600)}`)
      const toc = flatToc(book.toc).filter(Boolean)
      let text = '', size = ''
      if (book.pdf) {
        const n = book.pdf.numPages
        size = `共 ${n} 页`
        for (let i = 0; i < n && text.length < chars; i++) {
          try {
            const tc = await (await book.pdf.getPage(i + 1)).getTextContent()
            const t = clean(tc.items.map(x => x.str + (x.hasEOL ? '\n' : '')).join(''))
            if (t) text += `\n【第 ${i + 1} 页】\n${t}`
          } catch {}
        }
        if (text.replace(/\s/g, '').length < 200) text += '\n（这本 PDF 前几页几乎没有可提取的文字，可能是扫描版）'
      } else {
        const secs = book.sections || []
        const total = secs.reduce((n, s) => n + (s.size || 0), 0)
        if (total) size = `正文约 ${mb(total)}（HTML 体积，中文书大约每 3 字节一个字）`
        for (let i = 0; i < secs.length && text.length < chars; i++) {
          if (!secs[i]?.createDocument || secs[i].linear === 'no') continue
          let doc
          try { doc = await secs[i].createDocument() } catch { continue }
          const t = clean(doc?.body?.innerText ?? doc?.body?.textContent)
          if (t.length < 150 && i < secs.length - 1) continue // 封面、版权页、空白页
          text += '\n' + t
        }
      }
      return [
        info.join('\n'),
        size && `篇幅：${size}`,
        toc.length && `目录：\n${toc.slice(0, 120).join('\n')}${toc.length > 120 ? `\n……（共 ${toc.length} 项）` : ''}`,
        `开头正文样本：\n${text.trim().slice(0, chars)}`,
      ].filter(Boolean).join('\n\n')
    } finally {
      book.destroy?.()
    }
  })()
  sampleCache.set(key, job)
  job.catch(() => sampleCache.delete(key))
  return job
}

const withTimeout = (p, ms, msg) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(msg)), ms))])

async function readBook(lib, { book, chars = 8000, format = '' }) {
  const w = workByRef(lib, book)
  if (!w) return `找不到书 ${book}`
  // 指定的是某个格式文件的编号就读那个文件；否则优先读可重排的格式（EPUB 等文字更干净）
  const exact = lib.books.find(b => b.id === refs(lib).toId.get(String(book).replace(/^#/, '').toLowerCase()))
  const fmts = formatsOf(w)
  const rec = (format && fmts.find(m => m.format === String(format).toLowerCase()))
    || (exact && exact.id !== w.id ? exact : null)
    || fmts.find(m => m.format !== 'pdf' && m.format !== 'cbz') || fmts[0]
  try {
    const n = Math.min(Math.max(Number(chars) || 8000, 1000), 20000)
    const s = await withTimeout(sampleBook(rec, n), rec.cloud ? 120000 : 60000, rec.cloud ? '从云端下载超时' : '读取超时')
    return `《${w.title}》（读取的是 ${FORMAT_LABEL[rec.format] || rec.format} 文件 ${rec.fileName}）\n${s}`
  } catch (e) {
    return `读取《${w.title}》失败：${e.message || e}。可以只根据书名、作者和你的背景知识回答，并说明没能读到正文。`
  }
}

function folderTree(lib, { folder = '', depth = 2 }) {
  const root = folder ? folderByRef(lib, folder) : null
  if (folder && !root) return `找不到文件夹 ${folder}`
  const maxD = Math.min(Number(depth) || 2, 4)
  const out = []
  const walk = (pid, d) => {
    for (const f of childrenOf(lib.folders, pid)) {
      const kids = childrenOf(lib.folders, f.id).length
      out.push(`${'  '.repeat(d)}[#${folderRef(lib, f)}] ${f.name}（${countIn(lib.works, lib.folders, f.id, true)} 本${kids ? `，${kids} 个子文件夹` : ''}${f.linked ? '，OneDrive' : ''}）`)
      if (d + 1 < maxD) walk(f.id, d + 1)
      if (out.length > 400) return
    }
  }
  if (root) out.push(`[#${folderRef(lib, root)}] ${folderPath(lib.folders, root.id).map(x => x.name).join(' / ')}`)
  walk(root?.id || null, root ? 1 : 0)
  return out.length ? out.join('\n') : '还没有文件夹'
}

function listFolder(lib, { folder, limit = 80, sub = true }) {
  const f = folderByRef(lib, folder)
  if (!f) return `找不到文件夹 ${folder}`
  const ids = new Set(sub ? descendants(lib.folders, f.id) : [f.id])
  const list = lib.works.filter(b => b.folders.some(x => ids.has(x)))
  const n = Math.min(Number(limit) || 80, 200)
  return `「${folderPath(lib.folders, f.id).map(x => x.name).join(' / ')}」共 ${list.length} 本${list.length > n ? `，列出前 ${n} 本` : ''}：\n`
    + list.slice(0, n).map(b => bookLine(lib, b)).join('\n')
}

// 同一本书的其他版本：书名（去掉版本信息后）很像，或同一作者且书名相近
function versionsOf(lib, w) {
  const t = cleanTitle(w.title) || w.title
  const ak = authorKeys(w.author)
  return lib.works.filter(b => b !== w).map(b => {
    const s = similar(t, cleanTitle(b.title) || b.title)
    const sameAuthor = ak.length && authorKeys(b.author).some(k => ak.includes(k))
    return { b, s: s + (sameAuthor ? 0.15 : 0) }
  }).filter(x => x.s >= 0.62).sort((x, y) => y.s - x.s).slice(0, 20)
}
function versions(lib, { book }) {
  const w = workByRef(lib, book)
  if (!w) return `找不到书 ${book}`
  const fm = formatsOf(w)
  const out = [`《${w.title}》本身有 ${fm.length} 个文件：${fm.map(m => `[#${refs(lib).toRef.get(m.id)}] ${FORMAT_LABEL[m.format] || m.format} ${mb(m.size || 0)}`).join('，')}`]
  const vs = versionsOf(lib, w)
  out.push(vs.length ? `书库里可能是同一本书的其他版本/译本：\n${vs.map(x => bookLine(lib, x.b) + ` ｜ ${mb(formatsOf(x.b).reduce((n, m) => n + (m.size || 0), 0))}`).join('\n')}` : '书库里没有找到书名相近的其他版本。')
  return out.join('\n\n')
}

// 书库里可能相似的书（候选，交给 AI 再判断）：同作者、书名相近、同一文件夹、关键词重合
function similarBooks(lib, { book, limit = 40 }) {
  const w = workByRef(lib, book)
  if (!w) return `找不到书 ${book}`
  const t = norm(cleanTitle(w.title) || w.title)
  const ak = authorKeys(w.author)
  const near = new Set(w.folders.flatMap(f => {
    const p = lib.folders.find(x => x.id === f)
    return [f, ...(p?.parentId ? [p.parentId] : [])]
  }))
  const tg = grams(t)
  const scored = []
  for (const b of lib.works) {
    if (b === w) continue
    let s = 0
    const bt = norm(cleanTitle(b.title) || b.title)
    if (ak.length && authorKeys(b.author).some(k => ak.includes(k))) s += 3
    if (b.folders.some(f => w.folders.includes(f))) s += 2
    else if (b.folders.some(f => near.has(lib.folders.find(x => x.id === f)?.parentId))) s += 0.8
    let hit = 0
    for (const g of grams(bt).keys()) if (tg.has(g)) hit++
    s += Math.min(hit, 4) * 0.5
    if (similar(t, bt) >= 0.8) s -= 2 // 多半是同一本书的另一个版本，不算“相似的书”
    if (s >= 1) scored.push({ b, s })
  }
  scored.sort((x, y) => y.s - x.s)
  const n = Math.min(Number(limit) || 40, 80)
  return scored.length
    ? `和《${w.title}》可能相关的书库候选（按同作者、同文件夹、书名关键词粗排，需要你再判断）：\n${scored.slice(0, n).map(x => bookLine(lib, x.b)).join('\n')}\n\n（候选不够时可以用 search 按主题关键词再搜。）`
    : '本地粗排没找到候选，可以用 search 按主题关键词搜。'
}

function duplicates(lib, { folder = '', limit = 40 }) {
  let list = lib.works
  if (folder) {
    const f = folderByRef(lib, folder)
    if (!f) return `找不到文件夹 ${folder}`
    const ids = new Set(descendants(lib.folders, f.id))
    list = list.filter(b => b.folders.some(x => ids.has(x)))
  }
  // 先按清理后的书名分桶，再在相邻的桶之间比相似度，避免几千本书两两比较
  const keyed = list.map(b => ({ b, k: norm(cleanTitle(b.title) || b.title) })).filter(x => x.k.length >= 2).sort((x, y) => x.k.localeCompare(y.k))
  const groups = []
  const used = new Set()
  for (let i = 0; i < keyed.length; i++) {
    if (used.has(i)) continue
    const g = [keyed[i]]
    for (let j = i + 1; j < Math.min(keyed.length, i + 30); j++) {
      if (used.has(j)) continue
      if (keyed[j].k === keyed[i].k || (keyed[i].k.length >= 4 && similar(keyed[i].k, keyed[j].k) >= 0.85)) { g.push(keyed[j]); used.add(j) }
    }
    if (g.length > 1) groups.push(g.map(x => x.b))
  }
  if (!groups.length) return '没有发现书名重复的书。'
  const n = Math.min(Number(limit) || 40, 100)
  return `发现 ${groups.length} 组书名相同或非常接近的书${groups.length > n ? `，列出前 ${n} 组` : ''}（同一本书的不同格式已经合并显示，这里是分开的条目）：\n`
    + groups.slice(0, n).map((g, i) => `第 ${i + 1} 组：\n${g.map(b => '  ' + bookLine(lib, b) + ` ｜ ${mb(formatsOf(b).reduce((s, m) => s + (m.size || 0), 0))}`).join('\n')}`).join('\n')
}

function stats(lib) {
  const w = lib.works
  const by = (f) => { const m = new Map(); for (const b of w) { const k = f(b); if (k) m.set(k, (m.get(k) || 0) + 1) } return [...m].sort((a, b) => b[1] - a[1]) }
  const top = childrenOf(lib.folders, null).map(f => `${f.name} ${countIn(w, lib.folders, f.id, true)}`)
  return [
    `书库共 ${w.length} 本（${lib.books.length} 个文件），${lib.folders.length} 个文件夹，${w.filter(b => !b.folders.length).length} 本未分类。`,
    `阅读状态：${by(b => STATUS[b.status || 'unread'] || '未读').map(([k, n]) => `${k} ${n}`).join('，')}；有进度的 ${w.filter(b => b.progress > 0).length} 本。`,
    `格式：${by(b => formatLabel(b)).slice(0, 8).map(([k, n]) => `${k} ${n}`).join('，')}`,
    `仅在云端：${w.filter(b => b.cloud).length} 本`,
    `顶层文件夹：${top.join('，') || '无'}`,
    `书最多的作者：${by(b => authorKeys(b.author)[0] && b.author.trim()).slice(0, 12).map(([k, n]) => `${k} ${n}`).join('，')}`,
    `最近在读：${w.filter(b => b.lastReadAt).sort((a, b) => b.lastReadAt - a.lastReadAt).slice(0, 8).map(b => `《${b.title}》[#${bookRef(lib, b)}]`).join('、') || '无'}`,
  ].join('\n')
}

function unfiled(lib, { limit = 60 }) {
  const list = lib.works.filter(b => !b.folders.length)
  const n = Math.min(Number(limit) || 60, 200)
  return list.length ? `未分类的书共 ${list.length} 本${list.length > n ? `，列出前 ${n} 本` : ''}：\n${list.slice(0, n).map(b => bookLine(lib, b, { folder: false })).join('\n')}` : '没有未分类的书。'
}

export const TOOLS = {
  search: { label: a => `搜索书库${a.query ? `：${a.query}` : ''}${a.author ? ` 作者 ${a.author}` : ''}`, run: search },
  book: { label: () => '查看图书信息', run: bookInfo },
  read: { label: () => '读取目录和正文样本', run: readBook },
  folders: { label: () => '查看文件夹结构', run: folderTree },
  list_folder: { label: () => '查看文件夹里的书', run: listFolder },
  versions: { label: () => '查找其他版本', run: versions },
  similar: { label: () => '查找书库里的相似书', run: similarBooks },
  duplicates: { label: () => '查找重复的书', run: duplicates },
  stats: { label: () => '统计书库', run: stats },
  unfiled: { label: () => '查看未分类的书', run: unfiled },
}

export const TOOL_DOC = `- search {"query":"关键词，空格分隔，命中任一", "author":"", "folder":"f编号", "status":"unread|reading|finished|wishlist", "format":"EPUB|PDF|…", "limit":30}：按书名/作者/文件名模糊搜索书库。找主题相关的书时，用多个同义词、中英文书名分别搜。
- book {"book":"b编号"}：一本书的详细信息（各格式文件、大小、文件名、所在文件夹、阅读进度、标注数）。
- read {"book":"b编号", "chars":8000, "format":"可选 epub/pdf…"}：读取这本书的元数据、目录和开头正文样本（云端的书会先下载，稍慢）。介绍一本书、判断难度、比较版本时用；比较版本时对每个版本分别读，chars 可以小一些（如 3000）。
- folders {"folder":"可选 f编号", "depth":2}：文件夹树和每个文件夹的书数。
- list_folder {"folder":"f编号", "limit":80}：列出文件夹（含子文件夹）里的书。
- versions {"book":"b编号"}：这本书的各格式文件，以及书库里书名相近的其他版本、译本。
- similar {"book":"b编号"}：书库里可能相关的候选书（粗排，需要你判断）。
- duplicates {"folder":"可选 f编号"}：找出书名相同或非常接近的书（疑似重复）。
- stats {}：书库总体统计。
- unfiled {"limit":60}：未分类的书。`

// ---------- 改动书库的操作：AI 提出，用户确认 ----------
export const ACTION_DOC = `- {"op":"move","books":["b编号",…],"folder":"f编号"}：把书放进已有文件夹（普通文件夹是添加归类；OneDrive 关联文件夹会把文件移过去）。
- {"op":"move","books":[…],"newFolder":"新文件夹名","parent":"可选 父文件夹 f编号"}：新建文件夹并放进去（同名文件夹已存在就直接用）。
- {"op":"unfile","books":[…],"folder":"f编号"}：从某个普通文件夹移除（书仍在书库）。
- {"op":"status","books":[…],"status":"wishlist|unread|reading|finished"}：改阅读状态（wishlist 是心愿清单/想读）。
- {"op":"edit","book":"b编号","title":"新书名","author":"新作者"}：修正书名或作者（只给要改的字段）。
- {"op":"merge","books":[…]}：把几个条目合并成同一本书的不同格式（只用于确实是同一本书、同一版本的不同文件格式）。
- {"op":"delete","books":[…]}：从书库删除（导入的书删除书库副本；OneDrive 的书只删本地副本）。执行前还会再弹确认框。`

// 把一条操作写成给用户看的一行字；无效的操作返回 null
export function describeAction(lib, a) {
  const ws = [].concat(a.books || a.book || []).map(r => workByRef(lib, r)).filter(Boolean)
  const names = ws.length > 3 ? `${ws.slice(0, 3).map(w => `《${w.title}》`).join('')}等 ${ws.length} 本` : ws.map(w => `《${w.title}》`).join('')
  if (!ws.length) return null
  switch (a.op) {
    case 'move': {
      if (a.newFolder) {
        const p = a.parent ? folderByRef(lib, a.parent) : null
        return { icon: 'folder-plus', text: `新建「${p ? p.name + ' / ' : ''}${a.newFolder}」，放入 ${names}`, ws }
      }
      const f = folderByRef(lib, a.folder)
      if (!f) return null
      return { icon: 'folder', text: `${f.linked ? '移动' : '添加'}到「${folderPath(lib.folders, f.id).map(x => x.name).slice(-2).join(' / ')}」：${names}`, ws }
    }
    case 'unfile': {
      const f = folderByRef(lib, a.folder)
      if (!f || f.linked) return null
      return { icon: 'folder-minus', text: `从「${f.name}」移除：${names}`, ws }
    }
    case 'status':
      if (!STATUS[a.status]) return null
      return { icon: 'bookmark', text: `标记为${STATUS[a.status]}：${names}`, ws }
    case 'edit': {
      const ch = [a.title && `书名 → ${a.title}`, a.author != null && a.author !== '' && `作者 → ${a.author}`].filter(Boolean)
      if (!ch.length || ws.length !== 1) return null
      return { icon: 'pencil', text: `修改《${ws[0].title}》：${ch.join('，')}`, ws }
    }
    case 'merge':
      if (ws.length < 2) return null
      return { icon: 'combine', text: `合并为同一本书：${names}`, ws }
    case 'delete':
      return { icon: 'trash', text: `从书库删除：${names}`, ws, danger: true }
  }
  return null
}

const ids = (lib, ws) => [...new Set(ws.flatMap(w => formatsOf(w).map(m => m.id)))]

// 依次执行用户勾选的操作；返回执行结果的文字说明
export async function runActions(lib, list, { deleteBooks }) {
  const done = [], failed = []
  let folders = lib.folders
  for (const a of list) {
    const d = describeAction(lib, a)
    if (!d) continue
    try {
      switch (a.op) {
        case 'move': {
          let fid = folderByRef(lib, a.folder)?.id
          if (a.newFolder) {
            const parentId = a.parent ? folderByRef(lib, a.parent)?.id || null : null
            const name = String(a.newFolder).trim()
            const exist = folders.find(f => (f.parentId || null) === parentId && f.name === name)
            if (exist) fid = exist.id
            else {
              const res = await window.api.createFolder(name, parentId)
              folders = res.folders
              lib.setFolders(folders)
              fid = res.folder.id
            }
          }
          lib.setBooks(await window.api.addToFolder(ids(lib, d.ws), fid))
          break
        }
        case 'unfile':
          lib.setBooks(await window.api.removeFromFolder(ids(lib, d.ws), folderByRef(lib, a.folder).id))
          break
        case 'status': {
          const patch = a.status === 'finished' ? { status: 'finished', progress: 1 } : a.status === 'unread' ? { status: 'unread', progress: 0, location: null } : { status: a.status }
          await lib.updateBooks(ids(lib, d.ws), patch)
          break
        }
        case 'edit': {
          const patch = {}
          if (a.title) patch.title = String(a.title).trim()
          if (a.author != null && a.author !== '') patch.author = String(a.author).trim()
          await lib.updateBooks(ids(lib, d.ws), patch)
          break
        }
        case 'merge':
          await lib.updateBooks(ids(lib, d.ws), { work: crypto.randomUUID(), solo: false })
          break
        case 'delete':
          await deleteBooks(lib, d.ws.map(w => w.id))
          break
      }
      done.push(d.text)
    } catch (e) {
      failed.push(`${d.text}（${String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')}）`)
    }
  }
  return { done, failed }
}
