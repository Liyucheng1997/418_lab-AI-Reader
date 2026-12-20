// 书库数据：library.json（图书、文件夹、标注、设置），对话记录按书单独存放
const fs = require('fs')
const path = require('path')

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
    this.data = { books: [], folders: [], annotations: {}, settings: DEFAULT_SETTINGS, linkedRoots: [], linkedExcluded: [] }
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'))
      this.data = { ...this.data, ...raw }
    } catch {}
    this.data.settings = mergeDeep(DEFAULT_SETTINGS, this.data.settings || {})
    // “收藏”改成了阅读状态“心愿清单”：收藏过、还没开始读的书放进心愿清单，在读 / 读完的保持原状态
    for (const b of this.data.books) {
      if (!('favorite' in b)) continue
      if (b.favorite && b.status !== 'reading' && b.status !== 'finished') b.status = 'wishlist'
      delete b.favorite
    }
    this.timer = null
  }
  save() {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => this.flush(), 300)
  }
  flush() {
    clearTimeout(this.timer)
    const tmp = this.file + '.tmp'
    fs.writeFileSync(tmp, JSON.stringify(this.data))
    fs.renameSync(tmp, this.file)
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

function mergeDeep(base, over) {
  const out = { ...base }
  for (const k of Object.keys(over)) {
    const v = over[k]
    out[k] = v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object'
      ? mergeDeep(base[k], v) : v
  }
  return out
}

module.exports = { Store, mergeDeep }
