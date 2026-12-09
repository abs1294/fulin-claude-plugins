// 算出成品影片的 YouTube 章節（說明欄裡「0:00 開場」那種時間標記），貼到 YouTube 說明的最後面就會分段
// 用法（在專案的工具資料夾，影片要先包裝過）: node <工具>/kit/cli/chapters.mjs <名稱|all> [語言]
// 章節怎麼分：packaging 的那一集寫 chapters: [[從第幾幕開始, '標題'], ...]；沒寫就一幕一個章節。
// 開場、流程圖卡、本集重點三個章節的名稱可以在 packaging 的 common.chapterLabels 改。
// YouTube 的規則：第一個是 0:00、至少三個、每個至少 10 秒；不到 10 秒的章節會併進前一個，並印出提醒
import path from 'path'
import { execFileSync } from 'child_process'
import { existsSync } from 'fs'
import { P, FFPROBE, langOf } from '../project.mjs'
import { loadEpisode, timeline, packaging } from '../timeline.mjs'

const LABELS = {
  zh: { head: '章節', intro: '開場', flow: '流程簡介', recap: '本集重點' },
  en: { head: 'Chapters', intro: 'Intro', flow: 'Overview', recap: 'Key points' },
  ja: { head: 'チャプター', intro: 'オープニング', flow: '流れの紹介', recap: '今回のポイント' },
}
const probe = (f) => Number(execFileSync(FFPROBE, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', f]).toString().trim())
const ts = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`

const which = process.argv[2]
const lang = langOf(process.argv[3])
if (!which) { console.log('用法: node chapters.mjs <名稱|all> [語言]'); process.exit(1) }
const { common, clips } = await packaging(lang)
const L = { ...(LABELS[lang] || LABELS.zh), ...(common.chapterLabels || {}) }
const introFile = path.join(P.bumperDir, `intro_${lang}.mp4`)

for (const clip of which === 'all' ? Object.keys(clips) : [which]) {
  const ep = await loadEpisode(clip, lang)
  // 有片頭的集數，章節時間要加上片頭長度
  if (ep.seg.opening && !existsSync(introFile)) { console.log('找不到片頭，章節時間要加上片頭長度：', introFile); process.exit(1) }
  const introLen = ep.seg.opening ? probe(introFile) : 0
  const x = (k) => probe(path.join(ep.dir, 'audio', `x_${k}.mp3`))
  const tl = timeline(ep, { intro: x('intro'), flow: ep.seg.flow ? x('flow') : 0, recap: ep.seg.recap ? x('recap') : 0 })
  const at = (t) => introLen + t
  const groups = ep.meta.chapters || tl.scenes.map((s, i) => [i, s.tag])
  let list = [[0, L.intro], ...(ep.seg.flow ? [[at(tl.dur.intro), L.flow]] : []), ...groups.map(([i, title]) => [at(tl.T0 + tl.scenes[i].start), title]), ...(ep.seg.recap ? [[at(tl.T1), L.recap]] : [])]
  const finalFile = path.join(P.videoDir(lang), ep.meta.file + '.mp4')
  const end = existsSync(finalFile) ? probe(finalFile) : at(tl.DUR) + (ep.seg.ending ? 18 : 0)
  // 不到 10 秒的章節併進前一個
  const merged = []
  list.forEach(([t, title], i) => {
    const next = i + 1 < list.length ? list[i + 1][0] : end
    if (merged.length && next - t < 10) { console.log(`  （${ep.meta.file}：「${title}」只有 ${(next - t).toFixed(0)} 秒，併進「${merged[merged.length - 1][1]}」）`); return }
    merged.push([t, title])
  })
  list = merged
  console.log(`== ${ep.meta.file}`)
  console.log(L.head)
  for (const [t, title] of list) console.log(`${ts(Math.floor(t))} ${title}`)
  console.log()
}
