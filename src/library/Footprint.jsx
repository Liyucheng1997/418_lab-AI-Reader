import { useEffect, useMemo, useState } from 'react'
import { BookOpen, Footprints } from 'lucide-react'
import { useLib } from '../App.jsx'
import { Cover } from './Library.jsx'
import { pct } from './model.js'
import { durationText } from '../reader/clock.js'
import { dayKey, levelOf, secondsOn, streaks, sumSince, topBooks, weeksGrid } from './stats.js'

const time = sec => sec < 60 ? '0 分钟' : durationText(sec / 60)
const RANGES = [['week', '近 7 天'], ['month', '近 30 天'], ['all', '全部']]
const SPAN = { week: 6, month: 29, all: 36500 }
const ago = n => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), d.getDate() - n) }

// 阅读足迹：每天读了多久、连续读了几天、时间花在哪些书上（只统计真正在读的时间，存在本机）
export default function Footprint() {
  const lib = useLib()
  const [days, setDays] = useState(null)
  const [range, setRange] = useState('month')
  const [hover, setHover] = useState(null)
  useEffect(() => { window.api.readingDays().then(setDays) }, [])
  const stat = useMemo(() => days && {
    today: secondsOn(days), week: sumSince(days, ago(6)), all: sumSince(days, ago(36500)), streak: streaks(days), weeks: weeksGrid(days),
  }, [days])
  if (!stat) return null
  const top = topBooks(days, ago(SPAN[range]), lib.workOf)
  const finished = lib.works.filter(b => b.status === 'finished').length
  const max = top[0]?.seconds || 1
  const tell = c => `${c.date.getMonth() + 1} 月 ${c.date.getDate()} 日 · ${c.seconds >= 60 ? time(c.seconds) : '没有阅读'}`

  return (
    <>
      <div className="lib-head">
        <div className="titles">
          <div className="crumbs" />
          <div className="lib-title">阅读足迹</div>
          <div className="lib-sub">只计真正在读的时间：离开窗口或三分钟没有动作就停表，朗读时照常计</div>
        </div>
      </div>
      <div className="lib-body">
        <div className="fp-tiles">
          <div className="fp-tile"><span className="l">今天</span><b>{time(stat.today)}</b></div>
          <div className="fp-tile"><span className="l">近 7 天</span><b>{time(stat.week)}</b><span className="s">平均每天 {time(stat.week / 7)}</span></div>
          <div className="fp-tile"><span className="l">连续阅读</span><b>{stat.streak.current} 天</b><span className="s">最长 {stat.streak.best} 天</span></div>
          <div className="fp-tile"><span className="l">累计</span><b>{time(stat.all)}</b><span className="s">已读完 {finished} 本</span></div>
        </div>

        <section className="fp-card">
          <div className="fp-head"><span className="h">近半年</span><span className="hint" aria-live="polite">{hover ? tell(hover) : ''}</span></div>
          <div className="fp-cal" onMouseLeave={() => setHover(null)}>
            <div className="fp-wd"><i /><span>一</span><span /><span>三</span><span /><span>五</span><span /><span>日</span></div>
            {stat.weeks.map((col, i) => {
              const first = col[0].date, prev = stat.weeks[i - 1]?.[0].date
              return (
                <div key={i} className="fp-week">
                  <i>{prev && prev.getMonth() !== first.getMonth() ? `${first.getMonth() + 1}月` : ''}</i>
                  {col.map((c, j) => c
                    ? <span key={j} className={`fp-day l${levelOf(c.seconds)} ${c.key === dayKey(new Date()) ? 'today' : ''}`} title={tell(c)} onMouseEnter={() => setHover(c)} />
                    : <span key={j} className="fp-day none" />)}
                </div>
              )
            })}
          </div>
          <div className="fp-legend">没读{[0, 1, 2, 3, 4].map(l => <span key={l} className={`fp-day l${l}`} />)}一小时以上</div>
        </section>

        <section className="fp-card">
          <div className="fp-head">
            <span className="h">时间花在哪些书上</span>
            <div className="seg small">{RANGES.map(([k, l]) => <button key={k} className={range === k ? 'active' : ''} onClick={() => setRange(k)}>{l}</button>)}</div>
          </div>
          {!top.length && <div className="fp-empty"><Footprints size={28} strokeWidth={1.4} />打开一本书读上几分钟，这里就会有记录</div>}
          {top.slice(0, 12).map(r => (
            <div key={r.work?.id || 'gone'} className={`fp-row ${r.work ? 'link' : ''}`} onClick={() => r.work && lib.openBook(r.work.id)}>
              <div className="mini-cover">{r.work ? <Cover book={r.work} mini /> : <BookOpen size={14} />}</div>
              <div className="m">
                <div className="t">{r.work?.title || '已从书库移除的书'}</div>
                <div className="track"><i style={{ width: `${Math.max(1, r.seconds / max * 100)}%` }} /></div>
              </div>
              <div className="v"><b>{time(r.seconds)}</b><span>{r.days} 天{r.work ? ` · ${r.work.status === 'finished' ? '已读完' : `读到 ${pct(r.work.progress)}`}` : ''}</span></div>
            </div>
          ))}
        </section>
      </div>
    </>
  )
}
