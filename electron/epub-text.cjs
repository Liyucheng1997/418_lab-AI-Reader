// 整本翻译的“拆”和“装”：把 EPUB 里的每一段文字取出来，译好后原位放回去。
// 直接在 XHTML 源码上按位置改写，不经过 DOM：标签、图片、公式、脚注、页码锚点、样式一个字节都不动，只换文字。
//
// 段落里的行内标签用编号占位符交给模型：
//   成对的（斜体、链接…）  <1>文字</1>
//   整个保留的（图片、公式、注释号、锚点）  <2/>
const path = require('path')
const { readZip, unpack, pack, writeZip } = require('./zip.cjs')

// ---------- 实体 ----------
const LATIN1 = 'nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml'.split(' ')
const GREEK = 'Alpha Beta Gamma Delta Epsilon Zeta Eta Theta Iota Kappa Lambda Mu Nu Xi Omicron Pi Rho - Sigma Tau Upsilon Phi Chi Psi Omega'.split(' ')
const ENT = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'",
  mdash: '—', ndash: '–', lsquo: '‘', rsquo: '’', sbquo: '‚', ldquo: '“', rdquo: '”', bdquo: '„', hellip: '…', bull: '•',
  dagger: '†', Dagger: '‡', permil: '‰', lsaquo: '‹', rsaquo: '›', prime: '′', Prime: '″', euro: '€', trade: '™',
  OElig: 'Œ', oelig: 'œ', Scaron: 'Š', scaron: 'š', Yuml: 'Ÿ', fnof: 'ƒ', circ: 'ˆ', tilde: '˜',
  ensp: ' ', emsp: ' ', thinsp: ' ', zwnj: '', zwj: '', lrm: '', rlm: '', sigmaf: 'ς',
  larr: '←', uarr: '↑', rarr: '→', darr: '↓', harr: '↔', minus: '−', infin: '∞', ne: '≠', le: '≤', ge: '≥', asymp: '≈', equiv: '≡',
  sum: '∑', prod: '∏', radic: '√', int: '∫', part: '∂', nabla: '∇', isin: '∈', cap: '∩', cup: '∪', sub: '⊂', sup: '⊃', forall: '∀', exist: '∃', empty: '∅', loz: '◊',
}
LATIN1.forEach((n, i) => { ENT[n] = String.fromCharCode(160 + i) })
GREEK.forEach((n, i) => {
  if (n === '-') return
  ENT[n] = String.fromCharCode(913 + i)
  ENT[n.toLowerCase()] = String.fromCharCode(945 + i)
})
const decode = s => s.replace(/&(?:#x([\da-f]+)|#(\d+)|(\w+));/gi, (m, hex, dec, name) => {
  if (name) return Object.hasOwn(ENT, name) ? ENT[name] : m
  try { return String.fromCodePoint(hex ? parseInt(hex, 16) : +dec) } catch { return '' }
})
const escapeText = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const tidy = s => s.replace(/[\s\u00a0]+/g, ' ')

// ---------- 文字判断 ----------
const hasLetters = t => /\p{L}/u.test(t)
const hanCount = t => t.match(/\p{Script=Han}/gu)?.length || 0
const letterCount = t => t.match(/\p{L}/gu)?.length || 0
const isKanaHangul = t => /[\u3040-\u30ff\uac00-\ud7af]/.test(t)
const isChinese = t => !isKanaHangul(t) && hanCount(t) > 0 && hanCount(t) / letterCount(t) > 0.5
// 不用译：没有文字、单个字母、罗马数字 / 编号、网址邮箱、本来就是中文
const skipText = t => !hasLetters(t) || letterCount(t) < 2 || /^[\divxlc\s.,:;()[\]–—-]+$/i.test(t) && !/^(mix|mild|civic|civil|vivid|ill|dim|mid|lid|did)$/i.test(t.trim())
  || /^\s*(https?:\/\/|www\.)?\S+\.\S+\s*$/i.test(t) && /[/@]|www\.|\.(com|org|net|edu)\b/i.test(t) || isChinese(t)

// ---------- 拆标签 ----------
const TOKEN = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<![^>]*>|<(\/?)([a-zA-Z][\w:.-]*)((?:"[^"]*"|'[^']*'|[^'"<>])*)>/g
const BLOCK = new Set('html body div p section article aside header footer main nav ul ol li dl dt dd h1 h2 h3 h4 h5 h6 blockquote figure figcaption table thead tbody tfoot tr td th caption colgroup col hr address center pre form fieldset legend details summary hgroup head title meta link base'.split(' '))
const VOID = new Set('br img hr meta link col input wbr area base source track embed param'.split(' '))
const OPAQUE = new Set('script style svg math code audio video object iframe pre head textarea select button template'.split(' ')) // 里面的内容整个不动
const DROP = new Set(['rt', 'rp', 'rtc']) // 日文注音：译文里用不着
const UNWRAP = new Set(['ruby', 'rb', 'wbr'])
const local = name => name.slice(name.indexOf(':') + 1).toLowerCase()
const attrOf = (raw, name) => { const m = raw.match(new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, 'i')); return m ? m[2] ?? m[3] : null }

// → [{ type: text | open | close | void | opaque | drop | other, name, start, end, mate }]
function tokenize(src) {
  const out = []
  let last = 0, m
  const text = to => { if (to > last) out.push({ type: 'text', start: last, end: to }) }
  TOKEN.lastIndex = 0
  while ((m = TOKEN.exec(src))) {
    const start = m.index
    let end = TOKEN.lastIndex
    if (!m[2]) {
      text(start)
      out.push({ type: m[0].startsWith('<![CDATA[') ? 'opaque' : 'other', name: '', start, end })
      last = end
      continue
    }
    const name = local(m[2])
    const selfClosed = /\/\s*$/.test(m[3])
    text(start)
    if (!m[1] && !selfClosed && !VOID.has(name) && (OPAQUE.has(name) || DROP.has(name))) {
      // 找到配对的结束标签，整个跳过
      const re = new RegExp(`<(/?)${m[2].replace(/[.]/g, '\\.')}(?=[\\s/>])((?:"[^"]*"|'[^']*'|[^'"<>])*)>`, 'gi')
      re.lastIndex = end
      let depth = 1, k
      while (depth && (k = re.exec(src))) {
        if (k[1]) depth--
        else if (!/\/\s*$/.test(k[2])) depth++
      }
      if (!depth) end = re.lastIndex
      out.push({ type: DROP.has(name) ? 'drop' : 'opaque', name, start, end })
      TOKEN.lastIndex = last = end
      continue
    }
    out.push({ type: selfClosed || VOID.has(name) ? 'void' : m[1] ? 'close' : 'open', name, start, end })
    last = end
  }
  text(src.length)
  return out
}

// 配对标签，并找出“边界”：块级标签，以及里面套着块级标签的行内标签（如 <a><div>…</div></a>）
function markup(src, everyTagIsBlock) {
  const tokens = tokenize(src)
  const stack = []
  for (const t of tokens) {
    if (t.type === 'text' || t.type === 'other' || t.type === 'drop') continue
    const block = everyTagIsBlock || BLOCK.has(t.name)
    if (block) {
      t.edge = true
      for (const o of stack) o.edge = true
    }
    if (t.type === 'open') stack.push(t)
    else if (t.type === 'close') {
      const i = stack.findLastIndex(o => o.name === t.name)
      if (i < 0) { t.edge = true; continue }
      for (const o of stack.splice(i + 1)) o.edge = true // 没闭合的
      const o = stack.pop()
      o.mate = t
      t.mate = o
    }
  }
  for (const o of stack) o.edge = true
  for (const t of tokens) if (t.type === 'close' && t.mate?.edge) t.edge = true
  return tokens
}

const MAX_RUN = 1800 // 整章挤在一个块里、只用 <br> 换行的书：从换行处断开

/**
 * 取出一个 XHTML 文件里要译的段落。
 * → [{ start, end（在源码里的范围）, tag, text（带占位符）, plain, parts: [{ id, kind: 'pair' | 'atom', … }], skip }]
 */
function extract(src, { ncx = false } = {}) {
  const tokens = markup(src, ncx)
  const segs = []
  const blocks = [] // 所在的块级标签
  let run = []
  const flush = () => {
    if (run.length) {
      const long = run.reduce((n, t) => n + (t.type === 'text' ? t.end - t.start : 0), 0) > MAX_RUN
      let part = [], depth = 0
      for (const t of run) {
        if (long && t.name === 'br' && !depth) { add(part); part = []; continue }
        if (t.type === 'open') depth++
        else if (t.type === 'close') depth--
        part.push(t)
      }
      add(part)
    }
    run = []
  }
  const add = part => {
    const s = segment(src, part)
    if (s) segs.push({ ...s, tag: blocks.at(-1) || '' })
  }
  for (const t of tokens) {
    if (!t.edge) { if (t.type !== 'other') run.push(t); else if (run.length) run.push({ ...t, type: 'opaque' }); continue }
    flush()
    if (t.type === 'open') blocks.push(t.name)
    else if (t.type === 'close') { const i = blocks.lastIndexOf(t.name); if (i >= 0) blocks.length = i }
  }
  flush()
  return segs
}

function segment(src, run) {
  const raw = t => src.slice(t.start, t.end)
  const textOf = list => tidy(list.map(t => t.type === 'text' ? decode(raw(t)) : t.name === 'br' ? ' ' : '').join(''))
  let list = run.filter(t => t.type !== 'text' || t.end > t.start)
  const blank = t => t.type === 'text' && !tidy(decode(raw(t))).trim()
  const inside = (a, b) => list.slice(list.indexOf(a) + 1, list.indexOf(b))
  // 公式、行内图片（很多书的公式是图片）是句子的一部分，在段首段尾也要给模型，译文的语序才排得对
  const loose = t => t.type === 'drop' || (t.type === 'void' || t.type === 'opaque') && !['math', 'code', 'svg', 'img'].includes(t.name)
  // 两头的空白、锚点、换行不用给模型看；整段套着的一层标签（<p><span>…</span></p>）也留在外面
  for (let moved = true; moved && list.length;) {
    moved = false
    const first = list[0], last = list.at(-1)
    if (blank(first) || loose(first)) { list.shift(); moved = true; continue }
    if (blank(last) || loose(last)) { list.pop(); moved = true; continue }
    if (first.type === 'open' && first.mate === last) { list = list.slice(1, -1); moved = true; continue }
    if (first.type === 'open' && !/[\p{L}\p{N}]/u.test(textOf(inside(first, first.mate))) && !inside(first, first.mate).some(t => ['void', 'opaque'].includes(t.type) && !loose(t))) {
      list = list.slice(list.indexOf(first.mate) + 1)
      moved = true
    }
  }
  if (!list.length) return null

  // 逐个标签决定怎么表示
  const parts = []
  const role = new Map() // token → part | 'gone'
  for (let i = 0; i < list.length; i++) {
    const t = list[i]
    if (t.type !== 'open' || role.has(t)) continue
    const body = inside(t, t.mate)
    const words = textOf(body)
    if (UNWRAP.has(t.name) || splitsWord(list, t, textOf)) { role.set(t, 'gone'); role.set(t.mate, 'gone'); continue }
    // 注释号 [12]、*：整个保留；空标签（锚点）也是
    const link = t.name === 'a' || body.some(x => x.name === 'a')
    if (!words.trim() && !body.some(x => x.type === 'opaque' || x.type === 'void') || (link && !hasLetters(words) && words.trim().length <= 8)) {
      const part = { kind: 'atom', html: src.slice(t.start, t.mate.end), note: !!words.trim() }
      parts.push(part)
      role.set(t, part)
      for (const x of [...body, t.mate]) role.set(x, 'gone')
      continue
    }
    // 公式里的变量（带上下标的 Fy、单个斜体字母）：当成一个整体，免得模型把上下标拆散
    const compact = words.trim()
    const variable = compact.length <= 12 && !/\s/.test(compact) && !isChinese(compact) && body.some(x => x.name === 'sub' || x.name === 'sup')
      || compact.length === 1 && ['i', 'em', 'var'].includes(t.name) && !/^[aio]$/i.test(compact)
    if (variable && !link) {
      const part = { kind: 'atom', html: src.slice(t.start, t.mate.end), hint: compact, name: t.name }
      parts.push(part)
      role.set(t, part)
      for (const x of [...body, t.mate]) role.set(x, 'gone')
      continue
    }
    const part = { kind: 'pair', open: raw(t), close: raw(t.mate), name: t.name }
    parts.push(part)
    role.set(t, part)
    role.set(t.mate, part)
  }
  let text = '', plain = '', n = 0
  for (const t of list) {
    const r = role.get(t)
    if (r === 'gone' || t.type === 'drop' || UNWRAP.has(t.name)) continue
    if (t.type === 'text') {
      const s = decode(raw(t))
      plain += s
      text += s.replace(/<(?=[\d/])/g, '&lt;')
    } else if (r?.kind === 'pair') {
      if (t.type === 'open') r.id = ++n
      text += t.type === 'open' ? `<${r.id}>` : `</${r.id}>`
    } else if (r?.kind === 'atom') {
      r.id = ++n
      text += r.hint ? `<${r.id} "${r.hint.replace(/[<>"]/g, ' ')}"/>` : `<${r.id}/>`
      if (r.hint) plain += r.hint
    } else {
      const part = { kind: 'atom', id: ++n, html: raw(t), br: t.name === 'br' }
      parts.push(part)
      if (t.name === 'br') plain += ' '
      // 公式给模型看一眼 TeX，才知道句子在说什么
      const tex = t.name === 'math' ? attrOf(raw(t).slice(0, 2000), 'alttext') : t.name === 'code' ? raw(t).replace(/<[^>]*>/g, '') : ''
      const hint = tex ? tidy(decode(tex)).replace(/[<>"]/g, ' ').trim().slice(0, 48) : ''
      if (hint) part.hint = hint
      text += hint ? `<${part.id} "${hint}"/>` : `<${part.id}/>`
    }
  }
  text = tidy(text).trim()
  plain = tidy(plain).trim()
  if (!plain) return null
  return { start: list[0].start, end: list.at(-1).end, text, plain, parts: parts.sort((a, b) => a.id - b.id), skip: skipText(plain), flat: flatText(src.slice(list[0].start, list.at(-1).end)) }
}
// 和浏览器的 textContent 一样的文字（含注释号，换行标签不算空格）：阅读器按它找译文
const flatText = html => tidy(decode(html.replace(/<!--[\s\S]*?-->|<[^>]*>/g, ''))).trim()

// 首字下沉、小型大写会把一个词拆在标签两边（<span>T</span>he）：译成中文后没有意义，去掉这层标签
function splitsWord(list, t, textOf) {
  if (['a', 'sup', 'sub'].includes(t.name)) return false
  const i = list.indexOf(t), j = list.indexOf(t.mate)
  const edge = (k, step) => { while (list[k] && list[k].type !== 'text') { if (list[k].type !== 'open' && list[k].type !== 'close') return ''; k += step } return list[k] ? textOf([list[k]]) : '' }
  const latin = c => !!c && /[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}]/u.test(c)
  const before = edge(i - 1, -1).at(-1), after = edge(j + 1, 1)[0]
  const inner = textOf(list.slice(i + 1, j))
  return latin(before) && latin(inner[0]) || latin(inner.at(-1)) && latin(after)
}

// ---------- 装回去 ----------
const TAG = /<(\/?)(\d+)(?:\s[^<>]*?|:[^<>]*?)?\s*(\/?)>/g

// 译文里的占位符 → 原来的标签。→ { html, missing: 没用上的占位符 }
function rebuild(seg, text) {
  const byId = new Map(seg.parts.map(p => [p.id, p]))
  const items = []
  let last = 0, m
  TAG.lastIndex = 0
  while ((m = TAG.exec(text))) {
    if (m.index > last) items.push({ text: text.slice(last, m.index) })
    last = TAG.lastIndex
    const part = byId.get(+m[2])
    if (part) items.push({ part, close: !!m[1], self: !!m[3] })
  }
  if (last < text.length) items.push({ text: text.slice(last) })
  // 先配对：没闭合的、交叉的、重复的标签去掉，保证结果仍是合法的 XHTML
  const used = new Set(), stack = []
  for (const it of items) {
    if (!it.part) continue
    // 变量、公式可以重复出现（中文常要把主语再说一遍）；图片、注释号、锚点只能有一个
    if (it.part.kind === 'atom') { it.ok = !it.close && (!used.has(it.part) || !!it.part.hint && !/\sid\s*=/.test(it.part.html)); used.add(it.part); continue }
    if (it.self) continue
    if (!it.close) { if (!used.has(it.part) && !stack.some(s => s.part === it.part)) stack.push(it); continue }
    const i = stack.findLastIndex(s => s.part === it.part)
    if (i < 0) continue
    stack.length = i + 1
    const o = stack.pop()
    o.ok = it.ok = true
    used.add(it.part)
  }
  let html = ''
  for (const it of items) {
    if (it.text != null) html += escapeText(it.text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'))
    else if (it.ok) html += it.part.kind === 'atom' ? it.part.html : it.close ? it.part.close : it.part.open
  }
  // 同一个变量用了别处的编号，或直接写成了文字，不算漏
  const said = p => p.hint && (text.replace(TAG, '').includes(p.hint) || [...used].some(u => u.html === p.html))
  const missing = seg.parts.filter(p => !used.has(p) && !said(p))
  // 漏掉的图片、公式、注释号补在段末；漏掉的带 id 的标签留一个锚点（目录、注释会跳到它）
  for (const p of missing) {
    if (p.kind === 'atom') { if (!p.br) html += p.html; continue }
    const id = attrOf(p.open, 'id')
    if (id) html = `<span id="${id}"></span>` + html
  }
  return { html, missing }
}

const stripMarks = t => tidy(t.replace(TAG, '').replace(/&lt;/g, '<')).trim()

// 参考文献条目：有年份，再加上作者缩写、卷期页码、出版社之类。按出版惯例保留原文，不算漏译
const CITE_WORD = /\b(vol|vols|no|pp|eds?|edn|edition|trans|proc|proceedings|conf|conference|journal|transactions|symposium|press|publish\w*|wiley|springer|elsevier|mcgraw|prentice|isbn|doi|report|thesis|circular|regulations)\b/i
const CITE_AUTHOR = /(^|[\s\].])(\p{Lu}\.[ -]?){1,3}\p{Lu}\p{L}+|^\W*\d*\W*\p{Lu}[\p{L}'’-]+,? \p{Lu}\b/u // J. F. Lindsay；Dorf R C
const isCitation = t => t.length < 700 && /\b(1[89]|20)\d\d\b/.test(t) && (CITE_WORD.test(t) || CITE_AUTHOR.test(t))
const ACRONYM = /\b[A-Z][A-Z\d./-]*s?\b/g // 缩写在译文里本来就照写，判断漏译时不算

// 译文有没有明显的问题 → 原因；没有返回 ''
function defect(seg, text) {
  const plain = stripMarks(text || '')
  if (!plain) return 'empty'
  const n = seg.plain.length
  if (n > 40 && letterCount(seg.plain) > 30 && hanCount(plain) / (letterCount(plain.replace(ACRONYM, '')) || 1) < 0.15) return 'untranslated'
  if (n > 200 && plain.length < n * (isKanaHangul(seg.plain) || hanCount(seg.plain) > n / 3 ? 0.35 : 0.13)) return 'short'
  const { missing } = rebuild(seg, text)
  if (missing.some(p => p.kind === 'atom' && !p.br || p.name === 'a')) return 'marks'
  return ''
}

// ---------- EPUB 结构 ----------
const resolve = (base, href) => path.posix.normalize(path.posix.join(path.posix.dirname(base), decodeURIComponent(decode(href).split('#')[0])))
const toText = buf => {
  if (buf[0] === 0xff && buf[1] === 0xfe) return new TextDecoder('utf-16le').decode(buf)
  if (buf[0] === 0xfe && buf[1] === 0xff) return new TextDecoder('utf-16be').decode(buf)
  const enc = buf.toString('latin1', 0, 200).match(/<\?xml[^>]*encoding=["']([\w-]+)/i)?.[1] || 'utf-8'
  try { return new TextDecoder(enc).decode(buf) } catch { return buf.toString('utf8') }
}

function openEpub(buf) {
  const zip = readZip(buf)
  const read = name => { const e = zip.get(name); return e ? toText(unpack(e)) : null }
  const container = read('META-INF/container.xml')
  const opfPath = container && decode(container.match(/<(?:\w+:)?rootfile\b[^>]*?full-path\s*=\s*["']([^"']+)/i)?.[1] || '')
  const opf = opfPath && read(opfPath)
  if (!opf) throw new Error('这本 EPUB 缺少目录信息，打不开')
  const items = new Map()
  for (const [raw] of opf.matchAll(/<(?:\w+:)?item\s[^>]*>/gi)) {
    const id = attrOf(raw, 'id'), href = attrOf(raw, 'href')
    if (id && href) items.set(id, { id, file: resolve(opfPath, href), type: attrOf(raw, 'media-type') || '', props: attrOf(raw, 'properties') || '' })
  }
  const spine = [...opf.matchAll(/<(?:\w+:)?itemref\s[^>]*>/gi)].map(([raw]) => items.get(attrOf(raw, 'idref'))).filter(i => i && zip.has(i.file))
  if (!spine.length) throw new Error('这本 EPUB 里没有正文')
  // 有版权加密（DRM）的书，正文本身是密文；只混淆了字体的不影响
  const enc = read('META-INF/encryption.xml')
  if (enc) {
    const locked = new Set([...enc.matchAll(/CipherReference[^>]*URI\s*=\s*["']([^"']+)/gi)].map(m => decodeURIComponent(decode(m[1]))))
    if (spine.some(i => locked.has(i.file))) throw new Error('这本 EPUB 有版权加密（DRM），读不到正文，没法翻译')
  }
  const all = [...items.values()]
  const nav = all.find(i => /\bnav\b/.test(i.props) && zip.has(i.file))
  const ncx = all.find(i => (i.type === 'application/x-dtbncx+xml' || /\.ncx$/i.test(i.file)) && zip.has(i.file))
  const meta = tag => { const m = opf.match(new RegExp(`<dc:${tag}\\b[^>]*>([\\s\\S]*?)</dc:${tag}>`, 'i')); return m ? tidy(decode(m[1].replace(/<[^>]*>/g, ''))).trim() : '' }
  return { zip, read, opf, opfPath, spine, nav, ncx, title: meta('title'), author: meta('creator'), language: meta('language') }
}

// 索引、参考文献不译（按中文出版的惯例保留原文，译了反而没法检索），标题照译
const BACK = /^(index|general index|subject index|name index|author index|bibliography|(selected |further |general )?(bibliography|references?|readings?)|works cited|literature cited|literaturverzeichnis|bibliographie|références|bibliografía|referencias|bibliografia|register|sachregister|索引|参考文献|参考資料)$/i
const LEVEL = { h1: 1, h2: 2, h3: 3, h4: 4, h5: 5, h6: 6 }

/**
 * 整本书 → { book, files: [{ file, src, segs }], segs（按阅读顺序；目录在最前） }
 */
function extractBook(buf) {
  const book = openEpub(buf)
  const files = []
  const seen = new Set()
  const add = (item, kind) => {
    if (!item || seen.has(item.file)) return
    seen.add(item.file)
    const src = book.read(item.file)
    if (src == null) return
    files.push({ file: item.file, kind, src, segs: extract(src, { ncx: kind === 'ncx' }) })
  }
  add(book.nav, 'nav')
  add(book.ncx, 'ncx')
  for (const item of book.spine) if (/html|xml/i.test(item.type) && !/svg/i.test(item.type)) add(item, 'text')
  let back = 0 // 正处在索引 / 参考文献里：它的标题级别
  for (const f of files) {
    if (f.kind !== 'text') continue
    if (/epub:type\s*=\s*["'][^"']*\b(index|bibliography)\b/i.test(f.src.slice(0, 4000))) for (const s of f.segs) if (!LEVEL[s.tag]) s.skip = true
    for (const s of f.segs) {
      const level = LEVEL[s.tag]
      if (level) {
        if (BACK.test(s.plain.replace(/^[\divxlc]+[.\s]+/i, '').trim())) back = level
        else if (back && level <= back && letterCount(s.plain) > 2) back = 0
      } else if (back) s.skip = true
    }
  }
  return { book, files, segs: files.flatMap(f => f.segs.map(s => Object.assign(s, { file: f.file, kind: f.kind }))) }
}

const CSS_NAME = 'air-translated.css'
const CSS = `/* AI Reader 整本翻译 */
@font-face { font-family: "AirKai"; font-style: italic; src: local("KaiTi"), local("楷体"), local("STKaiti"), local("Kaiti SC"); unicode-range: U+2E80-9FFF, U+F900-FAFF, U+FF00-FFEF; }
html, body { writing-mode: horizontal-tb !important; -webkit-writing-mode: horizontal-tb !important; -epub-writing-mode: horizontal-tb !important; direction: ltr !important; }
/* 中文没有斜体：强调用楷体（把楷体登记成“斜体”字形，浏览器就不会再硬拉斜），夹着的西文仍是斜体 */
html body em, html body i, html body cite, html body dfn { font-family: "AirKai", "Times New Roman", serif !important; }
.air-src { display: block; margin-top: 0.35em; font-size: 0.86em; line-height: 1.55; opacity: 0.62; font-weight: normal; text-indent: 0; }
`

/**
 * 用译文装出一本新的 EPUB。
 * translate(seg) → 译文（带占位符）；没有就保留原文，计入 kept；等于 seg.text 表示本来就该保留原文（参考文献等），计入 original
 * layout：'zh' 纯中文 | 'bi' 每段中文下面附原文
 */
function buildBook({ book, files }, translate, { title, author, layout = 'zh', lang = 'zh-CN' }) {
  const zip = new Map(book.zip)
  const cssPath = path.posix.join(path.posix.dirname(book.opfPath), CSS_NAME)
  let kept = 0, original = 0
  for (const f of files) {
    let out = '', at = 0
    for (const s of f.segs) {
      const t = s.skip ? null : translate(s)
      if (!t) { if (!s.skip) kept++; continue }
      if (t === s.text) { original++; continue }
      const { html } = rebuild(s, t)
      out += f.src.slice(at, s.start) + html
      if (layout === 'bi' && f.kind === 'text') {
        const origin = f.src.slice(s.start, s.end).replace(/(<[^>]*?)\s(?:xml:)?id\s*=\s*("[^"]*"|'[^']*')/gi, '$1')
        out += `<span class="air-src" lang="${book.language || 'en'}">${origin}</span>`
      }
      at = s.end
    }
    out += f.src.slice(at)
    if (f.kind !== 'ncx') {
      out = out.replace(/<html\b[^>]*>/i, tag => {
        tag = tag.replace(/\s(xml:lang|lang|dir)\s*=\s*("[^"]*"|'[^']*')/gi, '')
        return tag.replace(/<html/i, `$& lang="${lang}" xml:lang="${lang}"`)
      })
      const href = path.posix.relative(path.posix.dirname(f.file), cssPath)
      out = out.replace(/<\/head\s*>/i, `<link rel="stylesheet" type="text/css" href="${href}"/>$&`)
    }
    // 源文件可能是别的编码，统一写成 UTF-8
    out = out.replace(/^\uFEFF/, '').replace(/^(<\?xml[^>]*encoding\s*=\s*)["'][\w-]+["']/i, '$1"utf-8"')
    zip.set(f.file, pack(out))
  }
  let opf = book.opf
    .replace(/<dc:language\b[^>]*>[\s\S]*?<\/dc:language>\s*/gi, '')
    .replace(/(<(?:\w+:)?spine\b[^>]*?)\spage-progression-direction\s*=\s*["'][^"']*["']/i, '$1')
  opf = /<dc:title\b/i.test(opf)
    ? opf.replace(/(<dc:title\b[^>]*>)[\s\S]*?(<\/dc:title>)/i, (_m, a, b) => a + escapeText(title) + b)
    : opf.replace(/<\/(?:\w+:)?metadata>/i, m => `<dc:title>${escapeText(title)}</dc:title>` + m)
  opf = opf.replace(/<\/(?:\w+:)?metadata>/i, m => `<dc:language>${lang}</dc:language>\n` + m)
  if (author && /<dc:creator\b/i.test(opf)) {
    let first = true
    opf = opf.replace(/(<dc:creator\b[^>]*>)[\s\S]*?(<\/dc:creator>)\s*/gi, (_m, a, b) => { const out = first ? a + escapeText(author) + b + '\n' : ''; first = false; return out })
  }
  const ns = opf.match(/<(\w+:)?manifest\b/i)?.[1] || ''
  opf = opf.replace(/<\/(?:\w+:)?manifest>/i, m => `<${ns}item id="air-translated-css" href="${CSS_NAME}" media-type="text/css"/>\n` + m)
    .replace(/^\uFEFF/, '').replace(/^(<\?xml[^>]*encoding\s*=\s*)["'][\w-]+["']/i, '$1"utf-8"')
  zip.set(book.opfPath, pack(opf))
  zip.set(cssPath, pack(CSS))
  return { epub: writeZip(zip), kept, original }
}

module.exports = {
  extract, rebuild, defect, isCitation, stripMarks, extractBook, buildBook, openEpub,
  decode, escapeText, tidy, hasLetters, isChinese, isKanaHangul, hanCount, letterCount,
}
