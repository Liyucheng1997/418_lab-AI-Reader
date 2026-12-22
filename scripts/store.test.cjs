const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { Store, dayKey } = require('../electron/store.cjs')
const { applyProgress, applyPatch } = require('../electron/reading.cjs')

const make = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reader-store-'))
  const s = new Store(dir)
  s.data.books = [{ id: 'a', title: '甲', folders: [] }, { id: 'b', title: '乙', folders: [] }]
  s.flush()
  return dir
}
const file = dir => path.join(dir, 'library.json')

test('a fresh library starts empty, without a recovery notice', () => {
  const s = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'reader-store-')))
  assert.equal(s.data.books.length, 0)
  assert.equal(s.recovered, null)
  assert.deepEqual(s.listBackups(), [])
})

for (const [name, content] of [['truncated', '{"books":[{"id":"a"'], ['empty', ''], ['zero-filled', '\0'.repeat(500)], ['wrong shape', '{}']]) {
  test(`${name} index is restored from the daily backup and the bad file is kept`, () => {
    const dir = make()
    new Store(dir) // 第二次启动：存下当天的备份
    fs.writeFileSync(file(dir), content)
    const s = new Store(dir)
    assert.equal(s.data.books.length, 2)
    assert.equal(s.recovered.from, 'backup')
    const kept = fs.readdirSync(dir).find(n => n.startsWith('library.damaged-'))
    assert.equal(fs.readFileSync(path.join(dir, kept), 'utf8'), content)
  })
}

test('a finished temp file is newer than any backup, so it wins; a damaged backup is skipped', () => {
  const dir = make()
  new Store(dir)
  fs.writeFileSync(path.join(dir, 'backups', 'library-2099-01-01.json.gz'), 'broken')
  fs.writeFileSync(file(dir), '{')
  assert.equal(new Store(dir).data.books.length, 2)
  fs.writeFileSync(file(dir) + '.tmp', JSON.stringify({ books: [{ id: 'x' }], folders: [] }))
  const s = new Store(dir)
  assert.equal(s.recovered.from, 'tmp')
  assert.equal(s.data.books[0].id, 'x')
})

test('one backup a day, two weeks kept; restore can be undone', () => {
  const dir = make()
  let s = new Store(dir)
  assert.equal(s.listBackups().length, 1)
  assert.equal(s.listBackups()[0].name, `library-${dayKey()}.json.gz`)
  const day = s.listBackups()[0].name
  s.data.books = []
  s.flush()
  s.restore(day)
  s = new Store(dir)
  assert.equal(s.data.books.length, 2)
  assert.ok(s.listBackups().some(b => b.name.includes('恢复前') && s.readBackup(b.name).books.length === 0))
  for (let i = 0; i < 20; i++) s.backup('x' + i)
  assert.equal(s.listBackups().length, 14)
  assert.equal(s.readBackup('../library.json'), null)
})

test('a glance leaves the reading status alone; two minutes of reading changes it', () => {
  const data = {}
  const b = { id: 'a', status: 'wishlist', progress: 0 }
  applyProgress(data, b, { location: 'cfi', fraction: 0.1, seconds: 30 }, 1, '2026-01-01')
  assert.equal(b.status, 'wishlist')
  assert.equal(b.location, 'cfi')
  applyProgress(data, b, { fraction: 0.999, seconds: 5 }, 2, '2026-01-01') // 拖到最后看一眼，不算读完
  assert.equal(b.status, 'wishlist')
  applyProgress(data, b, { fraction: 0.2, seconds: 90, advance: 0.1 }, 3, '2026-01-02')
  assert.equal(b.status, 'reading')
  applyProgress(data, b, { fraction: 0.996, seconds: 10 }, 4, '2026-01-02')
  assert.equal(b.status, 'finished')
  applyProgress(data, b, { location: 'x', fraction: 0.01, seconds: 200 }, 5, '2026-01-03') // 读完后再翻开
  assert.equal(b.status, 'finished')
  assert.equal(b.progress, 0.996)
  assert.deepEqual(data.reading.days, { '2026-01-01': { a: 35 }, '2026-01-02': { a: 100 }, '2026-01-03': { a: 200 } })
  applyPatch(b, { status: 'unread', progress: 0 })
  applyProgress(data, b, { fraction: 0.01, seconds: 5 }, 6, '2026-01-03') // 手动改回未读后，点开不会马上又变
  assert.equal(b.status, 'unread')
})
