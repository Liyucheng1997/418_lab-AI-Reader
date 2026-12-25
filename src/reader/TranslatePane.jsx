// 翻译对照：把正在看的这一屏逐段译成目标语言，和原文并排；选中词句时在这里直接给出翻译和讲解
import { useEffect, useMemo, useRef, useState } from 'react'
import { marked } from 'marked'
import DOMPurify from 'dompurify'
import { X, RotateCw, Pause, Play, Copy, NotebookPen, ChevronLeft, ChevronRight, MousePointerClick, KeyRound, Quote, BookText, Highlighter } from 'lucide-react'
import { useLib } from '../App.jsx'
import { toast } from '../lib/ui.jsx'
import { aiReady } from '../lib/ai.js'
import { FONTS } from './theme.js'
import { PaneTabs, usePaneResize } from './paneShared.jsx'
import { hoverPair, clearPair } from './sentences.js'
import { fingerprint, hasLetters, alreadyIn, parseNumbered } from './segments.js'

const uid = () => Math.random().toString(36).slice(2, 10)
const md = text => DOMPurify.sanitize(marked.parse(text || '', { breaks: true }))
const MAX_CHARS = 7000 // 一次请求最多送这么多原文

export default function TranslatePane({
  record, partner, pairOn, setPairOn, getSegments, locKey, hoverText, lookup, autoLookup, setAutoLookup, onSaveNote, onClose,
  modes, setMode, rs, theme, width, setWidth, chapter, whole,
}) {
  const lib = useLib()
  const ai = lib.settings.ai
  const lang = ai.targetLang || '中文'
  const paneRef = useRef()
  const bodyRef = useRef()
  const { divider, shield } = usePaneResize(paneRef, setWidth)

  const cache = useRef(null) // { 语言:段落指纹 → 译文 }，按书存盘
  const [loaded, setLoaded] = useState(false)
  const [segs, setSegs] = useState([])
  const [partial, setPartial] = useState(null) // 正在输出的那一段：{ key, text }
  const [, bump] = useState(0)
  const [auto, setAutoRaw] = useState(() => localStorage.getItem('tr-auto') !== '0')
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(false)
  const running = useRef(null) // { reqId, keys: Set }
  const alive = useRef(true)
  const keyOf = text => `${lang}:${fingerprint(text)}`
  const setAuto = v => { setAutoRaw(v); localStorage.setItem('tr-auto', v ? '1' : '0') }
  const hoverKey = hoverText ? keyOf(hoverText) : null // 鼠标正停在原文的哪一段上

  useEffect(() => {
    alive.current = true
    window.api.getTranslations(record.id).then(c => { cache.current = c || {}; setLoaded(true) })
    return () => {
      alive.current = false
      if (running.current) window.api.aiAbort(running.current.reqId)
    }
  }, [record.id])

  // ---------- 逐段翻译 ----------
  const translatable = s => s.kind !== 'code' && hasLetters(s.text) && !alreadyIn(lang, s.text)

  async function request(list) {
    // 可见的段落排在前面，先出来；超出长度的留到下一次
    const batch = []
    for (let n = 0, i = 0; i < list.length && (n < MAX_CHARS || !batch.length); i++) { batch.push(list[i]); n += list[i].text.length }
    const reqId = uid()
    const job = { reqId, keys: new Set(batch.map(s => s.key)) }
    running.current = job
    setBusy(true)
    setError(null)
    const paged = batch.some(s => s.kind === 'page')
    const system = [
      `你是专业的图书译者，正在把《${record.title}》${record.author ? `（${record.author}）` : ''}译成${lang}。`,
      `要求：忠实原文、行文通顺，读起来像${lang}出版物；人名、地名、术语前后一致，第一次出现时可以在括号里保留原文；不要添加解释、注释或评论。`,
      '输入是若干带编号的段落，格式为“[[编号]] 原文”。逐段翻译，输出格式严格为“[[编号]] 译文”：每段一个编号，顺序不变，不要合并或拆分段落，不要输出其他任何内容。',
      paged ? '有的段落是一整页，原文因排版被断成了很多行：按语义连成自然段再翻译，自然段之间空一行；页眉、页脚、页码不用译。' : '',
      `已经是${lang}的段落原样输出。`,
      chapter ? `当前章节：${chapter}` : '',
    ].filter(Boolean).join('\n')
    const content = batch.map((s, i) => `[[${i + 1}]] ${s.text}`).join('\n\n')

    let text = ''
    const fresh = {}
    const absorb = final => {
      const { map, last } = parseNumbered(text)
      for (const [n, t] of map) {
        const s = batch[n - 1]
        if (!s || !t) continue
        if (n !== last || final) { if (cache.current[s.key] !== t) { cache.current[s.key] = t; fresh[s.key] = t } }
      }
      if (!alive.current) return
      if (running.current === job) {
        const cur = !final && last && batch[last - 1]
        setPartial(cur && map.get(last) ? { key: cur.key, text: map.get(last) } : null)
      }
      bump(v => v + 1)
    }
    let frame = 0
    const off = window.api.onAiDelta((id, t) => {
      if (id !== reqId) return
      text += t
      if (!frame) frame = requestAnimationFrame(() => { frame = 0; if (running.current === job) absorb(false) })
    })
    const res = await window.api.aiChat(reqId, { system, messages: [{ role: 'user', content }], subModel: ai.translateModel || undefined })
    off()
    cancelAnimationFrame(frame)
    text = res.text ?? text // 最后几段流式文字可能比“完成”到得还晚，以返回的全文为准
    const mine = running.current === job
    // 被打断（翻页了）时最后一段可能只译了一半，不存；正常结束则全部存下
    absorb(res.ok && !res.aborted)
    if (Object.keys(fresh).length) window.api.addTranslations(record.id, fresh)
    if (!mine || !alive.current) return
    running.current = null
    setBusy(false)
    setPartial(null)
    if (!res.ok) setError(res.error || '翻译失败')
    else if (!res.aborted && !Object.keys(fresh).length) setError('AI 没有返回译文') // 停在这里，不要反复重发白耗额度
    else if (!res.aborted) refreshRef.current() // 这一批好了，看看还有没有没译的（比如提前译后面的内容）
  }

  // 取当前这一屏的段落；force：手动点“翻译这一页”
  async function refresh(force) {
    if (!loaded || !alive.current) return
    const { segs: vis, ahead } = await getSegments()
    if (!alive.current) return
    const withKey = s => ({ ...s, key: keyOf(s.text) })
    const visible = vis.map(withKey)
    setSegs(visible)
    if ((!auto && !force) || !aiReady(ai)) return
    const todo = s => translatable(s) && !cache.current[s.key]
    const need = visible.filter(todo)
    const job = running.current
    if (job) {
      if (need.every(s => job.keys.has(s.key))) return // 正在译的这一批已经包含了屏幕上要的
      window.api.aiAbort(job.reqId) // 翻走了：停掉旧的，先译眼前的
      running.current = null
    }
    const list = [...need, ...ahead.map(withKey).filter(todo)]
    if (list.length) request(list)
    else { setBusy(false); setPartial(null) }
  }

  const refreshRef = useRef(refresh)
  refreshRef.current = refresh
  const timer = useRef()
  const opened = useRef(Date.now())
  useEffect(() => {
    clearTimeout(timer.current)
    // 连续翻页时只译停下来的那一页；对照栏刚打开时正文还在重新排版，多等一会儿再取这一屏的段落
    timer.current = setTimeout(() => refresh(), Date.now() - opened.current < 900 ? 750 : 320)
    return () => clearTimeout(timer.current)
  }, [locKey, loaded, auto, lang, ai.translateModel])

  const retranslate = () => {
    for (const s of segs) delete cache.current[s.key]
    if (running.current) { window.api.aiAbort(running.current.reqId); running.current = null }
    bump(v => v + 1)
    refresh(true)
  }

  // ---------- 逐句对照：鼠标停在译文或原文的一句上，两边对应的句子一起亮 ----------
  const segsRef = useRef(segs)
  segsRef.current = segs
  const divOf = key => bodyRef.current?.querySelector(`[data-key="${CSS.escape(key)}"]:not(.wait):not(.live):not(.plain)`)
  useEffect(() => {
    const mine = { find: el => { const s = segsRef.current.find(s => s.el === el); return s ? divOf(s.key) : null }, show: () => {} }
    partner.current = mine
    return () => { if (partner.current === mine) partner.current = null; clearPair() }
  }, [])
  const onHover = (e, s) => {
    if (!pairOn || e.buttons || !s.el?.isConnected || partial?.key === s.key) return
    hoverPair({ el: e.currentTarget, target: e.target, x: e.clientX, y: e.clientY, other: s.el })
  }
  // 反过来：鼠标停在原文的某一段，译文里对应的那段亮起来并滚到看得见的地方
  useEffect(() => {
    if (!hoverKey) return
    bodyRef.current?.querySelector(`[data-key="${CSS.escape(hoverKey)}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [hoverKey])

  // ---------- 选中词句：翻译 + 讲解 ----------
  const [cards, setCards] = useState([]) // 最新的在前
  const [cur, setCur] = useState(0)
  const lastLookup = useRef(null)
  const lookupReq = useRef(null)
  useEffect(() => {
    if (!lookup || lookup.id === lastLookup.current || !aiReady(ai)) return
    lastLookup.current = lookup.id
    explain(lookup)
  }, [lookup])

  async function explain(q) {
    if (lookupReq.current) window.api.aiAbort(lookupReq.current)
    const short = q.text.length <= 40 && !/[。.!?！？;；]/.test(q.text.trim().slice(0, -1)) && q.text.trim().split(/\s+/).length <= 4
    const card = { id: q.id, text: q.text, cfi: q.cfi, index: q.index, content: '', pending: true }
    setCards(c => [card, ...c.filter(x => x.text !== q.text)].slice(0, 30))
    setCur(0)
    bodyRef.current?.scrollTo({ top: 0, behavior: 'smooth' })
    const system = [
      `你是外语阅读助手。用户在读《${record.title}》时选中了一处原文，请用${lang}帮助他读懂。回答要准、要短，直接给内容，不要寒暄，也不要复述题目。`,
      short
        ? `用户选中的是一个词或短语。按下面的格式回答（Markdown）：\n**${'「原词」'} 在这里的意思**（一个词或短语，加粗这一行）\n- 原形、词性；有读音或音标就给出\n- 常用义项 2~4 条，最贴合这句话的放第一条\n- 固定搭配或易混点（没有就不写）\n\n**这句话** 把它所在的句子译成${lang}`
        : `用户选中的是一句或一段话。按下面的格式回答（Markdown）：\n**译文**\n通顺、准确的${lang}翻译\n\n**讲解**\n逐点说明读懂它需要知道的东西：关键词和习语、长难句的结构、代词指的是什么、必要的背景。只讲真正有用的，最多 5 点，每点一两句。`,
    ].join('\n')
    const user = short
      ? `选中的词语：「${q.text}」${q.context ? `\n\n所在的段落：\n${q.context}` : ''}`
      : `选中的原文：\n${q.text}${q.context && q.context.length > q.text.length + 20 ? `\n\n所在的段落（供参考）：\n${q.context}` : ''}`
    const reqId = uid()
    lookupReq.current = reqId
    const off = window.api.onAiDelta((id, t) => {
      if (id === reqId) setCards(c => c.map(x => x.id === q.id ? { ...x, content: x.content + t } : x))
    })
    const res = await window.api.aiChat(reqId, { system, messages: [{ role: 'user', content: user }], subModel: ai.translateModel || undefined })
    off()
    if (lookupReq.current === reqId) lookupReq.current = null
    if (alive.current) setCards(c => c.map(x => x.id === q.id ? { ...x, content: res.text ?? x.content, pending: false, error: res.ok ? null : res.error } : x))
  }
  const card = cards[cur]

  // ---------- 界面 ----------
  const family = FONTS.find(f => f[0] === rs.fontFamily)?.[2]
  const style = {
    '--tr-size': `${Math.max(13, rs.fontSize - 1)}px`, '--tr-lh': rs.lineHeight, '--tr-gap': `${Math.max(0.5, rs.paraSpacing)}em`,
    fontFamily: family || undefined,
  }
  const shown = useMemo(() => segs.filter(s => s.kind !== 'code'), [segs])
  const anyText = shown.some(s => hasLetters(s.text))
  const same = anyText && shown.every(s => !hasLetters(s.text) || alreadyIn(lang, s.text))
  const waiting = shown.some(s => translatable(s) && !cache.current?.[s.key])

  return (
    <div className="cmp-pane" ref={paneRef} style={{ flexBasis: `${width * 100}%` }}>
      {divider}
      <div className={`cmp-card tr-card ${busy ? 'busy' : ''}`} style={{ '--page-bg': theme.bg, '--page-fg': theme.fg }}>
        <div className="cmp-head">
          <PaneTabs modes={modes} mode="translate" setMode={setMode} />
          <span className="fmt-tag" title="译成什么语言，可以在“设置 → AI 助手”里改">{lang}</span>
          <span className="grow" />
          {busy && <span className="tr-busy"><span className="spinner" />翻译中</span>}
          <button className={`icon-btn mini ${pairOn ? 'on' : ''}`} title={pairOn ? '鼠标停在一句上，两边对应的句子一起亮（点击关闭）' : '逐句对照：鼠标停在一句上，两边对应的句子一起亮'}
            onClick={() => setPairOn(!pairOn)}><Highlighter size={14} strokeWidth={1.9} /></button>
          <button className={`icon-btn mini ${autoLookup ? 'on' : ''}`} title={autoLookup ? '选中词句就在这里翻译、讲解（点击关闭）' : '选中词句时不自动讲解（点击打开）'}
            onClick={() => setAutoLookup(!autoLookup)}><MousePointerClick size={15} strokeWidth={1.9} /></button>
          <button className={`icon-btn mini ${auto ? 'on' : ''}`} title={auto ? '翻到哪页译到哪页（点击暂停，省额度）' : '已暂停自动翻译（点击恢复）'}
            onClick={() => setAuto(!auto)}>{auto ? <Pause size={14} strokeWidth={1.9} /> : <Play size={14} strokeWidth={1.9} />}</button>
          <button className="icon-btn mini" title="重新翻译这一页" onClick={retranslate} disabled={!shown.length}><RotateCw size={14} strokeWidth={1.9} /></button>
          <button className="icon-btn mini" title="关闭对照栏" onClick={onClose}><X size={15} /></button>
        </div>

        {/* 想直接读中文：整本译成一本中文版 */}
        {whole && !same && shown.length > 0 && (
          <div className="tr-whole">
            <BookText size={14} strokeWidth={1.9} />
            <span className="grow">{whole.job ? `整本翻译${whole.job.status === 'running' && whole.job.total ? ` ${Math.round(whole.job.done / whole.job.total * 100)}%` : '进行中'}，做好后可以直接读中文版` : whole.done ? '这本书已经有中文版' : '不想一页页对照？可以把整本书译成中文版'}</span>
            {!whole.job && <button className="btn btn-sm" onClick={whole.open}>{whole.done ? '换成中文版' : '翻译整本'}</button>}
          </div>
        )}
        <div className="tr-body" ref={bodyRef} style={style}>
          {!aiReady(ai) ? (
            <div className="ai-setup">
              <div className="confirm-icon"><KeyRound size={22} strokeWidth={1.8} /></div>
              <div className="confirm-title">先配置 AI</div>
              <div className="confirm-msg">翻译对照要用 AI：可以直接用本机 Claude Code 登录的 Claude 订阅，或填入任一服务的 API Key。</div>
              <button className="btn btn-primary" onClick={() => lib.openSettings('ai')}>打开 AI 设置</button>
            </div>
          ) : (
            <>
              {card && (
                <div className="tr-lookup">
                  <div className="tr-lookup-head">
                    <Quote size={12} />
                    <span className="q" title={card.text}>{card.text}</span>
                    {cards.length > 1 && (
                      <>
                        <button className="icon-btn mini" title="上一条" disabled={cur >= cards.length - 1} onClick={() => setCur(cur + 1)}><ChevronLeft size={14} /></button>
                        <span className="n tabular">{cards.length - cur} / {cards.length}</span>
                        <button className="icon-btn mini" title="下一条" disabled={cur <= 0} onClick={() => setCur(cur - 1)}><ChevronRight size={14} /></button>
                      </>
                    )}
                    <button className="icon-btn mini" title="收起" onClick={() => { setCards(c => c.filter(x => x.id !== card.id)); setCur(0) }}><X size={13} /></button>
                  </div>
                  {card.error ? <div className="tr-error">{card.error}</div>
                    : card.pending && !card.content ? <div className="typing"><i /><i /><i /></div>
                    : <div className="md" dangerouslySetInnerHTML={{ __html: md(card.content) }} />}
                  {!card.pending && card.content && (
                    <div className="msg-actions">
                      <button className="icon-btn mini" title="复制" onClick={() => { navigator.clipboard.writeText(card.content); toast('已复制') }}><Copy size={13} /></button>
                      <button className="icon-btn mini" title="保存到笔记（连同选中的原文）" onClick={() => onSaveNote(card.content, card.text, card.cfi, card.index)}><NotebookPen size={13} /></button>
                      <button className="icon-btn mini" title="重新讲解" onClick={() => explain({ ...card, id: uid() })}><RotateCw size={13} /></button>
                    </div>
                  )}
                </div>
              )}

              {!shown.length ? <div className="tr-empty">{loaded ? '这一页没有可以翻译的文字。' : ''}</div>
                : same ? <div className="tr-empty">这一页本来就是{lang}，不用翻译。<br />选中词句仍然可以让 AI 讲解。</div>
                : (
                  <div className="tr-text">
                    {shown.map((s, i) => {
                      const text = cache.current?.[s.key] || (partial?.key === s.key ? partial.text : '')
                      const cls = `tr-seg ${s.kind}${hoverKey === s.key ? ' hot' : ''}${partial?.key === s.key ? ' live' : ''}`
                      if (!translatable(s)) return <div key={i} data-key={s.key} className={cls + ' plain'}>{s.text}</div>
                      if (!text) {
                        return (auto || busy) && !error
                          ? <div key={i} data-key={s.key} className={cls + ' wait'} style={{ '--w': `${Math.min(100, 30 + s.text.length / 4)}%` }}><i /><i /></div>
                          : null
                      }
                      return (
                        <div key={i} data-key={s.key} className={cls} onMouseMove={e => onHover(e, s)} onMouseLeave={clearPair}>
                          {s.label && <div className="tr-page">{s.label}</div>}
                          {text.split(/\n{2,}/).map((p, j) => <p key={j}>{p}</p>)}
                        </div>
                      )
                    })}
                  </div>
                )}

              {error && (
                <div className="tr-error">翻译失败：{error}
                  <button className="btn btn-sm" onClick={() => refresh(true)}>重试</button>
                </div>
              )}
              {!auto && !busy && !error && waiting && (
                <div className="tr-empty"><button className="btn btn-primary" onClick={() => refresh(true)}>翻译这一页</button></div>
              )}
            </>
          )}
        </div>
      </div>
      {shield}
    </div>
  )
}
