// PDF 转 EPUB（主进程）：调用本机“PDF 电子书转换”项目的转换服务
// 引擎（MinerU OCR 模型、Python 环境、显卡）都在那个项目里，这里只在需要时把它的服务在后台启动起来，
// 通过本机 HTTP 接口下任务、看进度、取回 EPUB；AI Reader 退出时服务一起退出，没转完的下次接着转。
const { app } = require('electron')
const { spawn } = require('child_process')
const path = require('path')
const fs = require('fs')
const net = require('net')

const PORT = 8487 // 平时用的端口（和引擎自己的 start.bat 一致）
// 转换项目的常见位置
const ENGINE_DIRS = [
  'F:\\我的编程项目\\487_PDF电子书转换',
  path.join(app.getPath('home'), '487_PDF电子书转换'),
]
const ACTIVE = ['queued', 'running']

function detect(cfg) {
  for (const dir of cfg?.engineDir ? [cfg.engineDir] : ENGINE_DIRS) {
    const python = path.join(dir, '.venv', 'Scripts', 'python.exe')
    if (fs.existsSync(python) && fs.existsSync(path.join(dir, 'run.py'))) return { dir, python }
  }
  return null
}

// Windows（Hyper-V、WSL）会随机圈走一段端口，重启后 8487 可能突然不让用：这时换一个系统给的空闲端口
function usablePort() {
  const probe = port => new Promise((resolve, reject) => {
    const s = net.createServer().once('error', reject)
    s.listen(port, '127.0.0.1', () => { const { port: p } = s.address(); s.close(() => resolve(p)) })
  })
  return probe(PORT).catch(() => probe(0))
}

const errorOf = async res => {
  const text = await res.text()
  try { return JSON.parse(text).detail || text } catch { return text || `转换服务出错（${res.status}）` }
}

// store.data.conversions = { [任务 id]: { jobId, bookId, title, fileName, at, delivered, epubId, saveError, last } }
// last：最近一次看到的任务状态，服务没开着时也能显示
class Converter {
  constructor({ store, deliver, notify, done }) {
    this.store = store
    this.deliver = deliver // (conv, epub 内容) → 把 EPUB 放到 PDF 旁边并登记到书库，返回 EPUB 的图书 id
    this.notify = notify // 任务列表有变化
    this.done = done // 一本书转好并保存了
    this.proc = null
    this.port = PORT
    this.starting = null
    this.watching = false
    this.delivering = new Set()
    this.resumed = new Set()
    store.data.conversions ||= {}
    for (const c of Object.values(store.data.conversions)) delete c.failedAt // 上次没保存成功的，这次启动再试一次
  }

  get base() { return `http://127.0.0.1:${this.port}` }
  get cfg() { return this.store.data.settings.convert }
  get convs() { return this.store.data.conversions }

  async ping() {
    try {
      const res = await fetch(this.base + '/api/status', { signal: AbortSignal.timeout(1500) })
      return res.ok ? await res.json() : null
    } catch { return null }
  }

  // 确保转换服务开着：已经在跑（比如用户自己双击了 start.bat）就直接用，否则在后台启动
  ensure() {
    return this.starting ||= (async () => {
      if (await this.ping()) return
      const engine = detect(this.cfg)
      if (!engine) throw new Error('没有找到转换引擎，请在“设置 → PDF 转换”里指定“PDF 电子书转换”项目所在的文件夹')
      this.port = await usablePort()
      let log = ''
      const proc = spawn(engine.python, ['-u', 'run.py', '--no-browser', '--parent-pid', String(process.pid)], {
        cwd: engine.dir, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1', PDF2EPUB_PORT: String(this.port), PDF2EPUB_HOST: '127.0.0.1' },
      })
      const keep = d => { log = (log + d.toString()).slice(-4000) }
      proc.stdout.on('data', keep)
      proc.stderr.on('data', keep)
      let dead = false
      proc.on('error', () => { dead = true })
      proc.on('exit', () => { dead = true; if (this.proc === proc) this.proc = null })
      this.proc = proc
      for (let i = 0; i < 120; i++) { // 第一次启动要导入不少 Python 库，最多等一分钟
        if (dead) throw new Error('转换服务启动失败：' + (log.trim().split('\n').pop() || '进程已退出'))
        if (await this.ping()) return
        await new Promise(r => setTimeout(r, 500))
      }
      proc.kill()
      throw new Error('转换服务启动超时')
    })().finally(() => { this.starting = null })
  }

  async api(route, opts) {
    await this.ensure()
    this.watch()
    const res = await fetch(this.base + route, opts?.body
      ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(opts.body) }
      : opts)
    if (!res.ok) throw new Error(await errorOf(res))
    return res
  }

  // 订阅服务端推送的任务状态
  async watch() {
    if (this.watching) return
    this.watching = true
    try {
      const res = await fetch(this.base + '/api/events')
      const reader = res.body.getReader()
      const dec = new TextDecoder()
      let buf = ''
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        buf += dec.decode(value, { stream: true })
        let at
        while ((at = buf.indexOf('\n\n')) >= 0) {
          const line = buf.slice(0, at)
          buf = buf.slice(at + 2)
          if (line.startsWith('data: ')) { try { this.onJobs(JSON.parse(line.slice(6)).jobs, true) } catch (e) { console.warn('转换进度解析失败', e) } }
        }
      }
    } catch {}
    this.watching = false
    // 连接断了：服务还在就重连；不在了（被关掉）就把进行中的任务标成暂停
    if (await this.ping()) return setTimeout(() => this.watch(), 1000)
    let changed = false
    for (const c of Object.values(this.convs)) {
      if (c.last && ACTIVE.includes(c.last.status)) {
        Object.assign(c.last, { status: 'paused', pause_reason: 'restart', message: '转换服务已停止，点“继续”从断点接着转换' })
        changed = true
      }
    }
    if (changed) { this.store.save(); this.notify(this.list()) }
  }

  // full：jobs 是服务端的完整任务列表（否则只是其中几个任务的最新状态）
  onJobs(jobs, full = false) {
    const byId = new Map(jobs.map(j => [j.id, j]))
    for (const c of Object.values(this.convs)) {
      const j = byId.get(c.jobId)
      if (!j) {
        // 在转换网页里被删掉了
        if (full && c.last && c.last.status !== 'done') delete this.convs[c.jobId]
        continue
      }
      c.last = {
        status: j.status, stage: j.stage, message: j.message, error: j.error, pause_reason: j.pause_reason,
        percent: j.percent, eta: j.eta, elapsed: j.elapsed, pages: j.page_count, stages: j.stages,
        warnings: j.warnings, usage: j.usage, title: j.title, stats: { pages: j.stats?.pages, raw_pages: j.stats?.raw_pages },
      }
      // 上次没转完（AI Reader 被关掉了）：自动接着转
      if (j.status === 'paused' && j.pause_reason === 'restart' && !c.delivered && !this.resumed.has(j.id)) {
        this.resumed.add(j.id)
        this.api(`/api/jobs/${j.id}/resume`, { method: 'POST' }).catch(() => {})
      }
      if (j.status === 'done' && !c.delivered && !this.delivering.has(j.id) && c.failedAt !== j.elapsed) this.collect(c, j)
    }
    this.store.save()
    this.notify(this.list())
  }

  // 转好了：取回 EPUB，放到 PDF 旁边
  async collect(c, j) {
    this.delivering.add(j.id)
    try {
      const res = await fetch(`${this.base}/api/jobs/${j.id}/download/epub`)
      if (!res.ok) throw new Error(await errorOf(res))
      const out = await this.deliver(c, Buffer.from(await res.arrayBuffer()))
      Object.assign(c, { delivered: Date.now(), epubId: out.id, saveError: '' })
    } catch (e) {
      c.saveError = e.message || String(e)
      c.failedAt = j.elapsed // 同一次结果只自动试一次；点“重试保存”或重新转换后再试
    }
    this.delivering.delete(j.id)
    this.store.save()
    this.notify(this.list())
    this.done({ title: c.title, bookId: c.bookId, epubId: c.epubId, error: c.saveError })
  }

  list() {
    return Object.values(this.convs).sort((a, b) => b.at - a.at).map(({ last, ...c }) => ({ ...last, ...c }))
  }

  // book：PDF 的书库记录；file：它在磁盘上的位置
  async start(book, file) {
    const o = this.cfg
    const res = await this.api('/api/jobs/local', {
      body: {
        path: file, ref: book.id,
        options: { tier: o.tier, proofread: o.proofread, model: o.model, math: o.math, concurrency: o.concurrency, ocr_workers: 'auto', cover: true, pages: '' },
      },
    })
    const j = await res.json()
    this.convs[j.id] = { jobId: j.id, bookId: book.id, title: book.title, fileName: book.fileName, at: Date.now(), delivered: 0, epubId: null, saveError: '' }
    this.resumed.add(j.id)
    this.store.save()
    this.onJobs([j])
    return j
  }

  async action(jobId, action) {
    const c = this.convs[jobId]
    if (action === 'remove') {
      delete this.convs[jobId]
      this.store.save()
      this.notify(this.list())
      // 已经转好的留着引擎那边的中间结果（以后重新生成 EPUB 不用再 OCR）；没转完的一并清掉
      if (c?.last?.status !== 'done' && detect(this.cfg)) this.api(`/api/jobs/${jobId}`, { method: 'DELETE' }).catch(() => {})
      return this.list()
    }
    if (action === 'save') { // EPUB 转好了但没能放到 PDF 旁边（比如文件被占用）：再试一次
      if (c) delete c.failedAt
      this.onJobs((await (await this.api('/api/jobs')).json()).jobs, true)
      return this.list()
    }
    if (!['cancel', 'resume', 'finish'].includes(action)) throw new Error('未知操作')
    this.resumed.add(jobId)
    if (c && action !== 'cancel') Object.assign(c, { saveError: '', delivered: 0, failedAt: undefined })
    const j = await (await this.api(`/api/jobs/${jobId}/${action}`, { method: 'POST' })).json()
    this.onJobs([j])
    return this.list()
  }

  async log(jobId) {
    return (await this.api(`/api/jobs/${jobId}/log`)).text()
  }

  // 设置页显示用：引擎找到了吗、服务开着吗、Claude 登录了吗
  async status(start) {
    const engine = detect(this.cfg)
    let info = await this.ping()
    let error = ''
    if (!info && engine && start) {
      try { await this.ensure(); info = await this.ping() } catch (e) { error = e.message }
    }
    return { found: !!engine || !!info, dir: engine?.dir || '', running: !!info, info, error }
  }

  // 启动后：有没转完的任务就把服务开起来，接着转
  resumePending() {
    const pending = Object.values(this.convs).some(c => !c.delivered && c.last && (ACTIVE.includes(c.last.status) || (c.last.status === 'paused' && c.last.pause_reason === 'restart') || c.last.status === 'done'))
    if (pending && detect(this.cfg)) this.ensure().then(() => this.watch()).catch(e => console.warn('转换服务没能启动：', e.message))
    else this.ping().then(ok => { if (ok) this.watch() })
  }

  // 不用主动结束服务：它盯着本进程（--parent-pid），本进程一退出就先停掉 OCR、校对子进程再退出。
  // 直接杀掉它反而会把那些子进程留在后台。
}

module.exports = { Converter, detect }
