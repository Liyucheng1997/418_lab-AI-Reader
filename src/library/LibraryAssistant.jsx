// 书库 AI 助手：在书库界面右侧，帮用户介绍书、分析概念和难度、比较版本、找相似的书、整理书库
import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { marked } from 'marked'
import DOMPurify from 'dompurify'
import {
  Sparkles, X, Trash2, Settings, ArrowUp, Square, Copy, RotateCcw, KeyRound, Check, Loader2,
  LibraryBig, SquarePen, History as HistoryIcon, Folder, FolderPlus, FolderMinus, Bookmark, Pencil, Combine, BookOpen, LocateFixed, Network, Wand2,
} from 'lucide-react'
import { useLib } from '../App.jsx'
import { toast, openMenu } from '../lib/ui.jsx'
import { aiReady, aiLabel } from '../lib/ai.js'
import DuplicateResults from './assistant/DuplicateResults.jsx'
import { duplicateGroups, searchWorks } from './assistant/catalog.js'
import History from './assistant/History.jsx'
import { restoreChats, newChat, updateChat } from './assistant/sessions.js'
import { deleteBooks } from './actions.js'
import { workByRef, folderByRef, bookRef, describeAction, actionTarget, runActions } from './assistant/tools.js'
import { systemPrompt, contextText, runTurn, runTool, toolLabel } from './assistant/agent.js'

const CHAT_ID = '__library__'
const uid = () => Math.random().toString(36).slice(2, 10)
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])
const ACT_ICON = { folder: Folder, 'folder-plus': FolderPlus, 'folder-minus': FolderMinus, bookmark: Bookmark, pencil: Pencil, combine: Combine, trash: Trash2 }

// ---------- 快捷操作：按选中了几本书给出不同的选项 ----------
const T = ws => ws.map(w => `《${w.title}》`).join('、')
const R = (lib, ws) => ws.map(w => `[#${bookRef(lib, w)}]`).join(' ')
const QUICK = {
  intro: {
    label: '书籍介绍',
    pre: (lib, [w]) => [
      { name: 'read', args: { book: bookRef(lib, w), chars: 8000 } },
      { name: 'online', args: { book: bookRef(lib, w) } },
    ],
    prompt: (lib, [w]) => `请介绍《${w.title}》[#${bookRef(lib, w)}]，作者：${w.author || '未知'}。根据书名、作者、书内简介、目录及正文样本，结合匹配到的网上书目和你的理解，帮助我决定是否读、怎么读。
先用一句话概括本书最值得关注的内容。然后分为“全书总览”和“阅读建议”两个小节。总览说明作者视角、主旨、内容脉络和独特之处，小说避免剧透。建议说明适合谁、难度及前置知识，结合实际目录或内容给出具体的阅读顺序和一两个可带着读的问题。约 400 字。
使用网上资料时标明来源名称，不生成网址。核对书名、作者，无法确认的版本和同名书信息不要混用。没有匹配资料或读不到正文要如实说明，区分事实和你的判断，不虚构章节或引文。仅介绍本书，不提出修改操作。`,
  },
  concepts: {
    label: '概念与难度',
    pre: (lib, [w]) => [{ name: 'read', args: { book: bookRef(lib, w), chars: 10000 } }],
    prompt: (lib, [w]) => `请分析《${w.title}》[#${bookRef(lib, w)}]的核心概念和阅读难度：
1. 核心概念：列出 5~10 个，每个用一两句话解释；
2. 阅读难度：1~5 星，并说明依据（术语密度、论证方式、需要的前置知识、篇幅）；
3. 预计阅读时间（按正常阅读速度）；
4. 阅读建议：怎么读更有收获，有哪些先修或配套的书（书库里有的用编号标出）。`,
  },
  versions: {
    label: '版本区别',
    pre: (lib, [w]) => [{ name: 'versions', args: { book: bookRef(lib, w) } }],
    prompt: (lib, [w]) => `《${w.title}》[#${bookRef(lib, w)}]在书库里有哪些版本或格式？请分析它们的区别（译者、出版社、版次、是否删节、扫描版还是文字版、文件格式适合怎么读），读取各版本的样本来比较。最后建议保留哪个、先读哪个。`,
  },
  similar: {
    label: '相似的书',
    pre: (lib, [w]) => [{ name: 'similar', args: { book: bookRef(lib, w) } }],
    prompt: (lib, [w]) => `从我的书库里找出和《${w.title}》[#${bookRef(lib, w)}]相似、适合接着读的书（候选不够就按主题再搜索），说明各自和它的联系与侧重；再推荐 3~5 本书库里没有、但值得找来读的书（注明“书库外”）。`,
  },
  compare: {
    label: '比较这几本',
    pre: (lib, ws) => [
      ...ws.slice(0, 6).map(w => ({ name: 'book', args: { book: bookRef(lib, w) } })),
      ...ws.slice(0, 3).filter(w => !w.cloud).map(w => ({ name: 'read', args: { book: bookRef(lib, w), chars: 3000 } })),
    ],
    prompt: (lib, ws) => `请比较这几本书：${T(ws)}（${R(lib, ws)}）。如果是同一本书的不同版本，分析版本差异并建议保留哪个；如果是不同的书，比较它们的主题、观点、难度和适合的读者，并建议阅读顺序。需要时读取样本。`,
  },
  organize: {
    label: '整理归类',
    prompt: (lib, ws) => `帮我整理选中的这 ${ws.length} 本书：按主题给出合理的归类方案（优先放进已有的文件夹，先用 folders 看看结构；确实需要时再新建），顺便修正明显错误的书名或作者、指出重复的书。最后给出可以执行的操作。`,
  },
  order: {
    label: '阅读顺序',
    prompt: (lib, ws) => `这几本书${T(ws)}（${R(lib, ws)}）按什么顺序读最好？请说明理由，以及每本书读的时候关注什么。`,
  },
}

// 简单查重直接返回本地结果，附带其他条件或整理要求的指令交给 AI 理解。
const duplicateRequest = /^(?:请)?(?:帮我|给我)?(?:在)?(?:全部|整个|我的|当前|这个)?(?:书库|文件夹)?(?:中|里|的)?(?:查重|(?:查找|找找|找一下|找出|找|查看|检查|列出|筛选)(?:一下|所有|全部)?(?:书库里|书库中)?(?:的)?重复(?:的)?(?:图书|书籍|书|文件)?)[。！？!?]*$/

// Markdown → HTML；把 [#b编号] 变成可点击的书签
function render(lib, text) {
  const linked = String(text || '')
    .replace(/《([^》\n]{1,80})》\s*\[#(b[0-9a-z]{5,7})\]/g, (m, t, r) => {
      const w = workByRef(lib, r)
      return w ? `<a class="book-ref" data-ref="${r}">《${esc(t)}》</a>` : `《${t}》`
    })
    .replace(/\[#(b[0-9a-z]{5,7})\]/g, (m, r) => {
      const w = workByRef(lib, r)
      return w ? `<a class="book-ref" data-ref="${r}">《${esc(w.title)}》</a>` : ''
    })
    .replace(/「([^」\n]{1,60})」\s*\[#(f[0-9a-z]{5,7})\]/g, (m, t, r) => folderByRef(lib, r) ? `<a class="folder-ref" data-ref="${r}">「${esc(t)}」</a>` : `「${t}」`)
    .replace(/\[#(f[0-9a-z]{5,7})\]/g, (m, r) => { const f = folderByRef(lib, r); return f ? `<a class="folder-ref" data-ref="${r}">「${esc(f.name)}」</a>` : '' })
  const dom = DOMPurify.sanitize(marked.parse(linked, { breaks: true }), { RETURN_DOM_FRAGMENT: true })
  for (const table of dom.querySelectorAll('table')) {
    const headers = [...table.querySelectorAll('thead th')].map(th => th.textContent)
    for (const row of table.querySelectorAll('tbody tr')) {
      for (const cell of row.cells) cell.dataset.label = headers[cell.cellIndex] || ''
    }
  }
  for (const row of dom.querySelectorAll('tbody tr, li, p')) {
    if (row.querySelector('p, li, tr')) continue
    const refs = [...new Set([...row.querySelectorAll('.book-ref')].map(a => a.dataset.ref).filter(r => workByRef(lib, r)))]
    if (refs.length < 2) continue
    const button = document.createElement('button')
    button.className = 'catalog-link show-group'
    button.dataset.refs = refs.join(',')
    button.textContent = '同看 ' + refs.length + ' 本'
    const target = row.lastElementChild?.tagName === 'TD' ? row.lastElementChild : row
    target.append(button)
  }
  const wrapper = document.createElement('div')
  wrapper.append(dom)
  return wrapper.innerHTML
}

const Answer = memo(function Answer({ lib, content }) {
  return <div className="md" dangerouslySetInnerHTML={{ __html: render(lib, content) }} />
})

export default function LibraryAssistant({ view, title, list, selected, request, onRequestHandled, locate, showWorks, openFolder, onClose }) {
  const lib = useLib()
  const ai = lib.settings.ai
  const [context, setContext] = useState(null)
  const selectionKey = selected.map(w => w.id).join(',')
  const override = context && context.view === view && context.selectionKey === selectionKey ? context : null
  const targets = override ? override.ids.map(id => lib.workOf(id)).filter(Boolean)
    : !selected.length && view.type === 'assistant' && list.length <= 40 ? list : selected
  const attach = works => setContext({ view, selectionKey, ids: works.map(w => w.id) })
  const wholeLibrary = !!override && !targets.length
  useEffect(() => {
    if (context && !override) setContext(null)
  }, [context, override])
  const [data, setData] = useState(null)
  const dataRef = useRef(null)
  const [historyOpen, setHistoryOpen] = useState(false)
  const inputRef = useRef(null)
  const historyRef = useRef(null)
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [loadError, setLoadError] = useState(false)
  const listRef = useRef()
  const libRef = useRef(lib)
  libRef.current = lib
  const reqRef = useRef(null)
  const stopRef = useRef(false)
  const handled = useRef(null)
  const mounted = useRef(true)
  const active = data?.chats.find(c => c.id === data.active)
  const msgs = active?.messages || []
  const locked = busy || msgs.some(m => m.actState === 'running')
  const loaded = !!data

  const save = (next, persist = true) => {
    if (!mounted.current) return
    dataRef.current = next
    setData(next)
    if (persist) window.api.setChat(CHAT_ID, next).catch(() => toast('保存对话失败，请检查数据目录', 'error'))
  }
  const change = (fn, persist = false) => {
    const current = dataRef.current
    const messages = current.chats.find(c => c.id === current.active).messages
    save(updateChat(current, fn(messages)), persist)
  }
  const patch = (id, p, persist) => change(m => m.map(x => x.id === id ? { ...x, ...(typeof p === 'function' ? p(x) : p) } : x), persist)

  useEffect(() => {
    mounted.current = true
    window.api.getChat(CHAT_ID).then(raw => save(restoreChats(raw), false)).catch(() => setLoadError(true))
    return () => { mounted.current = false; stop() }
  }, [])
  useLayoutEffect(() => {
    const el = listRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [data?.active])
  useEffect(() => {
    if (!historyOpen) return
    const dismiss = e => {
      if (e.target.closest?.('.modal-overlay')) return
      if (e.type === 'keydown' ? e.key === 'Escape' : !historyRef.current?.contains(e.target)) setHistoryOpen(false)
    }
    document.addEventListener('pointerdown', dismiss)
    document.addEventListener('keydown', dismiss)
    return () => {
      document.removeEventListener('pointerdown', dismiss)
      document.removeEventListener('keydown', dismiss)
    }
  }, [historyOpen])
  useEffect(() => {
    const el = listRef.current
    if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 160) el.scrollTop = el.scrollHeight
  }, [msgs])

  // 右键菜单“问 AI”发来的请求
  useEffect(() => {
    if (!loaded || locked || !request || handled.current === request.id) return
    handled.current = request.id
    onRequestHandled?.()
    ask({ quick: request.kind, works: request.works })
  }, [request, loaded, locked])

  // 发给 AI 的历史：之前几轮只保留最终回答和操作结果，工具结果不再重复发送
  const historyOf = list => {
    const h = []
    for (const m of list) {
      if (m.pending || m.error || (m.role === 'assistant' && !m.content && !m.actions?.length)) continue
      if (m.role === 'user') h.push({ role: 'user', content: m.content })
      else {
        let c = m.content || ''
        if (m.groups?.length) c += '\n查重结果（前 20 组）：' + m.groups.slice(0, 20).map(({ ids }, i) =>
          '第' + (i + 1) + '组 ' + ids.map(id => lib.workOf(id)).filter(Boolean).map(w => '《' + w.title + '》[#' + bookRef(lib, w) + ']').join('、')).join('\n')
        if (m.actions?.length) c += `\n\n（我提出了 ${m.actions.length} 项操作，${m.actState === 'done' ? `用户已执行：${(m.result?.done || []).join('；') || '无'}` : m.actState === 'dismissed' ? '用户没有执行' : '用户还没决定'}）`
        h.push({ role: 'assistant', content: c })
      }
    }
    const out = h.slice(-12)
    while (out.length && out[0].role !== 'user') out.shift()
    return out
  }

  async function ask({ text, quick, works, verification }) {
    if (locked) return
    if (!loaded) return
    setHistoryOpen(false)
    const L = libRef.current
    const ws = works || targets
    if (text && duplicateRequest.test(text.replace(/\s/g, ''))) {
      const folder = !wholeLibrary && view.type === 'folder' && !/书库|全部/.test(text) ? view.value : ''
      const scope = folder ? '「' + title + '」及子文件夹' : '全部图书'
      const groups = duplicateGroups(searchWorks(L, { folder })).map(({ works, reason }) => ({ ids: works.map(w => w.id), reason }))
      const content = groups.length ? `在${scope}中找到 **${groups.length} 组疑似重复**。可以同看一组书，或先核对本地文件。` : `在${scope}中没有发现疑似重复的书。`
      setInput('')
      change(m => [...m, { id: uid(), role: 'user', display: text, content: text },
        { id: uid(), role: 'assistant', content, groups }], true)
      requestAnimationFrame(() => listRef.current?.lastElementChild?.scrollIntoView({ block: 'start' }))
      return
    }
    if (!aiReady(ai)) return lib.openSettings('ai')
    if (quick && ws.length > 40) return toast('请每次选择不超过 40 本书，分批分析。')
    if (works) attach(works)
    const q = quick && QUICK[quick]
    if (q && !ws.length) return
    const prompt = q ? q.prompt(L, ws) : text
    const display = q ? `${q.label}：${ws.length > 2 ? `${T(ws.slice(0, 2))}等 ${ws.length} 本` : T(ws)}` : text
    const introduction = !quick && ws.length === 1 && /介绍|简介|总览/.test(text)
    let ctx = contextText(L, wholeLibrary && !works ? { view: { type: 'all' }, title: '全部图书', list: L.works } : { view, title, list, selected: ws })
    if ((quick === 'intro' || introduction) && ws[0].description) ctx += '\n书库简介：' + String(ws[0].description).slice(0, 1500)
    if (verification) {
      const refs = ids => ids.map(id => bookRef(L, { id })).join('、')
      const matches = verification.matches.map(refs).join('；')
      ctx += `\n本次本地 SHA-256 核对中，内容相同的文件组：${matches || '无'}。未核对：${refs(verification.skipped) || '无'}。即使内容相同，阅读进度和笔记也独立保存。`
    }
    const pre = q?.pre?.(L, ws) || (introduction ? QUICK.intro.pre(L, ws) : [])
    const offline = !quick && /(?:不|别|禁止|无需|不用|不要|请勿).{0,3}(?:上网|联网|网络|网上)|离线|只看|仅根据/.test(text)
    if (!quick) setInput('')
    await turn({
      id: uid(), role: 'user', display,
      content: (ctx ? `<context>\n${ctx}\n</context>\n\n` : '') + prompt,
      pre: offline ? pre.filter(c => c.name !== 'online') : pre,
    })
  }

  // 一轮问答：先执行预查的工具，再交给 AI（AI 还可能继续调用工具），最后整理出建议的操作
  async function turn(user, previous = msgs) {
    const asst = { id: uid(), role: 'assistant', content: '', pending: true, tools: [] }
    const history = historyOf(previous)
    // 先落盘问题，意外退出后仍可重试。流式增量只在内存中更新。
    change(() => [...previous, user, { ...asst, pending: false, stopped: true }], true)
    patch(asst.id, { pending: true, stopped: false })
    setBusy(true)
    stopRef.current = false
    requestAnimationFrame(() => { if (listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight })

    try {
      let content = user.content
      const pre = user.pre || []
      // 网络查询和书内取样互不依赖，尤其是读取大 PDF 时。
      const online = pre.find(c => c.name === 'online')
      const work = online && workByRef(libRef.current, online.args.book)
      const lookup = work && window.api.lookupBook(work.id).catch(() => [])
      const preTools = pre.map(c => ({ id: uid(), label: c.name === 'online' ? '查询网上书目' : toolLabel(c), state: 'running' }))
      if (pre.length) {
        patch(asst.id, { tools: [...preTools] })
        const results = []
        for (let i = 0; i < pre.length && !stopRef.current; i++) {
          const { name } = pre[i]
          let result
          if (name === 'online') {
            const records = lookup ? await lookup : []
            const sources = records.map(({ source, url }) => ({ source, url }))
            patch(asst.id, { sources })
            if (!records.length) preTools[i].label = '未匹配到网上书目'
            result = records.length ? JSON.stringify(records) : '未取得可匹配的网上资料。仅结合书内信息和已有知识，不要声称已联网核实。'
          } else result = await runTool(() => libRef.current, pre[i])
          results.push(`<tool_result name="${name}">\n${result.slice(0, 24000)}\n</tool_result>`)
          preTools[i] = { ...preTools[i], state: 'done' }
          patch(asst.id, { tools: [...preTools] })
        }
        content += '\n\n相关资料已经查好：\n' + results.join('\n')
      }

      const res = stopRef.current ? { stopped: true, text: '' } : await runTurn({
        getLib: () => libRef.current,
        system: systemPrompt(libRef.current),
        history: [...history, { role: 'user', content }],
        hooks: {
          onText: t => patch(asst.id, { content: t }),
          onTool: tools => patch(asst.id, { tools: [...preTools, ...tools] }),
          setReq: id => { reqRef.current = id },
          stopped: () => stopRef.current,
        },
      })
      const actions = (res.actions || []).slice(0, 60)
        .map(a => ({ a, d: describeAction(libRef.current, a) }))
        .filter(x => x.d)
        .map(({ a, d }) => ({ ...a, _target: actionTarget(libRef.current, a, d), _text: d.text, _icon: d.icon, _danger: !!d.danger, _on: !d.danger }))
        .filter(a => a._target)
      patch(asst.id, x => ({
        pending: false, content: res.text || '', error: res.error || null, stopped: !!res.stopped,
        tools: (x.tools || []).map(t => ({ ...t, state: 'done' })),
        actions: actions.length ? actions : undefined, actState: actions.length ? 'pending' : undefined,
      }), true)
    } catch (e) {
      patch(asst.id, { pending: false, error: e.message || String(e) }, true)
    } finally {
      setBusy(false)
      reqRef.current = null
    }
  }

  const stop = () => {
    stopRef.current = true
    if (reqRef.current) window.api.aiAbort(reqRef.current)
  }
  const submit = () => {
    const t = input.trim()
    if (!t || locked) return
    ask({ text: t })
  }
  // 重新生成：沿用当时的问题原文（含当时的界面上下文），预查的资料重新查一遍
  const retry = m => {
    if (busy) return
    const i = msgs.findIndex(x => x.id === m.id)
    const u = msgs[i - 1]
    if (!u || u.role !== 'user') return
    turn(u, msgs.slice(0, i - 1))
  }

  // ---------- 操作卡片 ----------
  const toggleAct = (m, i) => patch(m.id, x => ({ actions: x.actions.map((a, j) => j === i ? { ...a, _on: !a._on } : a) }))
  const execActions = async m => {
    const chosen = m.actions.filter(a => a._on)
    if (!chosen.length) return
    patch(m.id, { actState: 'running' })
    const result = await runActions(libRef.current, chosen, { deleteBooks })
    patch(m.id, { actState: 'done', result }, true)
    if (result.failed.length) toast(`有 ${result.failed.length} 项没有完成`, 'error')
    else toast(`已完成 ${result.done.length} 项操作`, 'success')
  }
  const dismissActions = m => patch(m.id, { actState: 'dismissed' }, true)

  // 点回答里的书名：打开、定位、继续问
  const onListClick = e => {
    const group = e.target.closest('.show-group')
    if (group?.dataset.refs) {
      const works = [...new Set(group.dataset.refs.split(',').map(r => workByRef(libRef.current, r)).filter(Boolean))]
      if (works.length) showWorks(works)
      return
    }
    const a = e.target.closest('.book-ref, .folder-ref')
    if (!a) return
    e.preventDefault()
    const L = libRef.current
    if (a.classList.contains('folder-ref')) {
      const f = folderByRef(L, a.dataset.ref)
      if (f) openFolder(f.id)
      return
    }
    const w = workByRef(L, a.dataset.ref)
    if (!w) return toast('这本书已经不在书库里了')
    const r = a.getBoundingClientRect()
    openMenu({ clientX: r.left, clientY: r.bottom + 4 }, [
      { label: w.progress > 0 ? '继续阅读' : '开始阅读', icon: BookOpen, onClick: () => L.openBook(w.id) },
      { label: '在书库中定位', icon: LocateFixed, onClick: () => locate(w) },
      { label: '思维导图', icon: Network, onClick: () => L.openMindMap(w.id) },
      { sep: true },
      ...['intro', 'concepts', 'versions', 'similar'].map(k => ({ label: `AI：${QUICK[k].label}`, icon: Wand2, disabled: busy, onClick: () => ask({ quick: k, works: [w] }) })),
    ])
  }

  const ctxLabel = targets.length ? (targets.length === 1 ? targets[0].title : `已选 ${targets.length} 本`)
    : wholeLibrary ? '全部图书' : title || '全部图书'
  const ContextIcon = targets.length ? BookOpen : view.type === 'folder' && !wholeLibrary ? Folder : LibraryBig
  const resetContext = () => {
    attach([])
    inputRef.current?.focus()
  }
  const saveHistory = next => {
    if (next.active !== data.active) {
      setInput('')
      setContext(null)
    }
    save(next)
  }

  return (
    <aside className="r-panel right ai lib-ai">
      <div className="r-panel-head">
        <span className="ai-mark"><Sparkles size={14} strokeWidth={2.2} /></span>
        <span className="panel-title">书库管家</span>
        {aiReady(ai) && <span className="model-chip" title={aiLabel(ai)}>{aiLabel(ai) || 'AI'}</span>}
        <span style={{ flex: 1 }} />
        <div ref={historyRef}>
          <button className="icon-btn" title="历史对话" aria-expanded={historyOpen} disabled={!loaded} onClick={() => setHistoryOpen(v => !v)}><HistoryIcon size={16} /></button>
          {historyOpen && <History data={data} busy={locked} save={saveHistory} close={() => setHistoryOpen(false)} />}
        </div>
        <button className="icon-btn" title="AI 设置" onClick={() => lib.openSettings('ai')}><Settings size={15} /></button>
        <button className="icon-btn" title="关闭" onClick={onClose}><X size={16} /></button>
      </div>

      {!loaded && <div className="catalog-empty">{loadError ? '读取历史失败，已暂停写入以保护原记录。' : '正在读取历史…'}</div>}
      {loaded && <>
      <div className="ai-list" ref={listRef} onClick={onListClick}>
        {!aiReady(ai) && (
          <div className="ai-setup">
            <div className="confirm-icon"><KeyRound size={22} strokeWidth={1.8} /></div>
            <div className="confirm-title">开启 AI 分析</div>
            <div className="confirm-msg">发送“查重”即可核对本地文件。配置 AI 后可随时提问、分析书籍和整理归类。</div>
            <button className="btn btn-primary" onClick={() => lib.openSettings('ai')}>打开 AI 设置</button>
          </div>
        )}
        {aiReady(ai) && !msgs.length && (
          <div className="ai-welcome">
            <div className="welcome-icon"><LibraryBig size={25} strokeWidth={1.7} /></div>
            <div className="hello">今天想读些什么？</div>
            <div className="muted">
              {targets.length ? '告诉我你想了解什么，我会结合已选的书回答。' : <>输入“查重”找出重复的书，<br />或右键点击图书，选择“书籍介绍”。</>}
            </div>
          </div>
        )}
        {msgs.map(m => m.role === 'user' ? (
          <div key={m.id} className="msg user"><div className="bubble">{m.display}</div></div>
        ) : (
          <div key={m.id} className="msg assistant">
            {m.tools?.length > 0 && (
              <div className="tool-steps">
                {m.tools.map(t => (
                  <span key={t.id} className={`tool-step ${t.state}`}>
                    {t.state === 'running' ? <Loader2 size={11} className="spin" /> : <Check size={11} strokeWidth={2.6} />}{t.label}
                  </span>
                ))}
              </div>
            )}
            {m.error ? (
              <div className="msg-error"><span className="status-line err">请求失败</span><div>{m.error}</div></div>
            ) : m.pending && !m.content ? (
              <div className="typing"><i /><i /><i /></div>
            ) : (
              <Answer lib={lib} content={m.content} />
            )}
            {m.groups?.length > 0 && <DuplicateResults groups={m.groups} {...{ locate, showWorks, ask }} busy={locked} />}
            {m.sources?.length > 0 && <div className="book-sources">
              参考书目
              {m.sources.map(({ source, url }) => <button key={url} className="catalog-link" title={url} onClick={() => window.api.openExternal(url)}>{source} ↗</button>)}
            </div>}
            {m.actions?.length > 0 && (
              <div className={`act-card ${m.actState}`}>
                <div className="act-head">
                  {m.actState === 'done' ? `已执行 ${m.result?.done.length || 0} 项${m.result?.failed.length ? `，${m.result.failed.length} 项失败` : ''}`
                    : m.actState === 'dismissed' ? '已忽略这些操作'
                    : `建议的操作（${m.actions.length} 项，勾选后执行）`}
                </div>
                <div className="act-list">
                  {m.actions.map((a, i) => {
                    const Icon = ACT_ICON[a._icon] || Folder
                    const editable = m.actState === 'pending'
                    return (
                      <label key={i} className={`act-item ${a._danger ? 'danger' : ''} ${a._on ? '' : 'off'}`}>
                        {editable
                          ? <input type="checkbox" checked={!!a._on} onChange={() => toggleAct(m, i)} />
                          : <span className="act-dot">{m.actState === 'done' && a._on && m.result?.done.includes(a._text) ? <Check size={12} strokeWidth={2.6} /> : null}</span>}
                        <Icon size={13} className="ico" />
                        <span className="t">{a._text}</span>
                      </label>
                    )
                  })}
                </div>
                {m.result?.failed.length > 0 && <div className="act-fail">{m.result.failed.join('\n')}</div>}
                {(m.actState === 'pending' || m.actState === 'running') && (
                  <div className="act-btns">
                    <button className="btn btn-sm" disabled={locked} onClick={() => dismissActions(m)}>忽略</button>
                    <button className="btn btn-sm btn-primary" disabled={locked || !m.actions.some(a => a._on)} onClick={() => execActions(m)}>
                      {m.actState === 'running' ? <><span className="spinner" />执行中…</> : `执行所选（${m.actions.filter(a => a._on).length}）`}
                    </button>
                  </div>
                )}
              </div>
            )}
            {!m.pending && (
              <div className="msg-actions">
                {m.content && <button className="icon-btn mini" title="复制" onClick={() => { navigator.clipboard.writeText(m.content.replace(/\s*\[#[bf][0-9a-z]{5,7}\]/g, '')); toast('已复制') }}><Copy size={13} /></button>}
                {m === msgs.at(-1) && !m.groups && m.actState !== 'done' && <button className="icon-btn mini" title="重新生成" onClick={() => retry(m)} disabled={locked || !aiReady(ai)}><RotateCcw size={13} /></button>}
                {m.stopped && <span className="muted" style={{ fontSize: 11.5 }}>已停止</span>}
              </div>
            )}
          </div>
        ))}
      </div>

      <div className="composer">
        <textarea ref={inputRef} rows={1} value={input} aria-label="给书库管家发消息"
          placeholder={targets.length === 1 ? '继续聊聊这本书…' : '问问你的书库…'}
          onChange={e => setInput(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit() } }} />
        <div className="composer-bar">
          <button className="new-chat" title="新建对话" aria-label="新建对话" disabled={locked} onClick={() => {
            save(newChat(data))
            setInput('')
            setHistoryOpen(false)
            resetContext()
          }}><SquarePen size={14} />新对话</button>
          <span className="composer-divider" />
          <div className={`chat-scope ${targets.length ? 'attached' : ''}`} title={ctxLabel}>
            <ContextIcon size={14} />
            <span>{ctxLabel}</span>
            {(targets.length > 0 || (!wholeLibrary && view.type !== 'all' && title)) &&
              <button title="切回全部图书" onClick={resetContext}><X size={12} /></button>}
          </div>
          {busy ? (
            <button className="send stop" title="停止" onClick={stop}><Square size={12} fill="currentColor" /></button>
          ) : (
            <button className="send" title="发送 (Enter) · Shift + Enter 换行" disabled={!input.trim() || locked} onClick={submit}><ArrowUp size={18} strokeWidth={2.4} /></button>
          )}
        </div>
      </div>
      </>}
    </aside>
  )
}

