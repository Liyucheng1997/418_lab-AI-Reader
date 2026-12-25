// MOBI / AZW3 / FB2 / TXT → EPUB（只给整本翻译用）：阅读器本来就能把这些格式解析成一章一章的网页，
// 这里把每章和它用到的图片、样式收集起来，重新编好书内链接和目录，主进程再打包成 EPUB
import { openBookRecord, langText } from './foliate.js'

const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp', 'image/svg+xml': 'svg', 'image/bmp': 'bmp', 'text/css': 'css', 'font/otf': 'otf', 'font/ttf': 'ttf', 'font/woff': 'woff', 'font/woff2': 'woff2' }
const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

// → [{ name, data }]：EPUB 里的全部文件
export async function buildEpubFiles(record) {
  const book = await openBookRecord(record)
  try {
    const files = [], assets = new Map() // blob: 地址 → 文件名
    const asset = async url => {
      if (assets.has(url)) return assets.get(url)
      const res = await fetch(url)
      const type = (res.headers.get('content-type') || '').split(';')[0]
      let data = new Uint8Array(await res.arrayBuffer())
      const name = `res/r${assets.size + 1}.${EXT[type] || 'bin'}`
      assets.set(url, name)
      if (type === 'text/css') data = new TextEncoder().encode(await cssURLs(new TextDecoder().decode(data), ''))
      files.push({ name: 'OEBPS/' + name, data, type: type || 'application/octet-stream', item: name })
      return name
    }
    // 样式里引用的图片、字体；up：从引用它的文件到 OEBPS/ 的相对路径
    const cssURLs = async (css, up) => {
      for (const url of new Set(css.match(/blob:[^"')\s]+/g) || [])) {
        const name = await asset(url).catch(() => null)
        if (name) css = css.replaceAll(url, up || name.replace('res/', ''))
      }
      return css
    }

    const docs = []
    for (const section of book.sections) {
      const url = await section.load()
      const res = await fetch(url)
      const type = (res.headers.get('content-type') || '').includes('xhtml') ? 'application/xhtml+xml' : 'text/html'
      const text = await res.text()
      let doc = new DOMParser().parseFromString(text, type)
      if (doc.querySelector('parsererror')) doc = new DOMParser().parseFromString(text, 'text/html')
      for (const el of doc.querySelectorAll('[src^="blob:"], [href^="blob:"], [poster^="blob:"], image')) {
        for (const a of [...el.attributes]) {
          if (!a.value.startsWith('blob:')) continue
          const name = await asset(a.value).catch(() => null)
          if (name) a.value = name
          else el.removeAttributeNode(a)
        }
      }
      for (const st of doc.querySelectorAll('style')) {
        for (const u of new Set(st.textContent.match(/blob:[^"')\s]+/g) || [])) {
          const name = await asset(u).catch(() => null)
          if (name) st.textContent = st.textContent.replaceAll(u, name)
        }
      }
      docs.push(doc)
      section.unload?.()
    }

    // 书内链接：这些格式用的是内部位置，换成 “文件#锚点”
    let n = 0
    const locate = async href => {
      try {
        const t = await book.resolveHref(href)
        const doc = docs[t?.index]
        if (!doc) return null
        const el = t.anchor?.(doc)
        const node = el?.nodeType === 1 ? el : el?.startContainer?.nodeType === 1 ? el.startContainer : el?.startContainer?.parentElement
        if (!node || node === doc.body || node === doc.documentElement) return `s${t.index}.xhtml`
        node.id ||= `air-l${++n}`
        return `s${t.index}.xhtml#${node.id}`
      } catch { return null }
    }
    for (const doc of docs) {
      for (const a of doc.querySelectorAll('a[href]')) {
        const href = a.getAttribute('href')
        if (/^(https?|mailto):/i.test(href)) continue
        const to = await locate(href)
        if (to) a.setAttribute('href', to)
        else a.removeAttribute('href')
      }
    }
    const tocItem = async it => ({ label: langText(it.label).trim(), href: await locate(it.href), kids: await Promise.all((it.subitems || []).map(tocItem)) })
    const toc = await Promise.all((book.toc || []).map(tocItem))
    const ol = list => {
      const rows = list.filter(i => i.label).map(i => `<li>${i.href ? `<a href="${esc(i.href)}">${esc(i.label)}</a>` : `<span>${esc(i.label)}</span>`}${i.kids.length ? ol(i.kids) : ''}</li>`)
      return rows.length ? `<ol>${rows.join('\n')}</ol>` : ''
    }

    docs.forEach((doc, i) => {
      tidyForXML(doc)
      files.push({ name: `OEBPS/s${i}.xhtml`, data: '<?xml version="1.0" encoding="utf-8"?>\n' + new XMLSerializer().serializeToString(doc.documentElement), type: 'application/xhtml+xml', item: `s${i}.xhtml`, spine: true })
    })
    const nav = ol(toc) || '<ol><li><a href="s0.xhtml">正文</a></li></ol>'
    files.push({
      name: 'OEBPS/nav.xhtml', item: 'nav.xhtml', type: 'application/xhtml+xml', props: 'nav',
      data: `<?xml version="1.0" encoding="utf-8"?>\n<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>目录</title></head><body><nav epub:type="toc">${nav}</nav></body></html>`,
    })
    const cover = await Promise.resolve(book.getCover?.()).catch(() => null)
    if (cover?.size) {
      const item = `cover.${EXT[cover.type] || 'jpg'}`
      files.push({ name: 'OEBPS/' + item, item, type: cover.type || 'image/jpeg', props: 'cover-image', data: new Uint8Array(await cover.arrayBuffer()) })
    }

    const meta = book.metadata || {}
    const opf = `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:identifier id="id">air-${esc(record.id)}</dc:identifier><dc:title>${esc(langText(meta.title) || record.title)}</dc:title>
<dc:creator>${esc(langText(meta.author) || record.author)}</dc:creator><dc:language>${record.format === 'txt' ? 'und' : esc([].concat(meta.language || 'und')[0])}</dc:language>
<meta property="dcterms:modified">${new Date().toISOString().slice(0, 19)}Z</meta></metadata><manifest>
${files.map((f, i) => `<item id="i${i}" href="${f.item}" media-type="${f.type}"${f.props ? ` properties="${f.props}"` : ''}/>`).join('\n')}
</manifest><spine>${files.map((f, i) => f.spine ? `<itemref idref="i${i}"/>` : '').join('')}</spine></package>`
    return [
      { name: 'META-INF/container.xml', data: '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>' },
      { name: 'OEBPS/content.opf', data: opf },
      ...files.map(({ name, data }) => ({ name, data })),
    ]
  } finally { book.destroy?.() }
}

// HTML 里能写、XML 里不合法的东西：没声明的前缀（<mbp:nu>、<o:p>、epub:type）、怪属性名、脚本
function tidyForXML(doc) {
  for (const el of doc.querySelectorAll('script')) el.remove()
  for (const el of [...doc.querySelectorAll('*')]) {
    for (const a of [...el.attributes]) {
      if (/^xmlns(:|$)/.test(a.name) ? el.namespaceURI === 'http://www.w3.org/1999/xhtml' && doc.contentType === 'text/html' : !/^[A-Za-z_][\w.-]*$/.test(a.name) && !(a.prefix && a.namespaceURI)) el.removeAttributeNode(a)
    }
    if (!/^[A-Za-z_][\w.-]*$/.test(el.localName)) {
      const span = doc.createElement('span')
      span.append(...el.childNodes)
      el.replaceWith(span)
    }
  }
}
