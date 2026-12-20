import { useState, useEffect } from 'react'
import { BookOpen, LocateFixed, Sparkles, CheckCheck } from 'lucide-react'
import { useLib } from '../../App.jsx'
import { toast } from '../../lib/ui.jsx'
import { folderPath, formatsOf, FORMAT_LABEL, pct } from '../model.js'

const states = { unread: '未读', reading: '在读', finished: '已读完', wishlist: '心愿清单' }
const size = n => !n ? '' : n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : n >= 1024 ? Math.ceil(n / 1024) + ' KB' : n + ' B'
const path = (lib, id) => folderPath(lib.folders, id).map(f => f.name).join(' / ')

function BookRow({ book, locate, result, notes }) {
  const lib = useLib()
  const folders = book.folders.map(id => path(lib, id)).join('、') || '未分类'
  return <div className="catalog-book">
    <div className="catalog-info">
      <button className="catalog-title" onClick={() => locate(book)} title="在书库中定位">{book.title}</button>
      <div>{book.author || '作者未知'} · {states[book.status] || '未读'} {book.progress > 0 && pct(book.progress)}</div>
      <div title={folders}>{folders}</div>
      {formatsOf(book).map(m => {
        const match = result?.matches.findIndex(ids => ids.includes(m.id))
        return <div key={m.id} className="catalog-file" title={m.fileName}>
          {FORMAT_LABEL[m.format]} {size(m.size)} {m.cloud && '· 云端'}
          {!!notes?.[m.id] && ` · ${notes[m.id]} 条标注`}
          {result && (result.skipped.includes(m.id) ? ' · 未核对' : match >= 0
            ? <strong> · 相同文件 {match + 1}</strong> : ' · 未发现相同项')}
          <span>{m.fileName}</span>
        </div>
      })}
    </div>
    <button className="icon-btn mini" title="打开阅读" onClick={() => lib.openBook(book.id)}><BookOpen size={15} /></button>
  </div>
}

function DuplicateCard({ group, locate, showWorks, ask, busy, notes }) {
  const { works, reason } = group
  const [checking, setChecking] = useState(false)
  const [result, setResult] = useState(null)
  const files = works.flatMap(formatsOf)
  const verify = async () => {
    setChecking(true)
    try { setResult(await window.api.verifyFiles(files.map(m => m.id))) }
    catch (e) { toast(e.message, 'error') }
    finally { setChecking(false) }
  }
  return <section className="dup-card">
    <div className="catalog-line">
      <b>{reason}</b>
      <button className="catalog-link" onClick={() => showWorks(works)}><LocateFixed size={13} />同看 {works.length} 本</button>
    </div>
    {works.map(book => <BookRow key={book.id} {...{ book, locate, result, notes }} />)}
    {result && <div className="verify-note">
      {result.matches.length ? `有 ${result.matches.length} 组文件内容一致，编号相同的文件为一组。` :
        files.length - result.skipped.length < 2 ? '可核对的文件不足两个。' : '已核对的文件内容不同。'}
      {result.skipped.length > 0 && ` 跳过 ${result.skipped.length} 个云端或不可读的文件。`}
    </div>}
    <div className="catalog-actions">
      <button className="btn btn-sm" disabled={checking || files.length > 100} title="用 SHA-256 核对本地文件，最多 100 个" onClick={verify}>
        <CheckCheck size={14} />{checking ? '核对中…' : result ? '重新核对' : '核对文件'}
      </button>
      <button className="btn btn-sm" disabled={busy || checking} onClick={() => ask({ quick: 'compare', works, verification: result })}><Sparkles size={13} />比较版本</button>
    </div>
  </section>
}

// 对话记录只保存命中时的书籍编号，不在重开历史时重新扫描或改变分组。
export default function DuplicateResults({ groups, locate, showWorks, ask, busy }) {
  const lib = useLib()
  const [limit, setLimit] = useState(3)
  const [notes, setNotes] = useState(null)
  useEffect(() => {
    window.api.allAnnotations().then(all => {
      setNotes(Object.fromEntries(Object.entries(all).map(([id, entries]) => [id, entries.filter(a => a.type !== 'bookmark').length])))
    }).catch(() => toast('暂时无法读取标注数量'))
  }, [])
  return <div className="duplicate-results">
    {groups.slice(0, limit).map(({ ids, reason }, i) => {
      const works = [...new Set(ids.map(id => lib.workOf(id)).filter(Boolean))]
      if (works.length < 2) return <p className="catalog-note" key={i}>第 {i + 1} 组的书已移除或合并。</p>
      return <DuplicateCard key={i + JSON.stringify(works.flatMap(formatsOf).map(m => [m.id, m.size, m.cloud]))}
        group={{ works, reason }} {...{ locate, showWorks, ask, busy, notes }} />
    })}
    {groups.length > limit && <button className="btn catalog-more" onClick={() => setLimit(n => n + 5)}>查看更多（剩余 {groups.length - limit} 组）</button>}
  </div>
}
