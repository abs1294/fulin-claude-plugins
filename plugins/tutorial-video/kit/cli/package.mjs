// 把錄好的實拍畫面包裝成完整的教學影片：片頭 → 集數標題 → 流程圖卡 → 實拍操作 → 本集重點 →（天色變暗）→ 片尾
// 片頭、流程圖卡、本集重點、片尾可以關掉（設定檔或 packaging 那一集的 segments）；packaging 那一集寫 next 會在天黑時放下集預告
// 不用重錄：直接取用 out\video\<名稱>_<語言> 底下的 raw.webm、cues.json 與 audio；片頭片尾用 bumper.mjs 先產好
// 用法（在專案的工具資料夾）: node <工具>/kit/cli/package.mjs <名稱> [語言] [--preview 秒數 秒數 ...] [--out 輸出資料夾] [--intro 另一版片頭.mp4]
import path from 'path'
import { spawn, spawnSync } from 'child_process'
import { pathToFileURL } from 'url'
import { readFile, writeFile, mkdir, rename, access, rm } from 'fs/promises'
import { P, WEB, FFMPEG, chromium, langOf, ttsLang } from '../project.mjs'
import { audioDuration } from '../recorder.mjs'
import { bedGain } from '../audio.mjs'
import { synth, VOICE, VOICE_SIG } from '../tts.mjs'
import { loadEpisode, timeline, FPS, LEAD, ACT, SCENES, STYLE } from '../timeline.mjs'

const argv = process.argv.slice(2)
const clip = argv[0]
const lang = langOf(argv[1])
const TTS_LANG = ttsLang(lang)
const pv = argv.indexOf('--preview')
const previewTimes = pv >= 0 ? argv.slice(pv + 1).filter((x) => !x.startsWith('--') && !isNaN(Number(x))).map(Number) : null
const oi = argv.indexOf('--out')
const outDir = oi >= 0 ? path.resolve(argv[oi + 1]) : P.videoDir(lang)
const bumperDir = P.bumperDir
let ep
try { ep = await loadEpisode(clip, lang) } catch (e) { console.log(e.message); process.exit(1) }
const { meta, common, dir, raws, cues, zooms, total, seg } = ep

const exists = (p) => access(p).then(() => true, () => false)
// 集數標題、流程、本集重點的旁白（文字沒變就沿用上次的檔）
const extra = { flow: { dur: 0 }, recap: { dur: 0 } }
const XSAY = (meta.extras || []).map((x, i) => x.say && [`extra${i}`, x.say]) // 新段落的旁白
extra.intro = { dur: 0 }
for (const [k, text] of [seg.cover && ['intro', meta.intro.say], seg.flow && ['flow', meta.flowScene.say], seg.recap && ['recap', meta.recap.say], ...XSAY].filter(Boolean)) {
  const f = path.join(dir, 'audio', `x_${k}.mp3`)
  const note = f + '.txt'
  // 文字和聲音設定都沒變才沿用；改用自己錄的音檔（engine: files）時直接用放好的檔
  const same = VOICE.engine === 'files' || ((await exists(f)) && (await exists(note)) && (await readFile(note, 'utf-8')) === VOICE_SIG + '|' + text)
  if (!same) { await writeFile(f, await synth(text, TTS_LANG)); await writeFile(note, VOICE_SIG + '|' + text, 'utf-8') }
  extra[k] = { file: f, dur: audioDuration(f) }
}

// 時間軸（秒，從集數標題開始算；片頭片尾另外接在前後）
let TL
try { TL = timeline(ep, { intro: extra.intro.dur, flow: extra.flow.dur, recap: extra.recap.dur, x: (meta.extras || []).map((_, i) => (extra[`extra${i}`] || { dur: 0 }).dur) }) } catch (e) { console.log(e.message); process.exit(1) }
const { off, dur, at, extras, T0, T1, T2, DUR } = TL
// F0、F1：流程圖卡的開始與結束；RS：本集重點開始（中間插了新段落時，不一定緊接在前一段後面）
const F0 = at.flow, F1 = at.flow + dur.flow, RS = at.recap

// 一幕的旁白依標點切成一行放得下的短句，照字數比例分配時間
function splitLines(text, a, d) {
  if (lang === 'en') return splitLinesEn(text, a, d)
  const parts = text.split(lang === 'ja' ? /(?<=[。！？；、])/ : /(?<=[。！？；，])/).map((x) => x.trim()).filter(Boolean)
  const merged = []
  for (const p of parts) { if (merged.length && (merged[merged.length - 1] + p).length <= 28) merged[merged.length - 1] += p; else merged.push(p) }
  const sum = merged.reduce((n, p) => n + p.length, 0)
  let t = a
  return merged.map((p) => { const len = d * (p.length / sum); const r = { a: t, b: t + len, text: p.replace(/[，。；、]$/, '') }; t += len; return r })
}
// 英文：在句號、逗號後面斷開，一行不超過 60 個字元
function splitLinesEn(text, a, d) {
  const parts = text.split(/(?<=[.!?:;,])\s+/).map((x) => x.trim()).filter(Boolean)
  const merged = []
  for (const p of parts) { if (merged.length && (merged[merged.length - 1] + ' ' + p).length <= 60) merged[merged.length - 1] += ' ' + p; else merged.push(p) }
  const sum = merged.reduce((n, p) => n + p.length, 0)
  let t = a
  return merged.map((p) => { const len = d * (p.length / sum); const r = { a: t, b: t + len, text: p.replace(/[,.;:]$/, '') }; t += len; return r })
}
const scenes = cues.map((c, i) => {
  const start = c.start - off
  const end = i + 1 < cues.length ? cues[i + 1].start - off : dur.main
  return { start, end, voiceEnd: start + c.dur, tag: meta.scenes[i].tag, bubble: meta.scenes[i].bubble, pose: meta.scenes[i].pose, cut: !!meta.scenes[i].cut, lines: splitLines(c.text, start, c.dur) }
})
// 本集重點：旁白講到第幾步，就在那個時間點把那一步打勾
const rs = seg.recap ? meta.recap.say : ''
const recapItems = !seg.recap ? [] : meta.recap.items.map((x) => ({ text: x.text, at: LEAD.recap + extra.recap.dur * Math.max(0, rs.indexOf(x.cue)) / rs.length }))
const data = {
  dur, at, extras, lang, style: STYLE, layout: P.layout || {}, theme: P.theme || null, hat: P.brand.hat, hatStyle: P.brand.hatStyle, hatColor: P.brand.hatColor, outfit: P.brand.outfit, outfitColor: P.brand.outfitColor, act: ACT, introLead: LEAD.intro, kicker: meta.kicker, title: meta.title, tag: meta.tag, url: meta.url,
  flow: { heading: '', here: '', ...(common.flow || {}), cards: (seg.flow || seg.recap) && common.flow ? common.flow.cards : [], active: meta.stage ?? 0 },
  bubble: { intro: seg.cover ? meta.intro.bubble : '', flow: seg.flow ? meta.flowScene.bubble : '' },
  scenes,
  // 集數標題、流程圖卡、本集重點這三段也有旁白，一樣要上字幕（時間從各段開頭算）
  caps: { ...Object.fromEntries(extras.filter((x) => x.say).map((x) => ['x' + x.i, splitLines(x.say, x.lead, x.voice)])), ...(seg.cover ? { intro: splitLines(meta.intro.say, LEAD.intro, extra.intro.dur) } : {}), ...(seg.flow ? { flow: splitLines(meta.flowScene.say, LEAD.flow, extra.flow.dur) } : {}), ...(seg.recap ? { recap: splitLines(meta.recap.say, LEAD.recap, extra.recap.dur) } : {}) },
  recap: seg.recap ? { heading: meta.recap.heading, bubble: meta.recap.bubble, items: recapItems, chipsAt: recapItems[recapItems.length - 1].at + 0.8 } : null,
  // 下集預告：天黑之後在夜空上放「下一集」和標題
  next: meta.next ? { label: common.nextLabel || { zh: '下一集', en: 'Next episode', ja: '次回' }[lang] || '下一集', title: meta.next } : null,
}

// 每一段配音放在哪個時間點
const voices = [
  ...(seg.cover ? [{ file: extra.intro.file, at: at.cover + LEAD.intro }] : []),
  ...(seg.flow ? [{ file: extra.flow.file, at: F0 + LEAD.flow }] : []),
  ...extras.filter((x) => x.say).map((x) => ({ file: extra[`extra${x.i}`].file, at: x.start + x.lead })),
  ...cues.filter((c) => c.audio).map((c) => ({ file: c.audio, at: T0 + c.start - off })),
  ...(seg.recap ? [{ file: extra.recap.file, at: RS + LEAD.recap }] : []),
]

// 嘴型：把每一段配音解成波形，算出每一格的音量，大橘的嘴照音量開合
function pcm(file) {
  const r = spawnSync(FFMPEG, ['-v', 'error', '-i', file, '-f', 's16le', '-ac', '1', '-ar', '8000', '-'], { maxBuffer: 1 << 28 })
  return new Int16Array(r.stdout.buffer, r.stdout.byteOffset, Math.floor(r.stdout.length / 2))
}
const env = new Float32Array(Math.ceil((DUR + 1) * FPS))
for (const v of voices) {
  const s = pcm(v.file), win = 8000 / FPS
  for (let f = 0; f * win < s.length; f++) {
    let sum = 0; const a = Math.floor(f * win), b = Math.min(s.length, Math.floor((f + 1) * win))
    for (let i = a; i < b; i++) sum += (s[i] / 32768) ** 2
    const k = Math.round(v.at * FPS) + f
    if (k < env.length) env[k] = Math.max(env[k], Math.sqrt(sum / Math.max(1, b - a)))
  }
}
{
  // 依整體音量換算成 0~1；張嘴快、閉嘴稍慢，避免一格一格跳動
  const sorted = [...env].filter((x) => x > 0.005).sort((a, b) => a - b)
  const ref = sorted[Math.floor(sorted.length * 0.9)] || 1
  let prev = 0
  for (let i = 0; i < env.length; i++) {
    let x = Math.min(1, env[i] / ref); x = x < 0.12 ? 0 : (x - 0.12) / 0.88
    prev = x > prev ? prev + (x - prev) * 0.75 : prev + (x - prev) * 0.45
    env[i] = prev
  }
}
data.env = Array.from(env, (x) => Math.round(x * 100) / 100)

const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } })
await page.goto(pathToFileURL(path.join(WEB, 'stage.html')).href)
// 專案的品牌圖（相框與標題背景的插畫等），在 setup 之前載入
for (const f of P.brand.scripts) await page.addScriptTag({ path: path.resolve(P.root, f) })
// 專案自己寫的場景
for (const f of P.scenes || []) await page.addScriptTag({ path: path.resolve(P.root, f) })
await page.evaluate((d) => window.setup(d), data)

if (previewTimes) {
  console.log('各幕開始的秒數（內容段，不含片頭）：', scenes.map((x) => (T0 + x.start).toFixed(1)).join(' '))
  const pdir = path.join(dir, 'preview'); await mkdir(pdir, { recursive: true })
  for (const t of previewTimes) { await page.evaluate((x) => window.render(x), t); await page.screenshot({ path: path.join(pdir, `t${t}.jpg`), type: 'jpeg', quality: 80 }) }
  await browser.close()
  console.log(`時間軸 標題 ${at.cover.toFixed(0)} / 流程 ${F0.toFixed(1)} / 實拍 ${T0.toFixed(1)} / 重點 ${RS.toFixed(1)} / 天黑 ${T2.toFixed(1)} / 結束 ${DUR.toFixed(1)}`)
  if (extras.length) console.log('新段落：', extras.map((x) => `${x.scene} ${x.start.toFixed(1)}～${(x.start + x.dur).toFixed(1)}`).join('、'))
  console.log('預覽圖在', pdir)
  process.exit(0)
}

// 配樂：用片頭同一段錄音（設定檔 music.bed）當鋪底，從片頭停下的位置接著放；沒有設定就沒有鋪底音樂
const RECORDING = P.music.bed
const BED_GAIN = RECORDING ? bedGain() : 0
// 沒有片頭時，鋪底音樂從錄音的開頭淡入
const introCut = !seg.opening ? 0 : await readFile(path.join(P.work, 'bumper', 'intro.json'), 'utf-8').then((x) => JSON.parse(x).recordingCut, () => 6.8)
// 片尾的錄音（預設〈月光〉）：天色變暗時先在內容段淡入，片尾從同一個位置接著放（bumper.mjs 產片尾時寫下 lead 秒數、音量與星星的音）
const moon = !seg.ending ? null : await readFile(path.join(P.work, 'bumper', 'outro.json'), 'utf-8').then((x) => JSON.parse(x), () => null)
// 標題與流程正常音量；實拍講解時壓得很低，旁白一開口再壓低一些；重點回顧拉回來；最後隨天色變暗淡出，接月光的片尾
const SR = 44100
function soundtrack(file) {
  const N = Math.ceil(DUR * SR); const music = new Float32Array(N); const fx = new Float32Array(N)
  const add = (buf, sig, t, g) => { const i = Math.round(t * SR); for (let k = 0; k < sig.length && i + k < N; k++) if (i + k >= 0) buf[i + k] += g * sig[k] }
  // 鋪底錄音：接著片頭停下的地方繼續放，錄音放完就從頭接；到了本集重點再從頭放一次
  const rec = RECORDING ? spawnSync(FFMPEG, ['-v', 'error', '-i', RECORDING, '-f', 's16le', '-ac', '1', '-ar', String(SR), '-'], { maxBuffer: 1 << 30 }).stdout : Buffer.alloc(SR * 2 * 20)
  const R = new Int16Array(rec.buffer, rec.byteOffset, Math.floor(rec.length / 2))
  // 影片比錄音長時，放完就從頭接著放。錄音最後通常是一個慢慢消失的和弦加上一段空白：
  // 從尾巴往前找到聲音還聽得到（高於 -48 dB）的地方當結尾，每一輪的開頭和上一輪的結尾重疊 XF 秒，一邊淡出一邊淡入
  let END = R.length
  for (const win = Math.round(0.1 * SR); END > SR * 10; END -= win) {
    let sum = 0; for (let k = END - win; k < END; k++) sum += (R[k] / 32768) ** 2
    if (Math.sqrt(sum / win) > 0.004) break
  }
  const XF = Math.round(1.5 * SR), P = END - XF
  const looped = (j) => {
    const k = Math.floor(j / P), r = j - k * P
    if (k === 0 || r >= XF) return R[r]
    const u = r / XF
    return R[r] * Math.sin(u * Math.PI / 2) + R[r + P] * Math.cos(u * Math.PI / 2)
  }
  const place = (from, at, until, fadeIn) => {
    const i0 = Math.round(at * SR), j0 = Math.round(from * SR), end = Math.min(N, Math.round(until * SR))
    for (let i = Math.max(0, i0); i < end; i++) {
      const j = j0 + (i - i0)
      const t = (i - i0) / SR, fo = Math.min(1, (until - i / SR) / 1.0)
      music[i] += BED_GAIN * (looped(j) / 32768) * Math.min(1, t / fadeIn) * Math.max(0, fo)
    }
  }
  if (RECORDING) {
    place(introCut, 0, seg.recap ? RS + 0.3 : DUR, seg.opening ? 0.001 : 0.8) // 接著片頭停下的位置直接放，不淡入
    if (seg.recap) place(0, RS - 0.4, DUR, 1.0)
  }
  // 各段的音量與旁白時的避讓
  const ramp = (t, a, b) => Math.max(0, Math.min(1, (t - a) / (b - a)))
  // 巴哈在天色變暗時淡出，〈月光〉同時從第一個音淡入，到內容段結束時剛好是片尾開頭的音量
  if (moon) {
    const mr = spawnSync(FFMPEG, ['-v', 'error', '-i', moon.file, '-t', String(moon.lead + 1), '-f', 's16le', '-ac', '1', '-ar', String(SR), '-'], { maxBuffer: 1 << 28 }).stdout
    const M = new Int16Array(mr.buffer, mr.byteOffset, Math.floor(mr.length / 2))
    const i0 = Math.round((DUR - moon.lead) * SR)
    for (let i = Math.max(0, i0); i < N; i++) { const j = i - i0; if (j >= M.length) break; fx[i] += moon.gain * (M[j] / 32768) * Math.min(1, j / (1.5 * SR)) }
  }
  let duck = 1
  for (let k = 0; k < N; k++) {
    const t = k / SR
    let g = 1
    if (t >= T0 - 0.3 && t < T1 + 0.3) g = 1 - 0.68 * ramp(t, T0 - 0.3, T0 + 0.7) * (1 - ramp(t, T1 - 0.4, T1 + 0.3))
    // 流程圖卡與本集重點這兩段，配樂整段再降約 4 dB（這兩段的鋼琴比較大聲，聽起來會蓋過旁白）
    if (seg.flow && t >= F0 - 0.4 && t < F1 + 0.7) g *= 1 - 0.37 * ramp(t, F0 - 0.4, F0 + 0.3) * (1 - ramp(t, F1 - 0.3, F1 + 0.7))
    // 新段落比照流程圖卡
    for (const x of extras) if (t >= x.start - 0.4 && t < x.start + x.dur + 0.7) g *= 1 - 0.37 * ramp(t, x.start - 0.4, x.start + 0.3) * (1 - ramp(t, x.start + x.dur - 0.3, x.start + x.dur + 0.7))
    // 本集重點降了之後一路帶到天黑淡出
    if (seg.recap && t >= RS - 0.4) g *= 1 - 0.37 * ramp(t, RS - 0.4, RS + 0.3)
    if (t >= T2) g *= 1 - ramp(t, DUR - 2.4, DUR - 0.2)
    const speaking = env[Math.min(env.length - 1, Math.floor(t * FPS))] > 0.05
    // 講話時配樂再壓低：實拍段壓到四分之一（約 -12 dB）；集數標題、流程圖卡、本集重點的鋼琴比較大聲，壓到七分之一（約 -17 dB）
    // 實測旁白比配樂大：實拍段約 24 dB、集數標題 20 dB、流程圖卡 22 dB、本集重點 19 dB
    const low = t >= T0 && t < T1 ? 0.25 : 0.14
    duck += ((speaking ? low : 1) - duck) * (speaking ? 0.0008 : 0.00012)
    music[k] *= g * duck
  }
  // 音效：轉場的風聲、換步驟的輕敲、完成的叮、重點打勾、天黑的星光聲
  const tone = (f, d, decay) => { const n = Math.round(d * SR); const s = new Float32Array(n); for (let k = 0; k < n; k++) { const t = k / SR; s[k] = Math.exp(-decay * t) * Math.min(1, t * 300) * Math.sin(2 * Math.PI * f * t) } return s }
  const whoosh = (t, g = 0.28) => { const n = Math.round(0.6 * SR); const raw = new Float32Array(n); for (let k = 0; k < n; k++) raw[k] = Math.random() * 2 - 1; const s = new Float32Array(n); let acc = 0; for (let k = 0; k < n; k++) { acc += raw[k] - (k >= 40 ? raw[k - 40] : 0); s[k] = (acc / 40) * Math.sin(Math.PI * (k / SR) / 0.6) ** 2 } add(fx, s, t, g) }
  const tick = (t, g = 0.09) => add(fx, tone(1500, 0.12, 40), t, g)
  const ding = (t) => { add(fx, tone(1318.5, 1.0, 4), t, 0.12); add(fx, tone(1760, 1.0, 4), t + 0.09, 0.09) }
  // 開場小戲修剪盆栽的喀嚓聲
  const snip = (t) => { const n = Math.round(0.07 * SR); const s = new Float32Array(n); for (let k = 0; k < n; k++) { const u = k / SR; s[k] = Math.exp(-u * 80) * ((Math.random() * 2 - 1) * 0.55 + 0.45 * Math.sin(2 * Math.PI * 3800 * u)) } add(fx, s, t, 0.09) }
  // 集數標題的場景自己列出要哪些音效（目前有 snip：剪刀的喀嚓聲）
  if (seg.cover) { for (const x of SCENES.cover.meta.sfx || []) if (x.kind === 'snip') snip(at.cover + x.at); whoosh(at.cover + dur.intro - 0.8) }
  if (seg.flow) whoosh(F1 - 0.8, 0.22)
  for (const x of extras) whoosh(x.start, 0.22)
  scenes.forEach((s, i) => { if (i === scenes.length - 1) ding(T0 + s.start); else if (i > 0) tick(T0 + s.start) })
  if (seg.recap) whoosh(RS, 0.22)
  recapItems.forEach((x) => tick(RS + x.at + 0.4, 0.11))
  const nightAt = T2 + (SCENES.night.meta.chimeAt ?? 0.4)
  // 星星的叮噹聲用片尾曲子的調（片尾設定寫在 outro.json；〈月光〉是升 c 小調的 G♯ C♯ E），預告接下來的音樂
  const stars = (moon && moon.chime) || [2093, 2637, 3136, 2637]
  ;[0, 0.35, 0.7, 1.05].forEach((d, i) => add(fx, tone(stars[i], 1.2, 3), nightAt + 0.4 + d, 0.035))
  const out = Buffer.alloc(44 + N * 2)
  out.write('RIFF', 0); out.writeUInt32LE(36 + N * 2, 4); out.write('WAVEfmt ', 8); out.writeUInt32LE(16, 16); out.writeUInt16LE(1, 20); out.writeUInt16LE(1, 22)
  out.writeUInt32LE(SR, 24); out.writeUInt32LE(SR * 2, 28); out.writeUInt16LE(2, 32); out.writeUInt16LE(16, 34); out.write('data', 36); out.writeUInt32LE(N * 2, 40)
  for (let k = 0; k < N; k++) out.writeInt16LE(Math.round(Math.max(-1, Math.min(1, music[k] + fx[k])) * 32767), 44 + k * 2)
  return writeFile(file, out)
}
const bed = path.join(dir, 'pack_bed.wav')
await soundtrack(bed)

// 合成內容段：逐格畫面當底，實拍畫面縮放後疊進外框，再混入旁白與配樂
const VIEW = SCENES.main.meta.geom(P.layout || {}).view // 錄好的畫面疊在哪裡，由實拍那一段的場景依版面設定算
// 後製放大：錄影時記下的時間、中心點與倍率。先把畫面放大兩倍再取景，推近時才不會糊、也不會抖
const SRC = { w: 3200, h: 1800 }, ZT = 0.8
const clampN = (v, lo, hi) => Math.min(hi, Math.max(lo, v))
const zs = zooms.map((z) => ({ a: z.a - off, b: z.b - off, s: z.s,
  kx: clampN(z.cx * SRC.w - SRC.w / (2 * z.s), 0, SRC.w - SRC.w / z.s) / (1 - 1 / z.s),
  ky: clampN(z.cy * SRC.h - SRC.h / (2 * z.s), 0, SRC.h - SRC.h / z.s) / (1 - 1 / z.s) })).filter((z) => z.b - z.a > ZT * 2)
const sm = (u) => `(${u})*(${u})*(3-2*(${u}))`
const up = (z) => sm(`clip((it-${z.a.toFixed(3)})/${ZT},0,1)`), down = (z) => sm(`clip((it-${(z.b - ZT).toFixed(3)})/${ZT},0,1)`)
const zoomFilter = zs.length
  ? `fps=${FPS},scale=${SRC.w}:${SRC.h}:flags=lanczos,zoompan=z='1+${zs.map((z) => `${(z.s - 1).toFixed(3)}*${up(z)}*(1-${down(z)})`).join('+')}'` +
    `:x='(1-1/zoom)*(${zs.map((z) => `between(it,${z.a.toFixed(3)},${z.b.toFixed(3)})*${z.kx.toFixed(1)}`).join('+')})'` +
    `:y='(1-1/zoom)*(${zs.map((z) => `between(it,${z.a.toFixed(3)},${z.b.toFixed(3)})*${z.ky.toFixed(1)}`).join('+')})':d=1:s=${VIEW.w}x${VIEW.h}:fps=${FPS}`
  : `scale=${VIEW.w}:${VIEW.h}:flags=lanczos`
await mkdir(outDir, { recursive: true })
const bodyFile = path.join(dir, 'pack_body.mp4')
// 幕與幕之間的轉場要蓋在實拍畫面上面，所以先把有轉場的那幾段各截成一串透明圖，合成時疊在最上層
const TRM = SCENES.transition.render ? SCENES.transition.meta : null, trs = []
if (TRM) {
  const tdir = path.join(dir, 'tr'); await rm(tdir, { recursive: true, force: true }); await mkdir(tdir, { recursive: true })
  await page.evaluate(() => document.documentElement.classList.add('tronly'))
  const any = scenes.some((x) => x.cut)
  for (let i = 1; i < scenes.length; i++) {
    if (any && !scenes[i].cut) continue
    const k0 = Math.ceil((T0 + scenes[i].start - TRM.before) * FPS), k1 = Math.ceil((T0 + scenes[i].start + TRM.after) * FPS)
    for (let k = k0; k < k1; k++) { await page.evaluate((x) => window.render(x), k / FPS); await page.screenshot({ path: path.join(tdir, `w${i}_${String(k - k0).padStart(4, '0')}.png`), omitBackground: true }) }
    trs.push({ pat: path.join(tdir, `w${i}_%04d.png`), a: k0 / FPS, b: k1 / FPS })
  }
  await page.evaluate(() => { document.documentElement.classList.remove('tronly'); window.TRMODE = 'off' })
}
const args = ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(FPS), '-c:v', 'mjpeg', '-i', '-', '-i', bed]
for (const r of raws) args.push('-i', r.file)
for (const v of voices) args.push('-i', v.file)
for (const x of trs) args.push('-framerate', String(FPS), '-i', x.pat)
const V0 = 2 + raws.length // 配音從第幾個輸入開始
let fc = raws.map((r, i) => `[${i + 2}:v]trim=start=${r.cut.toFixed(3)}:duration=${r.len.toFixed(3)},setpts=PTS-STARTPTS,fps=${FPS},setsar=1[p${i}]`).join(';') +
  `;${raws.map((_, i) => `[p${i}]`).join('')}concat=n=${raws.length}:v=1:a=0,trim=start=${off.toFixed(3)},setpts=PTS-STARTPTS,${zoomFilter},format=yuva420p,` +
  `fade=t=in:st=0.3:d=0.4:alpha=1,fade=t=out:st=${(dur.main - 0.6).toFixed(3)}:d=0.4:alpha=1,setpts=PTS+${T0.toFixed(3)}/TB[fg];` +
  `[0:v][fg]overlay=${VIEW.x}:${VIEW.y}:enable='between(t,${(T0 + 0.3).toFixed(3)},${(T1 - 0.15).toFixed(3)})':eof_action=pass[v0];` +
  trs.map((x, j) => `[${2 + raws.length + voices.length + j}:v]format=rgba,setpts=PTS+${x.a.toFixed(3)}/TB[t${j}];[v${j}][t${j}]overlay=0:0:enable='between(t,${x.a.toFixed(3)},${(x.b - 0.001).toFixed(3)})':eof_action=pass[v${j + 1}];`).join('') +
  `[v${trs.length}]format=yuv420p[v];`
fc += voices.map((v, i) => `[${i + V0}:a]aresample=44100,adelay=${Math.round(v.at * 1000)}:all=1[a${i}]`).join(';')
fc += `;[1:a]${voices.map((_, i) => `[a${i}]`).join('')}amix=inputs=${voices.length + 1}:normalize=0[a]`
args.push('-filter_complex', fc, '-map', '[v]', '-map', '[a]', '-t', DUR.toFixed(2), '-c:v', 'libx264', '-preset', 'medium', '-crf', '20', '-r', String(FPS), '-c:a', 'aac', '-b:a', '160k', '-ar', '44100', '-ac', '2', bodyFile)
const ff = spawn(FFMPEG, args, { stdio: ['pipe', 'inherit', 'inherit'] })
const done = new Promise((resolve) => ff.on('close', resolve))
const frames = Math.round(DUR * FPS)
const t0 = Date.now()
// 合成程式中途停掉（例如找不到某個輸入檔）就直接結束，不要停在那裡等
ff.on('close', (code) => { if (code !== 0) { console.log('內容段合成失敗'); process.exit(1) } })
for (let k = 0; k < frames; k++) {
  await page.evaluate((x) => window.render(x), k / FPS)
  const shot = await page.screenshot({ type: 'jpeg', quality: 92 })
  if (!ff.stdin.write(shot)) await new Promise((r) => ff.stdin.once('drain', r))
  if (k % 500 === 0) console.log(`  ${k}/${frames} 格`)
}
ff.stdin.end()
await browser.close()
if ((await done) !== 0) { console.log('內容段合成失敗'); process.exit(1) }

// 接上固定片頭與固定片尾
// 要換另一版片頭時用 --intro 指定
const ii = argv.indexOf('--intro')
const intro = ii >= 0 ? path.resolve(argv[ii + 1]) : path.join(bumperDir, `intro_${lang}.mp4`), outro = path.join(bumperDir, `outro_${lang}.mp4`)
for (const f of [seg.opening && intro, seg.ending && outro].filter(Boolean)) if (!(await exists(f))) { console.log('找不到片頭或片尾，先用 bumper.mjs 產生：', f); process.exit(1) }
const outFile = path.join(outDir, meta.file + '.mp4'), tmp = outFile.replace(/\.mp4$/, '.tmp.mp4')
const parts = [seg.opening && intro, bodyFile, seg.ending && outro].filter(Boolean)
const cargs = ['-y', '-loglevel', 'error']
parts.forEach((p) => cargs.push('-i', p))
const cfc = parts.map((_, i) => `[${i}:v]fps=${FPS},format=yuv420p,setsar=1[v${i}];[${i}:a]aresample=44100,aformat=channel_layouts=stereo[a${i}]`).join(';') +
  ';' + parts.map((_, i) => `[v${i}][a${i}]`).join('') + `concat=n=${parts.length}:v=1:a=1[v][a]`
cargs.push('-filter_complex', cfc, '-map', '[v]', '-map', '[a]', '-c:v', 'libx264', '-preset', 'medium', '-crf', '20', '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', '-metadata', `title=${meta.kicker} ${meta.title}`, tmp)
const r = spawnSync(FFMPEG, cargs, { stdio: 'inherit' })
if (r.status !== 0) { console.log('接片頭片尾失敗'); process.exit(1) }
await rename(tmp, outFile)
console.log(`完成 ${meta.file}，內容段 ${DUR.toFixed(1)}s，逐格輸出花了 ${((Date.now() - t0) / 1000).toFixed(0)}s`)
console.log(outFile)
