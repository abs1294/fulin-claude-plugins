// 在專案裡開教學影片的工具資料夾：複製設定檔與範本，並產生轉到工具的幾支短指令。已經存在的檔不覆蓋。
// 用法: node <工具>/kit/cli/init.mjs <工具資料夾>
import path from 'path'
import { existsSync } from 'fs'
import { mkdir, copyFile, writeFile } from 'fs/promises'
import { fileURLToPath } from 'url'

const KIT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const dir = process.argv[2] ? path.resolve(process.argv[2]) : null
if (!dir) { console.log('用法: node init.mjs <工具資料夾>'); process.exit(1) }
await mkdir(path.join(dir, 'assets', 'music'), { recursive: true })

const made = [], kept = []
const put = async (name, write) => {
  const f = path.join(dir, name)
  if (existsSync(f)) { kept.push(name); return }
  await write(f); made.push(name)
}
for (const f of ['tutorial.config.mjs', 'packaging-zh.mjs', 'record-example.mjs', 'voice.json', 'brand-example.js', 'scene-example.js']) await put(f, (to) => copyFile(path.join(KIT, 'template', f), to))

// kit.mjs：找到工具在這台電腦的位置。順序是環境變數 TUTORIAL_KIT、已安裝的 plugin 最新版、開資料夾當時的位置
await put('kit.mjs', (to) => writeFile(to, `// 教學影片工具的位置。要指定別的位置時設環境變數 TUTORIAL_KIT
import os from 'os'
import path from 'path'
import { existsSync, readdirSync } from 'fs'
import { pathToFileURL } from 'url'

function installed() {
  const cache = path.join(os.homedir(), '.claude', 'plugins', 'cache')
  if (!existsSync(cache)) return null
  const found = []
  for (const m of readdirSync(cache)) {
    const d = path.join(cache, m, 'tutorial-video')
    if (existsSync(d)) for (const v of readdirSync(d)) if (existsSync(path.join(d, v, 'kit'))) found.push({ v, d: path.join(d, v) })
  }
  const num = (v) => v.split('.').map((x) => parseInt(x, 10) || 0)
  found.sort((a, b) => { const x = num(a.v), y = num(b.v); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return y[i] - x[i]; return 0 })
  return found.length ? found[0].d : null
}
export const KIT = process.env.TUTORIAL_KIT || installed() || ${JSON.stringify(KIT)}
export const kit = (rel) => pathToFileURL(path.join(KIT, rel)).href
`))
const wrap = {
  'tts.mjs': ['產生配音。用法: node tts.mjs <名稱>_<語言>', 'kit/cli/tts.mjs'],
  'package.mjs': ['包裝成品。用法: node package.mjs <名稱> [語言] [--preview 秒數 ...]', 'kit/cli/package.mjs'],
  'bumper.mjs': ['產生片頭片尾。用法: node bumper.mjs [intro|outro|all] [語言] [--preview]', 'kit/cli/bumper.mjs'],
  'chapters.mjs': ['印出 YouTube 章節。用法: node chapters.mjs <名稱|all> [語言]', 'kit/cli/chapters.mjs'],
  'mascot-pack.mjs': ['輸出大橘素材包。用法: node mascot-pack.mjs', 'kit/cli/mascot-pack.mjs'],
}
for (const [name, [note, rel]] of Object.entries(wrap)) await put(name, (to) => writeFile(to, `// ${note}\nimport { kit } from './kit.mjs'\nawait import(kit('${rel}'))\n`))
await put('video-lib.mjs', (to) => writeFile(to, `// 錄影劇本用的函式（游標、局部放大、每一幕依配音長度停留、字幕、多語介面切換）\nimport { kit } from './kit.mjs'\nexport const { studio, compose, localize, estimate, audioDuration, FFMPEG, FFPROBE, FONT_PX } = await import(kit('kit/recorder.mjs'))\n`))

console.log('工具資料夾：', dir)
if (made.length) console.log('新增：', made.join('、'))
if (kept.length) console.log('已存在、沒有動：', kept.join('、'))
console.log('配樂放在 assets/music/（bed.mp3 鋪底、outro.mp3 片尾），沒有的話片頭片尾會用合成的鋼琴')
