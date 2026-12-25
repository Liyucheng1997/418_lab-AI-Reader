// 书库的纯数据计算：文件夹树、筛选、排序

export const FORMAT_LABEL = { epub: 'EPUB', pdf: 'PDF', txt: 'TXT', mobi: 'MOBI', azw3: 'AZW3', azw: 'AZW', fb2: 'FB2', fbz: 'FB2', cbz: 'CBZ' }

// ---------- 同一本书的多种格式 ----------
// 书库里每个文件还是一条记录（进度、笔记按文件各存各的，因为不同格式的位置对不上），
// 显示时把同一本书的几种格式并成一张卡片：
//   · 自动：同一个文件夹里文件名相同、只是扩展名不同（如 PDF 转出来的 EPUB）
//   · 手动：右键“合并为同一本书”（记在 work 字段）；“拆分”后记 solo，不再自动合并
const FORMAT_RANK = ['epub', 'azw3', 'azw', 'mobi', 'fb2', 'fbz', 'txt', 'pdf', 'cbz'] // 默认先开哪种
const rank = f => { const i = FORMAT_RANK.indexOf(f); return i < 0 ? 99 : i }
const stem = name => name.replace(/\.(fb2\.zip|[^.]+)$/i, '').trim().toLowerCase()

function workKey(b) {
  if (b.work) return 'w|' + b.work
  if (b.solo) return 's|' + b.id
  if (!b.linked) return 'o|' + stem(b.fileName)
  const rel = b.linked.rel.replace(/\\/g, '/').toLowerCase()
  return `l|${b.linked.root}|${rel.slice(0, rel.lastIndexOf('/') + 1)}|${stem(b.fileName)}`
}

// 合并后的“一本书”：以最近读过的那种格式为主（没读过就按 FORMAT_RANK），formats 是它的全部文件记录
function makeWork(members) {
  const formats = [...members].sort((a, b) => rank(a.format) - rank(b.format))
  // 刚译好的中文版排到最前：点开这本书就是中文版；之后读了哪种，就以哪种为准
  const at = m => Math.max(m.lastReadAt || 0, m.translatedAt || 0)
  const primary = formats.filter(at).sort((a, b) => at(b) - at(a))[0] || formats[0]
  const covered = primary.cover ? primary : formats.find(m => m.cover)
  return {
    ...primary,
    formats,
    cover: covered?.cover || 0,
    coverId: covered?.id,
    folders: [...new Set(formats.flatMap(m => m.folders))],
    readSec: formats.reduce((n, m) => n + (m.readSec || 0), 0),
    addedAt: Math.max(...formats.map(m => m.addedAt)),
    cloud: formats.every(m => m.cloud),
    linked: primary.linked || formats.find(m => m.linked)?.linked,
  }
}

// → { works: 书库里显示的条目（单一格式的就是记录本身）, byId: 任一文件记录的 id → 所属条目 }
export function groupBooks(books) {
  const buckets = new Map()
  for (const b of books) {
    const k = workKey(b)
    const list = buckets.get(k)
    if (list) list.push(b)
    else buckets.set(k, [b])
  }
  const works = [], byId = new Map()
  const add = members => {
    const w = members.length === 1 ? members[0] : makeWork(members)
    works.push(w)
    for (const m of members) byId.set(m.id, w)
  }
  for (const [k, members] of buckets) {
    // 导入的书没有文件夹可比，只按文件名：同名同格式的多半是两本不同的书，不合并
    const clash = members.length > 1 && k.startsWith('o|') && new Set(members.map(m => m.format)).size < members.length
    if (clash) members.forEach(m => add([m]))
    else add(members)
  }
  return { works, byId }
}

// 真的在读（“继续阅读”里只放这些）：累计读过两分钟，或已经读进去一段；只点开翻了翻的不算
export const isReading = b => b.status === 'reading' && ((b.readSec || 0) >= 120 || b.progress >= 0.02)
// 标着“在读”、其实只翻了个开头的书（以前点开就会变成在读）
export const isGlanced = b => b.status === 'reading' && (b.readSec || 0) < 120 && (b.progress || 0) < 0.05

export const formatsOf = b => b.formats || [b]
// 一个文件叫什么：整本翻译出来的叫“中文版 / 双语版”，其余按格式
export const editionLabel = m => m.translatedFrom ? (m.layout === 'bi' ? '双语版' : '中文版') : FORMAT_LABEL[m.format] || m.format.toUpperCase()
export const formatLabel = b => [...new Set(formatsOf(b).map(editionLabel).sort((a, b) => /版$/.test(b) - /版$/.test(a)))].join(' · ')

// ---------- 整本翻译 ----------
export const translationOf = b => formatsOf(b).filter(m => m.translatedFrom).sort((a, b) => (a.layout === 'bi') - (b.layout === 'bi'))[0]
// 从哪个文件译：EPUB 最好，其次是别的可重排格式，只有 PDF 就先转换
const SOURCE_RANK = ['epub', 'azw3', 'azw', 'mobi', 'fb2', 'fbz', 'txt', 'pdf']
export const translationSource = b => formatsOf(b).filter(m => !m.translatedFrom && SOURCE_RANK.includes(m.format))
  .sort((a, b) => SOURCE_RANK.indexOf(a.format) - SOURCE_RANK.indexOf(b.format))[0]
// 看书名像不像外文书（决定“翻译成中文版”放在右键菜单的显眼处还是收进子菜单）
export const looksForeign = b => {
  const names = formatsOf(b).filter(m => !m.translatedFrom).map(m => m.title + ' ' + m.fileName).join(' ')
  return !/\p{Script=Han}/u.test(names) || /[\u3040-\u30ff\uac00-\ud7af]/.test(names)
}
// 译本和它的原书段落一一对应，换着读、对照看都能精确到段
export const isTwin = (a, b) => !!a && !!b && a.id !== b.id && (a.translatedFrom === b.id || b.translatedFrom === a.id || (!!a.translatedFrom && a.translatedFrom === b.translatedFrom))

export function childrenOf(folders, parentId) {
  return folders.filter(f => (f.parentId || null) === (parentId || null)).sort((a, b) => a.order - b.order || a.createdAt - b.createdAt)
}

export function descendants(folders, id) {
  const out = [id]
  for (const f of folders) if (f.parentId === id) out.push(...descendants(folders, f.id))
  return out
}

export function folderPath(folders, id) {
  const path = []
  let f = folders.find(x => x.id === id)
  while (f) { path.unshift(f); f = folders.find(x => x.id === f.parentId) }
  return path
}

// 当前视图：{ type: 'all' | 'recent' | 'unfiled' | 'format' | 'folder' | 'status' | 'storage', value }
// storage：local = 不用联网就能读（导入的 + 已下载的），cloud = 只在 OneDrive 云端
export function filterBooks(books, folders, view, { query, showSub }) {
  let list = books
  switch (view.type) {
    case 'assistant': {
      const ids = new Set(view.ids)
      list = books.filter(b => formatsOf(b).some(m => ids.has(m.id)))
      break
    }
    case 'recent': list = books.filter(b => b.lastReadAt > 0); break
    case 'unfiled': list = books.filter(b => !b.folders.length); break
    case 'format': list = books.filter(b => formatsOf(b).some(m => (FORMAT_LABEL[m.format] || m.format) === view.value)); break
    case 'status': list = books.filter(b => b.status === view.value); break
    case 'storage': list = books.filter(b => view.value === 'cloud' ? b.cloud : !b.cloud); break
    case 'folder': {
      const ids = showSub ? descendants(folders, view.value) : [view.value]
      list = books.filter(b => b.folders.some(f => ids.includes(f)))
      break
    }
  }
  const q = query.trim().toLowerCase()
  if (q) list = list.filter(b => formatsOf(b).some(m => (m.title + ' ' + m.author + ' ' + m.fileName).toLowerCase().includes(q)))
  return list
}

const collator = new Intl.Collator('zh-CN', { numeric: true })
export function sortBooks(list, sort, view) {
  const arr = [...list]
  const key = view.type === 'recent' ? 'lastRead' : sort
  switch (key) {
    case 'added': return arr.sort((a, b) => b.addedAt - a.addedAt)
    case 'title': return arr.sort((a, b) => collator.compare(a.title, b.title))
    case 'author': return arr.sort((a, b) => collator.compare(a.author || '￿', b.author || '￿'))
    case 'progress': return arr.sort((a, b) => b.progress - a.progress)
    default: return arr.sort((a, b) => (b.lastReadAt || b.addedAt / 1e3) - (a.lastReadAt || a.addedAt / 1e3))
  }
}

// 每个文件夹里的书数：书库 / 文件夹变了才重新统计一遍（关联 OneDrive 后有几千本书、几百个文件夹）
let counts = { books: null, folders: null, showSub: null, map: null }
export function countIn(books, folders, folderId, showSub) {
  if (counts.books !== books || counts.folders !== folders || counts.showSub !== showSub) {
    const parent = new Map(folders.map(f => [f.id, f.parentId || null]))
    const map = new Map()
    for (const b of books) {
      const hit = new Set()
      for (let f of b.folders) {
        if (!showSub) { hit.add(f); continue }
        while (f && !hit.has(f)) { hit.add(f); f = parent.get(f) }
      }
      for (const f of hit) map.set(f, (map.get(f) || 0) + 1)
    }
    counts = { books, folders, showSub, map }
  }
  return counts.map.get(folderId) || 0
}

export function formatDate(ts) {
  if (!ts) return '—'
  const d = new Date(ts)
  const now = new Date()
  const days = Math.floor((now - d) / 864e5)
  if (d.toDateString() === now.toDateString()) return `今天 ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  if (days < 7) return `${Math.max(1, days)} 天前`
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`
}

export const pct = p => `${Math.round((p || 0) * 100)}%`
