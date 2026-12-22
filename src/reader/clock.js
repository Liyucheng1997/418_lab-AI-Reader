// 阅读计时：只算真的在读的时间，并从中得出这本书的阅读速度（用来估计还要读多久）

const IDLE = 180e3 // 三分钟没有任何动作（鼠标、滚动、翻页）就当人走开了；朗读时不算走开
const MAX_GAP = 15e3 // 两次心跳隔得太久是电脑睡眠了，不计入
const SKIM = 8 // 翻得比正常阅读快这么多倍就是在找东西，不能拿来算阅读速度

export function createClock(now = Date.now()) {
  let last = now, active = now, seconds = 0, advance = 0
  let from = null // 上一次计入速度的位置 { fraction, left, at }
  return {
    touch(t = Date.now()) { active = t },
    // 每几秒一次的心跳
    tick({ focused, speaking }, t = Date.now()) {
      const gap = t - last
      last = t
      if (speaking || (focused && t - active < IDLE)) seconds += Math.max(0, Math.min(gap, MAX_GAP)) / 1000
    },
    // 位置变了：left 是 foliate 按篇幅估的剩余分钟数，这里只用它来判断翻得是不是太快
    page({ fraction, left }, t = Date.now()) {
      active = t
      if (from && fraction > from.fraction && t - from.at < 3000) return // 滚动时位置连着变，攒一会儿再算
      if (from && fraction > from.fraction) {
        const nominal = (from.left - left) * 60e3
        if (nominal > 0 && nominal <= (t - from.at) * SKIM) advance += fraction - from.fraction
      }
      from = { fraction, left, at: t }
    },
    // 跳到别处：中间跨过的篇幅没有读
    jump() { from = null },
    take() {
      const s = Math.floor(seconds), out = { seconds: s, advance }
      seconds -= s
      advance = 0
      return out
    },
  }
}

// 还要读多久（分钟）：按读这本书的实际速度算；读得太少还算不准时返回 null
export function timeLeft({ readSec = 0, readFrac = 0 }, loc) {
  if (!loc || readSec < 180 || readFrac < 0.003) return null
  const book = (1 - loc.fraction) * (readSec / readFrac) / 60
  const part = loc.time?.total > 0 ? Math.min(1, loc.time.section / loc.time.total) : null
  return { book, section: part == null ? null : book * part }
}

export function durationText(min) {
  if (min < 1) return '不到 1 分钟'
  const m = Math.round(min)
  if (m < 60) return `${m} 分钟`
  if (m >= 600) return `${Math.round(m / 60)} 小时`
  return m % 60 ? `${Math.floor(m / 60)} 小时 ${m % 60} 分` : `${m / 60} 小时`
}
