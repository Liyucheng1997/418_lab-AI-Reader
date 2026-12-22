// 阅读足迹的数据计算。days = { '2026-01-31': { 书的记录 id: 秒数 } }

export const dayKey = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)
const total = day => Object.values(day || {}).reduce((a, b) => a + b, 0)
export const COUNTED = 60 // 一天读够一分钟才算这天读过书

// 热力图分五档：没读、15 分钟内、半小时内、一小时内、更久
export const levelOf = sec => { const m = sec / 60; return m < 1 ? 0 : m < 15 ? 1 : m < 30 ? 2 : m < 60 ? 3 : 4 }

export function secondsOn(days, date = new Date()) { return total(days[dayKey(date)]) }

// 连续读了几天；今天还没读不算断，从昨天数起
export function streaks(days, now = new Date()) {
  const read = d => secondsOn(days, d) >= COUNTED
  let current = 0
  for (let d = read(now) ? now : addDays(now, -1); read(d); d = addDays(d, -1)) current++
  let best = 0, run = 0, prev = null
  for (const k of Object.keys(days).filter(k => total(days[k]) >= COUNTED).sort()) {
    const [y, m, dd] = k.split('-').map(Number)
    run = prev === k ? run + 1 : 1
    best = Math.max(best, run)
    prev = dayKey(new Date(y, m - 1, dd + 1))
  }
  return { current, best }
}

// 最近 n 周，每列一周（周一在上）；未来的日子是 null
export function weeksGrid(days, n = 26, now = new Date()) {
  const monday = addDays(now, -((now.getDay() + 6) % 7))
  const cols = []
  for (let w = n - 1; w >= 0; w--) {
    const first = addDays(monday, -7 * w)
    cols.push(Array.from({ length: 7 }, (_, i) => {
      const date = addDays(first, i)
      return date > now ? null : { date, key: dayKey(date), seconds: secondsOn(days, date) }
    }))
  }
  return cols
}

export function sumSince(days, from) {
  const k0 = dayKey(from)
  return Object.entries(days).reduce((n, [k, d]) => k >= k0 ? n + total(d) : n, 0)
}

// 从某天起读得最久的书。同一本书的几种格式合在一起算；已经删掉的书合成一项
export function topBooks(days, from, workOf) {
  const k0 = dayKey(from), sums = new Map()
  for (const [k, d] of Object.entries(days)) {
    if (k < k0) continue
    for (const [id, sec] of Object.entries(d)) {
      const w = workOf(id), key = w?.id || ''
      const row = sums.get(key) || { work: w || null, seconds: 0, days: new Set() }
      row.seconds += sec
      row.days.add(k)
      sums.set(key, row)
    }
  }
  return [...sums.values()].map(r => ({ ...r, days: r.days.size })).filter(r => r.seconds >= COUNTED).sort((a, b) => b.seconds - a.seconds)
}
