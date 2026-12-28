// npm run build && npx electron scripts/formula-electron-smoke.cjs
// 设了环境变量 BOOK=某本真实的 EPUB，就改为逐章全选检查这本书
// 窗口不显示，剪贴板用假的，不碰系统剪贴板
const { app } = require('electron')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { Store } = require('../electron/store.cjs')
const { writeZip, pack } = require('../electron/zip.cjs')
process.on('uncaughtException', e => { console.error(e); app.exit(1) }) // 出错马上退出，不要挂着
const [shard, shards] = (process.env.SHARD || '0/1').split('/').map(Number) // 整本检查可以分几份同时跑：SHARD=0/4
const real = process.env.BOOK // 不能放命令行参数里：软件会当成“用 AI Reader 打开”
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reader-formula-'))
process.env.AIR_USER_DATA = dir
delete process.env.VITE_DEV_URL
const store = new Store(path.join(dir, 'library'))
Object.assign(store.data.settings, { autoUpdate: false, bossKey: '' })
const files = path.join(store.dir, 'books')
fs.mkdirSync(files)

const M = 'xmlns="http://www.w3.org/1998/Math/MathML"'
const body = `
<p id="p1">线性时变，因为参数 <math id="c" alttext="c(t)" ${M}><mi>c</mi><mo>(</mo><mi>t</mi><mo>)</mo></math> 随
时间变化。</p>
<div class="math-block" id="b1"><span class="eqno">(2)</span><math id="m2" alttext="a \\frac {\\mathrm{d} x} {\\mathrm{d} t} &lt;  u (t)" ${M} display="block"><mi id="a">a</mi><mfrac><mrow><mi>d</mi><mi>x</mi></mrow><mrow><mi>d</mi><mi>t</mi></mrow></mfrac><mo>&lt;</mo><mi>u</mi><mo>(</mo><mi>t</mi><mo>)</mo></math></div>
<p id="p2">该系统为<img class="math-inline" src="x.svg" alt="x^2"/>非线性。</p>
<p id="p3"><math alttext="x" ${M}><mi>x</mi></math><math alttext="y" ${M}><mi>y</mi></math></p>
<p id="p4">没有公式</p>
<p id="p5">注释<math id="fn" alttext="^{①}" ${M}><msup><mi></mi><mn>①</mn></msup></math></p>`
const xml = '<?xml version="1.0" encoding="utf-8"?>\n'
const parts = {
  'META-INF/container.xml': xml + '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="c.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
  'c.opf': xml + '<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="i"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="i">t</dc:identifier><dc:title>公式</dc:title><dc:language>zh</dc:language></metadata><manifest><item id="a" href="a.xhtml" media-type="application/xhtml+xml" properties="mathml"/></manifest><spine><itemref idref="a"/></spine></package>',
  'a.xhtml': xml + `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>t</title><style>.math-block .eqno{float:right}</style></head><body>${body}</body></html>`,
}
const file = path.join(files, 'test0.epub')
if (real) fs.copyFileSync(real, file)
else fs.writeFileSync(file, writeZip(Object.entries(parts).map(([name, s]) => [name, pack(s)])))
store.data.books = [{ id: 'test0', metaParsed: true, fileName: 'test0.epub', format: 'epub', title: '公式', author: '', size: fs.statSync(file).size, addedAt: 1, progress: 0, status: 'unread', folders: [] }]
store.flush()

const wait = ms => new Promise(r => setTimeout(r, ms))
setTimeout(() => { console.error('TIMEOUT'); app.exit(1) }, real ? 100000 : 30000)
app.on('browser-window-created', (_, win) => {
  win.show = () => {}
  const wc = win.webContents
  wc.setBackgroundThrottling(false)
  const js = code => wc.executeJavaScript(code)
  const until = async code => {
    for (let i = 0; i < 200; i++) { if (await js(code)) return; await wait(50) }
    throw Error(code + ' timed out: ' + await js('document.body.innerText'))
  }
  wc.on('console-message', d => { if (d.level === 'error') console.error(d.message) })
  wc.once('did-finish-load', async () => {
    try {
      await until("!!document.querySelector('[data-book]')")
      await js(`navigator.clipboard.writeText = async s => { window.clip = s };
        window.view = () => document.querySelector('foliate-view');
        window.pageDoc = () => view()?.renderer?.getContents?.()[0]?.doc;
        window.pick = (a, i, b, j) => { const d = pageDoc(), q = s => s === 'body' ? d.body : d.querySelector(s); const r = d.createRange(); i == null ? r.selectNodeContents(q(a)) : (r.setStart(q(a), i), r.setEnd(q(b), j)); const s = d.getSelection(); s.removeAllRanges(); s.addRange(r) };
        // 返回复制到的内容；null = 没拦，按浏览器默认的复制走
        window.ctrlC = () => { const d = pageDoc(); const e = new ClipboardEvent('copy', { bubbles: true, cancelable: true, clipboardData: new DataTransfer() }); d.body.dispatchEvent(e); return e.defaultPrevented ? e.clipboardData.getData('text/plain') : null };
        window.ctrlShiftC = async () => { window.clip = null; pageDoc().body.dispatchEvent(new KeyboardEvent('keydown', { key: 'C', code: 'KeyC', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true })); await new Promise(r => setTimeout(r, 20)); return window.clip };0`)
      await js("{ const el = document.querySelector('[data-book]'); el.click(); el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })) }")
      await until('!!window.pageDoc()?.body')
      await wait(800)
      if (real) await wholeBook()
      else await cases()
      app.exit(0)
    } catch (e) { console.error(e); app.exit(1) }
  })

  const cases = async () => {
    const both = async (...a) => { await js(`pick(${a.map(x => JSON.stringify(x)).join()})`); return [await js('ctrlC()'), await js('ctrlShiftC()')] }
    const eq = 'a \\frac {\\mathrm{d} x} {\\mathrm{d} t} < u (t)'
    assert.deepEqual(await both('#m2'), [`$$${eq}$$`, `$${eq}$`])
    assert.deepEqual(await both('#a'), [`$$${eq}$$`, `$${eq}$`]) // 只选到一部分
    assert.deepEqual(await both('#b1'), [`$$${eq}$$`, `$${eq}$`]) // 编号不要
    assert.deepEqual(await both('#p1'), ['线性时变，因为参数 $c(t)$ 随 时间变化。', '线性时变，因为参数 $c(t)$ 随 时间变化。'])
    assert.deepEqual(await both('#c'), ['$$c(t)$$', '$c(t)$']) // 单独选一个行内公式
    assert.deepEqual(await both('#p2'), ['该系统为$x^2$非线性。', '该系统为$x^2$非线性。'])
    assert.deepEqual(await both('#p3'), ['$x$ $y$', '$x$ $y$'])
    assert.deepEqual(await both('#p4'), [null, '没有公式']) // 没公式：Ctrl+C 走默认
    assert.equal((await both('body'))[0], `线性时变，因为参数 $c(t)$ 随 时间变化。\n\n$$${eq}$$ (2)\n\n该系统为$x^2$非线性。\n\n$x$ $y$\n\n没有公式\n\n注释$^{①}$`)
    // 从段首选到公式前面为止，不带上后面的公式
    assert.deepEqual(await both('#p1', 0, '#p1', 1), [null, '线性时变，因为参数 '])
    // 浮动工具条上的“复制”
    await js("pick('#m2'); pageDoc().dispatchEvent(new PointerEvent('pointerup', { bubbles: true })); 0")
    await until("!!document.querySelector('.sel-pop')")
    await js("window.clip = null; [...document.querySelectorAll('.sel-pop .pop-btn')].find(b => b.innerText.trim() === '复制').click()")
    await wait(50)
    assert.equal(await js('window.clip'), `$$${eq}$$`)
    await js("document.querySelector('foliate-view').deselect(); pageDoc().body.click(); 0")
    await until("!document.querySelector('.sel-pop')")

    // 鼠标停在公式上：提示、点按钮、快捷键、移开收起
    await js(`window.tip = () => document.querySelector('.formula-tip');
      window.move = (sel, dx, to = pageDoc()) => { const el = to.querySelector(sel); const g = to.createRange(); g.selectNodeContents(el); const r = g.getBoundingClientRect(); el.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: dx == null ? (r.left + r.right) / 2 : r.right + dx, clientY: (r.top + r.bottom) / 2 })) };
      window.tipClick = i => { window.clip = null; tip().querySelectorAll('button')[i].click(); return window.clip };0`)
    await js("move('#m2')")
    assert.equal(await js('!!tip()'), false) // 路过不提示
    await until('!!tip()')
    if (process.env.SHOT) { await wait(300); fs.writeFileSync(process.env.SHOT, (await wc.capturePage()).toPNG()) }
    assert.ok(await js(`(() => { const t = tip().getBoundingClientRect(), h = document.querySelector('.formula-halo').getBoundingClientRect(); return t.left >= 0 && t.right <= innerWidth && (t.bottom <= h.top + 1 || t.top >= h.bottom - 1) && h.width < 400 })()`))
    assert.equal(await js('tipClick(0)'), `$$${eq}$$`)
    await until('!tip()')
    await js("move('#c')")
    await until('!!tip()')
    assert.equal(await js('tipClick(1)'), '$c(t)$')
    await js("move('#c')")
    await until('!!tip()')
    assert.equal(await js('ctrlShiftC()'), '$c(t)$') // 没选中，用快捷键
    await js("move('#p4')")
    await wait(100)
    assert.equal(await js('!!tip()'), true) // 留出移到按钮上的时间
    await until('!tip()')
    await js("move('#m2', 60)") // 公式右边的空白
    await wait(400)
    assert.equal(await js('!!tip()'), false)
    await js("move('#fn')") // 注释号
    await wait(400)
    assert.equal(await js('!!tip()'), false)
    await js("move('#c')")
    await until('!!tip()')
    await js("pageDoc().body.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 1 }))")
    await until('!tip()')
    console.log('PASS: Ctrl+C, Ctrl+Shift+C, partial / mixed / no formula selection, popup copy, hover tip')
  }

  const wholeBook = async () => {
    const n = await js('view().book.sections.length')
    let total = 0, bad = 0
    for (let i = shard; i < n; i += shards) {
      await js(`view().goTo(${i}).then(() => 0)`)
      const r = await js(`(() => { pick('body'); const t = performance.now(); const text = ctrlC(); const ms = performance.now() - t;
        const want = [...pageDoc().querySelectorAll('math, code.math-src')].map(m => { const k = m.closest('.math-block') ? '$$' : '$'; return k + (m.getAttribute('alttext') ?? m.textContent).replace(/\\s+/g, ' ').trim() + k });
        let at = 0, miss = 0; for (const w of want) { const k = (text || '').indexOf(w, at); if (k < 0) miss++; else at = k + w.length }
        return { want: want.length, miss, ms, sample: (text?.includes('请判断下面几例') ? text.slice(text.indexOf('请判断下面几例') - 260, text.indexOf('请判断下面几例') + 520) : '') } })()`)
      total += r.want
      bad += r.miss
      if (r.miss || r.ms > 300) console.log('section', i, r)
      if (r.sample) console.log(r.sample)
    }
    console.log(`shard ${shard}/${shards} of ${n} sections, ${total} formulas, ${bad} missing`)
    assert.equal(bad, 0)
  }
})
require('../electron/main.cjs')
