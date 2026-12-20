import { descendants, formatsOf, FORMAT_LABEL } from '../model.js'

export function cleanTitle(title) {
  let t = String(title || '')
    .replace(/\.(pdf|epub|mobi|azw3?|txt|fb2|cbz)$/i, '')
    .replace(/(sobooks(\.cc)?|z-?library|1lib|zlib|www\.[\w.]+|epub\s*掌上书苑|精排|高清|扫描版|文字版|彩色|完整版|中文版|副本|copy)/gi, ' ')
    .replace(/\d{10,13}/g, ' ')
    .replace(/^\s*([【[（(][^】\]）)]{0,10}[】\]）)][\s\-_]*)+/, '')
    .replace(/^[^\p{L}\p{N}]+/u, '')
    .replace(/^\d+[._、\-]\s*/, '')
  t = t.split(/[(（【[《》]/)[0] || t
  t = t.split(/\s+-\s+/)[0]
  return t.replace(/[_+]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60)
}
export const norm = s => String(s || '').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '')
const grams = s => { const m = new Map(); for (let i = 0; i < s.length - 1; i++) { const g = s.slice(i, i + 2); m.set(g, (m.get(g) || 0) + 1) } return m }
export function similar(a, b) {
  a = norm(a); b = norm(b)
  if (!a || !b) return 0
  if (a.includes(b) || b.includes(a)) return Math.min(a.length, b.length) / Math.max(a.length, b.length) >= 0.4 ? 1 : 0.5
  const A = grams(a), B = grams(b)
  let hit = 0
  for (const [g, n] of A) hit += Math.min(n, B.get(g) || 0)
  return (2 * hit) / (Math.max(1, a.length - 1) + Math.max(1, b.length - 1))
}

export function searchWorks(lib, { query, author, folder, status, format, storage, fuzzy, matchAll }) {
  const ids = folder && new Set(descendants(lib.folders, folder))
  const words = String(query || '').split(/[\s,，、]+/).map(norm).filter(Boolean)
  const writer = norm(author)
  const fmt = String(format || '').toLowerCase()
  const scored = []
  for (const b of lib.works) {
    if (folder === 'unfiled' ? b.folders.length : ids && !b.folders.some(id => ids.has(id))) continue
    if (status && (b.status || (b.progress > 0 ? 'reading' : 'unread')) !== status) continue
    const files = formatsOf(b).filter(m =>
      (!fmt || m.format === fmt || FORMAT_LABEL[m.format]?.toLowerCase() === fmt)
      && (!storage || (storage === 'cloud') === !!m.cloud)
      && (!writer || norm(m.author).includes(writer)))
    if (!files.length) continue
    let score = 0
    if (words.length) {
      const fields = files.flatMap(m => [m.title, m.author, m.fileName].map(norm))
      const hits = words.map(w => {
        if (fields[0] === w) return 6
        if (fields.some(t => t.includes(w))) return 3
        return fuzzy && !matchAll && w.length >= 3 ? Math.max(0, similar(w, cleanTitle(b.title)) - 0.45) * 2 : 0
      })
      if (matchAll && hits.includes(0)) continue
      score = hits.reduce((n, hit) => n + hit, 0)
      if (!score) continue
    }
    scored.push({ b, score })
  }
  return scored.sort((a, b) => b.score - a.score).map(x => x.b)
}

// 书名分组和文件大小分组相互独立，避免同名的不同译本把异名副本掩盖掉。
export function duplicateGroups(list) {
  const titles = new Map(), sizes = new Map()
  const add = (map, key, work) => {
    if (!map.has(key)) map.set(key, new Set())
    map.get(key).add(work)
  }
  for (const b of list) {
    const title = norm(cleanTitle(b.title) || b.title)
    if (title) add(titles, title, b)
    for (const m of formatsOf(b)) {
      if (m.size > 0) add(sizes, m.format + ':' + m.size, b)
    }
  }
  const groups = new Map()
  const push = (set, reason) => {
    const works = [...set]
    const key = works.map(b => b.id).sort().join(',')
    if (!groups.has(key)) groups.set(key, { works, reason, key })
    else groups.get(key).reason += ' · ' + reason
  }
  for (const set of sizes.values()) if (set.size > 1) push(set, '同格式同大小')
  const keys = [...titles.keys()].sort()
  const used = new Set()
  for (let i = 0; i < keys.length; i++) {
    const a = keys[i]
    if (used.has(a)) continue
    const set = new Set(titles.get(a))
    // 在有序的相邻书名中找近似标题，限制大型书库的比较次数。
    for (let j = i + 1; a.length >= 4 && j < Math.min(keys.length, i + 30); j++) {
      const b = keys[j]
      if (used.has(b) || Math.min(a.length, b.length) / Math.max(a.length, b.length) < 0.8) continue
      if (similar(a, b) < 0.85) continue
      for (const work of titles.get(b)) set.add(work)
      used.add(b)
    }
    if (set.size > 1) push(set, set.size === titles.get(a).size ? '书名一致' : '书名相近')
  }
  return [...groups.values()]
}
