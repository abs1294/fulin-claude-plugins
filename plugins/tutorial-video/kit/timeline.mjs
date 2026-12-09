// 一集影片的時間軸：讀錄影留下的每一幕時間，算出集數標題、流程圖卡、實拍、本集重點、天色變暗各從幾秒開始。
// 包裝（package）和算 YouTube 章節（chapters）都用這裡，兩邊的時間才會一致
import path from 'path'
import { readFile } from 'fs/promises'
import { pathToFileURL } from 'url'
import { createRequire } from 'module'
import { P } from './project.mjs'

export const FPS = 25

// 場景模組：內容段有四個可以換的位置（cover 集數標題、flow 流程圖卡、recap 本集重點、night 結尾），
// 每個位置用哪一種場景由設定檔的 style 決定，沒寫就用內建的預設。時間參數都從場景的 meta 來，這裡不寫死。
// 專案自己寫的場景列在設定檔的 scenes（檔案路徑），這裡和包裝頁面都會載入
const require = createRequire(import.meta.url)
require('./web/scenes.js')
for (const f of ['cover', 'flow', 'main', 'recap', 'night', 'transition', 'extra', 'concert']) require(`./web/scenes/${f}.js`)
for (const f of P.scenes || []) require(path.resolve(P.root, f))
// 舊的寫法 brand.introAct: 'wave' 等於 style: { cover: 'wave' }
const WANT = { ...(P.brand.introAct === 'wave' ? { cover: 'wave' } : {}), ...(P.style || {}) }
export const SCENES = globalThis.TV.pick(WANT)
// 固定片頭與片尾各用哪一個場景（style 的 intro、outro）
export const BUMPERS = globalThis.TV.pick(WANT, ['intro', 'outro'])
export const STYLE = Object.fromEntries(Object.entries({ ...SCENES, ...BUMPERS }).map(([slot, m]) => [slot, m.name]))
// 集數標題的開場小戲（沒有就是 null）與各段配音前空多久才開口
export const ACT = SCENES.cover.meta.act || null
export const LEAD = { intro: SCENES.cover.meta.lead, flow: SCENES.flow.meta.lead, recap: SCENES.recap.meta.lead, outro: 0.7 }
// 結尾（天色變暗）的秒數；有下集預告（packaging 那一集寫 next）時多停 NEXT 秒把預告的字放出來
export const NIGHT = SCENES.night.meta.dur
export const NEXT = SCENES.night.meta.next || 0
// 段落開關：opening 片頭、cover 集數標題、flow 流程圖卡、recap 本集重點、ending 片尾。
// 設定檔的 segments 是整個專案的預設，packaging 那一集的 segments 可以再蓋掉；沒寫的都是開
export const segmentsOf = (meta) => ({ opening: true, cover: true, flow: true, recap: true, ending: true, ...(P.segments || {}), ...((meta && meta.segments) || {}) })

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
    // 配音檔一律到這一段自己的 audio 資料夾找：錄影時記下的是完整路徑，專案資料夾搬過位置或換一台電腦就會失效
    for (const c of j.cues) cues.push({ ...c, start: c.start + shift, audio: c.audio ? path.join(pdir, 'audio', path.basename(c.audio.replace(/\\/g, '/'))) : null })
    for (const z of j.zooms || []) zooms.push({ ...z, a: z.a + shift, b: z.b + shift })
    total += j.total - cut
  }
  if (cues.length !== meta.scenes.length) throw new Error(`幕數不一致：旁白 ${cues.length} 幕，包裝內容 ${meta.scenes.length} 幕`)
  return { meta, common, dir, raws, cues, zooms, total, seg: segmentsOf(meta) }
}

// 加進來的新段落：packaging 那一集寫 extras: [{ after: 'main', scene: 'note', say: '旁白', … }]
//   after 是接在哪一段後面（cover、flow、main、recap，沒寫是 main）、scene 是 extra 這個位置的場景名稱，其餘欄位交給場景用
export function extrasOf(meta) {
  return (meta.extras || []).map((x, i) => {
    const mod = (globalThis.TV.scenes.extra || {})[x.scene]
    if (!mod) throw new Error(`沒有這個場景：extra 的 ${x.scene}，可用的有 ${Object.keys(globalThis.TV.scenes.extra || {}).join('、')}`)
    if (!['cover', 'flow', 'main', 'recap'].includes(x.after || 'main')) throw new Error(`extras 的 after 只能寫 cover、flow、main、recap：${x.after}`)
    return { ...x, after: x.after || 'main', i, meta: mod.meta || {} }
  })
}

// extra：各段配音的秒數 { intro, flow, recap, x: [新段落各自的秒數] }；關掉的段落長度是 0
// 回傳的 at 是各段開始的秒數（cover、flow、main、recap、night），extras 是新段落（含 start、dur）
export function timeline(ep, extra) {
  const off = Math.max(0, ep.cues[0].start - 1.3) // 實拍開頭等頁面載入的空白不要
  const dur = {
    intro: ep.seg.cover ? Math.max(SCENES.cover.meta.minDur, LEAD.intro + extra.intro + SCENES.cover.meta.tail) : 0,
    flow: ep.seg.flow ? Math.max(SCENES.flow.meta.minDur, LEAD.flow + extra.flow + SCENES.flow.meta.tail) : 0,
    main: ep.total - off,
    recap: ep.seg.recap ? Math.max(SCENES.recap.meta.minDur, LEAD.recap + extra.recap + SCENES.recap.meta.tail) : 0,
    outro: NIGHT + (ep.meta.next ? NEXT : 0),
  }
  // 照順序排：集數標題 → 流程圖卡 → 實拍 → 本集重點 → 結尾，新段落插在指定的那一段後面
  const XS = extrasOf(ep.meta), at = {}, extras = []
  let t = 0
  const put = (after) => { for (const x of XS) if (x.after === after) {
    const m = x.meta, lead = m.lead ?? 1, voice = (extra.x || [])[x.i] || 0, d = Math.max(m.minDur ?? 5, lead + voice + (m.tail ?? 1.4))
    const { meta: _m, ...rest } = x
    extras.push({ ...rest, start: t, dur: d, lead, voice }); t += d } }
  at.cover = t; t += dur.intro; put('cover')
  at.flow = t; t += dur.flow; put('flow')
  at.main = t; t += dur.main; const T1 = t; put('main')
  at.recap = t; t += dur.recap; put('recap')
  at.night = t
  // T0 實拍開始、T1 實拍結束、T2 結尾（天色變暗）開始
  const T0 = at.main, T2 = at.night, DUR = T2 + dur.outro
  const scenes = ep.cues.map((c, i) => ({
    start: c.start - off,
    end: i + 1 < ep.cues.length ? ep.cues[i + 1].start - off : dur.main,
    tag: ep.meta.scenes[i].tag,
  }))
  return { off, dur, at, extras, T0, T1, T2, DUR, scenes }
}
