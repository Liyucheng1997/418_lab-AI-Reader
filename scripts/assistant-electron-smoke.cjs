// npm run build && npx electron scripts/assistant-electron-smoke.cjs
const { app } = require('electron')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { Store } = require('../electron/store.cjs')
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reader-assistant-'))
process.env.AIR_USER_DATA = dir
delete process.env.VITE_DEV_URL
const store = new Store(path.join(dir, 'library'))
store.data.settings.autoUpdate = false
store.data.settings.bossKey = ''
store.data.folders = [{ id: 'f1', name: '文学' }, { id: 'f2', name: '待整理' }]
store.data.books = ['山海漫游', '山海漫游（副本）', '城市笔记', '小岛记事'].map((title, i) => ({
  id: 'test' + i, metaParsed: true, fileName: title + '.txt', format: 'txt',
  title, author: i < 2 ? '张三' : '李四', size: 5 + i * (i > 1 ? 1 : 0), addedAt: i + 1,
  progress: i ? 0 : .35, status: i ? 'unread' : 'reading', folders: ['f' + (i % 2 + 1)],
}))
const files = path.join(store.dir, 'books')
fs.mkdirSync(files)
for (const b of store.data.books) fs.writeFileSync(path.join(files, b.id + '.txt'), 'a'.repeat(b.size))
store.flush()
store.setChat('__library__', [{ role: 'user', id: 'old', display: '之前的问题', content: '之前的问题' }, { role: 'assistant', id: 'ans', content: '旧回答' }])
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
const timeout = setTimeout(() => { console.error('TIMEOUT'); app.exit(1) }, 30000)
// 使用真实的主进程和 IPC，替换外部 AI 服务，模拟在一次事件循环内给出完整响应。
let payload
require('../electron/book-info.cjs').lookupBook = async (_, book) => [{
  source: 'Google Books', url: 'https://books.google.com/books?id=test', title: book.title, description: '测试简介：一次沿海旅行。',
}]
require('../electron/ai.cjs').streamChat = async (_, request, emit) => {
  payload = request
  if (request.messages.at(-1).content.includes('测试简介')) {
    emit(`这本旅行随笔从沿海旅程出发，记录沿途的人与风景。

### 全书总览
作者把路线和见闻穿插在一起，适合喜欢自然与地方故事的读者。

### 阅读建议
先顺着旅程读一遍，再回到最感兴趣的地方，看看地形怎样影响当地人的生活。`)
    return
  }
  const refs = [...new Set(request.messages.at(-1).content.match(/\[#b\w+\]/g))]
  emit('| 版本一 | 版本二 | 说明 |\n|---|---|---|\n| ' + refs[0] + ' | ' + refs[1] + ' | 建议核对本地文件。 |')
}
app.on('browser-window-created', (_, win) => {
  win.show = () => {}
  win.setSize(1000, 770)
  const wc = win.webContents
  wc.setBackgroundThrottling(false)
  const js = code => wc.executeJavaScript(code)
  const until = async code => {
    for (let i = 0; i < 100; i++) {
      if (await js(code)) return
      await wait(50)
    }
    throw Error(code + ' timed out: ' + await js('document.body.innerText'))
  }
  const click = async sel => {
    const node = 'document.querySelector(' + JSON.stringify(sel) + ')'
    await until('!!' + node)
    await js(node + '.click()')
    await wait(75)
  }
  const capture = async (name, panelOnly = false) => {
    if (!process.env.ASSISTANT_PREVIEW) return
    await wc.capturePage()
    await wait(420)
    await wc.capturePage()
    await wait(100)
    const rect = panelOnly ? await js("(() => {const {x,y,width,height}=document.querySelector('.lib-ai').getBoundingClientRect();return {x:x-10,y:y-10,width:width+20,height:height+20}})()") : undefined
    fs.writeFileSync(path.join(process.env.ASSISTANT_PREVIEW, name + '.png'), (await wc.capturePage(rect)).toPNG())
  }
  wc.on('console-message', details => { if (details.level === 'error') console.error(details.message) })
  wc.once('did-finish-load', async () => {
    try {
      await click('.topbar .ai-btn')
      await until("document.body.innerText.includes('旧回答')")
      await click('[title="新建对话"]')
      await capture('chat-welcome', true)
      assert.equal(await js("document.querySelectorAll('.assistant-tabs,.lib-ai .quick-row,.lib-ai .quick-grid').length"), 0)
      await js("Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(document.querySelector('.composer textarea'),'帮我找重复的书');document.querySelector('.composer textarea').dispatchEvent(new Event('input',{bubbles:true}))")
      await click('.composer .send')
      await click('.dup-card .catalog-link')
      assert.equal(await js("document.querySelectorAll('[data-book]').length"), 2)
      await click('.dup-card .catalog-actions button')
      await until("document.querySelector('.verify-note')?.innerText.includes('内容一致')")
      await capture('duplicates')
      fs.writeFileSync(path.join(files, 'test1.txt'), 'bbbbb')
      await click('.dup-card .catalog-actions button')
      await until("document.querySelector('.verify-note')?.innerText.includes('内容不同')")
      await click('.dup-card .catalog-actions button:last-child')
      await until("!!document.querySelector('.show-group')")
      assert.equal(payload.messages.length, 3)
      assert.match(payload.messages.at(-1).content, /SHA-256/)
      assert.ok(payload.messages.at(-1).content.includes('aaaaa') && payload.messages.at(-1).content.includes('bbbbb'))
      await click('.crumbs button')
      assert.equal(await js("document.querySelectorAll('[data-book]').length"), 4)
      await click('.show-group')
      assert.equal(await js("document.querySelectorAll('[data-book]').length"), 2)
      await capture('comparison')
      await click('.crumbs button')
      await click('[title="新建对话"]')
      await js("document.querySelector('[data-book=test0]').dispatchEvent(new MouseEvent('contextmenu', {bubbles:true,clientX:440,clientY:100}))")
      await until("[...document.querySelectorAll('.menu-item')].some(item=>item.innerText.trim()==='书籍介绍')")
      await js("[...document.querySelectorAll('.menu-item')].find(item=>item.innerText.trim()==='书籍介绍').click()")
      await until("!!document.querySelector('.book-sources button')")
      assert.equal(payload.messages.length, 1)
      for (const word of ['山海漫游','张三','全书总览','阅读建议','aaaaa','测试简介']) assert.ok(payload.messages[0].content.includes(word))
      assert.equal(await js("document.querySelectorAll('.lib-ai .md h3').length"), 2)
      await capture('intro')
      await capture('chat-panel', true)
      assert.equal(await js("document.querySelector('.chat-scope').innerText.trim()"), '山海漫游')
      const height = await js("document.querySelector('.composer').offsetHeight")
      await js("document.documentElement.dataset.theme='dark';document.querySelector('.chat-scope span').textContent='一个非常长的标题用来测试对话框在较窄的窗口下能否正确显示和截断';Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(document.querySelector('.composer textarea'),'如果我每天只有 20 分钟阅读时间，应该先看哪些章节？请安排一周的阅读计划。');document.querySelector('.composer textarea').dispatchEvent(new Event('input',{bubbles:true}))")
      await until("document.querySelector('.composer').offsetHeight > " + height)
      assert.ok(await js("document.querySelector('.send').getBoundingClientRect().right < document.querySelector('.composer').getBoundingClientRect().right"))
      await capture('chat-dark', true)
      await click('[title="切回全部图书"]')
      assert.equal(await js("document.querySelector('.chat-scope').innerText.trim()"), '全部图书')
      await js("document.documentElement.dataset.theme='light'")
      await click('[title="历史对话"]')
      assert.equal(await js("document.querySelectorAll('.history-item').length"), 3)
      await capture('history')
      await click('.history-item:last-child button')
      await until("document.body.innerText.includes('旧回答')")
      wc.reload()
      await new Promise(resolve => wc.once('did-finish-load', resolve))
      await until("document.body.innerText.includes('旧回答')")
      assert.equal(store.getChat('__library__').chats.length, 3)
      await click('[title="历史对话"]')
      await click('[title="重命名对话"]')
      await js("Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(document.querySelector('.confirm-input'),'新标题');document.querySelector('.confirm-input').dispatchEvent(new Event('input',{bubbles:true}))")
      await click('.confirm-actions .btn-primary')
      await until("document.body.innerText.includes('新标题')")
      await click('[title="删除对话"]')
      await click('.confirm-actions .btn-danger-solid')
      await until("document.querySelectorAll('.history-item').length === 2")
      assert.equal(store.getChat('__library__').chats.length, 2)
      console.log('PASS: migration, independent chat, grouped shelf, file verification, comparison, book overview, history, reload')
      clearTimeout(timeout)
      app.exit(0)
    } catch (e) { console.error(e); app.exit(1) }
  })
})
require('../electron/main.cjs')
