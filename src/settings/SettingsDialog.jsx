import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { Settings, Sparkles, Info, X, Eye, EyeOff, Keyboard, AudioLines, LibraryBig, FileOutput } from 'lucide-react'
import { useLib } from '../App.jsx'
import { toast, promptDialog, confirmDialog, openMenu } from '../lib/ui.jsx'
import { useUpdateState, updateText } from './update.jsx'
import { linkFolder, rescanLinked, unlinkFolder } from '../library/actions.js'
import { formatDate } from '../library/model.js'

// 常用服务商预设（除 Claude 外均为 OpenAI 兼容接口）
export const PROVIDERS = [
  { id: 'anthropic', name: 'Anthropic Claude', baseUrl: '', models: ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-fable-5-1'] },
  { id: 'openai', name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', models: [] },
  { id: 'deepseek', name: 'DeepSeek 深度求索', baseUrl: 'https://api.deepseek.com/v1', models: ['deepseek-chat', 'deepseek-reasoner'] },
  { id: 'qwen', name: '通义千问（阿里云百炼）', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', models: ['qwen-plus', 'qwen-max', 'qwen-turbo'] },
  { id: 'moonshot', name: 'Kimi（月之暗面）', baseUrl: 'https://api.moonshot.cn/v1', models: [] },
  { id: 'zhipu', name: '智谱 GLM', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', models: [] },
  { id: 'siliconflow', name: '硅基流动', baseUrl: 'https://api.siliconflow.cn/v1', models: [] },
  { id: 'openrouter', name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', models: [] },
  { id: 'custom', name: '自定义（OpenAI 兼容）', baseUrl: '', models: [] },
]

export default function SettingsDialog({ tab: initial, onClose }) {
  const [tab, setTab] = useState(initial)
  const Nav = ({ id, icon: Icon, children }) => (
    <div className={`nav-item ${tab === id ? 'active' : ''}`} onClick={() => setTab(id)}>
      <Icon size={17} strokeWidth={1.75} className="ico" /><span className="label">{children}</span>
    </div>
  )
  return createPortal(
    <div className="modal-overlay" onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}>
      <div className="modal" style={{ width: 860 }} onKeyDown={e => e.key === 'Escape' && onClose()}>
        <div className="settings">
          <div className="settings-nav">
            <div className="h">SETTINGS</div>
            <Nav id="general" icon={Settings}>通用</Nav>
            <Nav id="ai" icon={Sparkles}>AI 助手</Nav>
            <Nav id="sources" icon={LibraryBig}>在线书源</Nav>
            <Nav id="tts" icon={AudioLines}>朗读</Nav>
            <Nav id="convert" icon={FileOutput}>PDF 转换</Nav>
            <Nav id="keys" icon={Keyboard}>快捷键</Nav>
            <Nav id="about" icon={Info}>关于</Nav>
          </div>
          <div className="settings-main">
            <button className="modal-x settings-x" onClick={onClose}><X size={15} /></button>
            {tab === 'general' && <General />}
            {tab === 'ai' && <AI />}
            {tab === 'sources' && <BookSources />}
            {tab === 'tts' && <TTS />}
            {tab === 'convert' && <Convert />}
            {tab === 'keys' && <Keys />}
            {tab === 'about' && <About />}
          </div>
        </div>
      </div>
    </div>,
    document.body,
  )
}

function BookSources() {
  const lib = useLib()
  const [cfg, setCfg] = useState({ baseUrl: '', userId: '', userKey: '' })
  const [state, setState] = useState(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  useEffect(() => {
    window.api.zlibState().then(s => { setState(s); setCfg(c => ({ ...c, baseUrl: s.baseUrl, userId: s.userId })) })
  }, [])
  const run = async action => {
    setBusy(true); setMessage('')
    try { await action() } catch (e) {
      setMessage(String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
    } finally { setBusy(false) }
  }
  const field = (key, label, placeholder, type = 'text') => (
    <div className="set-row"><label className="k" htmlFor={`zlib-${key}`}>{label}</label><div className="v">
      <input id={`zlib-${key}`} className="input" type={type} value={cfg[key]} placeholder={placeholder}
        autoComplete="off" spellCheck={false} disabled={busy} onChange={e => setCfg(c => ({ ...c, [key]: e.target.value }))} />
    </div></div>
  )
  return <>
    <div className="eyebrow">BOOK SOURCES</div><h2>在线书源</h2>
    <div className="set-hint">在线推荐使用 Z-Library 查找 EPUB / PDF，点“一键下载”即可加入书库。推荐书单仍根据你的阅读兴趣生成。</div>
    <div className="set-card">
      {field('baseUrl', 'Z-Library 地址', '你已确认可用的 HTTPS 站点地址（不含路径）')}
      {field('userId', 'remix_userid', '账号会话 ID')}
      {field('userKey', 'remix_userkey', state?.configured ? '已加密保存；更新会话时重新填写' : '账号会话密钥', 'password')}
      <div className="set-row"><span className="k">连接</span><div className="v">
        <button className="btn btn-sm btn-primary" disabled={busy || !state || !cfg.baseUrl || !cfg.userId || !cfg.userKey}
          onClick={() => run(async () => {
            const s = await window.api.zlibSave(cfg)
            setState(s); setCfg(c => ({ ...c, userKey: '' })); await lib.updateSettings({})
            setMessage('连接成功，会话已加密保存'); toast('书源已连接', 'success')
          })}>{busy ? '处理中…' : '验证并保存'}</button>
        <button className="btn btn-sm" disabled={busy || !state?.configured} onClick={() => run(async () => {
          const p = await window.api.zlibTest()
          setMessage(`已连接${p.name ? `：${p.name}` : ''}${p.limit != null ? ` · 今日已下载 ${p.used ?? '?'} / ${p.limit}` : ''}`)
        })}>测试已保存会话</button>
        <button className="btn btn-sm" disabled={busy || !state?.configured} onClick={() => run(async () => {
          setState(await window.api.zlibClear()); setCfg({ baseUrl: '', userId: '', userKey: '' })
          await lib.updateSettings({}); setMessage('会话已移除')
        })}>移除会话</button>
      </div></div>
    </div>
    {message && <div className="set-hint" role="status">{message}</div>}
    <div className="set-hint">在你使用的 Z-Library 网站登录后，打开浏览器开发者工具 → Application（应用）→ Cookies，复制 remix_userid 和 remix_userkey 的值。地址填写同一个站点；这些值只在本机加密保存，请勿分享。</div>
    <div className="set-hint">非官方 EAPI 可能变化；遇到网页验证、登录失效或额度不足时会提示。下载仅支持 EPUB / PDF，单文件最大 150 MB。请仅下载你有权获取的版本。</div>
  </>
}

function General() {
  const lib = useLib()
  const s = lib.settings
  const [boss, setBoss] = useState(s.bossKey)
  return (
    <>
      <div className="eyebrow">GENERAL</div>
      <h2>通用</h2>
      <div className="set-card">
        <div className="set-row">
          <span className="k">外观</span>
          <div className="v">
            <div className="seg">
              {[['light', '浅色'], ['dark', '深色'], ['system', '跟随系统']].map(([v, l]) => (
                <button key={v} className={s.theme === v ? 'active' : ''} onClick={() => lib.updateSettings({ theme: v })}>{l}</button>
              ))}
            </div>
          </div>
        </div>

        <div className="set-row">
          <span className="k">文件夹视图</span>
          <div className="v">
            <label className="form-check">
              <input type="checkbox" checked={s.showSubfolderItems} onChange={e => lib.updateSettings({ showSubfolderItems: e.target.checked })} />
              在文件夹里同时显示子文件夹中的书（类似 Zotero 的“显示子分类条目”）
            </label>
          </div>
        </div>
        <div className="set-row">
          <span className="k">老板键</span>
          <div className="v">
            <input className="input" style={{ maxWidth: 180 }} value={boss} onChange={e => setBoss(e.target.value)}
              onKeyDown={e => {
                if (['Control', 'Shift', 'Alt', 'Meta'].includes(e.key) || e.key === 'Tab') return
                e.preventDefault()
                if (e.key === 'Backspace') { setBoss(''); return }
                const parts = []
                if (e.ctrlKey) parts.push('Ctrl')
                if (e.altKey) parts.push('Alt')
                if (e.shiftKey) parts.push('Shift')
                parts.push(e.key.length === 1 ? e.key.toUpperCase() : e.key)
                setBoss(parts.join('+'))
              }} placeholder="按下组合键" />
            <button className="btn btn-sm" onClick={async () => { await lib.updateSettings({ bossKey: boss }); toast(boss ? `老板键已设为 ${boss}` : '已关闭老板键', 'success') }}>保存</button>
            <span className="hint">一键隐藏 / 显示窗口</span>
          </div>
        </div>
      </div>
      <div className="set-hint">导入的图书会复制到应用数据目录中保存，删除原文件不影响阅读。</div>
      <LinkedFolders />
      <Covers />
      <DataLocation />
      <Backups />
    </>
  )
}

// 书里没有封面（或书只在云端读不到）时联网按书名查找
function Covers() {
  const lib = useLib()
  const s = lib.settings
  const [key, setKey] = useState(s.googleBooksKey)
  return (
    <div className="set-card">
      <div className="set-row">
        <span className="k">联网补封面</span>
        <div className="v">
          <label className="form-check">
            <input type="checkbox" checked={s.onlineCovers} onChange={e => lib.updateSettings({ onlineCovers: e.target.checked })} />
            没有封面的书（包括只在云端的书）按书名去 Google Books、Open Library 查找，只发送书名和作者
          </label>
        </div>
      </div>
      <div className="set-row">
        <span className="k">Google Books Key</span>
        <div className="v">
          <input className="input" value={key} onChange={e => setKey(e.target.value)} placeholder="可选，查中文书封面更稳定（每天 1000 次免费）" />
          <button className="btn btn-sm" onClick={async () => { await lib.updateSettings({ googleBooksKey: key.trim() }); toast('已保存', 'success') }}>保存</button>
          <button className="btn btn-sm" onClick={() => window.api.openExternal('https://developers.google.com/books/docs/v1/using#APIKey')}>怎么申请</button>
        </div>
      </div>
    </div>
  )
}

// 书库索引、封面、导入的书、笔记和语音缓存都放在这个文件夹，可以搬到 C 盘以外
function DataLocation() {
  const [info, setInfo] = useState(null)
  const [moving, setMoving] = useState(false)
  useEffect(() => { window.api.dataInfo().then(setInfo) }, [])
  const mb = n => n >= 1073741824 ? (n / 1073741824).toFixed(1) + ' GB' : (n / 1048576).toFixed(n < 10485760 ? 1 : 0) + ' MB'
  const onC = info && /^c:/i.test(info.dir)
  const move = async () => {
    setMoving(true)
    try { await window.api.moveData() } catch (e) { toast(String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), 'error') }
    setMoving(false) // 成功时应用会自动重启，走不到这里
  }
  return (
    <>
      <div className="set-card">
        <div className="set-row">
          <span className="k">数据位置</span>
          <div className="v">
            <input className="input" readOnly value={info?.dir || ''} title={info?.dir} />
            <button className="btn btn-sm" disabled={moving} onClick={() => window.api.openDataDir()}>打开</button>
            <button className="btn btn-sm btn-primary" disabled={moving || !info} onClick={move}>{moving ? '正在搬移…' : '更改…'}</button>
          </div>
        </div>
        {info && (
          <div className="set-row">
            <span className="k">占用</span>
            <div className="v">
              <span className="hint">索引、笔记与导入的书 {mb(info.library)} · 封面 {mb(info.covers)} · 语音缓存 {mb(info.tts)}</span>
            </div>
          </div>
        )}
      </div>
      <div className="set-hint">
        {onC ? '当前在 C 盘。' : ''}点“更改”选一个文件夹（建议 C 盘以外，不能放在程序安装目录里，更新时安装目录会被清空），会把索引、封面、笔记、导入的书和语音缓存一起搬过去，然后自动重启；旧位置的数据会删除。
      </div>
    </>
  )
}

// 书库索引每天自动备份一份；误删、整理错了可以退回去
function Backups() {
  const [list, setList] = useState([])
  useEffect(() => { window.api.backupList().then(setList) }, [])
  const when = b => new Date(b.at).toLocaleString('zh-CN', { month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' })
  const restore = async b => {
    const ok = await confirmDialog({
      title: `恢复到 ${when(b)}？`,
      message: '图书列表、文件夹、阅读进度、笔记和设置都会回到那时的样子，然后自动重启。\n现在的状态会先另存一份备份，还可以再换回来。',
      danger: true, okText: '恢复并重启',
    })
    if (!ok) return
    try { await window.api.backupRestore(b.name) } catch (e) { toast(String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), 'error') }
  }
  return (
    <>
      <div className="set-card">
        <div className="set-row">
          <span className="k">自动备份</span>
          <div className="v">
            <span className="hint" style={{ flex: 1 }}>{list.length ? `最近一份：${when(list[0])}，共 ${list.length} 份` : '还没有备份，下次启动时生成'}</span>
            <button className="btn btn-sm" onClick={() => window.api.backupOpen()}>打开</button>
            <button className="btn btn-sm" disabled={!list.length} onClick={e => openMenu(e, list.map(b => ({ label: when(b), shortcut: `${Math.max(1, Math.round(b.size / 1024))} KB${b.name.includes('恢复前') ? ' · 恢复前' : ''}`, onClick: () => restore(b) })))}>恢复到…</button>
          </div>
        </div>
      </div>
      <div className="set-hint">每天第一次启动时备份书库索引（图书列表、文件夹、进度、笔记、设置），保留最近 14 份；索引意外损坏时会自动用备份恢复。书的文件、封面和 AI 对话不在备份里。</div>
    </>
  )
}

// 关联文件夹（OneDrive 等）：书留在原处，书库只存索引；启动时自动重新扫描
function LinkedFolders() {
  const lib = useLib()
  const [roots, setRoots] = useState([])
  const [busy, setBusy] = useState(null)
  const refresh = () => window.api.linkedList().then(setRoots)
  useEffect(() => { refresh() }, [lib.books])
  const run = async (key, fn) => { setBusy(key); try { await fn() } finally { setBusy(null); refresh() } }
  return (
    <>
      <div className="set-card">
        <div className="set-row">
          <span className="k">关联文件夹</span>
          <div className="v">
            <span className="hint" style={{ flex: 1 }}>例如 OneDrive 里的电子书目录：不复制文件，按原来的文件夹分类建索引，标出哪些书在本地、哪些只在云端。</span>
            <button className="btn btn-sm" disabled={!!busy} onClick={() => run('add', () => linkFolder(lib))}>{busy === 'add' ? '扫描中…' : '添加…'}</button>
          </div>
        </div>
        {roots.map(r => (
          <div className="set-row" key={r.id}>
            <span className="k" title={r.path} style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.name}</span>
            <div className="v">
              <span className="hint" style={{ flex: 1, minWidth: 0 }} title={r.path}>
                {r.count} 本 · 本地 {r.count - r.cloud} · 云端 {r.cloud} · 上次扫描 {formatDate(r.lastScan)}
              </span>
              <button className="btn btn-sm" disabled={!!busy} onClick={() => run(r.id, () => rescanLinked(lib, r.id))}>{busy === r.id ? '扫描中…' : '重新扫描'}</button>
              <button className="btn btn-sm" disabled={!!busy} onClick={() => run(r.id, () => unlinkFolder(lib, r.id, r.name))}>取消关联</button>
            </div>
          </div>
        ))}
      </div>
    </>
  )
}

function AI() {
  const lib = useLib()
  const [cfg, setCfg] = useState(lib.settings.ai)
  const [showKey, setShowKey] = useState(false)
  const [models, setModels] = useState([])
  const [status, setStatus] = useState(null)
  const [sub, setSub] = useState(null) // 本机 Claude Code 的登录状态
  useEffect(() => { window.api.aiSubStatus().then(setSub, () => setSub({ found: false })) }, [])
  const preset = PROVIDERS.find(p => p.id === cfg.provider) || PROVIDERS.at(-1)
  const set = patch => { setCfg(c => ({ ...c, ...patch })); setStatus(null) }
  const pickProvider = id => {
    const p = PROVIDERS.find(x => x.id === id)
    set({ provider: id, baseUrl: p.baseUrl, model: p.models[0] || '' })
    setModels([])
  }
  const save = async () => { await lib.updateSettings({ ai: cfg }); toast('AI 设置已保存', 'success') }
  const test = async () => {
    setStatus({ busy: true })
    try {
      const ids = await window.api.aiModels(cfg)
      setModels(ids)
      setStatus({ ok: true, text: `连接成功，可用模型 ${ids.length} 个` })
    } catch (e) {
      setStatus({ ok: false, text: String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '') })
    }
  }
  const suggestions = [...new Set([...preset.models, ...models])]
  return (
    <>
      <div className="eyebrow">AI ASSISTANT</div>
      <h2>AI 助手</h2>
      <div className="set-hint">阅读时可以让 AI 解释、翻译、总结、答疑，“为你推荐”也用它。可以用 Claude 订阅，也可以填自己的 API Key（只保存在本机）。</div>
      <div className="set-card">
        <div className="set-row">
          <span className="k">Claude 订阅</span>
          <div className="v">
            <label className="form-check">
              <input type="checkbox" checked={!!cfg.useSubscription} onChange={e => set({ useSubscription: e.target.checked })} />
              优先使用本机 Claude Code 登录的 claude.ai 订阅（Pro / Max），不消耗 API 额度
            </label>
          </div>
        </div>
        {cfg.useSubscription && (
          <>
            <div className="set-row">
              <span className="k">状态</span>
              <div className="v">
                {!sub ? <span className="muted">检查中…</span>
                  : !sub.found ? <span className="status-line err">没有找到 Claude Code，请先安装并在终端运行 claude 登录</span>
                  : !sub.loggedIn ? <span className="status-line err">Claude Code 还没登录，请在终端运行 claude 登录 claude.ai 账号</span>
                  : <span className="status-line ok">已登录 claude.ai{sub.subscription ? `（${sub.subscription[0].toUpperCase() + sub.subscription.slice(1)} 订阅）` : ''}</span>}
              </div>
            </div>
            <div className="set-row">
              <span className="k">订阅模型</span>
              <div className="v">
                <select className="input" value={cfg.subModel || ''} onChange={e => set({ subModel: e.target.value })}>
                  <option value="">跟随 Claude Code 默认</option>
                  <option value="opus">Opus（最强）</option>
                  <option value="sonnet">Sonnet（均衡）</option>
                  <option value="haiku">Haiku（最快、最省额度）</option>
                </select>
              </div>
            </div>
            <div className="set-row">
              <span className="k">额度用完时</span>
              <div className="v">
                <label className="form-check">
                  <input type="checkbox" checked={!!cfg.subFallback} onChange={e => set({ subFallback: e.target.checked })} />
                  订阅不可用或额度用完时，改用下面的 API Key
                </label>
              </div>
            </div>
          </>
        )}
      </div>
      <div className="set-hint">{cfg.useSubscription ? '下面的 API Key 可选，只在订阅不可用时备用。' : '填入你自己的 API Key 后即可使用 AI。'}</div>
      <div className="set-card">
        <div className="set-row">
          <span className="k">服务商</span>
          <div className="v">
            <select className="input" value={cfg.provider} onChange={e => pickProvider(e.target.value)}>
              {PROVIDERS.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </div>
        </div>
        <div className="set-row">
          <span className="k">API 地址</span>
          <div className="v">
            <input className="input" value={cfg.baseUrl} onChange={e => set({ baseUrl: e.target.value })}
              placeholder={cfg.provider === 'anthropic' ? '留空使用官方地址 https://api.anthropic.com' : 'https://…/v1'} />
          </div>
        </div>
        <div className="set-row">
          <span className="k">API Key</span>
          <div className="v">
            <input className="input" type={showKey ? 'text' : 'password'} value={cfg.apiKey} onChange={e => set({ apiKey: e.target.value })}
              placeholder={cfg.provider === 'anthropic' ? 'sk-ant-…' : 'sk-…'} />
            <button className="icon-btn" onClick={() => setShowKey(v => !v)}>{showKey ? <EyeOff size={16} /> : <Eye size={16} />}</button>
          </div>
        </div>
        <div className="set-row">
          <span className="k">模型</span>
          <div className="v">
            <input className="input" list="ai-models" value={cfg.model} onChange={e => set({ model: e.target.value })} placeholder="模型名称" />
            <datalist id="ai-models">{suggestions.map(m => <option key={m} value={m} />)}</datalist>
          </div>
        </div>
      </div>
      <div className="set-card">
        <div className="set-row">
          <span className="k">翻译成</span>
          <div className="v">
            <select className="input" value={cfg.targetLang} onChange={e => set({ targetLang: e.target.value })}>
              {['中文', 'English', '日本語', '한국어', 'Français', 'Deutsch'].map(l => <option key={l}>{l}</option>)}
            </select>
          </div>
        </div>
        <div className="set-row">
          <span className="k">翻译对照</span>
          <div className="v">
            <select className="input" value={cfg.translateModel || ''} onChange={e => set({ translateModel: e.target.value })} disabled={!cfg.useSubscription}>
              <option value="">和对话用同一个模型</option>
              <option value="haiku">Haiku（最快）</option>
              <option value="sonnet">Sonnet（推荐）</option>
              <option value="opus">Opus（最讲究，较慢）</option>
            </select>
            <span className="hint">逐页翻译用的订阅模型</span>
          </div>
        </div>
        <div className="set-row">
          <span className="k">上下文长度</span>
          <div className="v">
            <input type="range" min={4000} max={60000} step={2000} value={cfg.contextChars}
              onChange={e => set({ contextChars: +e.target.value })} style={{ flex: 1 }} />
            <span className="tabular" style={{ width: 80, textAlign: 'right' }}>{(cfg.contextChars / 1000).toFixed(0)}k 字</span>
          </div>
        </div>
      </div>
      <div className="set-hint">“上下文长度”是让 AI 讲解本章时最多附带的原文字数，越长越准确，也越耗费额度。</div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <button className="btn" onClick={test} disabled={status?.busy || !cfg.apiKey}>{status?.busy ? '测试中…' : '测试连接'}</button>
        <button className="btn btn-primary" onClick={save}>保存</button>
        {status && !status.busy && <span className={`status-line ${status.ok ? 'ok' : 'err'}`}>{status.text}</span>}
      </div>
    </>
  )
}

const SAMPLE = '他推开窗，晚风带着桂花的香气涌了进来。远处的灯火一盏一盏亮起，像是谁在夜色里撒了一把星星。'
const SAMPLE_EN = 'He opened the window, and the evening breeze drifted in, carrying the scent of osmanthus.'
const ENGINE_HINT = {
  f5: 'F5-TTS 是“静听”听书软件用的开源语音大模型，在本机显卡上运行，语气自然，还能克隆任意人声。',
  edge: '云端免费语音：微软 Edge“大声朗读”同款的在线神经语音（和 AI Bot 的语音回复同一个），接近真人，不用装任何环境、不占显卡。要联网，朗读的文字会发到微软服务器合成。',
  system: '系统语音由 Windows 自带，离线可用，但听起来比较机械。',
}
const errText = e => String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')

function TTS() {
  const lib = useLib()
  const t = lib.settings.tts
  const set = patch => lib.updateSettings({ tts: patch })
  const [st, setSt] = useState(null)
  const [voices, setVoices] = useState([])
  const [sysVoices, setSysVoices] = useState(() => speechSynthesis.getVoices())
  const [edgeVoices, setEdgeVoices] = useState([])
  const [previewing, setPreviewing] = useState(false)
  useEffect(() => { window.api.ttsEdgeVoices().then(setEdgeVoices).catch(() => {}) }, [])

  // 打开本页就启动 F5 服务、加载模型，试听和朗读时不用再等
  useEffect(() => {
    if (t.engine !== 'f5') return
    let alive = true, timer
    const poll = async () => {
      const s = await window.api.ttsStatus()
      if (!alive) return
      setSt(s)
      if (s.found && !s.error && !s.loaded) timer = setTimeout(poll, 1500)
    }
    setSt(null)
    poll()
    window.api.ttsVoices().then(v => alive && setVoices(v)).catch(() => {})
    return () => { alive = false; clearTimeout(timer) }
  }, [t.engine, t.f5Python])
  useEffect(() => {
    const on = () => setSysVoices(speechSynthesis.getVoices())
    speechSynthesis.addEventListener('voiceschanged', on)
    return () => speechSynthesis.removeEventListener('voiceschanged', on)
  }, [])

  const all = [...t.customVoices.map(v => ({ ...v, source: '我的' })), ...voices]
  const current = all.find(v => v.refAudio === t.f5Voice?.refAudio) || all[0]
  const pickVoice = refAudio => {
    const v = all.find(x => x.refAudio === refAudio)
    if (v) return set({ f5Voice: { name: v.name, refAudio: v.refAudio, refText: v.refText } })
  }
  const addVoice = async () => {
    const file = await window.api.ttsPickFile('voice')
    if (!file) return
    const name = await promptDialog({ title: '给这个音色起个名字', placeholder: file.split(/[\\/]/).pop().replace(/\.[^.]+$/, ''), okText: '下一步' })
      || file.split(/[\\/]/).pop().replace(/\.[^.]+$/, '')
    const refText = await promptDialog({ title: '参考文本', message: '这段音频里说的原话。填写更准确；留空则自动识别（首次较慢）。', placeholder: '音频里说的话', okText: '添加' })
    const v = { name, refAudio: file, refText: refText || '' }
    await set({ customVoices: [...t.customVoices.filter(x => x.refAudio !== file), v], f5Voice: v })
    toast(`已添加音色“${name}”`, 'success')
  }
  const removeVoice = () => set({ customVoices: t.customVoices.filter(v => v.refAudio !== current.refAudio), f5Voice: null })
  const preview = async (voice = t.edgeVoice) => {
    setPreviewing(true)
    try {
      if (t.engine === 'edge') {
        const en = edgeVoices.find(v => v.id === voice)?.lang === 'en'
        const data = await window.api.ttsEdgeSynth(en ? SAMPLE_EN : SAMPLE, voice)
        const audio = new Audio(URL.createObjectURL(new Blob([data], { type: 'audio/mpeg' })))
        audio.preservesPitch = true
        audio.playbackRate = t.rate
        await audio.play()
      } else if (t.engine === 'f5') {
        if (current && t.f5Voice?.refAudio !== current.refAudio) await pickVoice(current.refAudio)
        const data = await window.api.ttsSynth(SAMPLE)
        const audio = new Audio(URL.createObjectURL(new Blob([data], { type: 'audio/wav' })))
        audio.preservesPitch = true
        audio.playbackRate = t.rate
        await audio.play()
      } else {
        speechSynthesis.cancel()
        const u = new SpeechSynthesisUtterance(SAMPLE)
        u.rate = t.rate
        const v = sysVoices.find(x => x.voiceURI === t.systemVoice)
        if (v) u.voice = v
        speechSynthesis.speak(u)
      }
    } catch (e) {
      toast(errText(e), 'error')
    }
    setPreviewing(false)
  }

  const [cls, text] = !st ? ['', '正在启动…']
    : !st.found ? ['err', '没有找到 F5-TTS 环境']
    : st.error ? ['err', st.error]
    : st.loaded ? ['ok', `已就绪 · ${st.device}`]
    : ['', '正在加载模型…（首次约 20 秒）']

  return (
    <>
      <div className="eyebrow">READ ALOUD</div>
      <h2>朗读</h2>
      <div className="set-hint">{ENGINE_HINT[t.engine] || ENGINE_HINT.system}</div>
      <div className="set-card">
        <div className="set-row">
          <span className="k">语音引擎</span>
          <div className="v">
            <div className="seg">
              {[['f5', 'F5-TTS 大模型'], ['edge', '云端免费语音'], ['system', '系统语音']].map(([v, l]) => (
                <button key={v} className={t.engine === v ? 'active' : ''} onClick={() => set({ engine: v })}>{l}</button>
              ))}
            </div>
            {t.engine === 'f5' && <span className={`status-line ${cls}`}>{text}</span>}
          </div>
        </div>
        {t.engine === 'f5' ? (
          <>
            <div className="set-row">
              <span className="k">音色</span>
              <div className="v">
                <select className="input" value={current?.refAudio || ''} onChange={e => pickVoice(e.target.value)}>
                  {!all.length && <option value="">（暂无音色）</option>}
                  {all.map(v => <option key={v.refAudio} value={v.refAudio}>{v.name}{v.source ? ` · ${v.source}` : ''}</option>)}
                </select>
                {current?.source === '我的' && <button className="btn btn-sm" onClick={removeVoice}>删除</button>}
                <button className="btn btn-sm" onClick={addVoice}>克隆新音色…</button>
              </div>
            </div>
            <div className="set-row">
              <span className="k">Python 环境</span>
              <div className="v">
                <input className="input" readOnly value={t.f5Python || (st?.python ? `自动：${st.python}` : '自动检测（静听的 .venv）')} />
                <button className="btn btn-sm" onClick={async () => { const p = await window.api.ttsPickFile('python'); if (p) set({ f5Python: p }) }}>选择…</button>
                {t.f5Python && <button className="btn btn-sm" onClick={() => set({ f5Python: '' })}>自动</button>}
              </div>
            </div>
          </>
        ) : t.engine === 'edge' ? (
          <>
            {[['edgeVoice', '中文书', 'zh'], ['edgeVoiceEn', '英文书', 'en']].map(([key, label, lang]) => (
              <div className="set-row" key={key}>
                <span className="k">{label}</span>
                <div className="v">
                  <select className="input" value={t[key]} onChange={e => { set({ [key]: e.target.value }); preview(e.target.value) }}>
                    {edgeVoices.filter(v => v.lang === lang).map(v => <option key={v.id} value={v.id}>{v.name}</option>)}
                  </select>
                </div>
              </div>
            ))}
          </>
        ) : (
          <div className="set-row">
            <span className="k">系统音色</span>
            <div className="v">
              <select className="input" value={t.systemVoice} onChange={e => set({ systemVoice: e.target.value })}>
                <option value="">自动（按书的语言）</option>
                {sysVoices.map(v => <option key={v.voiceURI} value={v.voiceURI}>{v.name}</option>)}
              </select>
            </div>
          </div>
        )}
        <div className="set-row">
          <span className="k">语速</span>
          <div className="v">
            <input type="range" min={0.6} max={2} step={0.05} value={t.rate} onChange={e => set({ rate: +e.target.value })} style={{ flex: 1 }} />
            <span className="tabular" style={{ width: 50, textAlign: 'right' }}>{t.rate.toFixed(2)}×</span>
          </div>
        </div>
      </div>
      <div className="set-hint">变速不变调，朗读中调整立即生效。{t.engine === 'edge' ? '按每章的文字自动选中文或英文声音；换声音时会念一句试听。' : t.engine === 'f5' ? '克隆音色请选一段 5–15 秒、没有背景音乐的清晰人声。' : ''}</div>
      <button className="btn" onClick={() => preview()} disabled={previewing || (t.engine === 'f5' && !current)}>{previewing ? '合成中…' : '试听'}</button>
    </>
  )
}

// PDF 转 EPUB：引擎在本机的“PDF 电子书转换”项目里（MinerU OCR + Claude 校对），这里只选档位
function Convert() {
  const lib = useLib()
  const c = lib.settings.convert
  const set = patch => lib.updateSettings({ convert: patch })
  const [st, setSt] = useState(null)
  useEffect(() => {
    let alive = true
    setSt(null)
    window.api.convertStatus(true).then(s => alive && setSt(s)) // 打开本页就把转换服务启动起来，顺便看登录状态
    return () => { alive = false }
  }, [c.engineDir])

  const claude = st?.info?.claude
  const [cls, text] = !st ? ['', '正在检查…']
    : !st.found ? ['err', '没有找到转换引擎']
    : st.error ? ['err', st.error]
    : !st.running ? ['', '已找到，用到时自动启动']
    : claude && !claude.ok && c.proofread !== 'off' ? ['err', '引擎已就绪，但 Claude Code 没有登录（校对用不了）']
    : ['ok', `已就绪${claude?.subscription ? ` · Claude ${claude.subscription} 订阅` : ''}`]
  const Seg = ({ k, options }) => (
    <div className="seg">
      {options.map(([v, l]) => <button key={v} className={c[k] === v ? 'active' : ''} onClick={() => set({ [k]: v })}>{l}</button>)}
    </div>
  )

  return (
    <>
      <div className="eyebrow">PDF TO EPUB</div>
      <h2>PDF 转换</h2>
      <div className="set-hint">
        把扫描版 PDF 转成可调字体、可复制做笔记的 EPUB：本机显卡跑 MinerU 识别版面和文字，Claude 找出认错的字、拆开的段落，再排成带目录的 EPUB。
        成品保存在 PDF 同一个文件夹里，并和原书合并成一本，可以两栏对照着读。在书库里右键 PDF，选择“文件与格式” → “转换为 EPUB”。
      </div>
      <div className="set-card">
        <div className="set-row">
          <span className="k">转换引擎</span>
          <div className="v"><span className={`status-line ${cls}`}>{text}</span></div>
        </div>
        <div className="set-row">
          <span className="k">引擎位置</span>
          <div className="v">
            <input className="input" readOnly value={c.engineDir || (st?.dir ? `自动：${st.dir}` : '自动检测（487_PDF电子书转换）')} />
            <button className="btn btn-sm" onClick={async () => { const p = await window.api.convertPickEngine(); if (p) set({ engineDir: p }) }}>选择…</button>
            {c.engineDir && <button className="btn btn-sm" onClick={() => set({ engineDir: '' })}>自动</button>}
          </div>
        </div>
      </div>
      <div className="set-card">
        <div className="set-row">
          <span className="k">OCR 识别</span>
          <div className="v">
            <Seg k="tier" options={[['basic', '基础'], ['standard', '标准'], ['advanced', '高级']]} />
            <span className="hint">{{ basic: '只用小模型，最快', standard: '推荐', advanced: '更慢，适合版面复杂或扫描质量差的书' }[c.tier]}</span>
          </div>
        </div>
        <div className="set-row">
          <span className="k">校对</span>
          <div className="v">
            <Seg k="proofread" options={[['fast', '快速'], ['careful', '精校'], ['off', '不校对']]} />
            <span className="hint">{{ fast: '只看文本，拿不准的页才对照扫描图', careful: '每页都对照扫描图，额度约 4 倍', off: '不消耗 Claude 额度' }[c.proofread]}</span>
          </div>
        </div>
        {c.proofread !== 'off' && (
          <>
            <div className="set-row">
              <span className="k">校对模型</span>
              <div className="v">
                <Seg k="model" options={[['haiku', 'Haiku'], ['sonnet', 'Sonnet'], ['opus', 'Opus']]} />
                <span className="hint">{{ haiku: '最省', sonnet: '推荐', opus: '最仔细，额度消耗是 Sonnet 的数倍' }[c.model]}</span>
              </div>
            </div>
            <div className="set-row">
              <span className="k">同时校对</span>
              <div className="v">
                <input type="range" min={1} max={8} step={1} value={c.concurrency} onChange={e => set({ concurrency: +e.target.value })} style={{ flex: 1 }} />
                <span className="tabular" style={{ width: 50, textAlign: 'right' }}>{c.concurrency} 批</span>
              </div>
            </div>
          </>
        )}
        <div className="set-row">
          <span className="k">公式</span>
          <div className="v">
            <Seg k="math" options={[['mathml', 'MathML'], ['svg', 'SVG 图片']]} />
            <span className="hint">{c.math === 'mathml' ? '矢量，跟随字号和深色模式' : '给不支持 MathML 的阅读器用'}</span>
          </div>
        </div>
      </div>
      <div className="set-hint">
        校对走本机 Claude Code 登录的订阅额度，不用 API Key。300 页的书约 8 分钟；额度用完时 OCR 照常跑完，校对每 15 分钟自动重试，也可以“直接生成”。
        关掉 AI Reader 转换会停下，下次打开自动接着转。
      </div>
    </>
  )
}

function Keys() {
  const rows = [
    ['← / →、PageUp / PageDown、空格', '翻页'],
    ['鼠标滚轮', '翻页（分页模式）'],
    ['Ctrl + F', '书内搜索 / 书库搜索'],
    ['Ctrl + \\', '打开 / 关闭对照栏（原文或翻译，回到上次用的那个）'],
    ['Ctrl + T', '翻译对照：这一页的译文并排显示，选中词句直接讲解'],
    ['Ctrl + C', '复制选中的内容，公式变成 LaTeX：单独的公式 $$…$$，夹在文字里的 $…$；也可以复制点中的公式或图片'],
    ['Ctrl + Shift + C', '同上，公式一律用单个 $：$…$'],
    ['Ctrl + B', '添加 / 删除书签'],
    ['Ctrl + D', '打开目录'],
    ['Ctrl + J', '打开 AI 助手'],
    ['Alt + ←', '点了目录、链接、搜索结果之后，回到原来在读的地方'],
    ['F11', '全屏阅读'],
    ['Esc', '关闭面板 / 返回书库'],
    ['Ctrl + O', '导入图书'],
    ['Ctrl + 点击 / Shift + 点击', '多选图书'],
  ]
  return (
    <>
      <div className="eyebrow">SHORTCUTS</div>
      <h2>快捷键</h2>
      <div className="set-card">
        {rows.map(([k, v]) => (
          <div className="set-row" key={k}><span className="k" style={{ width: 240 }}><span className="kbd">{k}</span></span><div className="v">{v}</div></div>
        ))}
      </div>
    </>
  )
}

function About() {
  const lib = useLib()
  const [version, setVersion] = useState('')
  const up = useUpdateState()
  useEffect(() => { window.api.appVersion().then(setVersion) }, [])
  const busy = ['checking', 'available', 'downloading'].includes(up.status)
  const text = updateText(up)
  return (
    <>
      <div className="eyebrow">ABOUT</div>
      <h2>AI Reader</h2>
      <div className="set-card">
        <div className="set-row"><span className="k">版本</span><div className="v">{version}</div></div>
        <div className="set-row">
          <span className="k">更新</span>
          <div className="v">
            {up.status === 'downloaded'
              ? <button className="btn btn-sm btn-primary" onClick={() => window.api.installUpdate()}>重启并更新</button>
              : <button className="btn btn-sm" disabled={busy || up.status === 'dev'} onClick={() => window.api.checkUpdate()}>检查更新</button>}
            {text && <span className={up.status === 'error' ? 'status-line err' : up.status === 'none' || up.status === 'downloaded' ? 'status-line ok' : 'hint'}>{text}</span>}
          </div>
        </div>
        <div className="set-row">
          <span className="k">自动更新</span>
          <div className="v">
            <label className="form-check">
              <input type="checkbox" checked={lib.settings.autoUpdate} onChange={e => lib.updateSettings({ autoUpdate: e.target.checked })} />
              启动时自动检查 GitHub 上的新版本，并在后台下载
            </label>
          </div>
        </div>
        <div className="set-row"><span className="k">支持格式</span><div className="v">EPUB · PDF · TXT · MOBI · AZW3 · FB2 · CBZ</div></div>
        <div className="set-row"><span className="k">渲染引擎</span><div className="v">foliate-js（MIT）· pdf.js</div></div>
      </div>
      <div className="set-hint">参照 Neat Reader 的阅读体验，加入了 Zotero 式的多级文件夹分类与 AI 辅助阅读。</div>
    </>
  )
}
