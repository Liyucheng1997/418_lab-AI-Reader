// 整本翻译（主进程）：把一本外文书译成一本独立的中文版 EPUB，放到原书旁边，和原书算同一本
//
// 步骤：先通读样本和目录，定下书名、文风和译名表（人名、地名、术语全书统一）→ 译目录 → 几批同时往后译 → 装回 EPUB。
// 译文按段落存盘，关掉、断网、额度用完都能从断点接着译；换“双语对照”版式不用重译。
// 扫描版 / 文字版 PDF 没有段落结构，先由“PDF 转 EPUB”的引擎转好，再从那本 EPUB 译。
const T = require('./epub-text.cjs')
const crypto = require('crypto')

const CONCURRENCY = 4
const RETRY_MS = 15 * 60 * 1000 // 额度用完后隔多久再试
const QUOTA = /usage limit|limit reached|hit your .{0,30}limit|limit .{0,20}resets|rate.?limit|too many requests|overloaded|quota|insufficient|\b(402|429|529)\b|额度|余额/i
const FATAL = /没有找到 Claude Code|还没登录|API Key|无法启动 Claude/ // 重试也没用，要用户处理
const keyOf = text => crypto.createHash('sha1').update(text).digest('base64url').slice(0, 14)
const norm = t => T.stripMarks(t).toLowerCase().replace(/[\s\p{P}]+/gu, '')
const sleep = ms => new Promise(r => setTimeout(r, ms))

class Quota extends Error {}
class Stopped extends Error {}

// 模型按“[[编号]] 译文”逐段输出 → 编号 → 译文
function parseNumbered(text) {
  const map = new Map()
  const re = /(?:^|\n)[ \t]*\[\[(\d+)\]\][ \t]*/g
  let m, prev = null
  while ((m = re.exec(text))) {
    if (prev) map.set(prev.n, text.slice(prev.end, m.index).trim())
    prev = { n: +m[1], end: re.lastIndex }
  }
  if (prev) map.set(prev.n, text.slice(prev.end).trim())
  return map
}

// ---------- 译名表的候选：全书反复出现的专名和术语 ----------
const STOP = new Set('the a an and or but if then than that this these those of in on at to for from by with without into over under as is are was were be been being it its he she they we you i his her their our your my him them us me not no nor so such can could will would shall should may might must do does did done have has had having there here where when which who whom whose what why how all any some each every both few more most other another same own only also just very too much many one two three first second new old great good little mr mrs ms dr said like see about after before again between through during against because while until upon within among chapter figure fig table section page part'.split(' '))
function candidates(texts) {
  const all = texts.join('\n')
  const names = new Map(), lower = new Map(), grams = new Map()
  const bump = (map, k) => map.set(k, (map.get(k) || 0) + 1)
  for (const m of all.matchAll(/(^|[\p{L}\p{N},;'’”)\]—-]\s+|[“"‘(—]|[.!?:]\s+|\n)((?:\p{Lu}[\p{L}'’-]+)(?:\s+(?:(?:of|the|de|von|van|der|la|le|du|di|da|del|und|y|et)\s+)?\p{Lu}[\p{L}'’-]+){0,4})/gu)) {
    const name = m[2].replace(/['’]s$/u, '')
    const midSentence = /[\p{L}\p{N},;]/u.test(m[1])
    if (/\s/.test(name) ? !STOP.has(name.split(/\s+/)[0].toLowerCase()) : midSentence) bump(names, name)
  }
  for (const m of all.matchAll(/(?<![\p{L}])\p{Ll}[\p{L}'’-]+/gu)) bump(lower, m[0])
  for (const m of all.matchAll(/[ァ-ヺー・]{3,}/g)) bump(names, m[0]) // 日文外来语、人名
  // 常见词组（技术书的术语）
  for (const line of texts) {
    const words = line.toLowerCase().match(/\p{Ll}[\p{L}-]+|[.,;:!?()]/gu) || []
    for (let i = 0; i < words.length; i++) for (const n of [2, 3]) {
      const g = words.slice(i, i + n)
      if (g.length === n && g.every(w => w.length > 2 && !STOP.has(w))) bump(grams, g.join(' '))
    }
  }
  const min = Math.max(2, Math.min(8, Math.round(all.length / 200000)))
  const top = (map, n, least, ok = () => true) => [...map].filter(([k, c]) => c >= least && ok(k, c)).sort((a, b) => b[1] - a[1]).slice(0, n)
  return {
    names: top(names, 170, min, (k, c) => /\s/.test(k) || (lower.get(k.toLowerCase()) || 0) < c),
    terms: top(grams, 90, min * 3),
  }
}

// ---------- 分批 ----------
// 批大一点上下文更连贯、更省额度，小一点几批能同时译、出错重来也便宜
function chunksOf(segs) {
  const out = []
  let cur = [], n = 0
  const push = () => { if (cur.length) out.push(cur); cur = []; n = 0 }
  for (const s of segs) {
    const dense = T.hanCount(s.plain) + (s.plain.match(/[\u3040-\u30ff\uac00-\ud7af]/g)?.length || 0) > s.plain.length / 3
    const w = s.text.length * (dense ? 2.2 : 1)
    const heading = /^h[1-3]$/.test(s.tag)
    if (n + w > 5500 || cur.length >= 60 || (n > 3000 && (heading || cur[0].file !== s.file))) push()
    cur.push(s)
    n += w
  }
  push()
  return out
}

class BookTranslator {
  // load(书 id) → EPUB 内容；deliver(job, 内容, 信息) → 登记到书库的那本书；epubOf(PDF 的 id) → 已经转好的 EPUB
  constructor({ store, load, deliver, epubOf, chat, convert, notify, done, retryMs = RETRY_MS }) {
    Object.assign(this, { store, load, deliver, epubOf, chat, convert, notify, done, retryMs })
    store.data.bookTranslations ||= {}
    this.active = null // 正在译的：{ job, ctrl }
    this.timer = null
  }

  get jobs() { return this.store.data.bookTranslations }

  list() { return Object.values(this.jobs).sort((a, b) => b.at - a.at) }

  changed(now) {
    if (now) { clearTimeout(this.tick); this.tick = null; this.store.save(); this.notify(this.list()); return }
    this.tick ||= setTimeout(() => { this.tick = null; this.store.save(); this.notify(this.list()) }, 500)
  }

  // 翻译之前看一眼：多少字、什么语言、以前译过多少
  async inspect(srcId) {
    const { segs, book } = T.extractBook(await this.load(srcId))
    const todo = uniq(segs)
    const cache = this.store.getBookTranslation(srcId)
    const chars = sum(todo)
    return {
      language: book.language, chars, calls: chunksOf(todo).length,
      done: chars ? sum(todo.filter(s => cache?.map?.[s.key])) / chars : 0, model: cache?.model || '',
      chinese: chars < sum(segs.filter(s => T.hasLetters(s.plain))) * 0.1,
    }
  }

  // o：{ bookId（用户点的那本）, srcId（要译的 EPUB；null = 先把 PDF 转成 EPUB）, title, author, members, model, layout, fresh }
  start(o) {
    const old = this.jobs[o.bookId]
    if (old && ['queued', 'running', 'converting'].includes(old.status)) throw new Error('这本书正在翻译')
    if (o.fresh && o.srcId) this.store.setBookTranslation(o.srcId, null)
    this.jobs[o.bookId] = {
      ...o, fresh: undefined, status: o.srcId ? 'queued' : 'converting', stage: 'prepare', at: Date.now(), done: 0, total: 0, elapsed: 0,
      left: 0, partial: false, delivered: 0, outId: null, message: '', error: '', pause: '',
    }
    const ready = !o.srcId && this.epubOf(o.bookId) // 以前转过的 PDF，可能一眨眼就转好了
    if (ready) return this.onConverted({ bookId: o.bookId, epubId: ready.id })
    this.changed(true)
    this.next()
  }

  // PDF 转好了：接着翻译它的 EPUB
  onConverted({ bookId, epubId, error }) {
    const job = this.jobs[bookId]
    if (job?.status !== 'converting') return
    if (error || !epubId) Object.assign(job, { status: 'error', error: 'PDF 没能转成 EPUB：' + (error || '未知错误') })
    else Object.assign(job, { status: 'queued', srcId: epubId, members: [...new Set([...job.members, epubId])] })
    this.changed(true)
    this.next()
  }

  async action(bookId, action) {
    const job = this.jobs[bookId]
    if (!job) return this.list()
    const mine = this.active?.job === job
    if (action === 'pause') {
      Object.assign(job, { status: 'paused', pause: 'user', message: '' })
      if (mine) this.active.ctrl.abort()
    } else if (action === 'resume') {
      Object.assign(job, { status: 'queued', pause: '', error: '', message: '', partial: false })
      if (!job.srcId) await this.reconvert(job)
    } else if (action === 'finish') { // 不等译完：没译到的地方先留原文，马上生成一本
      if (mine) return this.list()
      Object.assign(job, { status: 'queued', pause: '', error: '', message: '', partial: true })
    } else if (action === 'remove') { // 译好的段落留着，以后再译这本书会接着用
      delete this.jobs[bookId]
      if (mine) this.active.ctrl.abort()
    } else throw new Error('未知操作')
    this.changed(true)
    this.next()
    return this.list()
  }

  async reconvert(job) {
    const epub = this.epubOf(job.bookId)
    if (epub) { job.srcId = epub.id; job.members = [...new Set([...job.members, epub.id])]; return }
    job.status = 'converting'
    await this.convert(job.bookId)
  }

  // 启动后：上次没译完的接着译（自己暂停的不动）
  resumePending() {
    for (const job of this.list()) {
      if (job.status === 'running' || (job.status === 'paused' && job.pause === 'quota')) Object.assign(job, { status: 'queued', pause: '', message: '' })
      if (job.status === 'converting') {
        const epub = this.epubOf(job.bookId)
        if (epub) this.onConverted({ bookId: job.bookId, epubId: epub.id })
      }
    }
    this.next()
  }

  // 一次译一本（一本里几批同时译），其余排队
  next() {
    if (this.active) return
    const job = this.list().filter(j => j.status === 'queued').at(-1)
    if (!job) return
    const ctrl = new AbortController()
    this.active = { job, ctrl }
    const begun = Date.now(), before = job.elapsed || 0
    job.status = 'running'
    this.clock = () => { job.elapsed = before + (Date.now() - begun) / 1000 }
    this.run(job, ctrl.signal).catch(e => {
      if (e instanceof Stopped || ctrl.signal.aborted) return
      if (e instanceof Quota) {
        Object.assign(job, { status: 'paused', pause: 'quota', message: 'AI 额度用完了或正忙，会自动重试；译好的部分已保存' })
        this.timer = setTimeout(() => { if (job.pause === 'quota' && this.jobs[job.bookId] === job) this.action(job.bookId, 'resume') }, this.retryMs)
        this.timer.unref?.()
      } else {
        console.warn('整本翻译失败', job.title, e)
        Object.assign(job, { status: 'error', error: e.message || String(e) })
        this.done(job)
      }
    }).finally(() => {
      this.clock()
      this.active = null
      this.changed(true)
      if (job.pause !== 'quota') this.next() // 额度没了，换一本也一样，等着
    })
  }

  async run(job, signal) {
    this.changed(true)
    const buf = await this.load(job.srcId)
    const doc = T.extractBook(buf)
    const todo = uniq(doc.segs)
    if (!todo.length) throw new Error('这本书里没有可以翻译的文字（可能整本都是图片）')
    if (sum(todo) < sum(doc.segs.filter(s => T.hasLetters(s.plain))) * 0.1) throw new Error('这本书基本上都是中文，不用翻译')

    const cache = this.store.getBookTranslation(job.srcId) || {}
    cache.map ||= {}
    cache.model = job.model || ''
    let dirty = 0
    const save = force => { if (force || Date.now() - dirty > 3000) { dirty = Date.now(); this.store.setBookTranslation(job.srcId, cache) } }
    const doneChars = () => { job.rest = todo.filter(s => !cache.map[s.key]).length; return sum(todo.filter(s => cache.map[s.key])) }
    job.total = sum(todo)
    job.done = doneChars()

    try {
      if (!job.partial) {
        if (!cache.brief) {
          job.stage = 'prepare'
          this.changed()
          cache.brief = await this.brief(job, doc, todo, signal)
          save(true)
        }
        job.stage = 'translate'
        await this.translateAll(job, doc, todo, cache, signal, () => { save(); job.done = doneChars(); this.clock(); this.changed() })
      }
    } finally { if (Object.keys(cache.map).length) save(true) }

    job.stage = 'build'
    this.changed(true)
    const brief = cache.brief || {}
    const title = brief.title || job.title
    const { epub, kept, original } = T.buildBook(doc, s => cache.map[s.key], { title, author: brief.author, layout: job.layout })
    if (signal.aborted) throw new Stopped()
    // 阅读器“翻译对照”用的也是这份译文：看原书时直接显示，不再译一遍
    this.store.shareTranslations(job.srcId, todo.filter(s => cache.map[s.key]).map(s => [s.flat, T.stripMarks(cache.map[s.key])]))
    const out = await this.deliver(job, epub, { title, author: brief.author || '' })
    Object.assign(job, { status: 'done', outId: out.id, delivered: Date.now(), left: kept, original, done: doneChars(), message: '', titleZh: title })
    this.clock()
    this.done(job)
  }

  // 调一次 AI → 全文。额度、登录问题直接抛给上层；偶发错误重试两次
  async ask(job, system, content, signal) {
    for (let i = 0; ; i++) {
      if (signal.aborted) throw new Stopped()
      let text = ''
      try {
        await this.chat({ system, messages: [{ role: 'user', content }], subModel: job.model || undefined, noFallback: true }, t => { text += t }, signal)
        if (signal.aborted) throw new Stopped()
        return text.replace(/\n*（回答过长，已截断）$/, '\u0000')
      } catch (e) {
        if (e instanceof Stopped || signal.aborted) throw new Stopped()
        const msg = e?.message || String(e)
        if (FATAL.test(msg)) throw e
        if (/拒绝回答/.test(msg)) return ''
        if (QUOTA.test(msg)) throw new Quota(msg)
        if (i >= 2) throw e
        await sleep(3000 * (i + 1))
      }
    }
  }

  // 开译之前：定书名、文风、译名表
  async brief(job, doc, todo, signal) {
    const body = todo.filter(s => s.kind === 'text')
    const toc = [...new Set(doc.segs.filter(s => s.kind !== 'text' && !s.skip).map(s => s.plain))].slice(0, 200)
    const { names, terms } = candidates(body.map(s => s.plain))
    const sample = (at, n) => { let t = ''; for (let i = Math.floor(body.length * at); i < body.length && t.length < n; i++) t += body[i].plain + '\n'; return t.slice(0, n) }
    const system = [
      '你是资深译者兼责任编辑，正准备把一本外文书完整译成简体中文。先通读下面的资料，为全书定下译名和文风，之后几位译者会照着它分头翻译。',
      '只输出一个 JSON 对象，不要别的文字：',
      '{"title":"中文书名（有通行中译本就用通行书名；不带书名号）","author":"作者中文名（多位用顿号隔开）","from":"原文语言，如 英文","about":"一两句话：这是什么书、讲什么","style":"两三句话：译文该用什么样的文风、语气、人称，有什么特别要注意的","glossary":[["原文","译名",0]]}',
      'glossary 收录全书会反复出现、必须统一译法的人名、地名、机构、作品名和专业术语，80~160 条（短的书可以少些）；有通行译名的用通行译名；“全书高频专名 / 词组”里不需要统一的普通词不用收。每条第三项是 1 或 0：1 表示读者需要看到原文（学术、技术、纪实类书里的重要人名和核心术语），全书第一次出现时会括注原文；普通词、中学大学里就学过的常识词（如多项式、约束）、常见地名、小说和故事里的人名地名一律填 0。填 1 的全书不超过 40 条。',
    ].join('\n')
    const content = [
      `书名：${doc.book.title || job.title}`, `作者：${doc.book.author || job.author || '（未知）'}`,
      toc.length && `目录：\n${toc.join('\n').slice(0, 7000)}`,
      names.length && `全书高频专名（出现次数）：\n${names.map(([k, n]) => `${k} ${n}`).join('、')}`,
      terms.length && `全书高频词组（出现次数）：\n${terms.map(([k, n]) => `${k} ${n}`).join('、')}`,
      `开头：\n${sample(0, 4500)}`, body.length > 60 && `中段：\n${sample(0.45, 2500)}`, body.length > 60 && `后段：\n${sample(0.8, 2000)}`,
    ].filter(Boolean).join('\n\n')
    for (let i = 0; i < 2; i++) {
      const text = await this.ask(job, system, content, signal)
      try {
        const b = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1))
        const clean = x => typeof x === 'string' ? x.replace(/[《》]/g, '').trim() : ''
        return {
          title: T.hanCount(clean(b.title)) ? clean(b.title) : '', author: T.hanCount(clean(b.author)) ? clean(b.author) : '',
          from: clean(b.from), about: clean(b.about), style: clean(b.style),
          glossary: (Array.isArray(b.glossary) ? b.glossary : []).filter(g => Array.isArray(g) && g[0] && g[1]).map(g => [String(g[0]).trim(), String(g[1]).trim(), g[2] === 1 ? 1 : 0]).slice(0, 300),
        }
      } catch {}
    }
    return { title: '', author: '', from: '', about: '', style: '', glossary: [] } // 定不出来也能译，只是译名靠模型自己统一
  }

  async translateAll(job, doc, todo, cache, signal, progress) {
    const { map, brief } = cache
    // 译名第一次在正文里出现时括注原文，之后不再注（几批同时译，模型自己不知道是不是第一次）
    const text = todo.filter(s => s.kind === 'text' && s.plain.length > 90)
    let notes = 0
    const glossary = brief.glossary.map(([from, to, note]) => {
      const re = termRe(from)
      return { from, to, re, first: note && ++notes <= 50 && !to.includes(from) ? text.find(s => re.test(s.plain)) : null }
    })
    const system = [
      `你是资深译者，正在把《${brief.title || job.title}》${job.author ? `（${job.author}）` : ''}从${brief.from || '外文'}完整译成简体中文，译文直接供中文读者阅读，不再对照原文。`,
      brief.about && `关于这本书：${brief.about}`,
      brief.style && `文风：${brief.style}`,
      '翻译要求：',
      '1. 忠实、完整：逐段翻译，不漏译、不概括、不添加解释或评论。',
      '2. 读起来像中文原创的出版物：按中文的语序和节奏重新组织句子，长定语拆开说，少用被动句，避免“的”字堆叠和“当……的时候”“对于……来说”这类翻译腔；对话要像真人说话，习语译出意思而不是字面。',
      '3. 人名、地名、术语严格按给出的译名表；表里标了“括注”的，在译名后用括号注一次原文，其余一律不注。表里没有的专名用通行译名。',
      '4. 用中文全角标点，引语用“”‘’，书名和作品名用《》；图、表、公式的编号译成“图 4.1”“表 2.3”“式 (5)”；数字、单位、公式、变量、代码、网址照原样。',
      '5. 参考文献条目和引文出处保留原文，只译其中说明性的文字。',
      '6. 原文里的 <1>…</1> 是格式标记，<2/> 是图片、公式或注释号，后面引号里的是它的内容提示：译文里必须原样保留每一个标记，放在意思对应的位置，标记里的引号提示不用抄。不要增加、删除或改动编号。',
      '格式：输入每段以“[[编号]]”开头，按“[[编号]] 译文”逐段输出，编号和顺序不变，不合并、不拆分段落，不输出其他任何内容。',
    ].filter(Boolean).join('\n')

    const heads = new Map() // 目录里译过的标题：正文里的同一个标题直接用
    const learn = () => { for (const s of todo) if (s.kind !== 'text' && map[s.key]) heads.set(norm(s.text), T.stripMarks(map[s.key])) }

    let useless = 0
    const translate = async (segs, before) => {
      const own = segs.map(s => s.plain).join('\n')
      const used = glossary.filter(g => g.re.test(own))
      const titles = segs.map((s, i) => /^h\d$/.test(s.tag) ? i + 1 : 0).filter(Boolean)
      const content = [
        used.length && `译名表：\n${used.map(g => `${g.from} = ${g.to}${segs.includes(g.first) ? '（括注）' : ''}`).join('\n')}`,
        segs[0].kind !== 'text' && '下面是全书的目录，逐条译成简洁的标题。',
        titles.length && segs[0].kind === 'text' && `第 ${titles.join('、')} 段是标题。${[...new Set(segs.filter(s => /^h\d$/.test(s.tag)).map(s => near(heads, s)).filter(Boolean))].map(t => `\n目录里译作：${t}`).join('')}`,
        before && `上文（只供衔接，不要翻译或输出）：\n${before}`,
        '要翻译的内容：',
        segs.map((s, i) => `[[${i + 1}]] ${s.text}`).join('\n\n'),
      ].filter(Boolean).join('\n\n')
      const answer = await this.ask(job, system, content, signal)
      const got = parseNumbered(answer)
      if (answer.endsWith('\u0000')) got.delete(Math.max(...got.keys())) // 被截断的最后一段不要
      return segs.map((s, i) => got.get(i + 1)?.replace(/\s*\n\s*/g, '').trim() || '')
    }

    const work = async (segs, before) => {
      let rest = segs
      // 第一遍整批译；漏译、丢了标记的挑出来再译一遍；还不行就一段一段来
      for (let round = 0; round < 3 && rest.length; round++) {
        const groups = round < 2 ? [rest] : rest.map(s => [s])
        const again = []
        for (const g of groups) {
          const out = await translate(g, before)
          useless = out.some(Boolean) ? 0 : useless + 1
          if (useless >= 12) throw new Error('AI 连续多次没有按要求返回译文，请换一个模型再试')
          g.forEach((s, i) => {
            const bad = T.defect(s, out[i])
            // 原样返回的：参考文献本来就该保留原文；别的单独问过一遍还是这样（图注出处、一串专名），也按保留原文算，不然永远译不完
            if (bad === 'untranslated' && (T.isCitation(s.plain) || round === 2)) { map[s.key] = T.hanCount(out[i]) ? out[i] : s.text; return }
            // 有小毛病的先存着，下一遍译得好再替换
            if (!bad || (bad !== 'empty' && bad !== 'untranslated' && !map[s.key])) map[s.key] = out[i]
            if (bad) again.push(s)
          })
          progress()
        }
        rest = again
      }
    }

    // 目录先译，正文标题跟着目录走
    const toc = todo.filter(s => s.kind !== 'text' && !map[s.key])
    for (const c of chunksOf(toc)) await work(c, '')
    learn()
    for (const s of todo) {
      if (s.kind === 'text' && !map[s.key] && !s.parts.length && /^h\d$/.test(s.tag) && heads.has(norm(s.text))) map[s.key] = heads.get(norm(s.text))
    }
    progress()

    const pending = todo.filter(s => s.kind === 'text' && !map[s.key])
    const at = new Map(todo.map((s, i) => [s, i]))
    const queue = chunksOf(pending)
    let failed = null
    const worker = async () => {
      for (let c; !failed && !signal.aborted && (c = queue.shift());) {
        const prev = todo[at.get(c[0]) - 1]
        const before = prev?.kind === 'text' && prev.file === c[0].file ? T.stripMarks(map[prev.key] || prev.text).slice(-400) : ''
        try { await work(c, before) } catch (e) { failed ||= e }
      }
    }
    await Promise.all(Array.from({ length: CONCURRENCY }, worker))
    if (signal.aborted) throw new Stopped()
    if (failed) throw failed
  }
}

// 同样的文字只译一次
function uniq(segs) {
  const seen = new Set()
  const out = []
  for (const s of segs) {
    if (s.skip) continue
    s.key = keyOf(s.text)
    if (!seen.has(s.key)) { seen.add(s.key); out.push(s) }
  }
  return out
}
const sum = segs => segs.reduce((n, s) => n + s.plain.length, 0)
const termRe = t => {
  const body = t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+')
  return /\p{Script=Latin}|\p{Script=Cyrillic}|\p{Script=Greek}/u.test(t) ? new RegExp(`(?<![\\p{L}])${body}(?:s|es)?(?![\\p{L}])`, /^\p{Ll}/u.test(t) ? 'iu' : 'u') : new RegExp(body, 'u')
}
// 正文标题和目录条目写法略有不同（“1 The Start” / “The Start”）
function near(heads, s) {
  const k = norm(s.text)
  if (heads.has(k)) return heads.get(k)
  if (k.length < 6) return ''
  for (const [h, zh] of heads) if (h.length >= 6 && (h.endsWith(k) || k.endsWith(h))) return zh
  return ''
}

module.exports = { BookTranslator, candidates, chunksOf, parseNumbered, uniq }
