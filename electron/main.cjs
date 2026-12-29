const { app, BrowserWindow, ipcMain, dialog, protocol, net, shell, globalShortcut, nativeTheme, safeStorage } = require('electron')
const path = require('path')
const fs = require('fs')
const crypto = require('crypto')
const { pathToFileURL } = require('url')
const { Store, mergeDeep, dayKey } = require('./store.cjs')
const { applyProgress, applyPatch } = require('./reading.cjs')
const { streamChat, listModels, subscriptionStatus } = require('./ai.cjs')
const updater = require('./updater.cjs')
const f5 = require('./tts.cjs')
const edge = require('./edge-tts.cjs')
const { OcrStore } = require('./ocr.cjs')
const linked = require('./linked.cjs')
const covers = require('./covers.cjs')
const { lookupBook } = require('./book-info.cjs')
const rec = require('./recommend.cjs')
const { ZLibrary, SessionStore } = require('./zlibrary.cjs')
const { Converter } = require('./convert.cjs')
const { BookTranslator } = require('./book-translate.cjs')
const { readZip, pack, writeZip } = require('./zip.cjs')

const SUPPORTED = ['epub', 'pdf', 'txt', 'mobi', 'azw3', 'azw', 'fb2', 'fbz', 'cbz']
const DEV_URL = process.env.VITE_DEV_URL
const DIST = path.join(__dirname, '..', 'dist')

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
  { scheme: 'book', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
])

// 软件原名 AI Reader，数据一直存在 %APPDATA%/AI Reader；改名后仍用这个目录，否则老用户会看到一个空书库
// AIR_USER_DATA：测试用独立数据目录
app.setPath('userData', process.env.AIR_USER_DATA || path.join(app.getPath('appData'), 'AI Reader'))
// 数据位置：书库索引、封面、语音缓存默认在 %APPDATA%（C 盘），可以在设置里换到别的盘；新位置记在默认目录的 location.json
const DEFAULT_DATA = app.getPath('userData')
const LOCATION_FILE = path.join(DEFAULT_DATA, 'location.json')
let missingDataDir = null // 记录的数据位置找不到了（磁盘没接上，或被删了），启动时要问用户
try {
  const { dataDir } = JSON.parse(fs.readFileSync(LOCATION_FILE, 'utf8'))
  if (dataDir && fs.existsSync(dataDir)) {
    app.setPath('userData', dataDir)
    // 搬家时浏览器缓存还被占用删不掉，换到新位置后再清理旧位置的缓存（书库数据搬家时已处理，这里绝不碰）
    for (const e of fs.readdirSync(DEFAULT_DATA)) {
      if (!['location.json', 'library', 'tts-cache'].includes(e)) fs.rmSync(path.join(DEFAULT_DATA, e), { recursive: true, force: true, maxRetries: 2 })
    }
  } else if (dataDir) missingDataDir = dataDir
} catch {}

// 安装目录在更新、卸载时会被整个删掉，数据绝不能放在里面
const INSTALL_DIR = path.dirname(app.getPath('exe'))
const isInside = (p, dir) => {
  const r = path.relative(path.resolve(dir).toLowerCase(), path.resolve(p).toLowerCase())
  return !r || (!r.startsWith('..') && !path.isAbsolute(r))
}
function dataTarget(picked) {
  if (app.isPackaged && isInside(picked, INSTALL_DIR)) {
    throw new Error(`不能放在程序的安装目录（${INSTALL_DIR}）里：更新或卸载时整个安装目录会被删除。请另选一个文件夹，比如 D:\\亚历山大数据`)
  }
  // 选的是非空文件夹时，在里面建一个“亚历山大数据”
  if (fs.existsSync(picked) && fs.readdirSync(picked).length && !fs.existsSync(path.join(picked, 'library', 'library.json'))) return path.join(picked, '亚历山大数据')
  return picked
}
if (!app.requestSingleInstanceLock()) app.quit()

let win = null
let ocr = null
let store = null
let converter = null
let translator = null
let LIB_DIR, BOOK_DIR, COVER_DIR
let pendingFiles = filesFromArgv(process.argv)
const aiJobs = new Map()

function filesFromArgv(argv) {
  return argv.slice(1).filter(a => SUPPORTED.includes(extOf(a)) && fs.existsSync(a))
}
function extOf(p) {
  const lower = p.toLowerCase()
  if (lower.endsWith('.fb2.zip')) return 'fbz'
  return path.extname(lower).slice(1)
}
const now = () => Date.now()
const findBook = id => store.data.books.find(b => b.id === id)
// 图书文件位置：导入的在书库目录里，关联文件夹里的直接用原文件
function bookPath(b) {
  if (!b.linked) return path.join(BOOK_DIR, b.id + '.' + b.format)
  const root = store.data.linkedRoots.find(r => r.id === b.linked.root)
  return root ? path.join(root.path, b.linked.rel) : null
}

// 从文件名推断书名、作者：“书名 (作者) (Z-Library).pdf” → 书名 / 作者
function parseFileName(name) {
  let base = name.replace(/\.(fb2\.zip|[^.]+)$/i, '').trim()
  let tagged = false
  const tag = /\s*[(（]\s*(z-?library|z-lib|1lib|zlib)[^)）]*[)）]\s*$/i
  while (tag.test(base)) { base = base.replace(tag, ''); tagged = true }
  let author = ''
  const m = tagged && base.match(/^(.+?)\s*[(（]([^()（）]{1,60})[)）]$/)
  if (m) { base = m[1].trim(); author = m[2].trim() }
  return { title: base || name, author }
}

// ---------- 图书导入 ----------
function importFile(file, folderId) {
  const ext = extOf(file)
  if (!SUPPORTED.includes(ext)) return null
  const stat = fs.statSync(file)
  const name = path.basename(file)
  const dup = store.data.books.find(b => b.fileName === name && b.size === stat.size)
  if (dup) {
    if (folderId && !dup.folders.includes(folderId)) dup.folders.push(folderId)
    return { book: dup, duplicate: true }
  }
  const id = crypto.randomUUID()
  fs.copyFileSync(file, path.join(BOOK_DIR, id + '.' + ext))
  const { title, author } = parseFileName(name)
  const book = {
    id, format: ext, fileName: name, size: stat.size,
    source: file, // 导入时的原文件，彻底删除时一并移到回收站
    title, author,
    addedAt: now(), lastReadAt: 0, progress: 0, location: null,
    cover: 0, status: 'unread', folders: folderId ? [folderId] : [],
    metaParsed: false,
  }
  store.data.books.push(book)
  return { book, duplicate: false }
}

function importDirectory(dir, parentId) {
  const folder = createFolder(path.basename(dir), parentId)
  const results = []
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name)
    if (ent.isDirectory()) results.push(...importDirectory(full, folder.id))
    else {
      const r = importFile(full, folder.id)
      if (r) results.push(r)
    }
  }
  // 空文件夹（没有任何书）不保留
  const hasBooks = store.data.books.some(b => b.folders.includes(folder.id))
  const hasChildren = store.data.folders.some(f => f.parentId === folder.id)
  if (!hasBooks && !hasChildren) store.data.folders = store.data.folders.filter(f => f.id !== folder.id)
  return results
}

function summarize(results) {
  store.save()
  return {
    added: results.filter(r => !r.duplicate).map(r => r.book),
    duplicates: results.filter(r => r.duplicate).length,
    books: store.data.books,
    folders: store.data.folders,
  }
}

// ---------- 文件夹（多级，类似 Zotero 分类） ----------
function createFolder(name, parentId = null) {
  const siblings = store.data.folders.filter(f => f.parentId === parentId)
  const folder = { id: crypto.randomUUID(), name, parentId, order: siblings.length, expanded: true, createdAt: now() }
  store.data.folders.push(folder)
  return folder
}
function descendantIds(id) {
  const out = [id]
  for (const f of store.data.folders) if (f.parentId === id) out.push(...descendantIds(f.id))
  return out
}

// ---------- 窗口 ----------
// 浅色模式的底色（雾蓝），要和 design.css 里的 --bg 一致
const lightBg = () => '#f2f5fa'
const overlayColors = dark => dark
  ? { color: '#0b0b0c', symbolColor: '#f5f5f7', height: 52 }
  : { color: lightBg(), symbolColor: '#1d1d1f', height: 52 }

function isDark() {
  const t = store.data.settings.theme
  return t === 'dark' || (t === 'system' && nativeTheme.shouldUseDarkColors)
}

function createWindow() {
  const dark = isDark()
  win = new BrowserWindow({
    width: 1320, height: 860, minWidth: 960, minHeight: 620,
    title: '亚历山大',
    backgroundColor: dark ? '#0b0b0c' : lightBg(),
    titleBarStyle: 'hidden',
    titleBarOverlay: overlayColors(dark),
    show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: false },
  })
  win.once('ready-to-show', () => win.show())
  win.on('closed', () => app.quit())
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith(DEV_URL || 'app://')) { e.preventDefault(); if (/^https?:/.test(url)) shell.openExternal(url) }
  })
  if (DEV_URL) win.loadURL(DEV_URL)
  else win.loadURL('app://bundle/index.html')
}

function registerBossKey() {
  globalShortcut.unregisterAll()
  const key = store.data.settings.bossKey
  if (!key) return true
  try {
    return globalShortcut.register(key, () => {
      if (!win) return
      if (win.isVisible() && !win.isMinimized()) win.hide()
      else { win.show(); win.focus() }
    })
  } catch { return false }
}

// ---------- IPC ----------
function setupIpc() {
  const h = (ch, fn) => ipcMain.handle(ch, (e, ...args) => fn(...args, e))

  h('lib:get', () => store.data)
  h('app:pending-files', () => { const f = pendingFiles; pendingFiles = []; return f })

  h('books:import-dialog', async (folderId, kind) => {
    const isDir = kind === 'directory'
    const res = await dialog.showOpenDialog(win, isDir
      ? { title: '导入文件夹（保留子文件夹结构）', properties: ['openDirectory'] }
      : { title: '导入图书', properties: ['openFile', 'multiSelections'],
          filters: [{ name: '电子书', extensions: SUPPORTED.filter(e => e !== 'fbz') }] })
    if (res.canceled) return null
    if (isDir) return summarize(importDirectory(res.filePaths[0], folderId || null))
    return summarize(res.filePaths.map(f => importFile(f, folderId)).filter(Boolean))
  })
  h('books:import-paths', (paths, folderId) => {
    const results = []
    for (const p of paths) {
      if (!fs.existsSync(p)) continue
      if (fs.statSync(p).isDirectory()) results.push(...importDirectory(p, folderId || null))
      else { const r = importFile(p, folderId); if (r) results.push(r) }
    }
    return summarize(results)
  })
  h('books:update', (ids, patch) => {
    for (const id of [].concat(ids)) { const b = findBook(id); if (b) applyPatch(b, patch) }
    store.save()
    return store.data.books
  })
  // 阅读器报告进度和阅读时间：只改这一本，不把几千本书的记录来回传
  h('reading:progress', (id, patch) => {
    const b = findBook(id)
    if (!b) return null
    applyProgress(store.data, b, patch, now(), dayKey())
    store.save()
    return b
  })
  h('reading:days', () => store.data.reading?.days || {})
  h('books:add-to-folder', (ids, folderId) => {
    const folder = store.data.folders.find(f => f.id === folderId)
    // 拖到关联文件夹：真的把文件移过去（导入的书则放进 OneDrive 目录）；普通文件夹只是归类
    if (folder?.linked) linked.moveBooks(store.data, ids, folder, bookPath)
    else for (const id of ids) { const b = findBook(id); if (b && !b.folders.includes(folderId)) b.folders.push(folderId) }
    store.save()
    return store.data.books
  })
  h('books:remove-from-folder', (ids, folderId) => {
    for (const id of ids) { const b = findBook(id); if (b) b.folders = b.folders.filter(f => f !== folderId) }
    store.save()
    return store.data.books
  })
  h('books:delete', async ids => {
    // 关联文件夹（OneDrive）里的书：只删本地副本，书留在云端、也留在书库里
    const linkedBooks = ids.map(findBook).filter(b => b?.linked)
    if (linkedBooks.length) await keepLocal(linkedBooks, false)
    forgetBooks(ids.map(findBook).filter(b => b && !b.linked))
    store.save()
    return store.data.books
  })
  // 彻底删除：书从书库里去掉，磁盘上的文件也不要了（重复的、质量不好的书）
  // 导入的书删掉书库里的副本；关联文件夹（OneDrive）里的书把原文件移到回收站，OneDrive 也会同步删掉云端的
  h('books:purge', async ids => {
    // 导入的书如果记着原文件（新版本导入的才有），原文件还在、大小没变，也移到回收站
    const books = ids.map(findBook).filter(Boolean)
    const failed = [] // 没能移到回收站的文件
    const kept = [] // 关联文件夹里的原文件没删掉：书留在书库里
    const inUse = new Set(store.data.books.filter(b => b.linked && !books.includes(b)).map(b => bookPath(b)?.toLowerCase()))
    for (const b of books) {
      const file = b.linked ? bookPath(b) : b.source
      if (!file || !fs.existsSync(file)) continue
      if (!b.linked && (inUse.has(file.toLowerCase()) || fs.statSync(file).size !== b.size)) continue
      try { await shell.trashItem(file) } catch (e) {
        failed.push(b.fileName || b.title)
        if (b.linked) kept.push(b)
        console.warn('移到回收站失败', file, e.message)
      }
    }
    forgetBooks(books.filter(b => !kept.includes(b)))
    store.save()
    return { books: store.data.books, failed }
  })
  h('books:keep-local', async (ids, keep) => { await keepLocal(ids.map(findBook).filter(b => b?.linked), keep); store.save(); return store.data.books })
  h('books:find-cover', async id => {
    const b = findBook(id)
    if (!b) return null
    try {
      const buf = await covers.findCover(webFetch, b, coverState())
      b.coverSearched = now()
      if (buf) { fs.writeFileSync(path.join(COVER_DIR, id + '.png'), buf); b.cover = now() }
    } catch (e) { throw new Error('暂时查不到：' + e.message) }
    store.save()
    return b
  })
  h('books:save-cover', (id, bytes) => {
    const b = findBook(id)
    if (!b) return null
    fs.writeFileSync(path.join(COVER_DIR, id + '.png'), Buffer.from(bytes))
    b.cover = now()
    store.save()
    return b
  })
  h('books:reveal', id => {
    const b = findBook(id)
    const file = b && bookPath(b)
    if (file) shell.showItemInFolder(file)
  })
  h('books:get', id => findBook(id))
  h('books:patch', (id, patch) => {
    const b = findBook(id)
    if (b) Object.assign(b, patch)
    store.save()
    if (patch.metaParsed && b && !b.cover) setTimeout(runCoverQueue, 1000) // 书里没有封面，去网上找
    return b
  })

  h('linked:list', () => store.data.linkedRoots)
  h('linked:add', async () => {
    const res = await dialog.showOpenDialog(win, { title: '选择要关联的文件夹（如 OneDrive 里的电子书目录）', properties: ['openDirectory'] })
    if (res.canceled) return null
    const dir = res.filePaths[0]
    let root = store.data.linkedRoots.find(r => r.path.toLowerCase() === dir.toLowerCase())
    if (!root) { root = linked.newRoot(dir); store.data.linkedRoots.push(root) }
    const result = await scanRoot(root)
    setTimeout(runCoverQueue, 2000) // 云端的书没法读内置封面，直接联网找
    return { result, ...libSnapshot() }
  })
  h('linked:rescan', async rootId => {
    const results = []
    for (const root of store.data.linkedRoots) if (!rootId || root.id === rootId) results.push(await scanRoot(root))
    setTimeout(runCoverQueue, 2000)
    return { results, ...libSnapshot() }
  })
  h('linked:remove', rootId => { linked.removeRoot(store.data, rootId); store.save(); return libSnapshot() })

  h('data:info', () => ({
    dir: app.getPath('userData'), isDefault: path.resolve(app.getPath('userData')) === path.resolve(DEFAULT_DATA),
    library: dirSize(LIB_DIR) - dirSize(COVER_DIR), covers: dirSize(COVER_DIR), tts: dirSize(path.join(app.getPath('userData'), 'tts-cache')),
  }))
  h('backup:list', () => store.listBackups())
  h('backup:open', () => { fs.mkdirSync(store.backupDir, { recursive: true }); return shell.openPath(store.backupDir) })
  h('backup:restore', name => {
    store.restore(name)
    store.save = store.flush = () => {} // 恢复后马上重启，别让内存里的旧数据再写回去
    f5.stop()
    app.relaunch()
    app.exit(0)
  })
  // 启动时索引损坏、已自动恢复：告诉用户一次
  h('backup:recovered', () => { const r = store.recovered; store.recovered = null; return r })
  h('data:open', () => shell.openPath(app.getPath('userData')))
  h('data:move', async picked => {
    if (!picked) {
      const res = await dialog.showOpenDialog(win, { title: '选择新的数据位置（C 盘以外，且不要放在程序安装目录里）', properties: ['openDirectory', 'createDirectory'] })
      if (res.canceled) return null
      picked = res.filePaths[0]
    }
    const target = dataTarget(picked)
    if (path.resolve(target) === path.resolve(app.getPath('userData'))) return null
    await moveDataTo(target)
  })

  const folderOf = id => store.data.folders.find(x => x.id === id)
  h('folders:create', (name, parentId) => {
    const parent = folderOf(parentId)
    // 在关联文件夹里新建 = 在 OneDrive 里建目录
    const f = parent?.linked ? linked.createFolder(store.data, parent, name) : createFolder(name, parentId || null)
    store.save()
    return { folder: f, folders: store.data.folders }
  })
  h('folders:update', (id, patch) => {
    const f = folderOf(id)
    if (f?.linked && patch.name != null && patch.name !== f.name) {
      linked.relocateFolder(store.data, f, folderOf(f.parentId), patch.name) // 改名 = 目录改名
      const { name, ...rest } = patch
      patch = rest
    }
    if (f) Object.assign(f, patch)
    store.save()
    return store.data.folders
  })
  h('folders:local', async (id, keep) => {
    const f = folderOf(id)
    if (!f?.linked) return store.data.books
    const ids = new Set(descendantIds(id))
    await linked.setPinned([{ dir: linked.dirOf(store.data, f) }], keep)
    for (const b of store.data.books) if (b.linked && b.folders.some(x => ids.has(x))) b.cloud = !keep
    store.save()
    return store.data.books
  })
  h('folders:move', (id, newParentId, beforeId) => {
    if (newParentId && descendantIds(id).includes(newParentId)) return store.data.folders // 不能移进自己的子孙
    const f = store.data.folders.find(x => x.id === id)
    if (!f) return store.data.folders
    if (f.linked || folderOf(newParentId)?.linked) {
      // 关联文件夹按名称排序；换了父文件夹就是在 OneDrive 里移动目录
      if ((f.parentId || null) !== (newParentId || null)) linked.relocateFolder(store.data, f, folderOf(newParentId))
      store.save()
      return store.data.folders
    }
    f.parentId = newParentId || null
    const siblings = store.data.folders.filter(x => x.parentId === f.parentId && x.id !== id).sort((a, b) => a.order - b.order)
    const idx = beforeId ? siblings.findIndex(x => x.id === beforeId) : -1
    siblings.splice(idx < 0 ? siblings.length : idx, 0, f)
    siblings.forEach((x, i) => { x.order = i })
    store.save()
    return store.data.folders
  })
  h('folders:delete', id => {
    if (folderOf(id)?.linked) throw new Error('关联的文件夹请在 OneDrive 里删除，或在根文件夹上“取消关联”')
    const ids = descendantIds(id)
    store.data.folders = store.data.folders.filter(f => !ids.includes(f.id))
    for (const b of store.data.books) b.folders = b.folders.filter(f => !ids.includes(f))
    store.save()
    return { folders: store.data.folders, books: store.data.books }
  })

  h('ann:get', bookId => store.data.annotations[bookId] || [])
  h('ann:set', (bookId, list) => { store.data.annotations[bookId] = list; store.save(); return true })
  h('ann:all', () => store.data.annotations)

  h('chat:get', bookId => store.getChat(bookId))
  h('library:book-info', id => {
    const book = findBook(id)
    return book ? lookupBook(webFetch, book, store.data.settings.googleBooksKey) : []
  })
  // 仅按书库编号读取本地文件。分块核对，避免把大 PDF 送到渲染进程。
  h('library:verify-files', async ids => {
    if (!Array.isArray(ids) || ids.length > 100) throw new Error('每次最多核对 100 个文件')
    const groups = new Map()
    const skipped = []
    for (const id of new Set(ids)) {
      const b = findBook(id)
      const file = b && !b.cloud && bookPath(b)
      if (!file) { skipped.push(id); continue }
      try {
        const before = await fs.promises.stat(file)
        if (!before.isFile() || !before.size) throw new Error()
        const hash = crypto.createHash('sha256')
        for await (const chunk of fs.createReadStream(file)) hash.update(chunk)
        const after = await fs.promises.stat(file)
        if (before.size !== after.size || before.mtimeMs !== after.mtimeMs) throw new Error()
        const key = hash.digest('hex')
        if (!groups.has(key)) groups.set(key, [])
        groups.get(key).push(id)
      } catch { skipped.push(id) }
    }
    return { matches: [...groups.values()].filter(g => g.length > 1), skipped }
  })
  h('chat:set', (bookId, messages) => { store.setChat(bookId, messages); return true })
  h('mindmap:get', bookId => store.getMindMap(bookId))
  h('mindmap:set', (bookId, doc) => { store.setMindMap(bookId, doc); return true })
  h('trans:get', bookId => store.getTranslations(bookId))
  h('trans:add', (bookId, entries) => { store.addTranslations(bookId, entries); return true })

  h('settings:set', patch => {
    store.data.settings = mergeDeep(store.data.settings, patch)
    store.save()
    if ('bossKey' in patch) registerBossKey()
    if (patch.tts && 'f5Python' in patch.tts) f5.stop()
    if ('theme' in patch && win) {
      const dark = isDark()
      win.setTitleBarOverlay(overlayColors(dark))
      win.setBackgroundColor(dark ? '#0b0b0c' : lightBg())
    }
    return store.data.settings
  })
  h('win:overlay', dark => win?.setTitleBarOverlay(overlayColors(dark)))
  h('win:fullscreen', () => { win.setFullScreen(!win.isFullScreen()); return win.isFullScreen() })

  // 按默认文件名的扩展名给出保存类型（.md / .svg / .png …）
  const SAVE_FILTERS = {
    md: [{ name: 'Markdown', extensions: ['md'] }, { name: '文本', extensions: ['txt'] }],
    svg: [{ name: 'SVG 图片', extensions: ['svg'] }],
    png: [{ name: 'PNG 图片', extensions: ['png'] }],
    json: [{ name: 'JSON', extensions: ['json'] }],
  }
  const saveAs = async (defaultName, content, encoding) => {
    const ext = path.extname(defaultName).slice(1).toLowerCase()
    const res = await dialog.showSaveDialog(win, { defaultPath: defaultName, filters: SAVE_FILTERS[ext] || SAVE_FILTERS.md })
    if (res.canceled) return null
    fs.writeFileSync(res.filePath, encoding ? content : Buffer.from(content), encoding)
    return res.filePath
  }
  h('file:save-text', (defaultName, content) => saveAs(defaultName, content, 'utf8'))
  h('file:save-binary', (defaultName, bytes) => saveAs(defaultName, bytes))
  h('shell:open', url => { if (/^https?:/.test(url)) shell.openExternal(url) })

  h('app:version', () => app.getVersion())
  h('update:state', () => updater.getState())
  h('update:check', () => updater.checkForUpdates(true))
  h('update:install', () => updater.installNow())

  h('ai:models', cfg => listModels(cfg))
  h('ai:sub-status', () => subscriptionStatus())
  ipcMain.handle('ai:chat', async (e, reqId, payload) => {
    const ctrl = new AbortController()
    aiJobs.set(reqId, ctrl)
    let response = ''
    try {
      await streamChat(store.data.settings.ai, payload, text => {
        response += text
        if (!e.sender.isDestroyed()) e.sender.send('ai:delta', reqId, text)
      }, ctrl.signal)
      return { ok: true, text: response }
    } catch (err) {
      if (ctrl.signal.aborted) return { ok: true, aborted: true }
      return { ok: false, error: err?.message || String(err) }
    } finally {
      aiJobs.delete(reqId)
    }
  })
  h('ai:abort', reqId => aiJobs.get(reqId)?.abort())

  // ---------- 为你推荐 ----------
  const zSession = new SessionStore(store.dir, safeStorage)
  const zClient = () => {
    const cfg = zSession.read()
    if (!cfg) throw new Error('请先在设置 → 在线书源配置 Z-Library 会话')
    return new ZLibrary(webFetch, cfg)
  }
  h('zlib:state', () => zSession.state())
  h('zlib:save', async cfg => {
    // Confirm the account before replacing the saved session.
    await new ZLibrary(webFetch, cfg).profile()
    return zSession.save(cfg)
  })
  h('zlib:clear', () => zSession.clear())
  h('zlib:test', () => zClient().profile())
  // store.data.recs = { at, wish, items, dismissed: [书名], shown: [书名] }
  // store.data.recs.lib = { at, wish, items: [{ bookId, reason }] }：AI 从书库里精选的结果；libDismissed：书库推荐里点了“不感兴趣”的书
  const recState = () => {
    const st = (store.data.recs ||= { at: 0, wish: '', items: [], dismissed: [], shown: [] })
    st.lib ||= { at: 0, wish: '', items: [] }
    st.libDismissed ||= []
    return st
  }
  const libPicks = poolSize => rec.libraryPicks(store.data.books, store.data.folders, store.data.annotations,
    { dismissed: recState().libDismissed, poolSize })
  const recSnapshot = () => {
    const { pool: _p, profile, ...local } = libPicks(0)
    return { ...recState(), profile, local, source: zSession.state() }
  }
  h('rec:get', () => recSnapshot())
  h('rec:lib-ai', async wish => {
    const st = recState()
    try {
      const { pool, profile } = libPicks(150)
      if (!pool.length) return { ok: true, ...recSnapshot() }
      const items = await rec.askLibraryAI(streamChat, store.data.settings.ai, profile, pool, { wish: (wish || '').trim(), count: 12 })
      st.lib = { at: now(), wish: (wish || '').trim(), items }
      store.save()
      return { ok: true, ...recSnapshot() }
    } catch (err) {
      return { ok: false, error: err?.message || String(err) }
    }
  })
  h('rec:lib-dismiss', bookId => {
    const st = recState()
    st.libDismissed = [...st.libDismissed.filter(x => x !== bookId), bookId].slice(-500)
    st.lib.items = st.lib.items.filter(x => x.bookId !== bookId)
    store.save()
    return recSnapshot()
  })
  h('rec:refresh', async wish => {
    const st = recState()
    const profile = rec.buildProfile(store.data.books, store.data.annotations)
    try {
      const avoid = [...new Set([...st.dismissed, ...st.shown])].slice(-80)
      let items = await rec.askAI(streamChat, store.data.settings.ai, profile, { wish: (wish || '').trim(), avoid, count: 14 })
      items = items.filter(it => !rec.inLibrary(it, store.data.books)).slice(0, 12)
      const client = zSession.state().configured ? zClient() : null
      await rec.enrich(webFetch, items, store.data.settings.googleBooksKey, client ? it => client.find(it) : null)
      items.forEach(it => { it.id = crypto.randomUUID() })
      Object.assign(st, {
        at: now(), wish: (wish || '').trim(), items,
        shown: [...st.shown, ...items.map(it => it.title)].slice(-200),
      })
      store.save()
      return { ok: true, ...recSnapshot() }
    } catch (err) {
      return { ok: false, error: err?.message || String(err) }
    }
  })
  h('rec:dismiss', id => {
    const st = recState()
    const it = st.items.find(x => x.id === id)
    if (it) { st.items = st.items.filter(x => x !== it); st.dismissed = [...st.dismissed, it.title].slice(-200) }
    store.save()
    return st.items
  })
  // Only resolve server-held recommendation IDs; renderer cannot submit download URLs.
  const recDownloads = new Map()
  const downloadRec = async id => {
    const it = recState().items.find(x => x.id === id)
    if (!it) throw new Error('这条推荐已更新，请刷新后重试')
    const existing = store.data.books.find(b => b.id === it.bookId || (it.free?.source === 'Z-Library' && b.sourceRef === `zlibrary:${it.free.id}:${it.free.hash}`))
    if (existing) return { ...summarize([{ book: existing, duplicate: true }]), bookId: existing.id }
    const client = zClient()
    // Search again on click: metadata is cached, expiring file links never are.
    const version = await client.find(it)
    if (!version) throw new Error('Z-Library 暂未找到书名和作者匹配的 EPUB / PDF 版本')
    const duplicate = store.data.books.find(b => b.sourceRef === `zlibrary:${version.id}:${version.hash}`)
    if (duplicate) { it.bookId = duplicate.id; return { ...summarize([{ book: duplicate, duplicate: true }]), bookId: duplicate.id } }
    let buf
    try { buf = await client.download(version) } catch (err) {
      if (err.name === 'TimeoutError' || err.name === 'AbortError') throw new Error('下载超时，请稍后重试')
      throw err
    }
    const baseName = String(version.title || it.title).replace(/[\x00-\x1f\\/:*?"<>|]+/g, ' ').trim().slice(0, 80) || 'book'
    const name = `${baseName}.${version.format}`
    const tmpDir = fs.mkdtempSync(path.join(app.getPath('temp'), 'aireader-'))
    const file = path.join(tmpDir, name)
    try {
      fs.writeFileSync(file, buf)
      const r = importFile(file, null)
      if (!r.duplicate) {
        r.book.title = version.title || it.title
        r.book.author = version.author || it.author
        r.book.sourceRef = `zlibrary:${version.id}:${version.hash}`
        delete r.book.source // 临时文件，导入后就删了
      }
      it.bookId = r.book.id
      it.free = version
      delete it.sourceError
      return { ...summarize([r]), bookId: r.book.id }
    } finally { fs.rmSync(tmpDir, { recursive: true, force: true }) }
  }
  h('rec:download', async id => {
    if (recDownloads.has(id)) return recDownloads.get(id)
    const job = downloadRec(id).finally(() => recDownloads.delete(id))
    recDownloads.set(id, job)
    return job
  })

  // ---------- PDF 转 EPUB ----------
  h('convert:status', start => converter.status(start))
  h('convert:list', () => converter.list())
  h('convert:action', (jobId, action) => converter.action(jobId, action))
  h('convert:log', jobId => converter.log(jobId))
  h('convert:pick-engine', async () => {
    const res = await dialog.showOpenDialog(win, { title: '选择“PDF 电子书转换”项目所在的文件夹（里面有 run.py 和 .venv）', properties: ['openDirectory'] })
    return res.canceled ? null : res.filePaths[0]
  })
  h('convert:start', async (ids, force) => {
    const pdfs = ids.map(findBook).filter(b => b?.format === 'pdf')
    const conflicts = []
    for (const b of pdfs) {
      const file = bookPath(b)
      if (!file || !fs.existsSync(file)) throw new Error('找不到文件：' + b.fileName)
      // EPUB 会放在 PDF 旁边：那里已经有同名的 EPUB、又不是之前转出来的，先问一声再覆盖
      if (b.linked && fs.existsSync(epubBeside(file)) && !linkedBookAt(b.linked.root, epubBeside(file))?.convertedFrom) {
        conflicts.push({ bookId: b.id, name: path.basename(epubBeside(file)) })
      }
    }
    if (conflicts.length && !force) return { conflicts }
    for (const b of pdfs) await converter.start(b, bookPath(b))
    return { started: pdfs.length }
  })

  // ---------- 整本翻译成中文版 ----------
  h('book-trans:list', () => translator.list())
  h('book-trans:inspect', id => translator.inspect(id))
  h('book-trans:names', srcId => store.getBookTranslation(srcId)?.brief?.glossary || [])
  h('book-trans:action', (bookId, action) => translator.action(bookId, action))
  // MOBI、AZW3、TXT 等：阅读器解析好的内容整理成 EPUB，之后和普通 EPUB 一样翻译
  h('book-trans:source', (id, files) => {
    if (!findBook(id)) throw new Error('这本书不在书库里了')
    const entries = new Map(files.map(f => [f.name, pack(f.data, /\.(jpe?g|png|gif|webp)$/i.test(f.name))]))
    const buf = writeZip(entries)
    readZip(buf)
    fs.writeFileSync(store.sourceEpub(id), buf)
  })
  h('book-trans:start', async o => {
    const b = findBook(o.bookId)
    if (!b) throw new Error('这本书不在书库里了')
    const job = {
      bookId: b.id, title: b.title, author: b.author, members: o.members.filter(findBook), fresh: !!o.fresh,
      model: o.model || '', layout: o.layout === 'bi' ? 'bi' : 'zh', srcId: b.format === 'pdf' ? epubOfPdf(b.id)?.id || null : b.id,
    }
    if (o.srcId && findBook(o.srcId)?.format === 'epub') job.srcId = o.srcId
    if (!job.srcId) {
      const file = bookPath(b)
      if (!file || !fs.existsSync(file)) throw new Error('找不到文件：' + b.fileName)
      if (b.linked && fs.existsSync(epubBeside(file))) throw new Error(`PDF 旁边已经有一本同名的 EPUB（${path.basename(epubBeside(file))}），请先重新扫描关联文件夹，再翻译那本 EPUB`)
      const st = converter.convs && Object.values(converter.convs).find(c => c.bookId === b.id && !c.delivered && ['queued', 'running'].includes(c.last?.status))
      if (!st) await converter.start(b, file)
    }
    translator.start(job)
  })

  // 以前内置 OCR 识别好的扫描页文字（只读，不再识别新页）
  h('ocr:get', bookId => ocr.get(bookId))

  h('tts:synth', text => f5.synth(store.data.settings.tts, text))
  h('tts:cancel', () => f5.cancel())
  h('tts:edge-synth', async (text, voice) => new Uint8Array(await edge.synth(text, voice)))
  h('tts:edge-voices', () => edge.VOICES)
  h('tts:voices', cfg => f5.voices(cfg || store.data.settings.tts))
  h('tts:status', cfg => f5.status(cfg || store.data.settings.tts))
  h('tts:pick-file', async kind => {
    const res = await dialog.showOpenDialog(win, kind === 'python'
      ? { title: '选择装有 F5-TTS 的 python.exe', properties: ['openFile'], filters: [{ name: 'Python', extensions: ['exe'] }] }
      : { title: '选择一段 5–15 秒的清晰人声作为参考音色', properties: ['openFile'], filters: [{ name: '音频', extensions: ['wav', 'mp3', 'flac', 'ogg', 'm4a'] }] })
    return res.canceled ? null : res.filePaths[0]
  })
}

const libSnapshot = () => ({ books: store.data.books, folders: store.data.folders, roots: store.data.linkedRoots })

// ---------- PDF 转 EPUB：成品放到 PDF 同一个文件夹，同名、扩展名换成 .epub ----------
const epubBeside = pdfFile => pdfFile.replace(/\.pdf$/i, '') + '.epub'
function linkedBookAt(rootId, file) {
  const root = store.data.linkedRoots.find(r => r.id === rootId)
  const rel = root && path.relative(root.path, file).toLowerCase()
  return root && store.data.books.find(b => b.linked?.root === rootId && b.linked.rel.toLowerCase() === rel)
}
// 转好的 EPUB 登记到书库，并和原来的 PDF 算作同一本书（书库里合并成一个条目，可以对照阅读）
async function deliverEpub(conv, buf) {
  const pdf = findBook(conv.bookId)
  if (!pdf) throw new Error('原来的 PDF 已经不在书库里了')
  let epub
  if (pdf.linked) {
    // 关联文件夹（OneDrive）：写到 PDF 旁边，重新扫描后它就是书库里的一本书，文件名相同会自动并到一起
    const root = store.data.linkedRoots.find(r => r.id === pdf.linked.root)
    const dest = epubBeside(bookPath(pdf))
    fs.writeFileSync(dest, buf)
    await scanRoot(root)
    epub = linkedBookAt(root.id, dest)
    if (!epub) throw new Error('EPUB 已保存到 ' + dest + '，但没能加入书库，请重新扫描关联文件夹')
    if (pdf.work || pdf.solo) { // PDF 手动合并 / 拆分过：EPUB 跟着它
      pdf.work ||= crypto.randomUUID()
      pdf.solo = false
      Object.assign(epub, { work: pdf.work, solo: false })
    }
  } else {
    // 导入到书库的书：EPUB 也放进书库目录
    epub = store.data.books.find(b => !b.linked && b.format === 'epub' && b.convertedFrom === pdf.id)
    if (!epub) {
      epub = {
        id: crypto.randomUUID(), format: 'epub', fileName: path.basename(epubBeside(pdf.fileName)), size: buf.length,
        title: pdf.title, author: pdf.author,
        addedAt: now(), lastReadAt: 0, progress: 0, location: null,
        cover: 0, status: 'unread', folders: [...pdf.folders], metaParsed: false,
      }
      store.data.books.push(epub)
    }
    fs.writeFileSync(path.join(BOOK_DIR, epub.id + '.epub'), buf)
    pdf.work ||= crypto.randomUUID()
    pdf.solo = false
    Object.assign(epub, { size: buf.length, work: pdf.work, solo: false })
  }
  epub.convertedFrom = pdf.id
  store.save()
  if (win && !win.isDestroyed()) win.webContents.send('lib:changed', libSnapshot())
  return epub
}

// ---------- 整本翻译：中文版放到原书同一个文件夹，和原书算同一本 ----------
const epubOfPdf = pdfId => store.data.books.find(b => b.format === 'epub' && b.convertedFrom === pdfId && !b.translatedFrom)
async function loadForTranslation(id) {
  const b = findBook(id)
  if (!b) throw new Error('原书已经不在书库里了')
  const file = b.format === 'epub' ? bookPath(b) : store.sourceEpub(id)
  if (!file || !fs.existsSync(file)) throw new Error('找不到文件：' + b.fileName)
  return fs.promises.readFile(file) // 只在云端的书，OneDrive 会在这时下载
}
async function deliverTranslation(job, buf, { title, author }) {
  const src = findBook(job.srcId)
  if (!src) throw new Error('原书已经不在书库里了')
  const mine = b => b.translatedFrom === src.id && (b.layout || 'zh') === job.layout
  const base = src.fileName.replace(/\.(fb2\.zip|[^.]+)$/i, '')
  const name = `${base}（${job.layout === 'bi' ? '双语对照' : '中文版'}）.epub`
  let out = store.data.books.find(mine)
  if (src.linked) {
    const root = store.data.linkedRoots.find(r => r.id === src.linked.root)
    let dest = out?.linked ? bookPath(out) : path.join(path.dirname(bookPath(src)), name)
    // 那里有一本不是我们译出来的同名书：另起一个名字，绝不覆盖
    if (!out) for (let i = 2; fs.existsSync(dest); i++) dest = path.join(path.dirname(bookPath(src)), name.replace(/\.epub$/, ` ${i}.epub`))
    fs.writeFileSync(dest, buf)
    await scanRoot(root)
    out = linkedBookAt(root.id, dest)
    if (!out) throw new Error('中文版已保存到 ' + dest + '，但没能加入书库，请重新扫描关联文件夹')
  } else {
    if (!out) {
      out = {
        id: crypto.randomUUID(), format: 'epub', fileName: name, size: buf.length, addedAt: now(), lastReadAt: 0, progress: 0, location: null,
        cover: 0, status: 'unread', folders: [...src.folders],
      }
      store.data.books.push(out)
    }
    fs.writeFileSync(path.join(BOOK_DIR, out.id + '.epub'), buf)
  }
  Object.assign(out, { size: buf.length, title, author: author || src.author, translatedFrom: src.id, layout: job.layout, translatedAt: now(), metaParsed: !!out.cover })
  // 和原书（以及它的 PDF 等其他格式）算同一本。只给其中一本记 work 会把原来按文件名合并的拆开，所以整组都记
  const group = [...new Set([...job.members.map(findBook), src, out, src.convertedFrom && findBook(src.convertedFrom)])].filter(Boolean)
  const work = group.find(b => b.work && b !== out)?.work || out.work || crypto.randomUUID()
  for (const b of store.data.books) if (group.includes(b) || b.work === work) Object.assign(b, { work, solo: false })
  store.save()
  if (win && !win.isDestroyed()) win.webContents.send('lib:changed', libSnapshot())
  return out
}

// 把书从书库里去掉：书库里的副本、封面、OCR、笔记、AI 对话 / 导图 / 译文一起清掉（关联文件夹里的原文件不在这里动）
function forgetBooks(books) {
  for (const b of books) {
    if (!b.linked) fs.rmSync(path.join(BOOK_DIR, b.id + '.' + b.format), { force: true })
    fs.rmSync(path.join(COVER_DIR, b.id + '.png'), { force: true })
    ocr.remove(b.id)
    delete store.data.annotations[b.id]
    store.deleteChat(b.id)
  }
  store.data.books = store.data.books.filter(b => !books.includes(b))
}

// OneDrive“释放空间 / 始终保留在此设备”
async function keepLocal(books, keep) {
  const targets = books.map(b => ({ file: bookPath(b) })).filter(t => t.file && fs.existsSync(t.file))
  await linked.setPinned(targets, keep)
  for (const b of books) b.cloud = !keep
}

// ---------- 联网补封面：书里没封面、或只在云端读不到的，按书名去网上找 ----------
const webFetch = (url, opts) => net.fetch(url, opts) // 走系统代理
let coverSession = null
const coverState = () => {
  coverSession ||= {}
  coverSession.googleKey = store.data.settings.googleBooksKey || ''
  return coverSession
}
let coverRunning = false
async function runCoverQueue() {
  if (coverRunning || !store.data.settings.onlineCovers) return
  coverRunning = true
  try {
    const pending = () => store.data.books.find(b => !b.cover && !b.coverSearched && (b.cloud || b.metaParsed))
    let b
    while (store.data.settings.onlineCovers && (b = pending())) {
      try {
        const buf = await covers.findCover(webFetch, b, coverState())
        b.coverSearched = now()
        if (buf) { fs.writeFileSync(path.join(COVER_DIR, b.id + '.png'), buf); b.cover = now() }
        store.save()
        if (buf && win && !win.isDestroyed()) win.webContents.send('book:updated', b)
      } catch (e) {
        console.warn('联网找封面暂停：', e.message) // 被限流或没网，下次启动再继续
        break
      }
      await new Promise(r => setTimeout(r, 1200))
    }
  } finally { coverRunning = false }
}

// ---------- 数据位置 ----------
function dirSize(dir) {
  let n = 0
  try {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name)
      n += e.isDirectory() ? dirSize(p) : fs.statSync(p).size
    }
  } catch {}
  return n
}
// 换位置：把书库（索引、封面、导入的书、笔记）和语音缓存复制过去，确认后删掉旧的，再重启
async function moveDataTo(target) {
  const from = app.getPath('userData')
  const parts = ['library', 'tts-cache']
  store.flush()
  store.save = () => {} // 搬家期间不再写旧位置
  f5.stop()
  fs.mkdirSync(target, { recursive: true })
  for (const p of parts) if (fs.existsSync(path.join(from, p))) fs.cpSync(path.join(from, p), path.join(target, p), { recursive: true })
  if (!fs.existsSync(path.join(target, 'library', 'library.json'))) throw new Error('复制失败，数据仍在原位置')
  if (path.resolve(target) === path.resolve(DEFAULT_DATA)) fs.rmSync(LOCATION_FILE, { force: true })
  else fs.writeFileSync(LOCATION_FILE, JSON.stringify({ dataDir: target }))
  for (const p of parts) fs.rmSync(path.join(from, p), { recursive: true, force: true })
  app.relaunch()
  app.exit(0)
}

async function scanRoot(root) {
  if (!fs.existsSync(root.path)) throw new Error('找不到文件夹：' + root.path)
  const files = await linked.listBooks(root.path, SUPPORTED.filter(e => e !== 'fbz'))
  const result = linked.applyScan(store.data, root, files, { extOf, parseFileName, now })
  store.save()
  return result
}

// 启动后在后台重新扫描关联文件夹，书库随 OneDrive 的变化自动更新
async function rescanLinked() {
  if (!store.data.linkedRoots.length) return
  for (const root of store.data.linkedRoots) {
    try { await scanRoot(root) } catch (e) { console.warn('关联文件夹扫描失败', root.path, e.message) }
  }
  if (win && !win.isDestroyed()) win.webContents.send('lib:changed', libSnapshot())
  runCoverQueue()
}

function setupProtocols() {
  protocol.handle('app', async req => {
    const { pathname } = new URL(req.url)
    const file = path.normalize(path.join(DIST, decodeURIComponent(pathname)))
    if (!file.startsWith(DIST)) return new Response('forbidden', { status: 403 })
    return net.fetch(pathToFileURL(file).toString())
  })
  protocol.handle('book', async req => {
    const { host, pathname } = new URL(req.url)
    const id = decodeURIComponent(pathname.slice(1))
    let file
    if (host === 'file') { const b = findBook(id); if (b) file = bookPath(b) }
    else if (host === 'cover') file = path.join(COVER_DIR, id + '.png')
    if (!file || !fs.existsSync(file)) return new Response('not found', { status: 404 })
    const res = await net.fetch(pathToFileURL(file).toString())
    const headers = new Headers(res.headers)
    headers.set('Access-Control-Allow-Origin', '*')
    return new Response(res.body, { status: res.status, headers })
  })
}

app.on('second-instance', (_e, argv) => {
  if (!win) return
  if (win.isMinimized()) win.restore()
  win.show(); win.focus()
  const files = filesFromArgv(argv)
  if (files.length) win.webContents.send('app:open-files', files)
})

// 记录的数据位置不见了：别悄悄换成一个空书库，告诉用户并让他选
function resolveMissingDataDir() {
  const choice = dialog.showMessageBoxSync({
    type: 'warning', title: '亚历山大', noLink: true, defaultId: 0, cancelId: 2,
    message: '找不到数据文件夹',
    detail: `之前设置的数据位置不存在了：\n${missingDataDir}\n\n可能是那块磁盘没有接上，或者文件夹被删除了（放在程序安装目录里时，更新或卸载会把它一起删掉）。\n\n如果只是磁盘没接上，请先退出，接上后再打开。`,
    buttons: ['选择数据位置…', '使用默认位置（C 盘）', '退出'],
  })
  if (choice === 2) { app.quit(); return false }
  if (choice === 1) { fs.rmSync(LOCATION_FILE, { force: true }); return true }
  const res = dialog.showOpenDialogSync({ title: '选择数据位置（C 盘以外，且不要放在程序安装目录里）', properties: ['openDirectory', 'createDirectory'] })
  if (res) {
    try {
      const target = dataTarget(res[0])
      fs.mkdirSync(target, { recursive: true })
      fs.writeFileSync(LOCATION_FILE, JSON.stringify({ dataDir: target }))
    } catch (e) { dialog.showErrorBox('不能用这个位置', e.message) }
  }
  app.relaunch() // 用新位置重新启动；没选或选错了就再问一次
  app.exit(0)
  return false
}

app.whenReady().then(() => {
  if (missingDataDir && !resolveMissingDataDir()) return
  LIB_DIR = path.join(app.getPath('userData'), 'library')
  BOOK_DIR = path.join(LIB_DIR, 'books')
  COVER_DIR = path.join(LIB_DIR, 'covers')
  for (const d of [BOOK_DIR, COVER_DIR]) fs.mkdirSync(d, { recursive: true })
  try { store = new Store(LIB_DIR) } catch (e) {
    dialog.showErrorBox('打不开书库', `${e.message}\n\n为了不损坏数据，亚历山大先退出。请稍后再打开。`)
    return app.exit(1)
  }
  ocr = new OcrStore({ dir: path.join(LIB_DIR, 'ocr') })
  const toWin = (ch, payload) => { if (win && !win.isDestroyed()) win.webContents.send(ch, payload) }
  converter = new Converter({
    store, deliver: deliverEpub,
    notify: list => toWin('convert:jobs', list),
    done: ev => { toWin('convert:done', ev); translator.onConverted(ev) },
  })
  translator = new BookTranslator({
    store, load: loadForTranslation, deliver: deliverTranslation, epubOf: epubOfPdf,
    chat: (payload, onDelta, signal) => streamChat(store.data.settings.ai, payload, onDelta, signal),
    convert: id => { const b = findBook(id); if (!b) throw new Error('原书已经不在书库里了'); return converter.start(b, bookPath(b)) },
    notify: list => toWin('book-trans:jobs', list),
    done: job => toWin('book-trans:done', job),
  })
  setupProtocols()
  setupIpc()
  createWindow()
  registerBossKey()
  setTimeout(rescanLinked, 3000)
  setTimeout(() => converter.resumePending(), 6000) // 上次没转完的 PDF 接着转
  setTimeout(() => translator.resumePending(), 8000) // 上次没译完的书接着译
  updater.setupUpdater(state => { if (win && !win.isDestroyed()) win.webContents.send('update:state', state) })
  if (store.data.settings.autoUpdate) setTimeout(() => updater.checkForUpdates(), 5000)
  nativeTheme.on('updated', () => {
    if (store.data.settings.theme === 'system' && win) win.setTitleBarOverlay(overlayColors(isDark()))
  })
})

app.on('will-quit', () => { globalShortcut.unregisterAll(); f5.stop(); store?.flush() })
app.on('window-all-closed', () => app.quit())
