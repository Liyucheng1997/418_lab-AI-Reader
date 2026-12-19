// 滚动模式下，滚轮只在本章里滚，到了章末/章首就卡住（封面这种短页一打开就动不了）。
// 这里接上：已经滚到底还继续往下推（或到顶还往上推）一小段，就翻到下一章/上一章。
// 要求在边缘处“继续推”，免得滚长章节时惯性一冲到底就直接跳章。
const PUSH = 200 // 在边缘累计的滚动量（约两格滚轮）
const GAP = 800  // 两次滚动间隔超过这个毫秒数，累计量清零
const COOL = 700 // 刚翻过章，这段时间里的滚动（多半是惯性）不再翻，免得连跳几章

export function createEdgeWheel() {
  const s = { dir: 0, sum: 0, at: 0, until: 0 }
  // 返回 1 / -1 表示该翻到下一章 / 上一章，0 表示不翻
  return (renderer, deltaY) => {
    if (!renderer || Math.abs(deltaY) < 1) return 0
    const dir = deltaY > 0 ? 1 : -1
    const atEdge = dir > 0 ? renderer.viewSize - renderer.end <= 2 : renderer.start <= 1
    const now = Date.now()
    if (now < s.until) { s.sum = 0; return 0 }
    if (!atEdge || s.dir !== dir || now - s.at > GAP) s.sum = 0
    s.dir = dir
    s.at = now
    if (!atEdge) return 0
    s.sum += Math.abs(deltaY)
    if (s.sum < PUSH) return 0
    s.sum = 0
    s.until = now + COOL
    return dir
  }
}
