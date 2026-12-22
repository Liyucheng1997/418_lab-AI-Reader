import test from 'node:test'
import assert from 'node:assert/strict'
import { createClock, timeLeft, durationText } from '../src/reader/clock.js'
import { streaks, weeksGrid, topBooks, sumSince, levelOf } from '../src/library/stats.js'

const run = (c, from, to, state = { focused: true }) => { for (let t = from + 5000; t <= to; t += 5000) c.tick(state, t) }

test('clock counts focused time, stops when idle or away, and ignores sleep', () => {
  const c = createClock(0)
  run(c, 0, 60e3)
  assert.equal(c.take().seconds, 60)
  run(c, 60e3, 600e3) // 三分钟没动静后停表
  assert.ok(c.take().seconds <= 120)
  c.touch(600e3)
  run(c, 600e3, 660e3, { focused: false })
  assert.equal(c.take().seconds, 0)
  run(c, 660e3, 1260e3, { focused: false, speaking: true }) // 朗读时一直算
  assert.equal(c.take().seconds, 600)
  c.touch(9e6)
  c.tick({ focused: true }, 9e6) // 睡眠两小时醒来
  assert.ok(c.take().seconds <= 15)
})

test('reading pace ignores jumps and skimming', () => {
  const c = createClock(0)
  c.page({ fraction: 0.1, left: 90 }, 0)
  c.page({ fraction: 0.11, left: 89 }, 60e3)
  assert.ok(Math.abs(c.take().advance - 0.01) < 1e-9)
  c.jump()
  c.page({ fraction: 0.5, left: 50 }, 61e3)
  assert.equal(c.take().advance, 0)
  c.page({ fraction: 0.6, left: 40 }, 66e3) // 五秒翻过十分钟的内容
  assert.equal(c.take().advance, 0)
  c.page({ fraction: 0.601, left: 39.9 }, 67e3) // 滚动时连着变的位置合起来算
  c.page({ fraction: 0.602, left: 39.8 }, 68e3)
  c.page({ fraction: 0.603, left: 39.7 }, 70e3)
  assert.ok(Math.abs(c.take().advance - 0.003) < 1e-9)
})

test('time left follows the reader’s own pace', () => {
  const loc = { fraction: 0.5, time: { section: 5, total: 50 } }
  assert.equal(timeLeft({ readSec: 60, readFrac: 0.1 }, loc), null)
  const t = timeLeft({ readSec: 3600, readFrac: 0.25 }, loc)
  assert.equal(t.book, 120)
  assert.equal(t.section, 12)
  assert.deepEqual([0.4, 12.4, 90, 120, 700].map(durationText), ['不到 1 分钟', '12 分钟', '1 小时 30 分', '2 小时', '12 小时'])
})

test('streaks, calendar and totals', () => {
  const days = { '2026-02-26': { a: 600 }, '2026-02-27': { a: 60 }, '2026-02-28': { a: 90 }, '2026-03-01': { a: 30, b: 600 }, '2026-03-02': { b: 20 }, '2026-01-01': { a: 100 } }
  const now = new Date(2026, 2, 2, 9)
  assert.deepEqual(streaks(days, now), { current: 4, best: 4 }) // 跨月；今天没读够不算断
  assert.equal(streaks(days, new Date(2026, 2, 3)).current, 0)
  const g = weeksGrid(days, 3, now) // 3 月 2 日是周一
  assert.equal(g[2][0].key, '2026-03-02')
  assert.equal(g[2][1], null)
  assert.equal(g[1][6].seconds, 630)
  assert.equal(sumSince(days, new Date(2026, 1, 28)), 90 + 630 + 20)
  const top = topBooks(days, new Date(2026, 0, 1), id => id === 'a' ? { id: 'w' } : undefined)
  assert.deepEqual(top.map(r => [r.work?.id, r.seconds, r.days]), [['w', 880, 5], [undefined, 620, 2]])
  assert.deepEqual([0, 300, 1000, 2000, 4000].map(levelOf), [0, 1, 2, 3, 4])
})
