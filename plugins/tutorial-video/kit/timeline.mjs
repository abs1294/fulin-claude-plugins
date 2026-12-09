// 一集影片的時間軸：讀錄影留下的每一幕時間，算出集數標題、流程圖卡、實拍、本集重點、天色變暗各從幾秒開始。
// 包裝（package）和算 YouTube 章節（chapters）都用這裡，兩邊的時間才會一致
import path from 'path'
import { readFile } from 'fs/promises'
import { pathToFileURL } from 'url'
import { P } from './project.mjs'

export const FPS = 25
// 集數標題的開場小戲：大橘背對鏡頭修剪盆栽，剪三下（秒數），把剪刀放到窗台上（put 秒放手），再轉身，轉完才開口。
// 設定檔 brand.introAct 寫 'wave' 就不演，直接揮手打招呼
export const ACT = P.brand.introAct === 'wave' ? null : { snips: [1.6, 2.2, 2.8], put: 3.45, turn: 3.7, turnDur: 0.65 }
// 各段配音前空多久才開口（有開場小戲時，集數標題要等大橘轉過身來）
export const LEAD = { intro: ACT ? 4.75 : 1.2, flow: 0.8, recap: 1.3, outro: 0.7 }
// 本集重點之後天色變暗、月亮升起的秒數，接片尾
export const NIGHT = 2.6
// 有下集預告（packaging 那一集寫 next: '下一集的標題'）時，夜空多停這幾秒把預告的字放出來
export const NEXT = 2.4
// 段落開關：opening 片頭、flow 流程圖卡、recap 本集重點、ending 片尾。
// 設定檔的 segments 是整個專案的預設，packaging 那一集的 segments 可以再蓋掉；沒寫的都是開
export const segmentsOf = (meta) => ({ opening: true, flow: true, recap: true, ending: true, ...(P.segments || {}), ...((meta && meta.segments) || {}) })

// 專案的包裝內容：packaging-<語言>.mjs 匯出 common 與 clips（也可以在設定檔用 packaging(lang) 自己指定）
export async function packaging(lang) {
  if (P.packaging) return P.packaging(lang)
  return import(pathToFileURL(path.join(P.root, `packaging-${lang}.mjs`)).href)
}

// 讀一集的錄影資料。一集可以由幾段分開錄的實拍接起來（packaging 的 parts 列出各段的錄影名稱），
// 第二段起去掉開頭等頁面載入的空白，時間接在前一段後面
export async function loadEpisode(clip, lang) {
  const { common, clips } = await packaging(lang)
  const meta = clips[clip]
  if (!meta) throw new Error(`沒有這支影片的包裝內容: ${clip}，可用: ${Object.keys(clips).join(' ')}`)
  const partNames = meta.parts || [clip]
  const dir = path.join(P.work, 'video', `${partNames[0]}_${lang}`)
  const raws = [], cues = [], zooms = []
  let total = 0
  for (const name of partNames) {
    const pdir = path.join(P.work, 'video', `${name}_${lang}`)
    const j = JSON.parse(await readFile(path.join(pdir, 'cues.json'), 'utf-8'))
    const cut = raws.length ? Math.max(0, j.cues[0].start - 1.3) : 0
    const shift = total - cut
    raws.push({ file: path.join(pdir, 'raw.webm'), cut, len: j.total - cut })
    for (const c of j.cues) cues.push({ ...c, start: c.start + shift })
    for (const z of j.zooms || []) zooms.push({ ...z, a: z.a + shift, b: z.b + shift })
    total += j.total - cut
  }
  if (cues.length !== meta.scenes.length) throw new Error(`幕數不一致：旁白 ${cues.length} 幕，包裝內容 ${meta.scenes.length} 幕`)
  return { meta, common, dir, raws, cues, zooms, total, seg: segmentsOf(meta) }
}

// extra：集數標題、流程圖卡、本集重點三段配音的秒數 { intro, flow, recap }；關掉的段落長度是 0
export function timeline(ep, extra) {
  const off = Math.max(0, ep.cues[0].start - 1.3) // 實拍開頭等頁面載入的空白不要
  const dur = {
    intro: Math.max(6 + LEAD.intro - 1.2, LEAD.intro + extra.intro + 1.4),
    flow: ep.seg.flow ? Math.max(6.8, LEAD.flow + extra.flow + 1.4) : 0,
    main: ep.total - off,
    recap: ep.seg.recap ? Math.max(7, LEAD.recap + extra.recap + 1.8) : 0,
    outro: NIGHT + (ep.meta.next ? NEXT : 0),
  }
  const T0 = dur.intro + dur.flow, T1 = T0 + dur.main, T2 = T1 + dur.recap, DUR = T2 + dur.outro
  const scenes = ep.cues.map((c, i) => ({
    start: c.start - off,
    end: i + 1 < ep.cues.length ? ep.cues[i + 1].start - off : dur.main,
    tag: ep.meta.scenes[i].tag,
  }))
  return { off, dur, T0, T1, T2, DUR, scenes }
}
