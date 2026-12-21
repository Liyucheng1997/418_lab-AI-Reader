// 格式转换：把扫描版 PDF 转成 EPUB 的任务列表（进度、继续、直接生成、打开成品）
import { useEffect, useState } from 'react'
import { FileOutput, Play, Square, X, BookOpen, ScrollText, Zap, Columns2, Settings, RotateCw, CheckCircle2, CircleAlert } from 'lucide-react'
import { useLib } from '../App.jsx'
import { Modal, toast } from '../lib/ui.jsx'
import { errText } from './actions.js'

const STAGE = { ocr: '识别文字', outline: '分析结构', proofread: '校对', build: '生成 EPUB' }
const STATUS = { queued: '排队中', paused: '已暂停', error: '转换出错', canceled: '已取消' }
const dur = s => s == null ? '' : s < 60 ? `${Math.max(1, Math.round(s))} 秒` : s < 3600 ? `${Math.round(s / 60)} 分钟` : `${Math.floor(s / 3600)} 小时 ${Math.round(s % 3600 / 60)} 分`

export default function Conversions() {
  const lib = useLib()
  const list = lib.conversions
  const [engine, setEngine] = useState(null)
  const [log, setLog] = useState(null) // { title, text }
  useEffect(() => { window.api.convertStatus(false).then(setEngine) }, [list.length])

  const act = async (c, action) => {
    try { await window.api.convertAction(c.jobId, action) } catch (e) { toast(errText(e), 'error') }
  }
  const showLog = async c => {
    try { setLog({ title: c.title, text: await window.api.convertLog(c.jobId) }) } catch (e) { toast(errText(e), 'error') }
  }
  const active = list.filter(c => !c.delivered && ['running', 'queued'].includes(c.status)).length

  return (
    <>
      <div className="lib-head">
        <div className="titles">
          <div className="crumbs" />
          <div className="lib-title">格式转换</div>
          <div className="lib-sub">
            把扫描版 PDF 转成可调字体、可复制做笔记的 EPUB，保存在 PDF 同一个文件夹里，并和原书合并成一本
            {active > 0 && ` · ${active} 本进行中`}
          </div>
        </div>
        <div className="lib-tools">
          {engine && !engine.found && <span className="status-line err">没有找到转换引擎</span>}
          <button className="btn" onClick={() => lib.openSettings('convert')}><Settings size={15} />转换设置</button>
        </div>
      </div>
      <div className="lib-body">
        {!list.length ? (
          <div className="empty">
            <FileOutput size={36} strokeWidth={1.4} className="ico" />
            <div className="big">还没有转换任务</div>
            <div>在书库里右键一本 PDF，选择“文件与格式” → “转换为 EPUB”。<br />多选时，右键即可直接选择“转换为 EPUB”。</div>
          </div>
        ) : (
          <div className="conv-list">
            {list.map(c => <Row key={c.jobId} c={c} act={act} showLog={showLog} />)}
          </div>
        )}
      </div>
      {log && (
        <Modal title={`转换日志 · ${log.title}`} onClose={() => setLog(null)} width={720}>
          <pre className="conv-log">{log.text || '（还没有日志）'}</pre>
        </Modal>
      )}
    </>
  )
}

function Row({ c, act, showLog }) {
  const lib = useLib()
  const running = c.status === 'running'
  const saved = c.status === 'done' && c.delivered > 0
  const epub = saved && lib.books.find(b => b.id === c.epubId)
  const stage = c.stages?.[c.stage]
  let state, tone = ''
  if (saved) { state = `已完成 · ${c.pages || '?'} 页 · 用时 ${dur(c.elapsed)}`; tone = 'ok' }
  else if (c.status === 'done') { state = c.saveError ? `已转换，但没能保存 EPUB：${c.saveError}` : '正在保存 EPUB…'; tone = c.saveError ? 'err' : '' }
  else if (running) {
    state = [STAGE[c.stage] || '准备中', stage?.total && ['ocr', 'proofread'].includes(c.stage) ? `${stage.done} / ${stage.total} 页` : '', c.eta ? `约剩 ${dur(c.eta)}` : ''].filter(Boolean).join(' · ')
  } else if (c.status === 'error') { state = `转换出错：${c.error || c.message}`; tone = 'err' }
  else state = [STATUS[c.status] || c.status || '准备中', c.status === 'paused' ? c.message : ''].filter(Boolean).join(' · ')

  return (
    <div className="conv-row">
      <div className={`conv-icon ${tone}`}>
        {saved ? <CheckCircle2 size={20} strokeWidth={1.8} /> : tone === 'err' ? <CircleAlert size={20} strokeWidth={1.8} /> : running ? <span className="spinner" /> : <FileOutput size={20} strokeWidth={1.8} />}
      </div>
      <div className="conv-main">
        <div className="conv-title" title={c.fileName}>{c.title}</div>
        <div className={`conv-state ${tone}`}>{state}</div>
        {(running || c.status === 'queued' || c.status === 'paused') && (
          <div className="conv-bar"><i style={{ width: `${c.percent || 0}%` }} /></div>
        )}
        {saved && (c.warnings > 0 || c.stats?.raw_pages > 0) && (
          <div className="conv-note">
            {c.stats?.raw_pages > 0 ? `有 ${c.stats.raw_pages} 页没有经过校对（额度不足），可以点“补做校对”。` : `有 ${c.warnings} 处提示，详见日志。`}
          </div>
        )}
      </div>
      <div className="conv-actions">
        {saved && epub && <button className="btn btn-sm btn-primary" onClick={() => lib.openBook(epub.id)}><BookOpen size={14} />阅读</button>}
        {saved && epub && <button className="btn btn-sm" onClick={() => lib.openBook(epub.id, { compare: true })}><Columns2 size={14} />对照原文</button>}
        {saved && c.stats?.raw_pages > 0 && <button className="btn btn-sm" onClick={() => act(c, 'resume')}><RotateCw size={14} />补做校对</button>}
        {c.status === 'done' && !saved && c.saveError && <button className="btn btn-sm btn-primary" onClick={() => act(c, 'save')}><RotateCw size={14} />重试保存</button>}
        {(running || c.status === 'queued') && <button className="btn btn-sm" onClick={() => act(c, 'cancel')}><Square size={12} fill="currentColor" />暂停</button>}
        {['paused', 'canceled', 'error'].includes(c.status) && <button className="btn btn-sm btn-primary" onClick={() => act(c, 'resume')}><Play size={13} fill="currentColor" />继续</button>}
        {c.status === 'paused' && c.pause_reason === 'quota' && (
          <button className="btn btn-sm" title="不等订阅额度恢复：没校对到的页用 OCR 原文，马上生成 EPUB" onClick={() => act(c, 'finish')}><Zap size={14} />直接生成</button>
        )}
        <button className="icon-btn" title="转换日志" onClick={() => showLog(c)}><ScrollText size={16} strokeWidth={1.75} /></button>
        <button className="icon-btn" title={saved ? '从列表中移除（EPUB 保留）' : '取消并移除'} onClick={() => act(c, 'remove')}><X size={16} /></button>
      </div>
    </div>
  )
}
