#!/usr/bin/env node
/**
 * Speech assess + TTS for api.sharedao.site/api/speech/*
 *
 *   SPEECH_PORT=3210 SPEECH_PUBLIC_BASE=https://api.sharedao.site node speech-assess.mjs
 *
 * Endpoints:
 *   GET  /api/speech/health
 *   GET  /api/speech/tts?text=Hello&lang=en   → { url }
 *   GET  /api/speech/tts/cache/<hash>.mp3
 *   POST /api/speech/assess                   → score + feedback
 */
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const PORT = Number(process.env.SPEECH_PORT || 3210)
const MAX_BODY = Number(process.env.SPEECH_MAX_BODY || 8 * 1024 * 1024)
const PUBLIC_BASE = (process.env.SPEECH_PUBLIC_BASE || 'https://api.sharedao.site').replace(/\/$/, '')
const CACHE_DIR = process.env.SPEECH_TTS_DIR || path.join(__dirname, 'data', 'tts-cache')
fs.mkdirSync(CACHE_DIR, { recursive: true })

function pickField(asText, name) {
  const m = asText.match(
    new RegExp(`name="${name}"[\\s\\S]*?\\r?\\n\\r?\\n([\\s\\S]*?)\\r?\\n--`),
  )
  return m?.[1]?.trim() || ''
}

function extractAudioBuffer(raw, contentType) {
  const ct = String(contentType || '')
  if (ct.includes('multipart/')) {
    const start = raw.indexOf('\r\n\r\n')
    if (start < 0) return null
    // Find last boundary end; take first file part body roughly
    const marker = Buffer.from('\r\n\r\n')
    const idx = raw.indexOf(marker)
    if (idx < 0) return null
    let bodyStart = idx + marker.length
    // Prefer part named audio
    const asTextHead = raw.subarray(0, Math.min(raw.length, 4096)).toString('utf8')
    const audioPart = asTextHead.indexOf('name="audio"')
    if (audioPart >= 0) {
      const after = raw.indexOf(marker, audioPart)
      if (after >= 0) bodyStart = after + marker.length
    }
    const endBoundary = raw.lastIndexOf(Buffer.from('\r\n--'))
    const bodyEnd = endBoundary > bodyStart ? endBoundary : raw.length
    const buf = raw.subarray(bodyStart, bodyEnd)
    return buf.length > 64 ? buf : null
  }
  return raw.length > 64 ? raw : null
}

function normWords(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z'\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
}

function lev(a, b) {
  const m = a.length
  const n = b.length
  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0))
  for (let i = 0; i <= m; i++) dp[i][0] = i
  for (let j = 0; j <= n; j++) dp[0][j] = j
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost)
    }
  }
  return dp[m][n]
}

function wordClose(a, b) {
  if (a === b) return true
  if (a.length >= 3 && b.length >= 3 && (a.startsWith(b.slice(0, 3)) || b.startsWith(a.slice(0, 3)))) {
    return true
  }
  const d = lev(a, b)
  return d <= 1 || d / Math.max(a.length, b.length) <= 0.34
}

function scoreSpeech(target, transcript, opts = {}) {
  const want = normWords(target)
  const got = normWords(transcript)
  const matched = []
  const missed = []
  const used = new Set()

  for (const w of want) {
    let hit = -1
    for (let i = 0; i < got.length; i++) {
      if (used.has(i)) continue
      if (wordClose(w, got[i])) {
        hit = i
        break
      }
    }
    if (hit >= 0) {
      used.add(hit)
      matched.push(w)
    } else {
      missed.push(w)
    }
  }

  const accuracy = want.length ? matched.length / want.length : 0
  const completeness = accuracy
  const dur = opts.durationSec ?? 0
  let fluency = 0.75
  if (dur > 0 && want.length) {
    const per = dur / want.length
    if (per >= 0.28 && per <= 1.1) fluency = 0.95
    else if (per < 0.2 || per > 1.8) fluency = 0.55
    else fluency = 0.78
  } else if (!transcript && opts.hasAudio) {
    fluency = 0.7
  }

  let score = Math.round((accuracy * 0.62 + completeness * 0.2 + fluency * 0.18) * 100)
  if (!transcript && opts.hasAudio) score = 68
  if (!transcript && !opts.hasAudio) score = 60
  score = Math.max(0, Math.min(100, score))

  let feedback = ''
  if (!opts.hasAudio && !transcript) {
    feedback = '这次是听读参与，很棒！下次可以试试对着麦克风说出来。'
  } else if (!transcript && opts.hasAudio) {
    feedback = '听到你的声音啦！再说清楚一点点会更好，我们再试一次吧。'
  } else if (score >= 90) {
    feedback = `太棒了！「${target}」说得很清楚。`
  } else if (score >= 75) {
    feedback = missed.length
      ? `不错！还可以再练：${missed.slice(0, 3).join(', ')}`
      : '说得很好，继续保持！'
  } else if (score >= 55) {
    feedback = missed.length
      ? `加油！试试把这些词说完整：${missed.slice(0, 3).join(', ')}`
      : '再大声、慢一点说，你会更好。'
  } else {
    feedback = `别着急，先听示范，再跟读「${target}」。`
  }

  const stars = score >= 90 ? 3 : score >= 70 ? 2 : score >= 55 ? 1 : 0

  return {
    score,
    accuracy: Math.round(accuracy * 100),
    fluency: Math.round(fluency * 100),
    completeness: Math.round(completeness * 100),
    matched,
    missed,
    transcript: String(transcript || '').trim(),
    feedback,
    pass: score >= 60,
    stars,
  }
}

function runCmd(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { ...opts, stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout?.on('data', (d) => {
      stdout += d.toString()
    })
    child.stderr?.on('data', (d) => {
      stderr += d.toString()
    })
    child.on('error', reject)
    child.on('close', (code) => {
      if (code === 0) resolve({ stdout, stderr })
      else reject(new Error(`${cmd} exited ${code}: ${stderr || stdout}`))
    })
  })
}

function pickVoice(lang) {
  if (String(lang || '').startsWith('zh')) return 'zh-CN-XiaoxiaoNeural'
  // Natural US English for kids word tap / demo (avoid robotic espeak)
  return process.env.SPEECH_TTS_VOICE || 'en-US-JennyNeural'
}

function hashKey(lang, text, voice = '') {
  return crypto
    .createHash('sha1')
    .update(`v2::${lang}::${voice}::${text}`)
    .digest('hex')
}

async function fetchGoogleTtsChunk(text, lang) {
  const q = encodeURIComponent(text)
  const url = `https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl=${encodeURIComponent(lang)}&q=${q}`
  const res = await fetch(url, {
    headers: {
      'user-agent':
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      accept: '*/*',
      referer: 'https://translate.google.com/',
    },
  })
  if (!res.ok) throw new Error(`google tts ${res.status}`)
  const buf = Buffer.from(await res.arrayBuffer())
  if (buf.length < 200) throw new Error('google tts empty')
  return buf
}

function chunkText(text, maxLen = 160) {
  const words = String(text).trim().split(/\s+/)
  const chunks = []
  let cur = ''
  for (const w of words) {
    if (!cur) {
      cur = w
      continue
    }
    if ((cur + ' ' + w).length > maxLen) {
      chunks.push(cur)
      cur = w
    } else {
      cur += ' ' + w
    }
  }
  if (cur) chunks.push(cur)
  return chunks.length ? chunks : [String(text).slice(0, maxLen)]
}

async function synthesizeToFile(text, lang, outPath) {
  const tmpBase = `${outPath}.part`
  const voice = pickVoice(lang)

  // 1) edge-tts neural voice (preferred)
  try {
    await runCmd('edge-tts', [
      '--voice',
      voice,
      '--rate=-5%',
      '--text',
      text,
      '--write-media',
      outPath,
    ])
    if (fs.existsSync(outPath) && fs.statSync(outPath).size > 200) return 'edge-tts'
  } catch {
    /* fall through */
  }

  // 2) Google Translate TTS
  try {
    const chunks = chunkText(text)
    const parts = []
    for (const c of chunks) {
      parts.push(await fetchGoogleTtsChunk(c, lang.startsWith('zh') ? 'zh-CN' : 'en'))
    }
    fs.writeFileSync(outPath, Buffer.concat(parts))
    if (fs.existsSync(outPath) && fs.statSync(outPath).size > 200) return 'google-tts'
  } catch {
    /* fall through */
  }

  // 3) espeak-ng last resort (robotic — avoid when possible)
  const wav = `${tmpBase}.wav`
  await runCmd('espeak-ng', [
    '-v',
    lang.startsWith('zh') ? 'zh' : 'en-us',
    '-s',
    '140',
    '-w',
    wav,
    text,
  ])
  await runCmd('ffmpeg', ['-y', '-i', wav, '-codec:a', 'libmp3lame', '-qscale:a', '4', outPath])
  try {
    fs.unlinkSync(wav)
  } catch {
    /* ignore */
  }
  if (fs.existsSync(outPath) && fs.statSync(outPath).size > 200) return 'espeak-ng'
  throw new Error('all TTS providers failed')
}

async function ensureTts(text, lang = 'en') {
  const clean = String(text || '').trim().slice(0, 500)
  if (!clean) throw new Error('text required')
  const voice = pickVoice(lang)
  const hash = hashKey(lang, clean, voice)
  const filename = `${hash}.mp3`
  const filePath = path.join(CACHE_DIR, filename)
  let provider = 'cache'
  if (!fs.existsSync(filePath) || fs.statSync(filePath).size < 200) {
    provider = await synthesizeToFile(clean, lang, filePath)
  }
  return {
    hash,
    filename,
    filePath,
    provider,
    voice,
    url: `${PUBLIC_BASE}/api/speech/tts/cache/${filename}`,
  }
}

async function asrFromAudio(audioBuf, hintText) {
  const key = process.env.OPENAI_API_KEY || process.env.WHISPER_API_KEY || ''
  const asrUrl =
    process.env.SPEECH_ASR_URL ||
    (key ? 'https://api.openai.com/v1/audio/transcriptions' : '')

  if (asrUrl && (key || process.env.SPEECH_ASR_URL)) {
    const tmp = path.join(CACHE_DIR, `asr-${Date.now()}.mp3`)
    fs.writeFileSync(tmp, audioBuf)
    try {
      const fd = new FormData()
      fd.append('file', new Blob([audioBuf], { type: 'audio/mpeg' }), 'audio.mp3')
      fd.append('model', process.env.SPEECH_ASR_MODEL || 'whisper-1')
      fd.append('language', 'en')
      if (hintText) fd.append('prompt', hintText)
      const headers = {}
      if (key) headers.authorization = `Bearer ${key}`
      const res = await fetch(asrUrl, { method: 'POST', headers, body: fd })
      if (res.ok) {
        const body = await res.json()
        const text = body.text || body.transcript || ''
        if (text) return { transcript: String(text), provider: 'whisper-api' }
      }
    } catch {
      /* fall through */
    } finally {
      try {
        fs.unlinkSync(tmp)
      } catch {
        /* ignore */
      }
    }
  }

  // Optional local whisper CLI
  try {
    const tmp = path.join(CACHE_DIR, `asr-${Date.now()}.mp3`)
    fs.writeFileSync(tmp, audioBuf)
    const { stdout } = await runCmd('whisper', [
      tmp,
      '--model',
      process.env.WHISPER_MODEL || 'base',
      '--language',
      'en',
      '--output_format',
      'txt',
      '--output_dir',
      CACHE_DIR,
    ])
    const txtPath = tmp.replace(/\.mp3$/i, '.txt')
    let text = ''
    if (fs.existsSync(txtPath)) text = fs.readFileSync(txtPath, 'utf8')
    else text = stdout
    try {
      fs.unlinkSync(tmp)
    } catch {
      /* ignore */
    }
    if (text.trim()) return { transcript: text.trim(), provider: 'whisper-cli' }
  } catch {
    /* no local whisper */
  }

  return { transcript: '', provider: 'none' }
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (c) => {
      size += c.length
      if (size > limit) {
        reject(Object.assign(new Error('payload too large'), { code: 413 }))
        req.destroy()
        return
      }
      chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c))
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

function sendJson(res, status, body) {
  const raw = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET,POST,OPTIONS',
    'access-control-allow-headers': 'content-type,authorization',
    'content-length': Buffer.byteLength(raw),
  })
  res.end(raw)
}

function sendFile(res, filePath, contentType) {
  const buf = fs.readFileSync(filePath)
  res.writeHead(200, {
    'content-type': contentType,
    'content-length': buf.length,
    'cache-control': 'public, max-age=86400',
    'access-control-allow-origin': '*',
    'accept-ranges': 'bytes',
  })
  res.end(buf)
}

const server = http.createServer(async (req, res) => {
  const rawUrl = req.url || '/'
  const u = new URL(rawUrl, 'http://127.0.0.1')
  const url = u.pathname

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'access-control-allow-origin': '*',
      'access-control-allow-methods': 'GET,POST,OPTIONS',
      'access-control-allow-headers': 'content-type,authorization',
    })
    res.end()
    return
  }

  if (req.method === 'GET' && (url === '/health' || url === '/api/speech/health')) {
    sendJson(res, 200, {
      ok: true,
      service: 'speech-assess',
      port: PORT,
      ttsCache: CACHE_DIR,
      publicBase: PUBLIC_BASE,
    })
    return
  }

  // Serve cached TTS mp3
  if (req.method === 'GET' && url.startsWith('/api/speech/tts/cache/')) {
    const name = path.basename(url)
    if (!/^[a-f0-9]{40}\.mp3$/i.test(name)) {
      sendJson(res, 400, { ok: false, message: 'bad cache key' })
      return
    }
    const fp = path.join(CACHE_DIR, name)
    if (!fs.existsSync(fp)) {
      sendJson(res, 404, { ok: false, message: 'not cached' })
      return
    }
    sendFile(res, fp, 'audio/mpeg')
    return
  }

  // TTS synthesize
  if (
    (req.method === 'GET' || req.method === 'POST') &&
    (url === '/api/speech/tts' || url === '/tts')
  ) {
    try {
      let text = u.searchParams.get('text') || ''
      let lang = u.searchParams.get('lang') || 'en'
      if (req.method === 'POST') {
        const raw = await readBody(req, 64 * 1024)
        try {
          const body = JSON.parse(raw.toString('utf8') || '{}')
          text = body.text || text
          lang = body.lang || lang
        } catch {
          text = pickField(raw.toString('utf8'), 'text') || text
        }
      }
      const tts = await ensureTts(text, lang)
      sendJson(res, 200, {
        ok: true,
        url: tts.url,
        cached: tts.provider === 'cache',
        provider: tts.provider,
        hash: tts.hash,
      })
    } catch (e) {
      sendJson(res, 500, {
        ok: false,
        message: e instanceof Error ? e.message : String(e),
      })
    }
    return
  }

  const isAssess =
    req.method === 'POST' &&
    (url === '/api/speech/assess' || url === '/assess' || url === '/')
  if (!isAssess) {
    sendJson(res, 404, { ok: false, message: 'not found' })
    return
  }

  try {
    const raw = await readBody(req, MAX_BODY)
    const contentType = String(req.headers['content-type'] || '')
    let text = 'Hello'
    let transcript = ''
    let durationSec
    let listenOnly = false
    let audioBuf = null
    let hasAudio = false

    if (contentType.includes('application/json')) {
      try {
        const body = JSON.parse(raw.toString('utf8') || '{}')
        text = body.text || body.reference || text
        transcript = body.transcript || ''
        durationSec = Number(body.durationSec || 0) || undefined
        listenOnly = body.listenOnly === '1' || body.listenOnly === true || body.mode === 'listen'
      } catch {
        /* ignore */
      }
    } else {
      const asText = raw.toString('utf8')
      text = pickField(asText, 'text') || pickField(asText, 'reference') || text
      transcript = pickField(asText, 'transcript')
      durationSec = Number(pickField(asText, 'durationSec') || 0) || undefined
      listenOnly =
        pickField(asText, 'listenOnly') === '1' || pickField(asText, 'mode') === 'listen'
      audioBuf = extractAudioBuffer(raw, contentType)
      hasAudio = !!(audioBuf && audioBuf.length > 800) || raw.length > 1500
    }

    let asrProvider = 'client'
    if (!transcript && hasAudio && audioBuf && !listenOnly) {
      const asr = await asrFromAudio(audioBuf, text)
      transcript = asr.transcript
      asrProvider = asr.provider
    }

    const scored = scoreSpeech(text, transcript, {
      hasAudio: listenOnly ? false : hasAudio,
      durationSec,
    })
    const hasTencent = !!(process.env.TENCENT_SECRET_ID && process.env.TENCENT_SECRET_KEY)

    sendJson(res, 200, {
      ok: true,
      mode: hasTencent ? 'tencent-ready' : 'local',
      mock: !hasTencent,
      provider: hasTencent ? 'tencent-soe-pending' : 'local-speech-assess',
      asrProvider,
      score: scored.score,
      pass: scored.pass,
      stars: scored.stars,
      accuracy: scored.accuracy,
      fluency: scored.fluency,
      completeness: scored.completeness,
      transcript: scored.transcript,
      matched: scored.matched,
      missed: scored.missed,
      feedback: scored.feedback,
      message: scored.feedback,
    })
  } catch (e) {
    const code = e && e.code === 413 ? 413 : 500
    sendJson(res, code, {
      ok: false,
      message: e instanceof Error ? e.message : String(e),
    })
  }
})

server.listen(PORT, '127.0.0.1', () => {
  console.log(`speech-assess listening on http://127.0.0.1:${PORT}`)
  console.log(`tts cache: ${CACHE_DIR}`)
  console.log(`public base: ${PUBLIC_BASE}`)
})
