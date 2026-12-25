// 书库数据：library.json（图书、文件夹、标注、设置），对话记录按书单独存放
const fs = require('fs')
const path = require('path')
const zlib = require('zlib')

const KEEP_BACKUPS = 14 // 每天一份，留最近两周
const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
const dayKey = (t = Date.now()) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }

const DEFAULT_SETTINGS = {
  theme: 'light', // light | dark | system
  view: 'grid', // grid | list
  sort: 'lastRead', // lastRead | added | title | author | progress
  showSubfolderItems: true,
  bossKey: 'Alt+Q',
  autoUpdate: true, // 启动时自动检查 GitHub 上的新版本
  onlineCovers: true, // 书里没有封面时联网（Google Books / Open Library）按书名查找
  googleBooksKey: '', // 可选：自己的 Google Books API Key，查中文书封面更稳定
  reader: {
    fontSize: 18,
    lineHeight: 1.8,
    fontFamily: 'original',
    paraSpacing: 0.6,
    margin: 48,
    maxWidth: 760,
    flow: 'paginated', // paginated | scrolled
    columns: 1, // 1 | 2
    bg: 'auto', // auto（跟随外观）| white | sepia | green | gray | dark
    justify: true,
    pdfZoom: 'fit-page',
  },
  tts: {
    engine: 'f5', // f5（F5-TTS 本地大模型，同静听）| edge（云端免费语音：微软在线神经语音，同 AI Bot）| system（系统语音）
    rate: 1,
    f5Python: '', // 留空自动使用静听的 Python 环境
    f5Voice: null, // { name, refAudio, refText }，留空用第一个可用音色
    customVoices: [], // 在本应用里克隆的音色
    systemVoice: '',
    edgeVoice: 'zh-CN-XiaoxiaoNeural', // 云端语音：中文书用的声音
    edgeVoiceEn: 'en-US-AvaMultilingualNeural', // 云端语音：英文书用的声音
  },
  ai: {
    provider: 'anthropic',
    baseUrl: '',
    apiKey: '',
    model: 'claude-opus-5-5',
    targetLang: '中文',
    contextChars: 12000,
    useSubscription: true, // 优先用本机 Claude Code 登录的 claude.ai 订阅，不消耗 API 额度
    subModel: '', // 订阅用的模型：留空跟随 Claude Code 默认，或 opus / sonnet / haiku
    subFallback: true, // 订阅不可用或额度用完时改用 API Key
    translateModel: 'sonnet', // 翻译对照用的订阅模型：留空跟随上面的 subModel，或 haiku / sonnet / opus
  },
  // 整本翻译成中文版
  translate: {
    model: 'sonnet', // 订阅用的模型：haiku | sonnet | opus（没走订阅时用上面配置的模型）
    layout: 'zh', // zh 纯中文 | bi 每段下面附原文
  },
  // PDF 转 EPUB：用本机“PDF 电子书转换”项目的引擎（MinerU OCR + Claude 校对）
  convert: {
    engineDir: '', // 留空自动找“PDF 电子书转换”项目（487_PDF电子书转换）
    tier: 'standard', // OCR：basic | standard | advanced
    proofread: 'fast', // 校对：fast（只看文本）| careful（每页对照扫描图）| off
    model: 'sonnet', // 校对模型：haiku | sonnet | opus（走 Claude Code 登录的订阅额度）
    math: 'mathml', // 公式：mathml | svg
    concurrency: 4, // 同时校对的批数
  },
}

class Store {
  constructor(dir) {
    this.dir = dir
    this.file = path.join(dir, 'library.json')
    this.chatDir = path.join(dir, 'chats')
    this.mindDir = path.join(dir, 'mindmaps') // 思维导图：每本书一个 JSON
    this.transDir = path.join(dir, 'translations') // 翻译对照的译文缓存：每本书一个 JSON（段落指纹 → 译文）
    fs.mkdirSync(this.transDir, { recursive: true })
    fs.mkdirSync(this.chatDir, { recursive: true })
    fs.mkdirSync(this.mindDir, { recursive: true })
    // linkedRoots：关联文件夹（OneDrive 等，只建索引不复制）；linkedExcluded：从书库移除的关联图书，重新扫描时跳过
    this.data = { books: [], folders: [], annotations: {}, settings: DEFAULT_SETTINGS, linkedRoots: [], linkedExcluded: [], reading: { days: {} } }
    this.backupDir = path.join(dir, 'backups')
    this.recovered = null // 索引损坏、从备份恢复时：{ from: 'backup' | 'tmp' | 'none', at, books }
    const raw = this.load()
    if (raw) this.data = { ...this.data, ...raw }
    // 先备份刚读到的、确定完好的内容，再让这次运行去改它
    if (raw?.books?.length) try { this.backup() } catch (e) { console.warn('备份书库失败', e.message) }
    this.data.settings = mergeDeep(DEFAULT_SETTINGS, this.data.settings || {})
    // “收藏”改成了阅读状态“心愿清单”：收藏过、还没开始读的书放进心愿清单，在读 / 读完的保持原状态
    for (const b of this.data.books) {
      if (!('favorite' in b)) continue
      if (b.favorite && b.status !== 'reading' && b.status !== 'finished') b.status = 'wishlist'
      delete b.favorite
    }
    this.timer = null
  }
  // 读索引。损坏时绝不能当成空书库继续用（下一次保存就把几千本书的记录盖掉了）：
  // 坏文件改名留着，依次用没来得及改名的临时文件、最近的备份顶上
  load() {
    let text = null
    for (let i = 0; text == null; i++) {
      try { text = fs.readFileSync(this.file, 'utf8') } catch (e) {
        if (e.code === 'ENOENT') break
        if (i >= 5) throw new Error(`读不了书库索引（${e.code}），可能被别的程序占用：${this.file}`)
        sleep(200) // 杀毒软件、同步盘偶尔会占用一下
      }
    }
    const good = parseLibrary(text)
    if (good) return good
    const damaged = text != null
    if (damaged) fs.copyFileSync(this.file, path.join(this.dir, `library.damaged-${Date.now()}.json`))
    try {
      const tmp = parseLibrary(fs.readFileSync(this.file + '.tmp', 'utf8'))
      if (tmp?.books.length) { this.recovered = { from: 'tmp', at: Date.now(), books: tmp.books.length }; return tmp }
    } catch {}
    for (const b of this.listBackups()) {
      const data = this.readBackup(b.name)
      if (data) { this.recovered = { from: 'backup', at: b.at, books: data.books.length }; return data }
    }
    if (damaged) this.recovered = { from: 'none', at: 0, books: 0 }
    return null
  }
  // → 新的在前：[{ name, at, size }]
  listBackups() {
    try {
      return fs.readdirSync(this.backupDir).filter(n => /^library-.+\.json\.gz$/.test(n)).map(name => {
        const st = fs.statSync(path.join(this.backupDir, name))
        return { name, at: st.mtimeMs, size: st.size }
      }).sort((a, b) => b.at - a.at)
    } catch { return [] }
  }
  readBackup(name) {
    if (path.basename(name) !== name) return null
    try { return parseLibrary(zlib.gunzipSync(fs.readFileSync(path.join(this.backupDir, name))).toString('utf8')) } catch { return null }
  }
  // 每天第一次启动存一份；label 用于恢复前的临时备份
  backup(label = '') {
    const file = path.join(this.backupDir, `library-${dayKey()}${label && '-' + label}.json.gz`)
    if (!label && fs.existsSync(file)) return
    fs.mkdirSync(this.backupDir, { recursive: true })
    writeSafe(file, zlib.gzipSync(JSON.stringify(this.data)))
    for (const b of this.listBackups().slice(KEEP_BACKUPS)) fs.rmSync(path.join(this.backupDir, b.name), { force: true })
  }
  // 换成某份备份的内容（现在的先另存一份，反悔还能换回来）；调用方随后要重启应用
  restore(name) {
    const data = this.readBackup(name)
    if (!data) throw new Error('这份备份读不出来，请换一份')
    this.backup('恢复前-' + Date.now())
    this.data = data
    this.flush()
  }
  save() {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      try { this.flush() } catch (e) {
        console.warn('保存书库失败，稍后重试', e.message)
        this.timer = setTimeout(() => this.save(), 2000)
      }
    }, 300)
  }
  flush() {
    clearTimeout(this.timer)
    writeSafe(this.file, JSON.stringify(this.data))
  }
  getChat(bookId) {
    try { return JSON.parse(fs.readFileSync(path.join(this.chatDir, bookId + '.json'), 'utf8')) }
    catch (error) {
      if (bookId === '__library__' && error.code !== 'ENOENT') throw error
      return []
    }
  }
  setChat(bookId, messages) {
    const file = path.join(this.chatDir, bookId + '.json')
    fs.writeFileSync(file + '.tmp', JSON.stringify(messages))
    fs.renameSync(file + '.tmp', file)
  }
  deleteChat(bookId) {
    fs.rmSync(path.join(this.chatDir, bookId + '.json'), { force: true })
    fs.rmSync(path.join(this.mindDir, bookId + '.json'), { force: true })
    fs.rmSync(path.join(this.transDir, bookId + '.json'), { force: true })
    fs.rmSync(path.join(this.transDir, bookId + '.book.json'), { force: true })
    fs.rmSync(this.sourceEpub(bookId), { force: true })
  }
  getTranslations(bookId) {
    try { return JSON.parse(fs.readFileSync(path.join(this.transDir, bookId + '.json'), 'utf8')) } catch { return {} }
  }
  // entries：{ 段落指纹: 译文 }，并入这本书已有的缓存；传 null 清空
  addTranslations(bookId, entries) {
    const file = path.join(this.transDir, bookId + '.json')
    if (!entries) return fs.rmSync(file, { force: true })
    fs.writeFileSync(file + '.tmp', JSON.stringify({ ...this.getTranslations(bookId), ...entries }))
    fs.renameSync(file + '.tmp', file)
  }
  // 整本翻译：译名表 + 每段的译文（带格式标记），断点续译和换版式都靠它
  getBookTranslation(bookId) {
    try { return JSON.parse(fs.readFileSync(path.join(this.transDir, bookId + '.book.json'), 'utf8')) } catch { return null }
  }
  setBookTranslation(bookId, doc) {
    const file = path.join(this.transDir, bookId + '.book.json')
    if (!doc) return fs.rmSync(file, { force: true })
    writeSafe(file, JSON.stringify(doc))
  }
  // 整本翻译的译文并入“翻译对照”的缓存（键要和 src/reader/segments.js 的 fingerprint 一致）；pairs：[[原文, 译文]]
  shareTranslations(bookId, pairs) {
    const entries = {}
    for (const [text, zh] of pairs) {
      let h = 0x811c9dc5
      for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193) }
      entries[`中文:${(h >>> 0).toString(36)}.${text.length.toString(36)}`] = zh
    }
    this.addTranslations(bookId, entries)
  }
  // MOBI、AZW3 等格式翻译前先整理成的 EPUB（只给翻译用，不进书库）
  sourceEpub(bookId) { return path.join(this.transDir, bookId + '.source.epub') }
  getMindMap(bookId) {
    try { return JSON.parse(fs.readFileSync(path.join(this.mindDir, bookId + '.json'), 'utf8')) } catch { return null }
  }
  setMindMap(bookId, doc) {
    const file = path.join(this.mindDir, bookId + '.json')
    if (!doc) return fs.rmSync(file, { force: true })
    fs.writeFileSync(file + '.tmp', JSON.stringify(doc))
    fs.renameSync(file + '.tmp', file)
  }
}

// 像样的书库索引才算数：断电后可能是空文件、半截 JSON 或一串 0
function parseLibrary(text) {
  try {
    const d = JSON.parse(text)
    return d && Array.isArray(d.books) && Array.isArray(d.folders) ? d : null
  } catch { return null }
}

// 先写临时文件并落盘（flush），再改名顶替：中途断电也不会留下半截文件。改名偶尔会被占用挡住，等一下再试
function writeSafe(file, content) {
  const tmp = file + '.tmp'
  fs.writeFileSync(tmp, content, { flush: true })
  for (let i = 0; ; i++) {
    try { return fs.renameSync(tmp, file) } catch (e) {
      if (i >= 4 || !['EPERM', 'EACCES', 'EBUSY'].includes(e.code)) throw e
      sleep(60)
    }
  }
}

function mergeDeep(base, over) {
  const out = { ...base }
  for (const k of Object.keys(over)) {
    const v = over[k]
    out[k] = v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object'
      ? mergeDeep(base[k], v) : v
  }
  return out
}

module.exports = { Store, mergeDeep, dayKey }
