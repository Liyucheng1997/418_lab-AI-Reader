// 云端免费语音（主进程）：微软 Edge 浏览器「大声朗读」同款在线神经语音（晓晓 / 云希等），接近真人，
// 不用装任何环境、不占显卡；要联网，朗读的文字会发到微软服务器合成。
// 和「我的 AI Bot」语音回复用的是同一个接口（Python 包 edge-tts 7.4.2），这里按它的协议用 Node 重写：
//   wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1
//   先发 speech.config（输出 24kHz 48kbps 单声道 MP3），再发 SSML，收齐二进制音频帧直到 turn.end
// 非官方接口，微软改了协议时要跟着 edge-tts 的新版改常量和签名算法（Sec-MS-GEC）。
const crypto = require('crypto')

const TRUSTED_CLIENT_TOKEN = '6A5AA1D4EAFF4E9FB37E23D68491D6F4'
const BASE_URL = 'speech.platform.bing.com/consumer/speech/synthesize/readaloud'
const WSS_URL = `wss://${BASE_URL}/edge/v1?TrustedClientToken=${TRUSTED_CLIENT_TOKEN}`
const VOICE_LIST = `https://${BASE_URL}/voices/list?trustedclienttoken=${TRUSTED_CLIENT_TOKEN}`
const CHROMIUM_FULL_VERSION = '143.0.3650.75'
const CHROMIUM_MAJOR = CHROMIUM_FULL_VERSION.split('.')[0]
const SEC_MS_GEC_VERSION = `2-${CHROMIUM_FULL_VERSION}`
const HEADERS = {
  'User-Agent': `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROMIUM_MAJOR}.0.0.0 Safari/537.36 Edg/${CHROMIUM_MAJOR}.0.0.0`,
  'Accept-Language': 'en-US,en;q=0.9',
  Pragma: 'no-cache',
  'Cache-Control': 'no-cache',
  Origin: 'chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold',
}

// 设置里能选的声音（同 AI Bot 的「回复的声音」，再加几个常用的）
const VOICES = [
  { id: 'zh-CN-XiaoxiaoNeural', name: '晓晓 · 女声', lang: 'zh' },
  { id: 'zh-CN-XiaoyiNeural', name: '晓伊 · 女声', lang: 'zh' },
  { id: 'zh-CN-YunxiNeural', name: '云希 · 男声', lang: 'zh' },
  { id: 'zh-CN-YunjianNeural', name: '云健 · 男声', lang: 'zh' },
  { id: 'zh-CN-YunyangNeural', name: '云扬 · 男声（播音）', lang: 'zh' },
  { id: 'zh-CN-YunxiaNeural', name: '云夏 · 少年', lang: 'zh' },
  { id: 'zh-CN-liaoning-XiaobeiNeural', name: '晓北 · 东北话', lang: 'zh' },
  { id: 'zh-CN-shaanxi-XiaoniNeural', name: '晓妮 · 陕西话', lang: 'zh' },
  { id: 'zh-TW-HsiaoChenNeural', name: '曉臻 · 台湾', lang: 'zh' },
  { id: 'zh-HK-HiuMaanNeural', name: '曉曼 · 粤语', lang: 'zh' },
  { id: 'en-US-AvaMultilingualNeural', name: 'Ava · 美式女声', lang: 'en' },
  { id: 'en-US-AndrewMultilingualNeural', name: 'Andrew · 美式男声', lang: 'en' },
  { id: 'en-US-EmmaMultilingualNeural', name: 'Emma · 美式女声', lang: 'en' },
  { id: 'en-US-BrianMultilingualNeural', name: 'Brian · 美式男声', lang: 'en' },
  { id: 'en-GB-SoniaNeural', name: 'Sonia · 英式女声', lang: 'en' },
  { id: 'en-GB-RyanNeural', name: 'Ryan · 英式男声', lang: 'en' },
]
const DEFAULT_ZH = 'zh-CN-XiaoxiaoNeural'
const DEFAULT_EN = 'en-US-AvaMultilingualNeural'

// ---------------------------------------------------------------- Sec-MS-GEC v2 签名
// 逐行照搬 edge_tts/drm.py（改过常量的 SHA-256 + CS64），用 BigInt 保持 Python 整数的语义
const M = 0xffffffffn
const SHA_INITIAL = [0x6A09E667n, 0xBB67AE85n, 0x3C6EF372n, 0xA54FF53An, 0x510E527Fn, 0x9B05688Cn, 0x1F83D9ABn, 0x5BE0CD19n]
const SHA_STATE = [0xFD9FBEA2n, 0x91243CE7n, 0xBE499094n, 0xCD2E1E0An, 0x6C006F49n, 0x04BD35ABn, 0xFEB0A7E4n, 0x03EFFBD2n]
const SHA_SCHEDULE = [0xEB24BF9En, 0x1558691Fn, 0xA0C09EE2n, 0x0CFA32BAn, 0xA622EE8Cn, 0xD1DD9491n, 0xC0DD25A0n,
  0xF9E70AB6n, 0xF0C31573n, 0x7058CE4En, 0x7188E606n, 0x00E5AB33n, 0xD258B060n, 0x72766564n]
const K = [
  0x428A2F98, 0x71374491, 0xB5C0FBCF, 0xE9B5DBA5, 0x3956C25B, 0x59F111F1, 0x923F82A4, 0xAB1C5ED5,
  0xD807AA98, 0x12835B01, 0x243185BE, 0x550C7DC3, 0x72BE5D74, 0x80DEB1FE, 0x9BDC06A7, 0xC19BF174,
  0xE49B69C1, 0xEFBE4786, 0x0FC19DC6, 0x240CA1CC, 0x2DE92C6F, 0x4A7484AA, 0x5CB0A9DC, 0x76F988DA,
  0x983E5152, 0xA831C66D, 0xB00327C8, 0xBF597FC7, 0xC6E00BF3, 0xD5A79147, 0x06CA6351, 0x14292967,
  0x27B70A85, 0x2E1B2138, 0x4D2C6DFC, 0x53380D13, 0x650A7354, 0x766A0ABB, 0x81C2C92E, 0x92722C85,
  0xA2BFE8A1, 0xA81A664B, 0xC24B8B70, 0xC76C51A3, 0xD192E819, 0xD6990624, 0xF40E3585, 0x106AA070,
  0x19A4C116, 0x1E376C08, 0x2748774C, 0x34B0BCB5, 0x391C0CB3, 0x4ED8AA4A, 0x5B9CCA4F, 0x682E6FF3,
  0x748F82EE, 0x78A5636F, 0x84C87814, 0x8CC70208, 0x90BEFFFA, 0xA4506CEB, 0xBEF9A3F7, 0xC67178F2,
].map(BigInt)
const ADJ = 0xC9DC06A7n
const K_BLOCK = [...K.slice(0, 14), ADJ, ...K.slice(15)]
const SIGMA0_ADJ = 0x059C0B80n
const SIGMA1_ADJ = 0x000B92C0n
const CS64_COEF = [[0xE82E91B1n, 0xB32700D0n], [0x44DE24C6n, 0x88DFF51Dn], [0x3BEB65BCn, 0x29514038n], [0xC89C5933n, 0xB328CBDFn],
  [0x8D1EC211n, 0xD405B4D5n], [0x314EF5D5n, 0x26E55F3Cn], [0xE92491B1n, 0x607801C6n], [0xF0A5B9D5n, 0x82B2C1FBn],
  [0x06064CF3n, 0xFA51A3DAn], [0xDA79FA60n, 0x207CC464n], [0xBED20560n, 0x3C3C74F3n], [0x89F9C9F8n, 0xD2D14B61n],
  [0x35FA38C6n, 0xBB04A2C1n], [0xCB49E3C6n, 0xC5626167n]]
const CS64_FACTOR = 0x82893933n
const CS64_ADJ0 = 0xF2F90B1An
const CS64_ADJ1 = 0x0B1A0000n

const rol16 = v => { v &= M; return ((v << 16n) | (v >> 16n)) & M }
const sigma0 = v => ((v >> 7n) ^ (v << 25n) ^ (v >> 18n) ^ (v << 14n) ^ (v >> 3n)) & M
const sigma1 = v => ((v >> 17n) ^ (v << 15n) ^ (v >> 19n) ^ (v << 13n) ^ (v >> 10n)) & M
const beWord = (buf, at) => BigInt(buf.readUInt32BE(at))
const beInt = buf => buf.length ? BigInt('0x' + buf.toString('hex')) : 0n

function shaRounds(state, w, first = 0) {
  let [a, b, c, d, e, f, g, h] = state
  const k = first === 14 ? K_BLOCK : K
  for (let i = first; i < 64; i++) {
    const re = e * 0x100000001n, ra = a * 0x100000001n
    const t1 = h + ((re >> 6n) ^ (re >> 11n) ^ (re >> 25n)) + (g ^ (e & (f ^ g))) + k[i] + w[i]
    const t2 = ((ra >> 2n) ^ (ra >> 13n) ^ (ra >> 22n)) + ((a & b) | (c & (a | b)))
    ;[a, b, c, d, e, f, g, h] = [(t1 + t2) & M, a, b, c, (d + t1) & M, e, f, g]
  }
  return [a, b, c, d, e, f, g, h]
}

function expand(w, from = 16) {
  for (let i = from; i < 64; i++) {
    const x = w[i - 2], y = w[i - 15]
    const s1 = (x >> 17n) ^ (x << 15n) ^ (x >> 19n) ^ (x << 13n) ^ (x >> 10n)
    const s0 = (y >> 7n) ^ (y << 25n) ^ (y >> 18n) ^ (y << 14n) ^ (y >> 3n)
    w.push((s1 + w[i - 7] + s0 + w[i - 16]) & M)
  }
}

function shaInit(data7) {
  const w = [...Array(14).fill(0n), beInt(data7.subarray(0, 3)), beInt(data7.subarray(3, 7))]
  for (let i = 16; i < 30; i++) {
    let v = SHA_SCHEDULE[i - 16]
    if (i - 2 >= 14) v += i === 16 ? (sigma1(w[i - 2]) ^ SIGMA1_ADJ) : sigma1(w[i - 2])
    if (i - 7 >= 14) v += w[i - 7]
    if (i - 15 >= 14) v += i === 29 ? (sigma0(w[i - 15]) ^ SIGMA0_ADJ) : sigma0(w[i - 15])
    w.push(v & M)
  }
  w.push((sigma1(w[28]) + w[23] + sigma0(w[15]) + w[14] + ADJ - K[14]) & M)
  expand(w, 31)
  const work = shaRounds(SHA_STATE, w, 14)
  return SHA_INITIAL.map((x, i) => (x + work[i]) & M)
}

function shaDigest(data) {
  const length = 57 + data.length
  const pad = ((55 - length) % 64 + 64) % 64
  const len = Buffer.alloc(8)
  len.writeBigUInt64BE(BigInt(length * 8))
  const padded = Buffer.concat([data.subarray(7), Buffer.from([0x80]), Buffer.alloc(pad), len])
  let state = shaInit(data.subarray(0, 7))
  for (let off = 0; off < padded.length; off += 64) {
    const w = []
    for (let j = 0; j < 16; j++) w.push(beWord(padded, off + j * 4))
    expand(w)
    const work = shaRounds(state, w)
    state = state.map((x, i) => (x + work[i]) & M)
  }
  const out = Buffer.alloc(32)
  state.forEach((x, i) => out.writeUInt32BE(Number(x), i * 4))
  return out
}

function cs64Digest(data, digest) {
  let ka = BigInt(digest.readUInt32LE(0)) | 1n
  let kb = BigInt(digest.readUInt32LE(4)) | 1n
  const factors = [(ka * CS64_FACTOR) & M, (kb * CS64_FACTOR) & M]
  const terms = CS64_COEF.map(([c], i) => (c * factors[i % 2]) & M)
  const offsets = CS64_COEF.map(([, o]) => o)
  // 小端 32 位字，补零到 4 字节对齐、偶数个
  const raw = Buffer.concat([Buffer.from([0]), data])
  const padded = Buffer.concat([raw, Buffer.alloc((4 - raw.length % 4) % 4)])
  const words = []
  for (let i = 0; i < padded.length; i += 4) words.push(BigInt(padded.readUInt32LE(i)))
  if (words.length % 2) words.push(0n)
  words.forEach((word, i) => {
    let term = word * (i % 2 === 0 ? ka : kb)
    let off = rol16(word) * (i % 2 === 0 ? 0xEF0569FBn : 0xC31713DBn)
    if (i === 0) { term += CS64_ADJ0 * factors[0]; off += CS64_ADJ1 }
    terms.push(term & M)
    offsets.push(off & M)
  })
  let swapAcc = 0n, swapLast = 0n, state = 0n, acc = 0n
  for (let i = 0; i < terms.length; i += 2) {
    const x = terms[i], y = terms[i + 1]
    let t = rol16((offsets[i] + x) & M)
    let q = (t * 0x76F50F34n) & M
    swapAcc += (rol16(q) * 0xC3EFEA97n + q) & M
    t = rol16((offsets[i + 1] + y) & M)
    q = (t * 0x1881CE3Cn) & M
    swapLast = (rol16(q) * 0x35BD1EC9n + q) & M
    swapAcc = (swapAcc + swapLast) & M

    state = (state * ka + x) & M
    state = (rol16(state) * 0xCF98B111n) & M
    state = (rol16(state) * 0x87085B9Fn) & M
    state = (rol16(state) * 0x12CEB96Dn) & M
    state = (rol16(state) * 0x257E1D83n) & M
    acc += state
    t = (state * kb + y) & M
    t = (rol16(t) * 0xA27416F5n) & M
    t = (rol16(t) * 0xD38396FFn) & M
    state = (rol16((rol16(t) * 0x7C932B89n) & M) * 0xBFA49F69n) & M
    acc = (acc + state) & M
  }
  return [swapLast ^ state, swapAcc ^ acc]
}

let clockSkew = 0 // 秒：本机时钟和微软服务器差多少（签名按 5 分钟取整，钟差太多会被拒）
const gecCache = new Map()
function secMsGec(unix = Date.now() / 1000 + clockSkew) {
  let t = Math.floor(unix + 11644473600)
  t -= t % 300
  const key = `${BigInt(t) * 10000000n}${TRUSTED_CLIENT_TOKEN}`
  if (!gecCache.has(key)) {
    const data = Buffer.from(key, 'ascii')
    const digest = shaDigest(data)
    const [lo, hi] = cs64Digest(data, digest)
    const cs = Buffer.alloc(8)
    cs.writeUInt32LE(Number(lo), 0)
    cs.writeUInt32LE(Number(hi), 4)
    gecCache.clear()
    gecCache.set(key, `${cs.toString('hex').toUpperCase()}-${digest.toString('hex').toUpperCase()}`)
  }
  return gecCache.get(key)
}

// 连接被拒（403）多半是本机时钟不准：拿微软服务器的 Date 校正一次
async function fixClockSkew() {
  try {
    const res = await fetch(`${VOICE_LIST}&Sec-MS-GEC=${secMsGec()}&Sec-MS-GEC-Version=${SEC_MS_GEC_VERSION}`,
      { headers: { 'User-Agent': HEADERS['User-Agent'] }, signal: AbortSignal.timeout(8000) })
    const server = Date.parse(res.headers.get('date') || '')
    if (!Number.isNaN(server)) clockSkew += server / 1000 - (Date.now() / 1000 + clockSkew)
  } catch {}
}

// ---------------------------------------------------------------- 合成
const xmlEscape = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
// 服务不接受这些控制字符（OCR 出来的 PDF 常带竖向制表符），换成空格
const clean = s => s.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, ' ')
const jsDate = () => new Date().toUTCString().replace(/^(\w+), (\d+) (\w+) (\d+) /, '$1 $3 $2 $4 ') + '+0000 (Coordinated Universal Time)'
const uuid = () => crypto.randomUUID().replace(/-/g, '')

function synthOnce(text, voice, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    const url = `${WSS_URL}&ConnectionId=${uuid()}&Sec-MS-GEC=${secMsGec()}&Sec-MS-GEC-Version=${SEC_MS_GEC_VERSION}`
    const ws = new WebSocket(url, { headers: { ...HEADERS, Cookie: `muid=${crypto.randomBytes(16).toString('hex').toUpperCase()};` } })
    ws.binaryType = 'arraybuffer'
    const chunks = []
    let settled = false
    const finish = (err, data) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try { ws.close() } catch {}
      err ? reject(err) : resolve(data)
    }
    const timer = setTimeout(() => finish(new Error('云端语音超时没有回应')), timeoutMs)
    ws.onopen = () => {
      const ts = jsDate()
      ws.send(`X-Timestamp:${ts}\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n`
        + '{"context":{"synthesis":{"audio":{"metadataoptions":{"sentenceBoundaryEnabled":"false","wordBoundaryEnabled":"false"},'
        + '"outputFormat":"audio-24khz-48kbitrate-mono-mp3"}}}}\r\n')
      const ssml = "<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='en-US'>"
        + `<voice name='${voice}'><prosody pitch='+0Hz' rate='+0%' volume='+0%'>${xmlEscape(clean(text))}</prosody></voice></speak>`
      ws.send(`X-RequestId:${uuid()}\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:${ts}Z\r\nPath:ssml\r\n\r\n${ssml}`)
    }
    ws.onmessage = ev => {
      if (typeof ev.data === 'string') {
        if (/\r\nPath:turn\.end\r\n|^Path:turn\.end/m.test(ev.data.slice(0, ev.data.indexOf('\r\n\r\n') + 2))) {
          if (!chunks.length) return finish(new Error('云端语音没有返回声音'))
          finish(null, Buffer.concat(chunks))
        }
        return
      }
      const buf = Buffer.from(ev.data)
      if (buf.length < 2) return
      const headLen = buf.readUInt16BE(0)
      const head = buf.subarray(2, 2 + headLen).toString('utf8')
      if (/Path:audio/.test(head) && buf.length > 2 + headLen) chunks.push(buf.subarray(2 + headLen))
    }
    ws.onerror = ev => finish(Object.assign(new Error(`连不上微软云端语音：${ev?.message || ev?.error?.message || '网络错误'}`), { handshake: !ws.readyState }))
    ws.onclose = ev => finish(new Error(`云端语音连接中断（${ev.code}${ev.reason ? ' ' + ev.reason : ''}）`))
  })
}

// 合成结果按「声音 + 文字」记住：预先合成的段落、往回跳着听时直接拿
const cache = new Map()
const CACHE_MAX = 80

async function synth(text, voice) {
  voice = voice || DEFAULT_ZH
  const key = voice + '\n' + text
  if (cache.has(key)) {
    const p = cache.get(key)
    cache.delete(key) // 挪到最新
    cache.set(key, p)
    return p
  }
  const job = (async () => {
    try {
      return await synthOnce(text, voice)
    } catch (e) {
      // 握手被拒：可能是钟差，校正后再试一次；其他网络抖动也重试一次
      if (e.handshake) await fixClockSkew()
      return synthOnce(text, voice)
    }
  })()
  cache.set(key, job)
  job.catch(() => cache.delete(key))
  while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value)
  return job
}

module.exports = { synth, VOICES, DEFAULT_ZH, DEFAULT_EN, secMsGec }
