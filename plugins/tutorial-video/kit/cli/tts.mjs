// 把旁白稿轉成配音檔，一幕一個 mp3，放在該影片資料夾的 audio 底下
// 用法（在專案的工具資料夾）: node <工具>/kit/cli/tts.mjs <影片資料夾名稱，例如 pm1_zh> [語音名稱]
// 資料夾名稱最後的 _zh、_en、_ja 決定語言；旁白稿是錄影時產生的 narration.txt（一幕一行）
import path from 'path'
import { readFile, writeFile, mkdir } from 'fs/promises'
import { P, ttsLang } from '../project.mjs'
import { synth, VOICE, VOICE_SIG } from '../tts.mjs'

const clip = process.argv[2]
if (!clip) { console.log('用法: node tts.mjs <影片資料夾名稱> [語音名稱]'); process.exit(1) }
const lang = ttsLang(clip.split('_').pop())
const voice = process.argv[3] || VOICE.voice
const dir = path.join(P.work, 'video', clip)
const lines = (await readFile(path.join(dir, 'narration.txt'), 'utf-8')).split(/\r?\n/).filter(Boolean)
await mkdir(path.join(dir, 'audio'), { recursive: true })

for (let i = 0; i < lines.length; i++) {
  const buf = await synth(lines[i], lang, voice)
  await writeFile(path.join(dir, 'audio', String(i).padStart(2, '0') + '.mp3'), buf)
  console.log(`${i} ${(buf.length / 1024).toFixed(0)} KB  ${lines[i].slice(0, 20)}`)
}
await writeFile(path.join(dir, 'audio', 'voice.txt'), VOICE_SIG, 'utf-8')
console.log('完成。重新執行錄影腳本，畫面會依配音長度重新對時。')
