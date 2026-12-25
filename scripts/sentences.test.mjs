import test from 'node:test'
import assert from 'node:assert/strict'
import { sentenceSpans, alignSentences, setNames } from '../src/reader/sentences.js'

const split = t => sentenceSpans(t).map(([a, b]) => t.slice(a, b))
const beads = (a, b) => alignSentences(split(a), split(b)).map(x => [x.a.join(), x.b.join()].join(':'))

test('english sentences: abbreviations, numbers, quotes and dialogue tags do not break', () => {
  assert.deepEqual(split('Mr. Jones paid 3.14 dollars. "Stop!" cried he. J. D. left at 5 p.m. sharp. Really?'),
    ['Mr. Jones paid 3.14 dollars.', '"Stop!" cried he.', 'J. D. left at 5 p.m. sharp.', 'Really?'])
  assert.deepEqual(split('  See Fig. 4.2 for\n details.  Then stop'), ['See Fig. 4.2 for\n details.', 'Then stop'])
})

test('chinese sentences: speech tags stay with the quote', () => {
  assert.deepEqual(split('“别动！”他喊道。大家都停下了……“走吧。”天黑了？是的'), ['“别动！”他喊道。', '大家都停下了……“走吧。”', '天黑了？', '是的'])
  assert.deepEqual(split('高喊一声‘消灭人类！’，咬住了他。好'), ['高喊一声‘消灭人类！’，咬住了他。', '好'])
})

test('one to one, split and merged sentences line up', () => {
  assert.deepEqual(beads('It rained all day. Nobody came to the shop. Was he sad?', '雨下了一整天。店里没有人来。他难过吗？'), ['0:0', '1:1', '2:2'])
  assert.deepEqual(beads('All the other male pigs on the farm were porkers. The best known among them was a small fat pig with very round cheeks. He was a brilliant talker.',
    '庄园里其余的公猪都是肉猪，其中最出名的是一头矮胖的小猪，脸蛋圆滚滚的。它口才极好。'), ['0,1:0', '2:1'])
  assert.deepEqual(beads('One sentence only here.', '一句。拆成两句。'), ['0:0,1'])
  assert.deepEqual(alignSentences([], ['x']), [])
})

test('numbers and glossary names pull the right sentences together, in either direction', () => {
  const en = 'Here Squealer looked very sly. Napoleon had never opposed the mill. It cost 500 pounds in 1945.'
  const zh = '尖嗓一脸狡黠。拿破仑从来没有反对过风车。那在1945年花了500镑。'
  setNames([['Squealer', '尖嗓', 0], ['Napoleon', '拿破仑', 0]])
  assert.deepEqual(beads(en, zh), ['0:0', '1:1', '2:2'])
  assert.deepEqual(beads(zh, en), ['0:0', '1:1', '2:2'])
  setNames([])
})

test('every sentence is covered exactly once, in order', () => {
  const a = Array.from({ length: 40 }, (_, i) => 'word '.repeat(3 + (i * 7) % 11).trim() + '.'), b = Array.from({ length: 33 }, (_, i) => '字'.repeat(6 + (i * 5) % 17) + '。')
  const out = alignSentences(a, b)
  assert.deepEqual(out.flatMap(x => x.a), a.map((_, i) => i))
  assert.deepEqual(out.flatMap(x => x.b), b.map((_, i) => i))
})
