// 片頭與片尾：大橘閉著眼睛彈鋼琴。片頭用設定檔 music.bed、片尾用 music.outro 的錄音，畫面上的手照錄音裡每個音的時間彈；
// 沒給錄音的那一段改用程式合成的鋼琴（片頭巴哈前奏曲、片尾〈月光〉）
// 用法（在專案的工具資料夾）: node <工具>/kit/cli/bumper.mjs [intro|outro|all] [語言] [--loop 風景循環影片.mp4] [--preview] [--out 輸出資料夾]
// 片頭有兩種：專案設定了 brand.loop（風景循環影片）或命令列加 --loop，就先播一輪風景加標題，再淡到大橘彈琴；否則是紅色布幕拉開的舞台版
// 輸出到設定的 bumperDir：intro_<語言>.mp4、outro_<語言>.mp4
import path from 'path'
import { spawn, spawnSync } from 'child_process'
import { pathToFileURL } from 'url'
import { mkdir, writeFile, rename, access, readdir, rm } from 'fs/promises'
import { P, WEB, FFMPEG, chromium, langOf, ttsLang } from '../project.mjs'
import { audioDuration } from '../recorder.mjs'
import { synth, VOICE, VOICE_SIG } from '../tts.mjs'
import { gainFor, bedGain, onsets, autoHands } from '../audio.mjs'
import { BUMPERS, STYLE } from '../timeline.mjs'

const which = process.argv[2] || 'all'
const BL = langOf(process.argv[3])
// 片頭片尾上的字：brand.texts[語言] = { curtain: [帷幔兩行], loopTitle: [風景上的兩行], kicker, title（片尾大字）, bye（片尾台詞） }
const BT = (P.brand.texts || {})[BL]
if (!BT) { console.log(`tutorial.config.mjs 的 brand.texts 沒有 ${BL} 的片頭片尾文字`); process.exit(1) }
const oi = process.argv.indexOf('--out')
const outDir = oi > 0 ? path.resolve(process.argv[oi + 1]) : P.bumperDir
const work = path.join(P.work, 'bumper')
await mkdir(outDir, { recursive: true }); await mkdir(work, { recursive: true })
const exists = (p) => access(p).then(() => true, () => false)
const li = process.argv.indexOf('--loop')
const LOOP = li > 0 ? path.resolve(process.argv[li + 1]) : P.brand.loop ? path.resolve(P.root, P.brand.loop) : null

// 速度依曲子不同，在輸出每一段之前設定
let BPM = 66, BEAT = 60 / BPM
// 音樂從第幾秒開始：片頭要等布幕拉開一半才開始彈
let START = 0.6
// 曲子：巴哈《C 大調前奏曲》BWV 846（平均律鍵盤曲集第一冊第一首）的前四小節。
// 作品已是公眾領域，聲音由程式自己合成，不用任何錄音。
// 每小節五個音：左手彈前兩個低音，右手把上面三個音分解往上彈，每小節彈一次（原曲每小節重複兩次，這裡為了長度只彈一次）。
// 音符格式：[第幾拍, MIDI 音高, 持續拍數]
const BWV846 = [[60, 64, 67, 72, 76], [60, 62, 69, 74, 77], [59, 62, 67, 74, 77], [60, 64, 67, 72, 76]]
function prelude(bars, slowLast = false) {
  const rh = [], lh = [], lhChord = [], rhChord = []
  bars.forEach((n, b) => {
    const at = b * 2, q = 0.25
    lh.push([at, n[0], 2], [at + q, n[1], 2 - q])
    lhChord.push([at, n[0] - 12])                       // 低一個八度，讓聲音厚一點
    ;[2, 3, 4, 2, 3, 4].forEach((k, i) => rh.push([at + q * (i + 2), n[k], 2 - q * (i + 2)]))
  })
  const fin = bars.length * 2 + (slowLast ? 0.25 : 0)
  // 結尾停在 C 大調和弦上
  lh.push([fin, 48, 4]); lhChord.push([fin, 36], [fin, 55])
  rh.push([fin, 72, 4]); rhChord.push([fin, 64], [fin, 67])
  return { rh, lh, lhChord, rhChord, final: fin }
}
// 片尾：貝多芬《月光奏鳴曲》第一樂章（Op.27 No.2）的前三小節，最後回到升 c 小調主和弦。
// 右手是一直往上走的三連音分解和弦，左手是八度的低音。作品已是公眾領域，聲音同樣由程式合成
function moonlight() {
  const bars = [
    { lh: [[0, 49, 37, 4]], rh: [[56, 61, 64, 4]] },
    { lh: [[4, 47, 35, 4]], rh: [[56, 61, 64, 4]] },
    { lh: [[8, 45, 33, 2], [10, 42, 30, 2]], rh: [[57, 61, 64, 2], [57, 62, 66, 2]] },
  ]
  const rh = [], lh = [], lhChord = []
  let beat = 0
  for (const bar of bars) {
    for (const [b, hi, lo, d] of bar.lh) { lh.push([b, hi, d]); lhChord.push([b, lo]) }
    for (const [n1, n2, n3, beats] of bar.rh) {
      for (let k = 0; k < beats * 3; k++) rh.push([beat + k / 3, [n1, n2, n3][k % 3], 1.2])
      beat += beats
    }
  }
  lh.push([12, 49, 4]); lhChord.push([12, 37])
  rh.push([12, 64, 4])
  return { rh, lh, lhChord, rhChord: [[12, 56], [12, 61]], final: 12, bpm: 60, keys: { lo: 36, hi: 72, min: 36 } }
}// 片頭改用真的鋼琴錄音（使用者提供的巴哈《C 大調前奏曲》）。音樂不淡出，一路放到片頭結束，內容段從同一個位置接著放，中間不斷；
// 大橘的手彈到鏡頭開始推近相框才停（多彈第三小節的前幾個音），
// 畫面上的手照錄音裡每個音實際出現的時間彈，所以手和聲音對得上
// 換別的片頭曲時，trackRecording 的音型（每小節 16 個音、BWV846 的音高）也要跟著改，手才對得上
const RECORDING = P.music.bed
// 片尾：德布西〈月光〉（Clair de lune，1905 年，作品已是公眾領域）開頭那段往下走的三度雙音，降 D 大調、很慢。
// 右手彈雙音（上面的音決定手的位置，下面的音另外補上），左手在換和聲的地方按低音和弦。聲音由程式合成
function clairDeLune() {
  const seq = [ // [開始秒數, 上方音, 下方音, 長度秒數]
    [0, 80, 77, 3.0], [3.0, 78, 75, 0.55], [3.55, 80, 77, 0.55], [4.1, 78, 75, 0.55], [4.65, 77, 73, 1.6],
    [6.25, 78, 75, 0.5], [6.75, 77, 73, 0.5], [7.25, 75, 72, 0.5], [7.75, 77, 73, 1.2], [8.95, 73, 70, 3.5]]
  const b = (sec) => sec * 2 // 速度設成每拍 0.5 秒，秒數乘 2 就是拍數
  const rh = seq.map(([t, hi, , d]) => [b(t), hi, b(d)]), rhChord = seq.map(([t, , lo]) => [b(t), lo])
  const lh = [[0, 49, b(4.6)], [b(4.65), 46, b(2.6)], [b(7.25), 44, b(1.7)], [b(8.95), 42, b(3.5)]]
  const lhChord = [[0, 37], [0, 56], [b(4.65), 53], [b(7.25), 51], [b(8.95), 30], [b(8.95), 49]]
  return { rh, lh, lhChord, rhChord, final: b(8.95), bpm: 120, keys: { lo: 36, hi: 84, min: 40 } }
}
// 片尾改用真的鋼琴錄音（使用者提供的貝多芬《月光奏鳴曲》第一樂章，YouTube 免費音樂）。
// 內容段最後天色變暗時〈月光〉就先淡入、和巴哈交疊（package.mjs 照 outro.json 放），片尾從同一個位置接著放，中間不斷。
// 錄音第一個音在 0.24 秒，每小節約 4.34 秒（12 個三連音）；彈到第五小節回到升 c 小調主和弦時停手，鋼琴慢慢淡出
// chime 是天黑時星星叮噹聲的頻率（升 c 小調的 G♯ C♯ E），預告片尾的調。換別的片尾曲時用 music.outroParams 覆蓋這些數字
// outroHands 不是 moonlight 時（任何曲子），手照自動找出的音彈到片尾第 play 秒，叮噹聲用 C 大調
const MOONLIGHT = P.music.outroHands === 'moonlight'
const OP = P.music.outroParams || {}
const MOON = P.music.outro ? { file: P.music.outro, first: 0.24, bar: 4.34, lead: 2.3, play: 15.3, chime: MOONLIGHT ? [1661.2, 2217.5, 2637, 2217.5] : [2093, 2637, 3136, 2637], ...OP, gain: gainFor('outro', P.music.outro, OP.gain) } : null
const KEYS = { lo: 48, hi: 84, min: 55 }
// 任何曲子的片尾：從內容段已經放過的位置（lead 秒）算起，彈到第 play 秒之後的第一個音停手
function autoOutro() {
  const list = onsets(MOON.file, MOON.lead + MOON.play + 4).map((o) => ({ ...o, t: o.t - MOON.lead })).filter((o) => o.t > -0.2)
  const stop = list.find((o) => o.t >= MOON.play) || { t: MOON.play }
  const { rh, lh } = autoHands(list.filter((o) => o.t < stop.t), KEYS)
  rh.push([stop.t, 72, 3]); lh.push([stop.t, 48, 3])
  return { rh, lh, finalAt: stop.t }
}
// 任何曲子的片頭：彈到第 introPlay 秒之後的第一個音停手，鏡頭開始推近相框
function autoIntro(file) {
  const play = P.music.introPlay || 7.7
  const list = onsets(file, play + 4)
  const stop = list.find((o) => o.t >= play) || { t: play }
  const { rh, lh } = autoHands(list.filter((o) => o.t < stop.t), KEYS)
  return { rh, lh, stop: stop.t }
}
function moonTrack() {
  const step = MOON.bar / 12, at = (bar, k = 0) => MOON.first + bar * MOON.bar + k * step - MOON.lead
  // 每小節的右手三連音（三個音一組）與左手八度低音；第三小節後半換和聲，第四小節是屬七和弦
  const bars = [
    { rh: [[56, 61, 64, 12]], lh: [[0, 49, 12]] },
    { rh: [[56, 61, 64, 12]], lh: [[0, 47, 12]] },
    { rh: [[57, 61, 64, 6], [57, 62, 66, 6]], lh: [[0, 45, 6], [6, 42, 6]] },
    { rh: [[56, 60, 66, 6], [56, 61, 64, 3], [56, 60, 63, 3]], lh: [[0, 44, 12]] },
  ]
  const rh = [], lh = []
  bars.forEach((b, i) => {
    let k = 0
    for (const [n1, n2, n3, cnt] of b.rh) for (let j = 0; j < cnt; j++, k++) rh.push([at(i, k), [n1, n2, n3][j % 3], step * 1.2])
    for (const [k0, m, cnt] of b.lh) lh.push([at(i, k0), m, step * cnt])
  })
  const fin = at(4)
  rh.push([fin, 64, 3]); lh.push([fin, 49, 3])
  return { rh: rh.filter(([t]) => t > -0.2), lh: lh.filter(([t, , d]) => t + d > 0), finalAt: fin }
}
const SONGS = { intro: { ...prelude(BWV846), bpm: 66, keys: KEYS, recording: RECORDING ? { file: RECORDING, bars: 3, extra: 1.0 } : null }, outro: { ...moonlight(), moon: !!MOON } }

// 找出錄音裡每個音的起點（聲音能量突然變大的地方），再照前奏曲固定的音型（每小節 16 個音）一個一個對上去
function trackRecording(file, bars) {
  const r = spawnSync(FFMPEG, ['-v', 'error', '-i', file, '-t', String(bars * 4 + 4), '-f', 's16le', '-ac', '1', '-ar', '11025', '-'], { maxBuffer: 1 << 26 })
  const x = new Int16Array(r.stdout.buffer, r.stdout.byteOffset, Math.floor(r.stdout.length / 2))
  const SRr = 11025, hop = 110, win = 512, e = []
  let prev = 0
  for (let i = 0; i + win < x.length; i += hop) { let sum = 0; for (let k = 1; k < win; k++) { const d = x[i + k] - 0.97 * x[i + k - 1]; sum += d * d } const v = Math.log(1 + sum / win); e.push(Math.max(0, v - prev)); prev = v }
  const mean = e.reduce((a, b) => a + b, 0) / e.length
  const on = []
  for (let i = 2; i < e.length - 2; i++) if (e[i] > mean * 2.2 && e[i] >= e[i - 1] && e[i] >= e[i + 1] && (!on.length || i - on[on.length - 1] > 8)) on.push((i * hop) / SRr)
  const times = [on[0]]
  let d = 0.21
  for (let k = 1; k <= bars * 16; k++) {
    const pred = times[k - 1] + d
    let best = null; for (const o of on) if (Math.abs(o - pred) < d * 0.4 && (best === null || Math.abs(o - pred) < Math.abs(best - pred))) best = o
    const t = best ?? pred
    if (best !== null) d = 0.7 * d + 0.3 * (t - times[k - 1])
    times.push(t)
  }
  const rh = [], lh = []
  for (let b = 0; b < bars; b++) {
    const n = BWV846[b]
    ;[0, 1, 2, 3, 4, 2, 3, 4, 0, 1, 2, 3, 4, 2, 3, 4].forEach((k, i) => {
      const t = times[b * 16 + i], next = times[b * 16 + i + 1]
      if (k < 2) lh.push([t, n[k], next - t]); else rh.push([t, n[k], next - t])
    })
  }
  return { rh, lh, end: times[bars * 16], twoBars: times[32] }
}
const toT = (b) => START + b * BEAT
const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12)

// 鋼琴音色：基音加幾個泛音，高頻衰減得比較快
const SR = 44100
function render(mode, dur, voice) {
  const s = SONGS[mode], N = Math.ceil(dur * SR), buf = new Float32Array(N)
  const note = (t, m, beats = 1, g = 0.16) => {
    const f = mtof(m), i0 = Math.round(t * SR), len = Math.min(N - i0, Math.round((beats * BEAT + 1.2) * SR))
    for (let k = 0; k < len; k++) {
      const tt = k / SR
      let v = 0
      for (let h = 1; h <= 6; h++) v += Math.sin(2 * Math.PI * f * h * tt * (1 + 0.0004 * h)) * Math.exp(-tt * (1.6 + h * 1.1)) / Math.pow(h, 1.4)
      const rel = tt > beats * BEAT ? Math.exp(-(tt - beats * BEAT) * 6) : 1
      buf[i0 + k] += g * v * Math.min(1, tt * 400) * rel
    }
  }
  for (const [b, m, d] of s.rh) note(toT(b), m, d || 0.5, 0.11)
  for (const [b, m] of s.rhChord) note(toT(b), m, 4, 0.1)
  for (const [b, m, d] of s.lh) note(toT(b), m, d, 0.11)
  for (const [b, m] of s.lhChord) note(toT(b), m, 2, 0.07)
  // 收尾的閃亮音效（片頭要平靜收尾，不加）
  const fin = toT(s.final)
  if (false) for (const [dt, f] of [[0.25, 2093], [0.33, 2637], [0.41, 3136]]) {
    const i0 = Math.round((fin + dt) * SR)
    for (let k = 0; k < SR * 0.8 && i0 + k < N; k++) { const tt = k / SR; buf[i0 + k] += 0.05 * Math.sin(2 * Math.PI * f * tt) * Math.exp(-tt * 5) }
  }
  const fade = Math.round(0.6 * SR)
  for (let k = 0; k < fade; k++) buf[N - 1 - k] *= k / fade
  const pcm = Buffer.alloc(44 + N * 2)
  pcm.write('RIFF', 0); pcm.writeUInt32LE(36 + N * 2, 4); pcm.write('WAVEfmt ', 8); pcm.writeUInt32LE(16, 16); pcm.writeUInt16LE(1, 20); pcm.writeUInt16LE(1, 22)
  pcm.writeUInt32LE(SR, 24); pcm.writeUInt32LE(SR * 2, 28); pcm.writeUInt16LE(2, 32); pcm.writeUInt16LE(16, 34); pcm.write('data', 36); pcm.writeUInt32LE(N * 2, 40)
  for (let k = 0; k < N; k++) pcm.writeInt16LE(Math.round(Math.max(-1, Math.min(1, buf[k])) * 32767), 44 + k * 2)
  return pcm
}

// 配音的音量，給嘴型用
function envelope(file, at, len) {
  const r = spawnSync(FFMPEG, ['-v', 'error', '-i', file, '-f', 's16le', '-ac', '1', '-ar', '8000', '-'], { maxBuffer: 1 << 26 })
  const s = new Int16Array(r.stdout.buffer, r.stdout.byteOffset, Math.floor(r.stdout.length / 2))
  const env = new Array(Math.ceil(len * 25)).fill(0), win = 320
  let peak = 0
  const raw = []
  for (let f = 0; f * win < s.length; f++) { let sum = 0; for (let i = f * win; i < Math.min(s.length, (f + 1) * win); i++) sum += (s[i] / 32768) ** 2; const v = Math.sqrt(sum / win); raw.push(v); peak = Math.max(peak, v) }
  let prev = 0
  raw.forEach((v, f) => { let x = v / (peak * 0.8); x = x < 0.12 ? 0 : Math.min(1, (x - 0.12) / 0.88); prev = x > prev ? prev + (x - prev) * 0.75 : prev + (x - prev) * 0.45; const k = Math.round(at * 25) + f; if (k < env.length) env[k] = Math.round(prev * 100) / 100 })
  return env
}

const browser = await chromium.launch()
for (const mode of which === 'all' ? ['intro', 'outro'] : [which]) {
  const s = SONGS[mode]
  START = mode === 'intro' ? (LOOP ? 0.1 : 1.5) : 0.6 // 風景開場那一版沒有布幕要等，畫面一出來音樂就開始
  BPM = s.bpm; BEAT = 60 / BPM
  let finalAt = toT(s.final)
  const ev = (list) => list.map(([b, m, d]) => [toT(b), m, (d || 0.5) * BEAT])
  let voice = null, env = null, dur
  const instrument = typeof P.music.instrument === 'object' ? P.music.instrument[mode] : P.music.instrument
  const BM = BUMPERS[mode].meta || {} // 這一支用的場景宣告的時間參數
  const data = { style: STYLE, noCover: (P.segments || {}).cover === false, texts: BT, theme: P.theme || null, instrument: instrument || 'piano', hat: P.brand.hat, hatStyle: P.brand.hatStyle, hatColor: P.brand.hatColor, outfit: P.brand.outfit, outfitColor: P.brand.outfitColor, mode, bpm: BPM, keys: s.keys, rh: ev(s.rh), lh: ev(s.lh), finalAt }
  if (s.recording) {
    const sh = (l) => l.map(([t, m, d]) => [t + START, m, d])
    let tr, stop
    if (P.music.introHands === 'bwv846') {
      tr = trackRecording(s.recording.file, s.recording.bars)
      // 手彈到「兩小節結束再多 extra 秒」為止，那個時間點鏡頭開始推近
      stop = tr.twoBars + s.recording.extra
    } else { tr = autoIntro(s.recording.file); stop = tr.stop }
    const keep = (l) => l.filter(([t]) => t < stop - 0.05)
    data.rh = sh(keep(tr.rh)); data.lh = sh(keep(tr.lh))
    finalAt = data.finalAt = stop + START
    data.bpm = 71
  }
  if (s.moon) {
    const tr = MOONLIGHT ? moonTrack() : autoOutro()
    data.rh = tr.rh; data.lh = tr.lh
    finalAt = data.finalAt = tr.finalAt
    data.bpm = 55
  }
  if (mode === 'intro') {
    // 彈完停一秒，鏡頭推近相框 1.6 秒，最後一格是整張的大樓背景，接集數標題
    data.zoomAt = s.recording ? finalAt : finalAt + 1.0; data.zoomDur = BM.handoff ?? 1.6
    dur = data.zoomAt + data.zoomDur + 0.08
    data.handoffAt = data.zoomAt; data.handoffDur = data.zoomDur // 給自己寫的片頭場景用的名稱：第幾秒開始交接給集數標題、交接幾秒
    // 舞台：0.3 秒起布幕花 1.9 秒拉開，標題繡在上方的帷幔上
    Object.assign(data, { kicker: '', title: '', tag: '', titleAt: 99, stage: true, curtainAt: 0.3, curtainDur: 1.9, curtain: BT.curtain || null })
    if (LOOP) {
      // 把循環影片拆成一格一格的圖，交給畫面逐格畫
      const ldir = path.join(work, 'loop'); await mkdir(ldir, { recursive: true })
      const r = spawnSync(FFMPEG, ['-y', '-v', 'error', '-i', LOOP, '-vf', 'fps=30,format=rgb24', path.join(ldir, 'f%03d.png')])
      if (r.status !== 0) { console.log('拆解循環影片失敗'); process.exit(1) }
      const n = (await readdir(ldir)).filter((x) => x.endsWith('.png')).length
      Object.assign(data, { curtainAt: -5, noCurtain: true, loop: { fps: 30, until: 3, title: BT.loopTitle || BT.curtain || ['', ''], frames: Array.from({ length: n }, (_, i) => pathToFileURL(path.join(ldir, `f${String(i + 1).padStart(3, '0')}.png`)).href) } })
    }
  } else {
    const text = BT.bye
    // 片尾台詞的配音：用自己錄的音檔（voice.json 的 engine 是 files）時放 out\bumper\outro_voice_files_<語言>.mp3
    const f = path.join(work, VOICE.engine === 'files' ? `outro_voice_files_${BL}.mp3` : `outro_voice_${BL}_${VOICE_SIG}.mp3`)
    if (!(await exists(f))) await writeFile(f, await synth(text, ttsLang(BL)))
    const at = finalAt + 0.5
    voice = { file: f, at }
    const vd = audioDuration(f)
    data.napAt = (at - finalAt) + vd + 0.5
    data.voiceAt = at; data.voiceDur = vd // 片尾台詞第幾秒開始、講幾秒
    dur = finalAt + data.napAt + (BM.tail ?? 1.6)
    env = envelope(f, at, dur)
    Object.assign(data, { kicker: BT.kicker || '', title: BT.title || '', tag: '', titleAt: 1.0, night: true, env })
  }
  data.dur = dur
  const wav = path.join(work, `${mode}.wav`)
  if (s.recording) {
    // 錄音從頭一路放到片頭結束，不淡出；整段往後延 START 秒，和畫面淡入對齊。音量和內容段鋪底相同（0.5），接起來才不會有落差
    const cut = dur - START
    const r = spawnSync(FFMPEG, ['-y', '-v', 'error', '-i', s.recording.file, '-t', dur.toFixed(2), '-af', `volume=${bedGain().toFixed(4)},adelay=${START * 1000}|${START * 1000},apad=whole_dur=${dur.toFixed(2)}`, '-ar', '44100', '-ac', '2', wav])
    if (r.status !== 0) { console.log('處理錄音失敗'); process.exit(1) }
    // 記下片頭停在錄音的哪一秒，內容段的鋪底音樂從這裡接著放
    await writeFile(path.join(work, 'intro.json'), JSON.stringify({ recordingCut: cut }), 'utf-8')
  } else if (s.moon) {
    // 從內容段已經放過的位置（lead 秒）接著放；停手後 0.8 秒開始淡出，3 秒淡完
    const r = spawnSync(FFMPEG, ['-y', '-v', 'error', '-ss', String(MOON.lead), '-i', MOON.file, '-t', dur.toFixed(2), '-af', `volume=${MOON.gain},afade=t=out:st=${(finalAt + 0.8).toFixed(2)}:d=3,apad=whole_dur=${dur.toFixed(2)}`, '-ar', '44100', '-ac', '2', wav])
    if (r.status !== 0) { console.log('處理片尾錄音失敗'); process.exit(1) }
    await writeFile(path.join(work, 'outro.json'), JSON.stringify({ file: MOON.file, lead: MOON.lead, gain: MOON.gain, chime: MOON.chime }), 'utf-8')
  } else {
    await writeFile(wav, render(mode, dur))
    // 片尾用合成的鋼琴時，內容段結尾就不先淡入片尾錄音
    if (mode === 'outro') await rm(path.join(work, 'outro.json'), { force: true })
    if (mode === 'intro') await rm(path.join(work, 'intro.json'), { force: true })
  }
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } })
  await page.goto(pathToFileURL(path.join(WEB, 'bumper.html')).href)
  for (const f of P.brand.scripts) await page.addScriptTag({ path: path.resolve(P.root, f) })
  for (const f of P.scenes || []) await page.addScriptTag({ path: path.resolve(P.root, f) }) // 專案自己的場景
  await page.evaluate((d) => window.setup(d), data)
  if (data.loop) await page.evaluate(() => window.loopReady)
  if (process.argv.includes('--preview')) {
    /* 最後一張是最後一格：片頭要和集數標題的第一格一樣 */ for (const t of [1, 2.5, finalAt + 0.6, dur - 1.2, dur - 0.04]) { await page.evaluate((x) => window.render(x), t); await page.screenshot({ path: path.join(work, `${mode}_${t.toFixed(1)}.jpg`), type: 'jpeg', quality: 80 }) }
    console.log(mode, '預覽圖在', work); await page.close(); continue
  }
  const file = path.join(outDir, `${mode}_${BL}.mp4`), tmp = file.replace('.mp4', '.tmp.mp4')
  const args = ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', '25', '-c:v', 'mjpeg', '-i', '-', '-i', wav]
  let fc = '[1:a]anull[m]'
  if (voice) { args.push('-i', voice.file); fc = `[2:a]adelay=${Math.round(voice.at * 1000)}:all=1[v];[1:a][v]amix=inputs=2:normalize=0[m]` }
  args.push('-filter_complex', fc, '-map', '0:v', '-map', '[m]', '-t', dur.toFixed(2), '-c:v', 'libx264', '-crf', '19', '-preset', 'medium', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '160k', '-ac', '2', '-movflags', '+faststart', tmp)
  const ff = spawn(FFMPEG, args, { stdio: ['pipe', 'inherit', 'inherit'] })
  const done = new Promise((r) => ff.on('close', r))
  ff.on('close', (code) => { if (code !== 0) { console.log(mode, '合成失敗'); process.exit(1) } }) // 合成程式中途停掉就直接結束，不要停在那裡等
  for (let k = 0; k < Math.round(dur * 25); k++) {
    await page.evaluate((x) => window.render(x), k / 25)
    if (!ff.stdin.write(await page.screenshot({ type: 'jpeg', quality: 92 }))) await new Promise((r) => ff.stdin.once('drain', r))
  }
  ff.stdin.end()
  if ((await done) !== 0) { console.log(mode, '合成失敗'); process.exit(1) }
  await rename(tmp, file)
  console.log(mode, '完成', dur.toFixed(1) + 's', file)
  await page.close()
}
await browser.close()
