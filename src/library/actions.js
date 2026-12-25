// 书库操作：文件夹与图书的右键菜单、增删改
import {
  FolderPlus, Pencil, Trash2, Download, FolderInput, BookOpen, FolderMinus,
  FolderOpen, Info, CheckCircle2, Circle, BookMarked, Folder, BookText, RefreshCw, Unlink, FileCog,
  CloudDownload, CloudOff, ImageDown, Network, FileOutput, Combine, Split, Columns2, Files, Heart, HeartOff, Palette, Sparkles, Languages,
} from 'lucide-react'
import { createElement } from 'react'
import { childrenOf, formatsOf, editionLabel, pct, translationOf, translationSource, looksForeign } from './model.js'
import { confirmDialog, promptDialog, toast } from '../lib/ui.jsx'

export const errText = e => String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
// 关联文件夹的操作会改动磁盘上的文件（重名、权限、OneDrive 占用都可能失败），失败就提示原因
export const guard = fn => async (...args) => { try { return await fn(...args) } catch (e) { toast(errText(e), 'error') } }

// 书库里的一个条目可能是同一本书的几种格式（几个文件）：归类、心愿清单、删除等操作对它们一起生效
export const memberIds = (lib, ids) => [...new Set([].concat(ids).flatMap(id => formatsOf(lib.workOf(id) || { id }).map(m => m.id)))]

// ---------- PDF 转 EPUB ----------
// 还没有 EPUB 的 PDF，或者 EPUB 是之前转出来的（可以重新转换覆盖）
export const convertible = works => works.map(w => {
  const fs = formatsOf(w)
  const pdf = fs.find(m => m.format === 'pdf')
  const epub = fs.find(m => m.format === 'epub' && !m.translatedFrom)
  return pdf && (!epub || epub.convertedFrom) ? pdf : null
}).filter(Boolean)

export const convertBooks = guard(async (lib, pdfs) => {
  if (!pdfs.length) return
  const st = await window.api.convertStatus()
  if (!st.found) {
    const ok = await confirmDialog({
      title: '没有找到转换引擎',
      message: 'PDF 转 EPUB 用的是本机的“PDF 电子书转换”项目（OCR 模型和显卡都在它那边）。\n请在设置里指定它所在的文件夹。',
      okText: '打开设置', icon: FileOutput,
    })
    if (ok) lib.openSettings('convert')
    return
  }
  let res = await window.api.convertStart(pdfs.map(b => b.id), false)
  if (res.conflicts?.length) {
    const ok = await confirmDialog({
      title: res.conflicts.length > 1 ? `有 ${res.conflicts.length} 本书已经有同名的 EPUB` : '已经有一个同名的 EPUB',
      message: `${res.conflicts.slice(0, 4).map(c => c.name).join('\n')}${res.conflicts.length > 4 ? '\n…' : ''}\n\n转换完成后会覆盖它。`,
      danger: true, okText: '转换并覆盖',
    })
    if (!ok) return
    res = await window.api.convertStart(pdfs.map(b => b.id), true)
  }
  if (res.started) toast(res.started > 1 ? `已开始转换 ${res.started} 本书，可以在左侧“转换与翻译”里看进度` : '已开始转换，可以在左侧“转换与翻译”里看进度', 'success')
  return res
})

// 手动合并 / 拆分同一本书的不同格式
export const mergeBooks = guard(async (lib, works) => {
  const ids = memberIds(lib, works.map(w => w.id))
  await lib.updateBooks(ids, { work: crypto.randomUUID(), solo: false })
  toast('已合并为同一本书，右键可以选择用哪种格式打开', 'success')
})
export const splitBook = guard(async (lib, work) => {
  await lib.updateBooks(formatsOf(work).map(m => m.id), { work: null, solo: true })
  toast('已拆分为单独的书')
})

export const newFolder = guard(async (lib, parentId, onCreated) => {
  const parent = lib.folders.find(f => f.id === parentId)
  const name = await promptDialog({
    title: parentId ? '新建子文件夹' : '新建文件夹',
    message: parent?.linked ? '会在 OneDrive 里建一个同名目录。' : undefined,
    placeholder: '文件夹名称', value: '', okText: '创建', icon: FolderPlus,
  })
  if (!name) return
  const { folder, folders } = await window.api.createFolder(name, parentId)
  lib.setFolders(folders)
  if (parentId) {
    const p = folders.find(f => f.id === parentId)
    if (p && !p.expanded) lib.setFolders(await window.api.updateFolder(parentId, { expanded: true }))
  }
  onCreated?.(folder)
})

export const renameFolder = guard(async (lib, folder) => {
  const name = await promptDialog({
    title: '重命名文件夹', value: folder.name, okText: '保存', icon: Pencil,
    message: folder.linked ? 'OneDrive 里的目录也会一起改名。' : undefined,
  })
  if (name && name !== folder.name) lib.setFolders(await window.api.updateFolder(folder.id, { name }))
})

// 关联文件夹里的书：下载到本地（始终保留）/ 只保留在云端（释放本地空间）
export const keepLocal = guard(async (lib, ids, keep) => {
  lib.setBooks(await window.api.keepLocal(ids, keep))
  toast(keep ? 'OneDrive 正在下载到本地' : '已释放本地空间，书仍在云端', 'success')
})
export const folderLocal = guard(async (lib, folder, keep) => {
  lib.setBooks(await window.api.folderLocal(folder.id, keep))
  toast(keep ? `OneDrive 正在下载“${folder.name}”里的书` : `已释放“${folder.name}”的本地空间，书仍在云端`, 'success')
})
export const findCover = guard(async (lib, book) => {
  toast('正在联网查找封面…')
  const b = await window.api.findCover(book.id)
  if (!b) return
  lib.setBooks(lib.books.map(x => x.id === b.id ? b : x))
  toast(b.cover && b.cover !== book.cover ? '已找到封面' : '没有找到这本书的封面', b.cover !== book.cover ? 'success' : 'info')
})

export async function deleteFolder(lib, folder, onDeleted) {
  const ok = await confirmDialog({
    title: `删除“${folder.name}”？`,
    message: '文件夹及其子文件夹会被删除。\n其中的图书仍保留在书库里。',
    danger: true, okText: '删除',
  })
  if (!ok) return
  const res = await window.api.deleteFolder(folder.id)
  lib.setFolders(res.folders)
  lib.setBooks(res.books)
  onDeleted?.()
}

// 关联文件夹（OneDrive 等）：只建索引，书留在原处；本地 / 云端分别标注
export async function linkFolder(lib) {
  const res = await window.api.linkedAdd()
  if (!res) return
  lib.setBooks(res.books)
  lib.setFolders(res.folders)
  const r = res.result
  toast(`已关联：${r.total} 本书，其中 ${r.cloud} 本仅在云端`, 'success')
  return res
}

export async function rescanLinked(lib, rootId) {
  try {
    const res = await window.api.linkedRescan(rootId)
    lib.setBooks(res.books)
    lib.setFolders(res.folders)
    const added = res.results.reduce((n, r) => n + r.added, 0), removed = res.results.reduce((n, r) => n + r.removed, 0)
    toast(added || removed ? `已更新：新增 ${added} 本，移除 ${removed} 本` : '已是最新', 'success')
    return res
  } catch (e) {
    toast(String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), 'error')
  }
}

export async function unlinkFolder(lib, rootId, name) {
  const ok = await confirmDialog({
    title: `取消关联“${name}”？`,
    message: '书库里会移除这个文件夹的索引（含阅读进度）。\nOneDrive 里的文件不受影响，以后可以重新关联。',
    danger: true, okText: '取消关联',
  })
  if (!ok) return false
  const res = await window.api.linkedRemove(rootId)
  lib.setBooks(res.books)
  lib.setFolders(res.folders)
  return true
}

// 文件夹颜色：苹果系统色，深浅色模式下都清楚
export const FOLDER_COLORS = [
  ['红色', '#ff3b30'], ['橙色', '#ff9500'], ['黄色', '#ffcc00'], ['绿色', '#34c759'],
  ['青色', '#00c7be'], ['蓝色', '#007aff'], ['紫色', '#af52de'], ['粉色', '#ff2d55'], ['灰色', '#8e8e93'],
]
const swatch = (color, on) => () => createElement('span', { className: `menu-swatch${color ? '' : ' none'}${on ? ' on' : ''}`, style: color ? { background: color } : null })
function colorMenu(lib, folder) {
  const set = color => guard(async () => lib.setFolders(await window.api.updateFolder(folder.id, { color })))()
  return {
    label: '颜色', icon: Palette,
    children: [
      { label: '默认', icon: swatch(null, !folder.color), onClick: () => set(null) },
      { sep: true },
      ...FOLDER_COLORS.map(([label, c]) => ({ label, icon: swatch(c, folder.color === c), onClick: () => set(c) })),
    ],
  }
}

export function folderMenu(lib, folder, nav) {
  // 关联文件夹 = OneDrive 里的目录：新建、改名、拖动都会同步改动磁盘；删除目录请在 OneDrive 里做
  if (folder.linked) return [
    { label: '打开', icon: FolderOpen, onClick: () => nav({ type: 'folder', value: folder.id }) },
    { sep: true },
    { label: '新建子文件夹', icon: FolderPlus, onClick: () => newFolder(lib, folder.id) },
    folder.parentId && { label: '重命名', icon: Pencil, onClick: () => renameFolder(lib, folder) },
    colorMenu(lib, folder),
    { sep: true },
    { label: '全部下载到本地', icon: CloudDownload, onClick: () => folderLocal(lib, folder, true) },
    { label: '释放本地空间（只留在云端）', icon: CloudOff, onClick: () => folderLocal(lib, folder, false) },
    { label: '重新扫描', icon: RefreshCw, onClick: () => rescanLinked(lib, folder.linked) },
    !folder.parentId && { sep: true },
    !folder.parentId && { label: '取消关联…', icon: Unlink, danger: true, onClick: async () => { if (await unlinkFolder(lib, folder.linked, folder.name)) nav({ type: 'all' }) } },
  ].filter(Boolean)
  return [
    { label: '打开', icon: FolderOpen, onClick: () => nav({ type: 'folder', value: folder.id }) },
    { sep: true },
    { label: '新建子文件夹', icon: FolderPlus, onClick: () => newFolder(lib, folder.id) },
    { label: '导入图书到这里', icon: Download, onClick: async () => lib.afterImport(await window.api.importDialog(folder.id, 'files')) },
    { label: '导入文件夹到这里', icon: FolderInput, onClick: async () => lib.afterImport(await window.api.importDialog(folder.id, 'directory')) },
    { sep: true },
    { label: '重命名', icon: Pencil, onClick: () => renameFolder(lib, folder) },
    colorMenu(lib, folder),
    { label: '移到顶层', icon: Folder, disabled: !folder.parentId, onClick: async () => lib.setFolders(await window.api.moveFolder(folder.id, null)) },
    { label: '删除文件夹', icon: Trash2, danger: true, onClick: () => deleteFolder(lib, folder, () => nav({ type: 'all' })) },
  ]
}

// “添加到文件夹”多级子菜单
export function folderTreeItems(folders, onPick, parentId = null, exclude) {
  return childrenOf(folders, parentId).map(f => {
    const kids = folderTreeItems(folders, onPick, f.id, exclude)
    return {
      label: f.name,
      icon: Folder,
      disabled: exclude?.(f),
      onClick: () => onPick(f),
      children: kids.length ? [{ label: f.name, icon: FolderOpen, disabled: exclude?.(f), onClick: () => onPick(f) }, { sep: true }, ...kids] : null,
    }
  })
}

// 普通文件夹：归类（一本书可以在多个文件夹里）；关联文件夹：把文件移到 OneDrive 的那个目录
export const addToFolder = guard(async (lib, ids, folder) => {
  ids = memberIds(lib, ids)
  const imported = ids.filter(id => !lib.books.find(b => b.id === id)?.linked).length
  if (folder.linked && imported) {
    const ok = await confirmDialog({
      title: `把 ${imported} 本导入的书放进 OneDrive？`,
      message: `文件会从 AI Reader 的数据目录移到“${folder.name}”，此后由 OneDrive 保存和同步。`,
      okText: '移过去',
    })
    if (!ok) return
  }
  lib.setBooks(await window.api.addToFolder(ids, folder.id))
  toast(folder.linked ? `已移动到“${folder.name}”` : `已添加到“${folder.name}”`, 'success')
})

export const deleteBooks = guard(async (lib, ids, onDone) => {
  const count = [].concat(ids).length // 条目数；一个条目可能有几种格式的文件
  ids = memberIds(lib, ids)
  const books = ids.map(id => lib.books.find(b => b.id === id)).filter(Boolean)
  const linked = books.filter(b => b.linked)
  const own = books.length - linked.length
  if (linked.length && !own && linked.every(b => b.cloud)) return toast('这些书已经只在云端了')
  const ok = await confirmDialog({
    title: count > 1 ? `删除这 ${count} 本书？` : '删除这本书？',
    message: [
      linked.length && `OneDrive 里的书只删除本地副本，书仍保存在云端、也留在书库里，随时可以再下载。`,
      own && '导入的书连同书库中的副本、笔记和 AI 对话一起删除，原始文件不受影响。',
      books.length > count && `其中有的书有多种格式，共 ${books.length} 个文件。`,
    ].filter(Boolean).join('\n'),
    danger: true, okText: linked.length && !own ? '删除本地副本' : '删除',
  })
  if (!ok) return
  lib.setBooks(await window.api.deleteBooks(ids))
  onDone?.()
  toast(own ? '已删除' : '已删除本地副本，书仍在云端')
  return true
})

// 心愿清单（想读的书）是一种阅读状态；移出心愿清单 = 回到未读（读过一部分的回到在读）
export const toggleWishlist = guard(async (lib, books) => {
  const ids = memberIds(lib, books.map(b => b.id))
  if (books.every(b => b.status === 'wishlist')) {
    for (const b of books) await lib.updateBooks(memberIds(lib, b.id), { status: b.progress > 0 ? 'reading' : 'unread' })
    toast('已移出心愿清单')
  } else {
    await lib.updateBooks(ids, { status: 'wishlist' })
    toast(books.length > 1 ? `已把 ${books.length} 本书加入心愿清单` : '已加入心愿清单', 'success')
  }
})

// 彻底删除：重复的、质量不好的书不要了，书库里去掉，磁盘上的文件也删掉
export const purgeBooks = guard(async (lib, ids, onDone) => {
  const count = [].concat(ids).length
  ids = memberIds(lib, ids)
  const books = ids.map(id => lib.books.find(b => b.id === id)).filter(Boolean)
  const linked = books.filter(b => b.linked).length
  const own = books.length - linked
  const sourced = books.filter(b => !b.linked && b.source).length
  const ok = await confirmDialog({
    title: count > 1 ? `彻底删除这 ${count} 本书？` : '彻底删除这本书？',
    message: [
      count === 1 && `《${books[0]?.title || books[0]?.fileName}》`,
      '书会从书库中去掉，笔记、AI 对话和思维导图一起删除。',
      linked && `OneDrive 里的 ${linked} 个文件会移到回收站，云端的也会随之删除。`,
      own && `导入的书在书库里的副本会被删除${sourced ? '，导入时的原文件如果还在，也移到回收站' : ''}。`,
      books.length > count && `其中有的书有多种格式，共 ${books.length} 个文件，都会删除。`,
    ].filter(Boolean).join('\n'),
    danger: true, okText: '彻底删除',
  })
  if (!ok) return
  const res = await window.api.purgeBooks(ids)
  lib.setBooks(res.books)
  onDone?.()
  if (res.failed.length) toast(`有 ${res.failed.length} 个文件没能删除（可能正被占用）：${res.failed.slice(0, 2).join('、')}`, 'error')
  else toast(count > 1 ? `已彻底删除 ${count} 本书` : '已彻底删除')
})

// 右键“问 AI”：交给书库助手（选一本和选几本时能做的事不一样）
const ASK = {
  one: [['concepts', '核心概念与阅读难度'], ['versions', '不同版本的区别'], ['similar', '找相似的书']],
  many: [['compare', '比较这几本书'], ['organize', '整理归类'], ['order', '建议阅读顺序']],
}

// 只在有内容的分组之间插入分隔线。
function menuGroups(...groups) {
  const items = []
  for (const group of groups) {
    const visible = group.filter(Boolean)
    if (!visible.length) continue
    if (items.length) items.push({ sep: true })
    items.push(...visible)
  }
  return items
}

function readingStatusMenu(lib, books, ids) {
  const current = books.length && books.every(b => b.status === books[0].status) ? books[0].status : null
  const allWish = current === 'wishlist'
  const states = [
    { label: '未读', icon: Circle, patch: { status: 'unread', progress: 0, location: null } },
    { label: '在读', icon: BookOpen, patch: { status: 'reading' } },
    { label: '已读完', icon: CheckCircle2, patch: { status: 'finished', progress: 1 } },
  ]
  return {
    label: '阅读状态', icon: BookMarked,
    shortcut: allWish ? '想读' : states.find(s => s.patch.status === current)?.label,
    children: [
      ...states.map(({ label, icon, patch }) => ({
        label, icon, check: patch.status === current, onClick: () => lib.updateBooks(ids, patch),
      })),
      { sep: true },
      { label: allWish ? '移出心愿清单' : '加入心愿清单', icon: allWish ? HeartOff : Heart, onClick: () => toggleWishlist(lib, books) },
    ],
  }
}

export function bookMenu(lib, books, view, { onEdit, clearSel, onAsk }) {
  const selectedIds = books.map(b => b.id)
  const ids = memberIds(lib, selectedIds)
  const one = books.length === 1 ? books[0] : null
  const fmts = one ? formatsOf(one) : []
  const pdf = fmts.find(m => m.format === 'pdf')
  const zh = one && translationOf(one)
  const text = zh || fmts.find(m => m.format !== 'pdf' && m.format !== 'cbz') // 可重排的那种格式（EPUB 等）
  const toConvert = convertible(books)
  const inFolder = view.type === 'folder' && !lib.folders.find(f => f.id === view.value)?.linked
  const tree = folderTreeItems(lib.folders, f => addToFolder(lib, ids, f))
  const linked = ids.map(id => lib.books.find(b => b.id === id)).filter(b => b?.linked)
  const allLinked = linked.length === ids.length
  // 翻译成中文版：外文书放在显眼处，书名是中文的收进“文件与格式”（也可能是中文文件名的外文书）
  const toTranslate = books.filter(b => translationSource(b))
  const foreign = toTranslate.some(b => looksForeign(b) && !translationOf(b))
  const translate = toTranslate.length > 0 && {
    label: one ? (zh ? '重新翻译 / 换版式…' : '翻译成中文版…') : '翻译成中文版…', icon: Languages,
    shortcut: !one ? `${toTranslate.length} 本` : null,
    onClick: () => lib.openTranslate(toTranslate),
  }
  const convert = toConvert.length > 0 && {
    label: one && fmts.some(m => m.format === 'epub' && !m.translatedFrom) ? '重新转换为 EPUB' : '转换为 EPUB',
    shortcut: !one ? `${toConvert.length} 本 PDF` : null,
    icon: FileOutput, onClick: () => convertBooks(lib, toConvert),
  }
  const files = menuGroups([
    one && { label: '在文件夹中显示', icon: FolderOpen, onClick: () => window.api.revealBook(one.id) },
    linked.some(b => b.cloud) && { label: '下载到本地', icon: CloudDownload, onClick: () => keepLocal(lib, linked.map(b => b.id), true) },
  ], [
    convert,
    !foreign && translate,
    !one && { label: '合并为同一本书', icon: Combine, onClick: () => mergeBooks(lib, books) },
    fmts.length > 1 && { label: '拆分为单独的书', icon: Split, onClick: () => splitBook(lib, one) },
  ])
  const formatName = editionLabel
  return menuGroups([
    one && {
      label: one.progress > 0 ? '继续阅读' : '开始阅读', icon: BookOpen,
      shortcut: formatName(one) + (one.progress > 0 ? ` · ${pct(one.progress)}` : ''),
      onClick: () => lib.openBook(one.id),
    },
    fmts.length > 1 && {
      label: '打开方式', icon: Files,
      children: fmts.map(m => ({
        label: formatName(m), shortcut: m.progress > 0 ? pct(m.progress) : null,
        check: m.id === one.id, onClick: () => lib.openBook(m.id),
      })),
    },
    (pdf || zh) && text && fmts.length > 1 && { label: '对照阅读', icon: Columns2, onClick: () => lib.openBook(text.id, { compare: true }) },
  ], [
    !one && { header: `已选 ${books.length} 本书` },
    foreign && translate,
    one && onAsk && { label: '书籍介绍', icon: Info, onClick: () => onAsk('intro', books) },
    one && { label: '思维导图', icon: Network, onClick: () => lib.openMindMap(one.id) },
    onAsk && {
      label: '问 AI', icon: Sparkles,
      children: (one ? ASK.one : ASK.many).map(([k, label]) => ({ label, onClick: () => onAsk(k, books) })),
    },
  ], [
    readingStatusMenu(lib, books, ids),
    {
      label: lib.folders.some(f => f.linked) ? '添加或移动到文件夹' : '添加到文件夹', icon: FolderPlus,
      children: [
        ...tree,
        tree.length ? { sep: true } : null,
        { label: '新建文件夹…', icon: FolderPlus, onClick: () => newFolder(lib, null, f => addToFolder(lib, ids, f)) },
      ].filter(Boolean),
    },
    inFolder && {
      label: '从当前文件夹移除', icon: FolderMinus,
      onClick: async () => { lib.setBooks(await window.api.removeFromFolder(ids, view.value)); clearSel?.() },
    },
  ], [
    one && {
      label: '书籍信息', icon: BookText,
      children: [
        { label: '编辑信息', icon: Pencil, onClick: () => onEdit(one) },
        { label: '联网查找封面', icon: ImageDown, onClick: () => findCover(lib, one) },
      ],
    },
    ...(one && files.length > 1 ? [{ label: '文件与格式', icon: FileCog, children: files }] : files),
  ], [
    {
      label: one ? '删除' : `删除 ${books.length} 本书`,
      icon: Trash2, danger: true,
      children: [
        {
          label: allLinked ? '删除本地副本（保留云端）' : linked.length ? '删除图书（保留原文件和云端）' : '从书库删除（保留原文件）',
          icon: allLinked ? CloudOff : Trash2, disabled: allLinked && linked.every(b => b.cloud),
          onClick: () => deleteBooks(lib, selectedIds, clearSel),
        },
        {
          label: allLinked ? '彻底删除（含云端文件）' : linked.length ? '彻底删除（含原文件和云端）' : '彻底删除（含原文件）',
          icon: Trash2, danger: true, onClick: () => purgeBooks(lib, selectedIds, clearSel),
        },
      ],
    },
  ])
}
