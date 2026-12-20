// 只用题名和作者查询公开书目。链接从书目编号构造，不采用外部返回的任意网址。
const clean = value => String(value || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()
const norm = value => clean(value).normalize('NFKC').toLowerCase().replace(/[\p{P}\p{S}\s]+/gu, '')
const authorName = value => clean(value).replace(/^[\[【(（][^\]】)）]{1,6}[\]】)）]/, '').replace(/(编著|主编|著|译)$/, '').trim()
const authorKey = value => norm(authorName(value))

function matches(title, author, record) {
  const name = norm(title)
  const candidate = norm(record.title)
  if (!name || !candidate) return false
  if (!author) return name === candidate
  const writer = authorKey(author)
  const sameAuthor = record.authors?.some(a => {
    const key = authorKey(a)
    return key && writer && (key === writer || (Math.min(key.length, writer.length) >= 3 && (key.includes(writer) || writer.includes(key))))
  })
  if (!sameAuthor) return false
  return name === candidate || norm(title.split(/[:：]/)[0]) === norm(record.title.split(/[:：]/)[0])
}

async function lookupBook(fetch, book, googleKey = '') {
  const title = clean(book.title).replace(/\.(epub|mobi|azw3?|pdf|txt)$/i, '').replace(/\s*[（(](副本|z-?library)[）)]$/i, '').slice(0, 140)
  if (!title) return []
  const author = /^(佚名|未知|unknown|anonymous)$/i.test(book.author) ? '' : authorName(book.author).split(/[、，;&；]/)[0].slice(0, 100)
  const signal = AbortSignal.timeout(6500)
  async function json(url) {
    const response = await fetch(url, { signal, credentials: 'omit', headers: { 'User-Agent': 'AI-Reader/1.12 (book overview; https://github.com/Liyucheng1997/418_lab-AI-Reader)' } })
    if (!response.ok) throw new Error('书目服务不可用')
    return response.json()
  }
  async function google() {
    const params = new URLSearchParams({ q: 'intitle:' + title + (author ? ' inauthor:' + author : ''), printType: 'books', maxResults: '8' })
    if (googleKey) params.set('key', googleKey)
    const data = await json('https://www.googleapis.com/books/v1/volumes?' + params)
    const choices = (data.items || []).filter(it => /^[\w-]+$/.test(it.id || '') && it.volumeInfo && matches(title, author, it.volumeInfo))
    const item = choices.find(it => it.volumeInfo.description) || choices[0]
    if (!item) return
    const v = item.volumeInfo
    return { source: 'Google Books', url: 'https://books.google.com/books?id=' + item.id,
      title: clean(v.title), authors: clean(v.authors), publisher: clean(v.publisher), published: clean(v.publishedDate),
      description: clean(v.description).slice(0, 1300) }
  }
  async function openLibrary() {
    const params = new URLSearchParams({ title, limit: '8', fields: 'key,title,author_name,first_publish_year,subject' })
    if (author) params.set('author', author)
    const data = await json('https://openlibrary.org/search.json?' + params)
    const doc = (data.docs || []).find(d => /^(?:\/works\/)?OL\d+W$/.test(d.key) && matches(title, author, { title: d.title, authors: d.author_name }))
    if (!doc) return
    const url = 'https://openlibrary.org/works/' + doc.key.split('/').pop()
    const detail = await json(url + '.json').catch(() => null)
    return { source: 'Open Library', url, title: clean(doc.title), authors: clean(doc.author_name),
      firstPublished: doc.first_publish_year, subjects: clean(doc.subject?.slice(0, 8)),
      description: clean(detail?.description?.value || detail?.description).slice(0, 1300) }
  }
  async function chineseOverview() {
    const name = title.split(/[:：]/)[0].replace(/[《》|]/g, '').trim()
    const writer = authorKey(author)
    if (!/\p{Script=Han}/u.test(name) || writer.length < 2) return
    const params = new URLSearchParams({
      action: 'query', format: 'json', formatversion: '2', prop: 'extracts', explaintext: '1',
      exintro: '1', exlimit: '3', redirects: '1', variant: 'zh-cn',
      titles: [name, name + ' (小说)', name + ' (书籍)'].join('|'),
    })
    const data = await json('https://zh.wikipedia.org/w/api.php?' + params)
    const page = data.query?.pages?.find(p => {
      const intro = clean(p.extract).slice(0, 500)
      return Number.isInteger(p.pageid) && intro.startsWith('《' + name + '》') &&
        norm(intro).includes(writer) && /(小说|作品|著作|出版|散文|书籍|写作|撰写)/.test(intro)
    })
    if (page) return { source: '中文维基百科', url: 'https://zh.wikipedia.org/?curid=' + page.pageid,
      title: clean(page.title), description: clean(page.extract).slice(0, 1200) }
  }
  const sources = await Promise.all([google(), openLibrary(), chineseOverview()].map(p => p.catch(() => null)))
  return sources.filter(Boolean)
}

module.exports = { lookupBook }
