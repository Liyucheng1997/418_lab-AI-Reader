const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { readZip, unpack, pack, writeZip } = require('../electron/zip.cjs')
const T = require('../electron/epub-text.cjs')
const { BookTranslator, candidates } = require('../electron/book-translate.cjs')
const { Store } = require('../electron/store.cjs')

const page = body => `<?xml version="1.0" encoding="utf-8"?>\n<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="en"><head><title>x</title></head><body>${body}</body></html>`
const LONG = 'Winston Smith walked slowly through the long grey corridor and wondered whether anybody had noticed him. '
function epub(chapters, { nav = '<li><a href="c0.xhtml">The Beginning</a></li>', extra = {} } = {}) {
  const files = {
    'META-INF/container.xml': '<container><rootfiles><rootfile full-path="OEBPS/book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
    'OEBPS/book.opf': `<package xmlns="http://www.idpf.org/2007/opf" unique-identifier="i"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="i">1</dc:identifier><dc:title>Test &amp; Book</dc:title><dc:creator>A. Writer</dc:creator><dc:language>en</dc:language></metadata>
<manifest><item id="nav" href="nav.xhtml" properties="nav" media-type="application/xhtml+xml"/>${chapters.map((_, i) => `<item id="c${i}" href="c${i}.xhtml" media-type="application/xhtml+xml"/>`).join('')}</manifest>
<spine page-progression-direction="rtl">${chapters.map((_, i) => `<itemref idref="c${i}"/>`).join('')}</spine></package>`,
    'OEBPS/nav.xhtml': page(`<nav><ol>${nav}</ol></nav>`),
    ...Object.fromEntries(chapters.map((c, i) => [`OEBPS/c${i}.xhtml`, page(c)])), ...extra,
  }
  return writeZip(new Map(Object.entries(files).map(([n, d]) => [n, pack(d)])))
}
const seg = html => T.extract(page(html)).filter(s => !s.skip)
const read = (buf, name) => unpack(readZip(buf).get(name)).toString()

test('zip round trip keeps every file and puts mimetype first, uncompressed', () => {
  const buf = writeZip(new Map([['图/a.txt', pack('你好'.repeat(500))], ['b.bin', pack(Buffer.from([0, 255, 1]), true)]]))
  assert.equal(buf.toString('latin1', 30, 58), 'mimetypeapplication/epub+zip')
  const z = readZip(buf)
  assert.deepEqual([...z.keys()], ['mimetype', '图/a.txt', 'b.bin'])
  assert.equal(unpack(z.get('图/a.txt')).toString(), '你好'.repeat(500))
  assert.throws(() => readZip(Buffer.from('not a zip')))
})

test('inline markup becomes numbered marks and comes back in the translated order', () => {
  const [s] = seg('<p class="x"><span id="pg-3"></span>He read <i>The Republic</i> twice<a href="#n1"><sup>12</sup></a>, &amp; smiled<img src="a.png"/> again.</p>')
  assert.equal(s.text, 'He read <1>The Republic</1> twice<2/>, & smiled<3/> again.')
  const { html, missing } = T.rebuild(s, '他笑了<3/>，又把<1>《理想国》</1>读了两遍<2/>。')
  assert.equal(html, '他笑了<img src="a.png"/>，又把<i>《理想国》</i>读了两遍<a href="#n1"><sup>12</sup></a>。')
  assert.equal(missing.length, 0)
})

test('broken marks never produce broken XHTML, and lost notes and anchors are kept', () => {
  const [s] = seg('<p>One <b>two <i>three words</i></b> four<a href="#n"><sup>1</sup></a> <span id="k">five words</span> six.</p>')
  const { html } = T.rebuild(s, '一<1>二<2>三</1>四</2> < 五 </9><1>')
  assert.equal(html, '<span id="k"></span>一<b>二三</b>四 &lt; 五 <a href="#n"><sup>1</sup></a>')
  assert.equal(T.defect(s, '一二三'), 'marks')
  assert.equal(T.defect(s, ''), 'empty')
})

test('drop caps, ruby, code, formulas and variables', () => {
  assert.equal(seg('<p><span class="drop">T</span>he door was open.</p>')[0].text, 'The door was open.')
  assert.equal(seg('<p><ruby>漢字<rt>かんじ</rt></ruby>を読むのが好きです。</p>')[0].text, '漢字を読むのが好きです。')
  assert.equal(seg('<pre>let x = 1</pre>').length, 0)
  const [m] = seg('<p>where <math alttext="x_k &lt; 1"><mi>x</mi></math> is large and <i>F<sub>y</sub></i> is small</p>')
  assert.equal(m.text, 'where <1 "x_k 1"/> is large and <2 "Fy"/> is small')
  assert.equal(T.defect(m, '其中 <1 "x_k 1"/> 很大，Fy 很小'), '')
  assert.equal(T.rebuild(m, '<2/>小，<1/>大，所以 <2/> 小').html.match(/<sub>/g).length, 2)
})

test('a formula at either end of a paragraph takes part in the word order', () => {
  const [s] = seg('<p><span id="pg-1"></span><math alttext="B(z)"><mi>B</mi></math> being a polynomial, it equals <img src="eq1.png"/></p>')
  assert.equal(s.text, '<1 "B(z)"/> being a polynomial, it equals <2/>')
  assert.equal(T.rebuild(s, '式中 <1/> 为多项式，等于 <2/>').html, '式中 <math alttext="B(z)"><mi>B</mi></math> 为多项式，等于 <img src="eq1.png"/>')
  assert.equal(seg('<div><img src="a.png"/></div><p><math><mi>x</mi></math></p>').length, 0)
})

test('numbers, chinese, urls and the back matter are left alone; block links split segments', () => {
  const x = T.extractBook(epub(['<h1>One</h1><p>12</p><p>IV</p><p>https://a.com/b</p><p>这一段本来就是中文。</p><a href="#"><div>Go to the start</div></a><div>loose text<p>inner text</p>tail text</div>',
    '<h1>Bibliography</h1><p>Smith, J. (1999). A Book.</p>', '<h2>Notes on more</h2><p>Smith again.</p>', '<h1>Afterword</h1><p>Thank you all.</p>']))
  const todo = x.segs.filter(s => !s.skip && s.kind === 'text').map(s => s.plain)
  assert.deepEqual(todo, ['One', 'Go to the start', 'loose text', 'inner text', 'tail text', 'Bibliography', 'Notes on more', 'Afterword', 'Thank you all.'])
})

test('built book: metadata, direction, stylesheet, bilingual layout, untouched files', () => {
  const x = T.extractBook(epub(['<p id="a">Hello <b id="q">big</b> world</p>'], { extra: { 'OEBPS/pic.jpg': 'JPG' } }))
  const { epub: out, kept } = T.buildBook(x, s => s.kind === 'text' ? '你好，<1>大</1>世界' : null, { title: '测试<书>', author: '作者', layout: 'bi' })
  assert.equal(kept, 1) // 目录那一条没译
  const opf = read(out, 'OEBPS/book.opf')
  assert.match(opf, /<dc:title>测试&lt;书&gt;<\/dc:title>/)
  assert.match(opf, /<dc:creator>作者<\/dc:creator>/)
  assert.match(opf, /<dc:language>zh-CN<\/dc:language>/)
  assert.doesNotMatch(opf, /rtl|>en</)
  const c = read(out, 'OEBPS/c0.xhtml')
  assert.match(c, /<html lang="zh-CN" xml:lang="zh-CN" xmlns=/)
  assert.match(c, /air-translated\.css"\/><\/head>/)
  assert.match(c, /<p id="a">你好，<b id="q">大<\/b>世界<span class="air-src" lang="en">Hello <b>big<\/b> world<\/span><\/p>/)
  assert.equal(read(out, 'OEBPS/pic.jpg'), 'JPG')
})

test('names and terms that recur become glossary candidates', () => {
  const { names, terms } = candidates(Array(10).fill('Yesterday Winston met Julia near the slip angle sensor, and Winston left. The Party knew.'))
  assert.ok(names.some(([n, c]) => n === 'Winston' && c >= 10))
  assert.ok(terms.some(([t]) => t === 'slip angle'))
})

// ---------- 整本流程（AI 用假的） ----------
const answer = p => {
  if (p.system.includes('glossary')) return '好的：{"title":"《测试书》","author":"某作者","from":"英文","about":"","style":"","glossary":[["Winston Smith","温斯顿·史密斯",1],["corridor","走廊",0]]}'
  const body = p.messages[0].content.split('要翻译的内容：')[1]
  return [...body.matchAll(/\[\[(\d+)\]\] ([\s\S]*?)(?=\n\n\[\[|$)/g)].map(([, n, t]) => `[[${n}]] 译文${(t.match(/<[^>]+>/g) || []).join('字')}${'字'.repeat(Math.ceil(t.length / 3))}`).join('\n\n')
}
function setup({ chat, chapters = Array.from({ length: 6 }, (_, i) => `<h1>${i ? 'Chapter ' + i : 'The Beginning'}</h1>` + Array.from({ length: 12 }, (_, k) => `<p>${i}-${k} ${LONG.repeat(5)}<i>so on</i></p>`).join('')), ...rest } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reader-trans-'))
  const store = new Store(dir)
  const book = epub(chapters)
  const log = { calls: [], out: null, meta: null }
  let settle
  const make = () => new BookTranslator({
    store, load: async () => book, epubOf: () => null, convert: async () => {}, notify: () => {}, retryMs: 30,
    chat: async (p, emit, signal) => { log.calls.push(p); await new Promise(r => setTimeout(r, 2)); if (!signal.aborted) emit(chat ? await chat(p, log.calls.length, answer) : answer(p)) },
    deliver: async (job, buf, meta) => { log.out = buf; log.meta = meta; return { id: 'out' } },
    done: job => settle?.(job), ...rest,
  })
  const finished = () => new Promise(r => { settle = r })
  return { store, make, log, finished, req: { bookId: 'b', srcId: 'b', title: 'Test', author: '', members: ['b'], model: 'sonnet', layout: 'zh' } }
}

test('a whole book: every paragraph translated, toc title reused, glossary noted once, cached for the reader pane', async () => {
  const s = setup()
  const t = s.make()
  const end = s.finished()
  t.start(s.req)
  const job = await end
  assert.equal(job.status, 'done', job.error)
  assert.equal(job.left, 0)
  assert.equal(job.done, job.total)
  assert.deepEqual(s.log.meta, { title: '测试书', author: '某作者' })
  for (let i = 0; i < 6; i++) assert.doesNotMatch(read(s.log.out, `OEBPS/c${i}.xhtml`).replace(/<head>.*<\/head>/s, ''), /Winston|Chapter/)
  assert.equal(s.log.calls.filter(c => c.messages[0].content.includes('温斯顿·史密斯（括注）')).length, 1)
  assert.ok(s.log.calls.every(c => c.noFallback))
  assert.equal(s.log.calls.filter(c => /\[\[\d+\]\] The Beginning/.test(c.messages[0].content)).length, 1) // 只在目录里译了一次
  assert.ok(Object.keys(s.store.getTranslations('b')).length > 70)
  // 换成双语版式：译文都在，不再调用 AI
  const n = s.log.calls.length, again = s.finished()
  t.start({ ...s.req, layout: 'bi' })
  assert.equal((await again).status, 'done')
  assert.equal(s.log.calls.length, n)
  assert.match(read(s.log.out, 'OEBPS/c1.xhtml'), /air-src/)
  assert.throws(() => { t.start(s.req); t.start(s.req) }, /正在翻译/)
})

test('skipped paragraphs and lost marks are asked again', async () => {
  let dropped = 0
  const s = setup({ chat: (p, n, ok) => { const a = ok(p); if (p.system.includes('glossary') || dropped > 1 || n < 3) return a; dropped++; return dropped === 1 ? a.replace(/\[\[2\]\][^\n]*\n\n/, '') : a.replace(/<\/?1>/g, '') } })
  const end = s.finished()
  s.make().start(s.req)
  const job = await end
  assert.equal(job.left, 0)
  assert.equal(dropped, 2)
})

test('a paragraph the model never translates keeps its original text and is reported', async () => {
  const s = setup({ chat: (p, _n, ok) => ok(p).replace(/\[\[(\d+)\]\][^\n]*/g, (m, n) => p.messages[0].content.includes(`[[${n}]] 2-3 `) ? '' : m) })
  const end = s.finished()
  s.make().start(s.req)
  const job = await end
  assert.equal(job.status, 'done')
  assert.equal(job.left, 1)
  assert.match(read(s.log.out, 'OEBPS/c2.xhtml'), /2-3 Winston/)
})

test('references the model leaves in the original language count as finished, without asking again', async () => {
  const refs = ['T. A. Lipo and A. B. Plunkett, "A new approach to induction motor transfer functions," Conf. Record, IEEE-IAS Annual Meeting, pp. 1410-1418, Oct. 1973.',
    'S. A. Nasar and Unnewher, <i>Electromechanics and Electric Machines</i>, John Wiley and Sons, New York, 1979.', '26 Dorf R C and Bishop R H, Modern Control Systems, Thirteenth edition, Pearson, 2017']
  const credit = 'Global Hawk over the Pacific Ocean, Bobbi Zapka, Wikimedia Commons, Public Domain'
  const chapters = [`<h1>The Beginning</h1><p>${LONG.repeat(5)}</p>${refs.map(r => `<p>${r}</p>`).join('')}`]
  const echo = (p, _n, ok) => { // 认得出是参考文献、出处的，原样返回
    const src = new Map([...p.messages[0].content.matchAll(/\[\[(\d+)\]\] ([^\n]*)/g)].map(m => [m[1], m[2]]))
    return ok(p).replace(/\[\[(\d+)\]\][^\n]*/g, (m, n) => /19\d\d|2017|Zapka/.test(src.get(n)) ? `[[${n}]] ${src.get(n)}` : m)
  }
  const s = setup({ chapters, chat: echo })
  let end = s.finished()
  s.make().start({ ...s.req, layout: 'bi' })
  let job = await end
  assert.equal(job.left, 0)
  assert.equal(job.original, 3)
  assert.equal(job.done, job.total)
  assert.equal(s.log.calls.length, 3) // 译名表、目录、正文各一次
  const c = read(s.log.out, 'OEBPS/c0.xhtml')
  for (const r of refs) assert.equal(c.split(`<p>${r}</p>`).length, 2)
  // 不是参考文献的，单独再问过还是原样，也不再算没译完
  const s2 = setup({ chapters: [chapters[0] + `<p>${credit}</p>`], chat: echo })
  end = s2.finished()
  s2.make().start(s2.req)
  job = await end
  assert.equal(job.left, 0)
  assert.equal(job.original, 4)
  assert.equal(s2.log.calls.length, 5)
})

test('ordinary sentences with a year are not taken for references', () => {
  for (const t of ['Such a machine was first built in 1984 by a small team.', 'It was, e.g. in 1972, a great success for all of them.', 'In 1984 a storm hit the coast.']) assert.equal(T.isCitation(t), false, t)
  for (const t of ['J. F. Lindsay and M. H. Rashid, Electromechanics, 1986.', '26 Dorf R C and Bishop R H, Modern Control Systems, 2017', 'Smith, A Book, vol. 3, 1999']) assert.equal(T.isCitation(t), true, t)
})

test('acronyms kept in a translation do not make it look untranslated', () => {
  const [s] = seg('<p>What do RF, dB, dBsm, IFF, RCS, UCAV, RPG, RAM, RAP, SEAD, FOV, BIT, HERO, and LPI stand for?</p>')
  assert.equal(T.defect(s, 'RF、dB、dBsm、IFF、RCS、UCAV、RPG、RAM、RAP、SEAD、FOV、BIT、HERO 和 LPI 分别代表什么？'), '')
  assert.equal(T.defect(s, s.text), 'untranslated')
})

test('quota exhaustion pauses, keeps the finished part, then continues on its own', async () => {
  let empty = false
  const s = setup({ chat: (p, n, ok) => { if (n === 6) empty = true; if (empty) throw new Error("You've hit your session limit · resets 3pm"); return ok(p) } })
  const t = s.make()
  const end = s.finished()
  t.start(s.req)
  while (t.jobs.b.pause !== 'quota') await new Promise(r => setTimeout(r, 5))
  assert.equal(t.jobs.b.status, 'paused')
  const kept = Object.keys(s.store.getBookTranslation('b').map).length
  assert.ok(kept > 0)
  empty = false
  const before = s.log.calls.length
  assert.equal((await end).status, 'done')
  assert.ok(s.log.calls.slice(before).every(c => !c.system.includes('glossary'))) // 译名表不重做
})

test('pause, build a partial book, finish it after a restart', async () => {
  const s = setup()
  let t = s.make()
  t.start(s.req)
  while (!(t.jobs.b.done > 0)) await new Promise(r => setTimeout(r, 2))
  await t.action('b', 'pause')
  while (t.active) await new Promise(r => setTimeout(r, 2))
  assert.equal(t.jobs.b.status, 'paused')
  let end = s.finished()
  const n = s.log.calls.length
  await t.action('b', 'finish')
  const partial = await end
  assert.equal(partial.status, 'done')
  assert.ok(partial.left > 0)
  assert.equal(s.log.calls.length, n)
  // 正在译的时候关掉应用：下次启动自动接着译
  t.jobs.b.status = 'running'
  t.jobs.b.partial = false
  while (t.active) await new Promise(r => setTimeout(r, 2))
  end = s.finished()
  t = s.make()
  t.resumePending()
  assert.equal((await end).left, 0)
})

test('a pdf waits for its epub; conversion failure is reported', async () => {
  const s = setup()
  const t = s.make()
  t.start({ ...s.req, bookId: 'pdf', srcId: null, members: ['pdf'] })
  assert.equal(t.jobs.pdf.status, 'converting')
  t.onConverted({ bookId: 'other', epubId: 'x' })
  assert.equal(t.jobs.pdf.status, 'converting')
  const end = s.finished()
  t.onConverted({ bookId: 'pdf', epubId: 'e' })
  const job = await end
  assert.equal(job.srcId, 'e')
  assert.deepEqual(job.members, ['pdf', 'e'])
  t.start({ ...s.req, bookId: 'p2', srcId: null })
  t.onConverted({ bookId: 'p2', error: '显存不足' })
  assert.match(t.jobs.p2.error, /显存不足/)
})

test('chinese books and picture books are refused; login errors stop at once', async () => {
  for (const [chapters, re] of [[['<p>这是一本中文书，里面有很多很多字，不需要再翻译。</p>'.repeat(20) + '<p>Hi there</p>'], /都是中文/], [['<img src="a.png"/>'], /没有可以翻译/]]) {
    const s = setup({ chapters, load: async () => epub(chapters, { nav: '<li>1</li>' }) })
    const end = s.finished()
    s.make().start(s.req)
    assert.match((await end).error, re)
    assert.equal(s.log.calls.length, 0)
  }
  const s = setup({ chat: () => { throw new Error('Claude Code 还没登录 claude.ai') } })
  const end = s.finished()
  s.make().start(s.req)
  assert.match((await end).error, /还没登录/)
  assert.equal(s.log.calls.length, 1)
})
