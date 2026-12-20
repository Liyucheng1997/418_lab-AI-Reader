import { useState } from 'react'
import { Pencil, Trash2, Search } from 'lucide-react'
import { confirmDialog, promptDialog } from '../../lib/ui.jsx'
import { formatDate } from '../model.js'
import { removeChat } from './sessions.js'

export default function History({ data, save, close, busy }) {
  const [query, setQuery] = useState('')
  const needle = query.trim().toLowerCase()
  const chats = data.chats.filter(c => c.messages.length && (!needle || c.title.toLowerCase().includes(needle)
    || c.messages.some(m => (m.display || m.content || '').toLowerCase().includes(needle))))
  const rename = async chat => {
    const title = await promptDialog({ title: '重命名对话', value: chat.title, icon: Pencil })
    if (title) save({ ...data, chats: data.chats.map(c => c === chat ? { ...c, title } : c) })
  }
  const remove = async chat => {
    if (await confirmDialog({ title: '删除这段对话？', message: chat.title + ' 的记录将被删除，书库不受影响。', danger: true, okText: '删除' })) {
      save(removeChat(data, chat.id))
    }
  }
  return <div className="history-menu" role="dialog" aria-label="历史对话">
    <b>历史对话</b>
    <label className="catalog-search"><Search size={15} /><input type="search" autoFocus placeholder="搜索标题或对话内容" value={query} onChange={e => setQuery(e.target.value)} /></label>
    {busy && <div className="catalog-note">本轮结束或停止后可切换对话。</div>}
    <div className="catalog-results">
      {!chats.length && <div className="catalog-empty">{needle ? '没有匹配的对话' : '发送消息后，对话会保存在这里。'}</div>}
      {chats.map(c => <div key={c.id} className={`history-item ${data.active === c.id ? 'active' : ''}`}>
        <button disabled={busy} onClick={() => { save({ ...data, active: c.id }); close() }}>
          <b>{c.title || '未命名对话'}</b>
          <span>{c.updated ? formatDate(c.updated) : '旧版记录'} · {c.messages.filter(m => m.role === 'user').length} 次提问</span>
        </button>
        <button className="icon-btn mini" title="重命名对话" disabled={busy} onClick={() => rename(c)}><Pencil size={14} /></button>
        <button className="icon-btn mini" title="删除对话" disabled={busy} onClick={() => remove(c)}><Trash2 size={14} /></button>
      </div>)}
    </div>
  </div>
}
