// 书库 AI 助手：在书库界面右侧，帮用户介绍书、分析概念和难度、比较版本、找相似的书、整理书库
import { useEffect, useMemo, useRef, useState } from 'react'
import { marked } from 'marked'
import DOMPurify from 'dompurify'
import {
  Sparkles, X, Trash2, Settings, ArrowUp, Square, Copy, RotateCcw, KeyRound, Check, Loader2,
  Folder, FolderPlus, FolderMinus, Bookmark, Pencil, Combine, BookOpen, LocateFixed, Network, Wand2,
} from 'lucide-react'
import { useLib } from '../App.jsx'
import { toast, confirmDialog, openMenu } from '../lib/ui.jsx'
import { aiReady, aiLabel } from '../lib/ai.js'
import { deleteBooks } from './actions.js'
import { workByRef, folderByRef, bookRef, folderRef, describeAction, runActions } from './assistant/tools.js'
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
    label: '简介', one: true,
    pre: (lib, [w]) => [{ name: 'read', args: { book: bookRef(lib, w), chars: 8000 } }],
    prompt: (lib, [w]) => `请简要介绍这本书《${w.title}》[#${bookRef(lib, w)}]：作者和成书背景、核心内容与主要观点、全书结构、写作风格、适合什么样的读者、值得读的理由。控制在 400 字左右。`,
  },
  concepts: {
    label: '概念与难度', one: true,
    pre: (lib, [w]) => [{ name: 'read', args: { book: bookRef(lib, w), chars: 10000 } }],
    prompt: (lib, [w]) => `请分析《${w.title}》[#${bookRef(lib, w)}]的核心概念和阅读难度：
1. 核心概念：列出 5~10 个，每个用一两句话解释；
2. 阅读难度：1~5 星，并说明依据（术语密度、论证方式、需要的前置知识、篇幅）；
3. 预计阅读时间（按正常阅读速度）；
4. 阅读建议：怎么读更有收获，有哪些先修或配套的书（书库里有的用编号标出）。`,
  },
  versions: {
    label: '版本区别', one: true,
    pre: (lib, [w]) => [{ name: 'versions', args: { book: bookRef(lib, w) } }],
    prompt: (lib, [w]) => `《${w.title}》[#${bookRef(lib, w)}]在书库里有哪些版本或格式？请分析它们的区别（译者、出版社、版次、是否删节、扫描版还是文字版、文件格式适合怎么读），需要时读取各版本的样本来比较。最后建议保留哪个、先读哪个；如果有确实重复的，可以提出合并或删除操作。`,
  },
  similar: {
    label: '相似的书', one: true,
    pre: (lib, [w]) => [{ name: 'similar', args: { book: bookRef(lib, w) } }],
    prompt: (lib, [w]) => `从我的书库里找出和《${w.title}》[#${bookRef(lib, w)}]相似、适合接着读的书（候选不够就按主题再搜索），说明各自和它的联系与侧重；再推荐 3~5 本书库里没有、但值得找来读的书（注明“书库外”）。`,
  },
  compare: {
    label: '比较这几本', many: true,
    pre: (lib, ws) => ws.slice(0, 6).map(w => ({ name: 'book', args: { book: bookRef(lib, w) } })),
    prompt: (lib, ws) => `请比较这几本书：${T(ws)}（${R(lib, ws)}）。如果是同一本书的不同版本，分析版本差异并建议保留哪个；如果是不同的书，比较它们的主题、观点、难度和适合的读者，并建议阅读顺序。需要时读取样本。`,
  },
  organize: {
    label: '整理归类', many: true,
    prompt: (lib, ws) => `帮我整理选中的这 ${ws.length} 本书：按主题给出合理的归类方案（优先放进已有的文件夹，先用 folders 看看结构；确实需要时再新建），顺便修正明显错误的书名或作者、指出重复的书。最后给出可以执行的操作。`,
  },
  order: {
    label: '阅读顺序', many: true,
    prompt: (lib, ws) => `这几本书${T(ws)}（${R(lib, ws)}）按什么顺序读最好？请说明理由，以及每本书读的时候关注什么。`,
  },
  folderOverview: {
    label: '概览这个文件夹', folder: true,
    prompt: () => '请概览当前这个文件夹：这些书大致分成哪几类、各有哪些代表作，哪些适合入门、哪些比较难，推荐从哪几本开始读。',
  },
  folderOrganize: {
    label: '整理这个文件夹', folder: true,
    prompt: () => '帮我整理当前这个文件夹：找出重复的书和多余的版本、书名或作者明显不对的书、放错位置的书，并给出归类建议（需要时可以建子文件夹）。最后给出可以执行的操作。',
  },
  duplicates: {
    label: '找重复的书', folder: true, all: true,
    prompt: (lib, ws, folderRefStr) => `帮我找出${folderRefStr ? `这个文件夹 [#${folderRefStr}] 里` : '书库里'}重复的书（用 duplicates 工具），分析每组是同一版本的重复文件、不同格式还是不同译本/版本，建议哪些合并、哪些删除，并给出可以执行的操作。`,
  },
  next: {
    label: '下一本读什么', all: true,
    prompt: () => '根据我最近在读、读完和心愿清单里的书，从书库里推荐 5 本我接下来最值得读的书，说明理由。',
  },
  overview: {
    label: '书库概况', all: true,
    prompt: () => '请概览一下我的书库：规模、主要领域、阅读情况，有哪些明显需要整理的地方，给我几条整理建议。',
  },
  unfiled: {
    label: '整理未分类', all: true,
    prompt: () => '帮我把未分类的书归到合适的文件夹里（先看文件夹结构，优先用已有文件夹），给出可以执行的操作。',
  },
}

function quickFor(view, selected) {
  if (selected.length === 1) return ['intro', 'concepts', 'versions', 'similar']
  if (selected.length > 1) return ['compare', 'organize', 'order']
  if (view?.type === 'folder') return ['folderOverview', 'folderOrganize', 'duplicates', 'next']
  return ['overview', 'next', 'duplicates', 'unfiled']
}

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
  return DOMPurify.sanitize(marked.parse(linked, { breaks: true }))
}

export default function LibraryAssistant({ view, title, list, selected, request, onRequestHandled, locate, openFolder, onClose }) {
  const lib = useLib()
  const ai = lib.settings.ai
  const [msgs, setMsgs] = useState([])
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const listRef = useRef()
  const libRef = useRef(lib)
  libRef.current = lib
  const msgsRef = useRef([])
  msgsRef.current = msgs
  const reqRef = useRef(null)
  const stopRef = useRef(false)
  const handled = useRef(null)

  useEffect(() => {
    window.api.getChat(CHAT_ID).then(m => {
      const list = (m || []).filter(x => !x.pending)
      msgsRef.current = list
      setMsgs(list)
      setLoaded(true)
    })
  }, [])
  useEffect(() => {
    const el = listRef.current
    if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 160) el.scrollTop = el.scrollHeight
  }, [msgs])

  const persist = list => window.api.setChat(CHAT_ID, list.filter(m => !m.pending).slice(-120))
  const patch = (id, p) => setMsgs(m => m.map(x => x.id === id ? { ...x, ...(typeof p === 'function' ? p(x) : p) } : x))

  // 右键菜单“问 AI”发来的请求
  useEffect(() => {
    if (!loaded || !request || handled.current === request.id) return
    handled.current = request.id
    onRequestHandled?.()
    if (aiReady(ai)) ask({ quick: request.kind, works: request.works })
  }, [request, loaded])

  // 发给 AI 的历史：之前几轮只保留最终回答和操作结果，工具结果不再重复发送
  const historyOf = list => {
    const h = []
    for (const m of list) {
      if (m.pending || m.error || (m.role === 'assistant' && !m.content && !m.actions?.length)) continue
      if (m.role === 'user') h.push({ role: 'user', content: m.content })
      else {
        let c = m.content || ''
        if (m.actions?.length) c += `\n\n（我提出了 ${m.actions.length} 项操作，${m.actState === 'done' ? `用户已执行：${(m.result?.done || []).join('；') || '无'}` : m.actState === 'dismissed' ? '用户没有执行' : '用户还没决定'}）`
        h.push({ role: 'assistant', content: c })
      }
    }
    const out = h.slice(-12)
    while (out.length && out[0].role !== 'user') out.shift()
    return out
  }

  async function ask({ text, quick, works }) {
    if (busy) return
    const L = libRef.current
    const ws = works || selected
    const q = quick && QUICK[quick]
    if (q && (q.one || q.many) && !ws.length) return
    const cur = view?.type === 'folder' && L.folders.find(x => x.id === view.value)
    const prompt = q ? q.prompt(L, ws, cur ? folderRef(L, cur) : '') : text
    const display = q ? (q.one || q.many ? `${q.label}：${ws.length > 2 ? `${T(ws.slice(0, 2))}等 ${ws.length} 本` : T(ws)}` : q.label) : text
    const ctx = contextText(L, { view, title, list, selected: ws })
    setInput('')
    await turn({
      id: uid(), role: 'user', display,
      content: (ctx ? `<context>\n${ctx}\n</context>\n\n` : '') + prompt,
      pre: q?.pre?.(L, ws) || [], // 快捷操作需要的资料先在本地查好，省一次来回
    })
  }

  // 一轮问答：先执行预查的工具，再交给 AI（AI 还可能继续调用工具），最后整理出建议的操作
  async function turn(user) {
    const asst = { id: uid(), role: 'assistant', content: '', pending: true, tools: [] }
    const history = historyOf(msgsRef.current)
    setMsgs(m => [...m, user, asst])
    setBusy(true)
    stopRef.current = false
    requestAnimationFrame(() => { if (listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight })

    let content = user.content
    const pre = user.pre || []
    const preTools = pre.map(c => ({ id: uid(), label: toolLabel(c), state: 'running' }))
    if (pre.length) {
      patch(asst.id, { tools: [...preTools] })
      const results = []
      for (let i = 0; i < pre.length && !stopRef.current; i++) {
        results.push(`<tool_result name="${pre[i].name}">\n${(await runTool(() => libRef.current, pre[i])).slice(0, 24000)}\n</tool_result>`)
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
    setBusy(false)
    reqRef.current = null
    const actions = (res.actions || []).slice(0, 60)
      .map(a => ({ a, d: describeAction(libRef.current, a) }))
      .filter(x => x.d)
      .map(({ a, d }) => ({ ...a, _text: d.text, _icon: d.icon, _danger: !!d.danger, _on: !d.danger }))
    setMsgs(m => {
      const next = m.map(x => x.id === asst.id ? {
        ...x, pending: false, content: res.text || '', error: res.error || null, stopped: !!res.stopped,
        tools: (x.tools || []).map(t => ({ ...t, state: 'done' })),
        actions: actions.length ? actions : undefined, actState: actions.length ? 'pending' : undefined,
      } : x)
      persist(next)
      return next
    })
  }

  const stop = () => {
    stopRef.current = true
    if (reqRef.current) window.api.aiAbort(reqRef.current)
  }
  const submit = () => {
    const t = input.trim()
    if (!t || busy) return
    ask({ text: t })
  }
  // 重新生成：沿用当时的问题原文（含当时的界面上下文），预查的资料重新查一遍
  const retry = m => {
    if (busy) return
    const i = msgs.findIndex(x => x.id === m.id)
    const u = msgs[i - 1]
    if (!u || u.role !== 'user') return
    const rest = msgs.slice(0, i - 1)
    setMsgs(rest)
    msgsRef.current = rest
    setTimeout(() => turn(u))
  }

  const clear = async () => {
    if (!msgs.length) return
    if (!(await confirmDialog({ title: '清空书库助手的对话？', message: '对话记录会被删除，书库不受影响。', danger: true, okText: '清空' }))) return
    setMsgs([]); persist([])
  }

  // ---------- 操作卡片 ----------
  const toggleAct = (m, i) => patch(m.id, x => ({ actions: x.actions.map((a, j) => j === i ? { ...a, _on: !a._on } : a) }))
  const execActions = async m => {
    const chosen = m.actions.filter(a => a._on)
    if (!chosen.length) return
    patch(m.id, { actState: 'running' })
    const result = await runActions(libRef.current, chosen, { deleteBooks })
    setMsgs(list => {
      const next = list.map(x => x.id === m.id ? { ...x, actState: 'done', result } : x)
      persist(next)
      return next
    })
    if (result.failed.length) toast(`有 ${result.failed.length} 项没有完成`, 'error')
    else toast(`已完成 ${result.done.length} 项操作`, 'success')
  }
  const dismissActions = m => setMsgs(list => {
    const next = list.map(x => x.id === m.id ? { ...x, actState: 'dismissed' } : x)
    persist(next)
    return next
  })

  // 点回答里的书名：打开、定位、继续问
  const onListClick = e => {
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

  const quick = quickFor(view, selected)
  const ctxLabel = selected.length ? `已选 ${selected.length} 本${selected.length === 1 ? `：《${selected[0].title}》` : ''}`
    : view?.type === 'folder' ? `当前文件夹：${title}` : title ? `当前：${title}` : ''

  return (
    <aside className="r-panel right ai lib-ai">
      <div className="r-panel-head">
        <span className="ai-mark"><Sparkles size={14} strokeWidth={2.2} /></span>
        <span className="panel-title">书库助手</span>
        {aiReady(ai) && <span className="model-chip" title={aiLabel(ai)}>{aiLabel(ai) || 'AI'}</span>}
        <span style={{ flex: 1 }} />
        <button className="icon-btn" title="清空对话" onClick={clear} disabled={!msgs.length || busy}><Trash2 size={15} /></button>
        <button className="icon-btn" title="AI 设置" onClick={() => lib.openSettings('ai')}><Settings size={15} /></button>
        <button className="icon-btn" title="关闭" onClick={onClose}><X size={16} /></button>
      </div>

      <div className="ai-list" ref={listRef} onClick={onListClick}>
        {!aiReady(ai) && (
          <div className="ai-setup">
            <div className="confirm-icon"><KeyRound size={22} strokeWidth={1.8} /></div>
            <div className="confirm-title">先配置 AI</div>
            <div className="confirm-msg">可以直接用本机 Claude Code 登录的 Claude 订阅，或填入任一服务的 API Key。</div>
            <button className="btn btn-primary" onClick={() => lib.openSettings('ai')}>打开 AI 设置</button>
          </div>
        )}
        {aiReady(ai) && !msgs.length && (
          <div className="ai-welcome">
            <div className="hello">管好你的书库。</div>
            <div className="muted">
              介绍一本书、分析概念和难度、比较不同版本、找相似的书、整理归类都可以问我。
              选中书（Ctrl + 点击）或在书上右键选“问 AI”，我会针对那几本书回答。
            </div>
            <div className="quick-grid">
              {quick.map(k => <button key={k} className="quick-card" onClick={() => ask({ quick: k })}>{QUICK[k].label}</button>)}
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
              <div className="md" dangerouslySetInnerHTML={{ __html: render(lib, m.content) }} />
            )}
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
                          : <span className="act-dot">{m.actState === 'done' && a._on ? <Check size={12} strokeWidth={2.6} /> : null}</span>}
                        <Icon size={13} className="ico" />
                        <span className="t">{a._text}</span>
                      </label>
                    )
                  })}
                </div>
                {m.result?.failed.length > 0 && <div className="act-fail">{m.result.failed.join('\n')}</div>}
                {(m.actState === 'pending' || m.actState === 'running') && (
                  <div className="act-btns">
                    <button className="btn btn-sm" disabled={m.actState === 'running'} onClick={() => dismissActions(m)}>忽略</button>
                    <button className="btn btn-sm btn-primary" disabled={m.actState === 'running' || !m.actions.some(a => a._on)} onClick={() => execActions(m)}>
                      {m.actState === 'running' ? <><span className="spinner" />执行中…</> : `执行所选（${m.actions.filter(a => a._on).length}）`}
                    </button>
                  </div>
                )}
              </div>
            )}
            {!m.pending && (
              <div className="msg-actions">
                {m.content && <button className="icon-btn mini" title="复制" onClick={() => { navigator.clipboard.writeText(m.content.replace(/\s*\[#[bf][0-9a-z]{5,7}\]/g, '')); toast('已复制') }}><Copy size={13} /></button>}
                <button className="icon-btn mini" title="重新生成" onClick={() => retry(m)} disabled={busy}><RotateCcw size={13} /></button>
                {m.stopped && <span className="muted" style={{ fontSize: 11.5 }}>已停止</span>}
              </div>
            )}
          </div>
        ))}
      </div>

      {aiReady(ai) && msgs.length > 0 && (
        <div className="quick-row">
          {quick.map(k => <button key={k} className="chip" disabled={busy} onClick={() => ask({ quick: k })}>{QUICK[k].label}</button>)}
        </div>
      )}
      <div className="composer">
        {ctxLabel && <div className="composer-ctx" title="提问时会附带这些信息">{ctxLabel}</div>}
        <textarea rows={2} value={input} disabled={!aiReady(ai)}
          placeholder="问问你的书库，回车发送，Shift + 回车换行"
          onChange={e => setInput(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit() } }} />
        <div className="composer-bar">
          <span style={{ flex: 1 }} />
          {busy ? (
            <button className="send stop" title="停止" onClick={stop}><Square size={12} fill="currentColor" /></button>
          ) : (
            <button className="send" title="发送" disabled={!input.trim() || !aiReady(ai)} onClick={submit}><ArrowUp size={16} strokeWidth={2.4} /></button>
          )}
        </div>
      </div>
    </aside>
  )
}

