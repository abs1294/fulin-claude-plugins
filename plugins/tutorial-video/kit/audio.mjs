// 配樂的共用處理：量響度決定音量、找出錄音裡每個音的起點
import { spawnSync } from 'child_process'
import { P, FFMPEG } from './project.mjs'

// 整首的響度（LUFS）
export function loudness(file) {
  const r = spawnSync(FFMPEG, ['-hide_banner', '-nostats', '-i', file, '-af', 'ebur128', '-f', 'null', '-'], { encoding: 'utf8', maxBuffer: 1 << 26 })
  const m = [...String(r.stderr).matchAll(/I:\s+(-?[\d.]+) LUFS/g)].pop()
  if (!m) throw new Error('量不到配樂的響度：' + file)
  return Number(m[1])
}

// 把錄音調到目標響度要乘的倍數。鋪底的目標 -21.5 LUFS、片尾 -20.5 LUFS，
// 是原本調好的巴哈（×0.5）與〈月光〉（×4）實際的大小，換別首曲子也會差不多大聲
const TARGET = { bed: -21.5, outro: -20.5 }
const cache = {}
export function gainFor(kind, file, given) {
  if (typeof given === 'number') return given
  const key = kind + file
  if (!(key in cache)) cache[key] = Math.pow(10, (TARGET[kind] - loudness(file)) / 20)
  return cache[key]
}
export const bedGain = () => gainFor('bed', P.music.bed, P.music.bedGain)

// 找出錄音前 len 秒裡每個音的起點（聲音能量突然變大的地方），回傳 [{ t 秒, s 強度 }]
export function onsets(file, len, from = 0) {
  const r = spawnSync(FFMPEG, ['-v', 'error', '-ss', String(from), '-i', file, '-t', String(len), '-f', 's16le', '-ac', '1', '-ar', '11025', '-'], { maxBuffer: 1 << 26 })
  const x = new Int16Array(r.stdout.buffer, r.stdout.byteOffset, Math.floor(r.stdout.length / 2))
  const SR = 11025, hop = 110, win = 512, e = []
  let prev = 0
  for (let i = 0; i + win < x.length; i += hop) { let sum = 0; for (let k = 1; k < win; k++) { const d = x[i + k] - 0.97 * x[i + k - 1]; sum += d * d } const v = Math.log(1 + sum / win); e.push(Math.max(0, v - prev)); prev = v }
  const mean = e.reduce((a, b) => a + b, 0) / Math.max(1, e.length)
  const on = []
  for (let i = 2; i < e.length - 2; i++) if (e[i] > mean * 2.2 && e[i] >= e[i - 1] && e[i] >= e[i + 1] && (!on.length || i - on[on.length - 1].i > 8)) on.push({ i, t: (i * hop) / SR, s: e[i] })
  return on.map(({ t, s }) => ({ t, s }))
}

// 任何曲子都能用的手部動作：每個音都讓手按一下。比較強的音（通常是低音或和弦）交給左手，
// 其餘給右手，右手沿著琴鍵上下走、左手在低音區換位置。音高只是畫面用的，不必和錄音一樣
export function autoHands(list, keys) {
  const sorted = list.map((o) => o.s).sort((a, b) => a - b)
  const strong = sorted[Math.floor(sorted.length * 0.75)] || Infinity
  const walk = [0, 4, 7, 12, 7, 4], lows = [0, -5, -3, -7]
  const base = Math.max(keys.min, keys.lo + 12), rh = [], lh = []
  let r = 0, l = 0, lastL = -9
  list.forEach((o, k) => {
    const next = list[k + 1] ? list[k + 1].t : o.t + 0.5, d = Math.max(0.15, next - o.t)
    if (o.s >= strong && o.t - lastL > 0.6) { lh.push([o.t, keys.lo + 7 + lows[l++ % lows.length], d * 2]); lastL = o.t }
    else rh.push([o.t, Math.min(keys.hi - 2, base + 7 + walk[r++ % walk.length] + (Math.floor(r / walk.length) % 2) * 2), d])
  })
  return { rh, lh }
}
