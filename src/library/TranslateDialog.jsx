// 整本翻译成中文版：选版式和模型，开始后在后台译，进度在“转换与翻译”里
import { useEffect, useState } from 'react'
import { Languages, KeyRound } from 'lucide-react'
import { useLib } from '../App.jsx'
import { Modal, toast } from '../lib/ui.jsx'
import { aiReady, aiLabel } from '../lib/ai.js'
import { buildEpubFiles } from '../lib/toEpub.js'
import { FORMAT_LABEL, formatsOf, translationSource } from './model.js'
import { errText } from './actions.js'

const MODEL_HINT = { haiku: '最快、最省额度，适合快速浏览', sonnet: '推荐：译文通顺，速度也快', opus: '文笔最好，慢一些，额度用得多' }
const LAYOUT_HINT = { zh: '整本都是中文，像正式的中译本', bi: '每段中文下面附上原文，适合学外语' }

export default function TranslateDialog({ works, onClose }) {
  const lib = useLib()
  const { ai, translate: cfg } = lib.settings
  const set = patch => lib.updateSettings({ translate: patch })
  const jobs = works.map(w => ({ work: w, src: translationSource(w) })).filter(j => j.src)
  const one = jobs.length === 1 ? jobs[0] : null
  const pdfs = jobs.filter(j => j.src.format === 'pdf').length
  const [info, setInfo] = useState(null) // { chars, calls, done, chinese } | { error }
  const [engine, setEngine] = useState(null)
  const [fresh, setFresh] = useState(false)
  const [busy, setBusy] = useState('')

  // MOBI 等格式要先整理成 EPUB 才能译；整理一次就存着
  const prepare = async src => {
    if (['epub', 'pdf'].includes(src.format)) return
    await window.api.bookTransSource(src.id, await buildEpubFiles(src))
  }
  useEffect(() => {
    let alive = true
    if (pdfs) window.api.convertStatus(false).then(s => alive && setEngine(s))
    if (one && one.src.format !== 'pdf' && !one.src.cloud) {
      prepare(one.src).then(() => window.api.bookTransInspect(one.src.id)).then(r => alive && setInfo(r), e => alive && setInfo({ error: errText(e) }))
    }
    return () => { alive = false }
  }, [])

  const noEngine = pdfs > 0 && engine && !engine.found
  const start = async () => {
    setBusy('正在准备…')
    let ok = 0
    for (const { work, src } of jobs) {
      try {
        if (!one || src.cloud) await prepare(src)
        await window.api.bookTransStart({
          bookId: src.id, members: formatsOf(work).map(m => m.id), fresh, layout: cfg.layout, model: ai.useSubscription ? cfg.model : '',
        })
        ok++
      } catch (e) { toast(`《${work.title}》${errText(e)}`, 'error') }
    }
    if (ok) toast(ok > 1 ? `已开始翻译 ${ok} 本书，会一本接一本译` : '已开始翻译，可以在“转换与翻译”里看进度', 'success')
    onClose()
  }

  if (!aiReady(ai)) {
    return (
      <Modal title="翻译成中文版" onClose={onClose} width={440}
        footer={<><button className="btn" onClick={onClose}>取消</button><button className="btn btn-primary" onClick={() => { onClose(); lib.openSettings('ai') }}>打开 AI 设置</button></>}>
        <div className="modal-body tb-body"><p><KeyRound size={15} /> 翻译要用 AI：可以直接用本机 Claude Code 登录的 Claude 订阅，或填入任一服务的 API Key。</p></div>
      </Modal>
    )
  }

  const minutes = info?.calls ? Math.max(1, Math.round(info.calls * (1 - (fresh ? 0 : info.done)) * 5 / 60)) : 0
  const Seg = ({ k, options }) => (
    <div className="seg">{options.map(([v, l]) => <button key={v} className={cfg[k] === v ? 'active' : ''} onClick={() => set({ [k]: v })}>{l}</button>)}</div>
  )
  const blocked = !jobs.length || noEngine || (one && (info?.error || info?.chinese))
  return (
    <Modal title="翻译成中文版" onClose={onClose} width={520}
      footer={<>
        <button className="btn" onClick={onClose}>取消</button>
        {noEngine
          ? <button className="btn btn-primary" onClick={() => { onClose(); lib.openSettings('convert') }}>设置转换引擎</button>
          : <button className="btn btn-primary" disabled={!!busy || !!blocked} onClick={start}>{busy ? <span className="spinner" /> : <Languages size={15} />}{busy || (!info?.done || fresh ? '开始翻译' : info.done > 0.999 ? '生成中文版' : '接着翻译')}</button>}
      </>}>
      <div className="modal-body tb-body">
        <div className="tb-book">
          <b>{one ? one.work.title : `${jobs.length} 本书`}</b>
          <span className="muted">
            {!jobs.length ? '没有可以翻译的文件（漫画、图片类的书暂不支持）'
              : !one ? '一本接一本地译'
              : one.src.format === 'pdf' ? 'PDF'
              : info?.error ? '' : info ? `${FORMAT_LABEL[one.src.format]} · ${info.chars < 1e4 ? info.chars : `约 ${(info.chars / 1e4).toFixed(info.chars < 1e5 ? 1 : 0)} 万`} 字符 · ${info.done > 0.999 && !fresh ? '已经译好，马上生成' : `大约 ${minutes} 分钟`}`
              : one.src.cloud ? `${FORMAT_LABEL[one.src.format]} · 在 OneDrive 云端，开始后会自动下载` : '正在看这本书有多长…'}
          </span>
        </div>
        {info?.error && <div className="tr-error">{info.error}</div>}
        {info?.chinese && <div className="tr-error">这本书基本上都是中文，不用翻译。</div>}
        {pdfs > 0 && (noEngine
          ? <div className="tr-error">PDF 要先识别成文字才能翻译，但没有找到转换引擎。请在设置里指定“PDF 电子书转换”项目的位置。</div>
          : <p className="muted">{one ? '这本' : `其中 ${pdfs} 本`} PDF 会先自动转成 EPUB（识别文字、段落、公式和图片，扫描版也可以），接着翻译，中间不用管。</p>)}
        <div className="set-card">
          <div className="set-row"><span className="k">版式</span><div className="v tb-opt"><Seg k="layout" options={[['zh', '纯中文'], ['bi', '双语对照']]} /><span className="hint">{LAYOUT_HINT[cfg.layout]}</span></div></div>
          <div className="set-row"><span className="k">模型</span><div className="v tb-opt">
            {ai.useSubscription
              ? <><Seg k="model" options={[['haiku', 'Haiku'], ['sonnet', 'Sonnet'], ['opus', 'Opus']]} /><span className="hint">{MODEL_HINT[cfg.model]}</span></>
              : <span className="hint">{aiLabel(ai)}（按 API 用量计费，整本书用量不小；在“设置 → AI 助手”里更换）</span>}
          </div></div>
        </div>
        {info?.done > 0 && (
          <label className="form-check"><input type="checkbox" checked={fresh} onChange={e => setFresh(e.target.checked)} />
            上次已译好 {Math.round(info.done * 100)}%，默认直接沿用。勾选则丢掉旧译文，从头重译</label>
        )}
        <p className="muted">中文版是一本单独的 EPUB，放在原书旁边并和它合并成一本，原书不会改动。图片、公式、注释、目录都保留；索引和参考文献按惯例留原文。{ai.useSubscription ? '用的是 Claude 订阅额度，用完会自动停下，恢复后接着译。' : ''}</p>
      </div>
    </Modal>
  )
}
