import test from 'node:test'
import assert from 'node:assert/strict'
import { groupBooks, filterBooks } from '../src/library/model.js'
import { searchWorks, duplicateGroups } from '../src/library/assistant/catalog.js'
import { restoreChats, updateChat, newChat, removeChat } from '../src/library/assistant/sessions.js'

const book = (id, title, size, options = {}) => ({
  id, title, fileName: title + '.epub', format: 'epub', author: '张三', folders: [], size, addedAt: 1, ...options,
})
test('folder, author, format, storage, state and multiple keywords combine', () => {
  const lib = {
    folders: [{ id: 'a' }, { id: 'b', parentId: 'a' }],
    works: [
      book('1', '控制理论', 123, { folders: ['b'], status: 'reading', fileName: 'Control.epub' }),
      book('2', '控制理论', 456, { cloud: true }),
    ],
  }
  const opts = { folder: 'a', format: 'EPUB', author: '张', status: 'reading', query: '控制 control', matchAll: true, storage: 'local' }
  assert.deepEqual(searchWorks(lib, opts), [lib.works[0]])
  for (const [k, v] of Object.entries({ query: '控制 数学', format: 'pdf', author: '李', storage: 'cloud', status: 'finished' })) {
    assert.equal(searchWorks(lib, { ...opts, [k]: v }).length, 0)
  }
  assert.deepEqual(searchWorks(lib, { folder: 'unfiled' }), [lib.works[1]])
})
test('duplicate groups cover renamed files and multiple editions, excluding merged formats', () => {
  const a = book('a', '人类简史', 333)
  const b = book('b', '人类简史（第二版）', 555)
  const c = book('c', '副本', 333)
  const d = book('d', '人类简史', 111, { format: 'pdf', fileName: '人类简史.pdf' })
  const { works } = groupBooks([a, b, c, d])
  const groups = duplicateGroups(works)
  assert.deepEqual(groups.map(g => g.works.map(b => b.id)), [['a', 'c'], ['a', 'b']])
  assert.deepEqual(filterBooks(works, [], { type: 'assistant', ids: ['d', 'c'] }, { query: '' }), [works[0], c])
  assert.equal(duplicateGroups([a, book('b', '人类简史（副本）', 333)]).length, 1)
  assert.equal(duplicateGroups([book('1', '1984', 0), book('2', '1985', 0)]).length, 0)
})
test('migrate legacy chat, retain long history and delete a single session', () => {
  const old = [{ id: 'old', role: 'user', display: '之前的问题' }]
  const data = restoreChats([...old, { pending: true }])
  const next = newChat(data)
  assert.deepEqual(next.chats[1].messages, old)
  assert.equal(newChat(next).chats.length, 2)
  const messages = Array.from({ length: 130 }, (_, id) => ({ id, role: 'user', display: '新问题' }))
  const saved = restoreChats(JSON.parse(JSON.stringify(updateChat(next, messages))))
  assert.equal(saved.chats[0].messages.length, 130)
  assert.equal(saved.chats[0].title, '新问题')
  assert.deepEqual(removeChat(saved, saved.active), data)
  assert.equal(removeChat(data, data.active).chats[0].messages.length, 0)
  assert.throws(() => restoreChats({ chats: [] }))
})

test('saved actions require unchanged files, cancelled deletion does not count as success', async () => {
  // foliate 只在模块初始化时需要资源根地址，本测试不打开书籍。
  globalThis.document = { baseURI: 'https://reader.invalid/' }
  const { actionTarget, bookRef, describeAction, runActions } = await import('../src/library/assistant/tools.js')
  delete globalThis.document
  const b = book('a', '人类简史', 333)
  const lib = { books: [b], workOf: id => id === b.id && b, folders: [] }
  const action = { op: 'delete', books: [bookRef(lib, b)] }
  const d = describeAction(lib, action)
  action._text = d.text
  action._target = actionTarget(lib, action, d)
  let calls = 0
  const api = { deleteBooks: () => { calls++; return false } }
  const cancelled = await runActions(lib, [action], api)
  assert.equal(cancelled.done.length, 0)
  assert.equal(cancelled.failed.length, 1)
  b.size = 334
  const stale = await runActions(lib, [action], api)
  assert.match(stale.failed[0], /书库已变化/)
  assert.equal(calls, 1)
})

test('online context filters namesakes and survives a provider failure', async () => {
  const { lookupBook } = await import('../electron/book-info.cjs')
  const book = { title: '三体', author: '刘慈欣', fileName: 'private.epub', description: 'private' }
  const requested = []
  const fetch = async url => {
    requested.push(url)
    const path = new URL(url)
    if (path.hostname === 'www.googleapis.com') throw Error('rate limit')
    const data = path.hostname === 'zh.wikipedia.org' ? { query: { pages: [
      { pageid: 10, title: '三体', extract: '《三体》是一部其他作者的作品。' },
      { pageid: 11, title: '三体 (小说)', extract: '《三体》是刘慈欣的小说。' },
    ] } } : path.pathname === '/search.json' ? { docs: [
      { key: '/works/OL1W', title: '三体', author_name: ['同名书作者'] },
      { key: '/works/OL2W', title: '三体', author_name: ['刘慈欣'] },
    ] } : { description: { value: '<b>样例简介</b>' } }
    return { ok: true, json: async () => data }
  }
  const sources = await lookupBook(fetch, book)
  assert.deepEqual(sources.map(s => s.url), ['https://openlibrary.org/works/OL2W', 'https://zh.wikipedia.org/?curid=11'])
  assert.equal(sources[0].description, '样例简介')
  assert.ok(requested.every(url => !url.includes('private')))
  assert.deepEqual(await lookupBook(async () => { throw Error('offline') }, book), [])
})
