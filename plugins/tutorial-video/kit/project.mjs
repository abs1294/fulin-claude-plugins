// 讀取「使用這套工具的專案」的設定檔 tutorial.config.mjs，並整理出各工具共用的路徑與函式。
// 設定檔的位置：環境變數 TUTORIAL_CONFIG 指定；沒有指定時，從執行的腳本所在資料夾往上找，再從目前資料夾往上找
import path from 'path'
import { existsSync } from 'fs'
import { createRequire } from 'module'
import { pathToFileURL, fileURLToPath } from 'url'

export const KIT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const WEB = path.join(KIT, 'kit', 'web')

function findUp(start) {
  let d = path.resolve(start)
  for (;;) {
    const f = path.join(d, 'tutorial.config.mjs')
    if (existsSync(f)) return f
    const up = path.dirname(d)
    if (up === d) return null
    d = up
  }
}
const file = process.env.TUTORIAL_CONFIG || (process.argv[1] && findUp(path.dirname(process.argv[1]))) || findUp(process.cwd())
if (!file) {
  console.log('找不到 tutorial.config.mjs。請在專案的工具資料夾放一份（範本在', path.join(KIT, 'template'), '），或用環境變數 TUTORIAL_CONFIG 指到它')
  process.exit(1)
}
const raw = (await import(pathToFileURL(file).href)).default

// 預設值：專案沒寫的就用這些
const LANGS = { zh: { tts: 'zh-TW', locale: 'zh-TW' }, en: { tts: 'en-US', locale: 'en-US' }, ja: { tts: 'ja-JP', locale: 'ja-JP' } }
export const P = {
  langs: LANGS,
  recordSize: { width: 1600, height: 900 },
  fontPx: null,
  i18n: null,
  tidy: async () => {},
  ...raw,
  langs: { ...LANGS, ...(raw.langs || {}) },
  configFile: file,
}
P.root = path.resolve(raw.root || path.dirname(file))
P.work = path.join(P.root, 'out')
P.brand = { hat: 'W', hatStyle: 'cap', hatColor: '', outfit: 'none', outfitColor: '', scripts: [], ...(raw.brand || {}) }
// 配樂不隨工具附上，由專案自己準備（例如 YouTube 音樂庫的免費音樂）。
// bed：片頭與內容段鋪底；outro：片尾。沒給的那一段改用程式合成的鋼琴（巴哈前奏曲／〈月光〉），內容段沒有鋪底音樂。
// introHands／outroHands：大橘的手怎麼跟音樂對拍。auto 是自動找出錄音裡每個音的時間；
// bwv846 是巴哈《C 大調前奏曲》固定的音型、moonlight 是〈月光〉的小節時間，只有用的正好是這兩首錄音時才選
P.music = { introHands: 'auto', outroHands: 'auto', bedGain: 'auto', ...(raw.music || {}) }
for (const k of ['bed', 'outro']) {
  if (!P.music[k]) { P.music[k] = null; continue }
  P.music[k] = path.resolve(P.root, P.music[k])
  if (!existsSync(P.music[k])) { console.log(`提醒：找不到配樂 music.${k}（${P.music[k]}），這一段改用合成的鋼琴${k === 'bed' ? '，內容段沒有鋪底音樂' : ''}`); P.music[k] = null }
}
for (const k of ['videoDir', 'bumperDir', 'mascotDir']) if (!P[k]) P[k] = k === 'videoDir' ? (lang) => path.join(P.work, 'final', lang) : path.join(P.work, k === 'bumperDir' ? 'bumper-final' : 'mascot')
if (typeof P.videoDir === 'string') { const d = P.videoDir; P.videoDir = (lang) => path.join(d, lang) }

export const FFMPEG = process.env.FFMPEG || 'ffmpeg'
export const FFPROBE = process.env.FFPROBE || 'ffprobe'

// Playwright：用專案指定的那一份（例如前端資料夾裡已經裝好的），沒有指定就從專案資料夾找
let pw
try {
  const base = P.playwright ? path.resolve(P.root, P.playwright) : P.root
  pw = createRequire(path.join(base, 'package.json'))('playwright')
} catch (e) {
  pw = null
}
export const chromium = pw ? pw.chromium : new Proxy({}, { get() { throw new Error('找不到 Playwright。請在 tutorial.config.mjs 的 playwright 指到一個裝了 playwright 的資料夾') } })

// 命令列的語言參數：設定裡有的語言才算，沒給或給的是其他參數就當中文
export const langOf = (x) => (x && Object.prototype.hasOwnProperty.call(P.langs, x) ? x : 'zh')
export const ttsLang = (lang) => (P.langs[lang] || LANGS.zh).tts
