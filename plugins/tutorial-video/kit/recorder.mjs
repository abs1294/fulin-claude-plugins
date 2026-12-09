// 錄影的共用函式：畫出游標、平滑移動與點擊、局部放大、依旁白長度控制每一幕的停留時間、輸出字幕與 mp4。
// 登入方式、網址、介面用語對照由專案的 tutorial.config.mjs 提供（open、base、tidy、i18n）
import path from 'path'
import { mkdir, writeFile, rename, access } from 'fs/promises'
import { execFileSync } from 'child_process'
import { P, FFMPEG, FFPROBE } from './project.mjs'

export { FFMPEG, FFPROBE }
const SIZE = P.recordSize
const tidy = (page) => P.tidy(page)
const exists = (p) => access(p).then(() => true, () => false)

// 沒有配音檔時，用字數估計旁白長度（每秒約 4.2 個字；英文每秒約 15 個字元）
export function estimate(text, lang) {
  const n = text.replace(/[，。、：；！？\s,.:;!?]/g, '').length
  return Math.max(2.2, lang === 'en' ? n / 15 : n / 4.2)
}

export function audioDuration(file) {
  const out = execFileSync(FFPROBE, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', file], { encoding: 'utf8' })
  return parseFloat(out)
}

// 在頁面上畫一個跟著滑鼠走的游標，點擊時有一圈提示
const CURSOR_JS = () => {
  // 系統用 iframe 開彈出視窗時，每個 frame 都會跑到這段。只在最外層畫游標，iframe 裡不畫，
  // 把滑鼠位置一層一層往上轉（用 postMessage，跨網域的 iframe 也可以），畫面上永遠只有一個游標
  const fromChild = (e) => {
    const d = e.data
    if (!d || !d.__cur) return null
    const f = Array.from(document.querySelectorAll('iframe')).find((x) => x.contentWindow === e.source)
    if (!f) return null
    // 鏡頭放大時 iframe 跟著縮放，裡面的座標要乘上倍率
    const r = f.getBoundingClientRect(), k = f.offsetWidth ? r.width / f.offsetWidth : 1
    return { type: d.__cur, x: r.left + (f.clientLeft + d.x) * k, y: r.top + (f.clientTop + d.y) * k }
  }
  if (window !== window.top) {
    const up = (type, x, y) => window.parent.postMessage({ __cur: type, x, y }, '*')
    window.addEventListener('mousemove', (e) => up('move', e.clientX, e.clientY), true)
    window.addEventListener('mousedown', (e) => up('down', e.clientX, e.clientY), true)
    window.addEventListener('message', (e) => { const p = fromChild(e); if (p) up(p.type, p.x, p.y) })
    return
  }
  const make = () => {
    if (document.getElementById('__cur')) return
    const c = document.createElement('div')
    c.id = '__cur'
    // 橘色圓環加深藍外框，再加箭頭；淺色或黃色的頁面上也看得清楚。圓環中間只上一層很淡的顏色，才不會蓋住底下的字。掛在 html 底下
    c.innerHTML = '<div id="__halo" style="position:absolute;left:-36px;top:-36px;width:72px;height:72px;border-radius:50%;background:rgba(255,160,0,.13);border:5px solid #FF8A00;box-shadow:0 0 0 2.5px #12355B,0 0 18px 6px rgba(255,138,0,.55);transition:transform .15s ease-out,background .15s"></div>' +
      '<svg style="position:absolute;left:-4px;top:-3px" width="38" height="38" viewBox="0 0 24 24"><path d="M4 2l15 9-6.5 1.6L9.8 19z" fill="#111" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>'
    Object.assign(c.style, { position: 'fixed', left: '0', top: '0', width: '0', height: '0', zIndex: 2147483647, pointerEvents: 'none', transform: 'translate(-200px,-200px)' })
    document.documentElement.appendChild(c)
    const pos = JSON.parse(sessionStorage.getItem('__curpos') || 'null')
    if (pos) c.style.transform = `translate(${pos.x}px,${pos.y}px)`
    const move = (x, y) => {
      c.style.transform = `translate(${x}px,${y}px)`
      sessionStorage.setItem('__curpos', JSON.stringify({ x, y }))
    }
    const press = (x, y) => {
      const halo = document.getElementById('__halo')
      if (halo) { halo.style.transform = 'scale(.6)'; halo.style.background = 'rgba(255,120,0,.9)'; setTimeout(() => { halo.style.transform = 'scale(1)'; halo.style.background = 'rgba(255,160,0,.13)' }, 240) }
      for (const delay of [0, 160]) {
        const r = document.createElement('div')
        Object.assign(r.style, { position: 'fixed', left: x - 36 + 'px', top: y - 36 + 'px', width: '72px', height: '72px', borderRadius: '50%', border: '6px solid #FF8A00', boxShadow: '0 0 0 2px #12355B', background: 'rgba(255,160,0,.22)', zIndex: 2147483646, pointerEvents: 'none', opacity: '1', transition: 'transform .7s ease-out, opacity .7s ease-out' })
        setTimeout(() => { document.documentElement.appendChild(r); requestAnimationFrame(() => requestAnimationFrame(() => { r.style.transform = 'scale(2.6)'; r.style.opacity = '0' })); setTimeout(() => r.remove(), 800) }, delay)
      }
    }
    window.addEventListener('mousemove', (e) => move(e.clientX, e.clientY), true)
    window.addEventListener('mousedown', (e) => press(e.clientX, e.clientY), true)
    window.addEventListener('message', (e) => { const p = fromChild(e); if (!p) return; if (p.type === 'move') move(p.x, p.y); else press(p.x, p.y) })
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', make); else make()
}

// 影片裡的視窗比實際螢幕小，字可能太小：設定 fontPx 時把網頁的根字級改成這個大小（用 rem 排版的系統才有效）。
// 只作用在 http 開頭的頁面，不動本機的仿造畫面（例如仿郵件）
const FONT_JS = (px) => {
  if (!location.protocol.startsWith('http')) return
  const set = () => { if (document.documentElement) document.documentElement.style.fontSize = px + 'px' }
  set(); document.addEventListener('DOMContentLoaded', set)
}
export const FONT_PX = P.fontPx

// 多語版本：劇本用中文介面上的字找按鈕、打字，錄其他語言時換成那個語言介面上的字。
// 對照表由專案提供：i18n.tables[語言] = { ui: {中文: 外文}, swap: {不含中文的字串: 換成}, typed: {打進去的整串字: 換成}, warn: true }
// ui 比對時長的先換；warn 為 true 時，換完還有中文就印出來，方便補對照表
const CJK = /[\u4e00-\u9fff]/
function translator(lang) {
  const T = P.i18n && P.i18n.tables && P.i18n.tables[lang]
  if (!T) return (s) => s
  const UI = T.ui || {}, SWAP = T.swap || {}, TYPED = T.typed || {}
  const keys = Object.keys(UI).sort((a, b) => b.length - a.length)
  const swaps = Object.keys(SWAP).sort((a, b) => b.length - a.length)
  return (s, typed = false) => {
    if (typeof s !== 'string') return s
    if (typed && s in TYPED) return TYPED[s]
    let o = s
    for (const k of swaps) if (o.includes(k)) o = o.split(k).join(SWAP[k])
    if (!CJK.test(o)) return o
    for (const k of keys) if (o.includes(k)) o = o.split(k).join(UI[k])
    if (T.warn && CJK.test(o)) console.log(`  沒有${lang}對照:`, o)
    return o
  }
}
// 系統的語言選項存在瀏覽器的 localStorage 時，在頁面載入前先設好（i18n.storageKey 是那個鍵的名稱）
const LANG_JS = ([key, locale]) => { try { if (location.protocol.startsWith('http')) localStorage.setItem(key, locale) } catch (e) { /* 本機檔案不用設 */ } }

// 把一個瀏覽器頁面切成指定語言的介面，並讓之後用中文字找元素、打字、開網址的動作自動換成那個語言（拍手冊截圖也可以用）
export async function localize(context, page, lang) {
  const tr = translator(lang)
  if (lang === 'zh' || !(P.i18n && P.i18n.tables && P.i18n.tables[lang])) return tr
  if (P.i18n.storageKey) await context.addInitScript(LANG_JS, [P.i18n.storageKey, (P.langs[lang] || {}).locale || lang])
  const loc = page.locator.bind(page); page.locator = (sel, o) => loc(tr(sel), o)
  const kt = page.keyboard.type.bind(page.keyboard); page.keyboard.type = (t, o) => kt(tr(t, true), o)
  const go = page.goto.bind(page); page.goto = (u, o) => go(tr(u), o)
  // 由某個元素往下找、直接填值、用文字篩選，也一樣換字
  const L = Object.getPrototypeOf(loc('body'))
  if (!L.__localized) {
    const l2 = L.locator, f2 = L.fill, fl = L.filter
    L.locator = function (sel, o) { return l2.call(this, typeof sel === 'string' ? tr(sel) : sel, o) }
    L.fill = function (v, o) { return f2.call(this, tr(v, true), o) }
    L.filter = function (o) { return fl.call(this, o && typeof o.hasText === 'string' ? { ...o, hasText: tr(o.hasText) } : o) }
    L.__localized = true
  }
  return tr
}

export async function studio(alias, clip, lang = 'zh') {
  const dir = path.join(P.work, 'video', clip + '_' + lang)
  await mkdir(path.join(dir, 'raw'), { recursive: true })
  if (!P.open) throw new Error('tutorial.config.mjs 沒有 open(帳號, 選項)：錄影要用它開瀏覽器並登入')
  // 第三個參數是語言，專案的 open 需要依語言調整瀏覽器設定時可以用
  const s = await P.open(alias, { viewport: SIZE, scale: 1, recordVideo: { dir: path.join(dir, 'raw'), size: SIZE } }, lang)
  const { page, context } = s
  await context.addInitScript(CURSOR_JS)
  if (FONT_PX) await context.addInitScript(FONT_JS, FONT_PX)
  const tr = await localize(context, page, lang)
  const t0 = Date.now()
  const now = () => (Date.now() - t0) / 1000
  let mx = 800, my = 450
  const cues = []
  const wait = (ms) => page.waitForTimeout(ms)

  // 鏡頭。把 body 放大並平移，讓目標靠近畫面中央；cam 記錄目前的倍率與位移
  let cam = { s: 1, tx: 0, ty: 0 }
  const toLoc = (target) => (typeof target === 'string' ? page.locator(target).first() : target)
  async function focus(target, scale = 1.5) {
    let cx, cy
    if (typeof target === 'object' && 'x' in target) { cx = target.x; cy = target.y } else {
      const loc = toLoc(target)
      await loc.scrollIntoViewIfNeeded({ timeout: 8000 }).catch(() => {})
      const r = await loc.boundingBox()
      if (!r) throw new Error('找不到元素: ' + target)
      cx = r.x + r.width / 2; cy = r.y + r.height / 2
    }
    const next = await page.evaluate(({ cx, cy, cam, scale, W, H }) => {
      const body = document.body
      const b = body.getBoundingClientRect()
      const b0x = b.left - cam.tx, b0y = b.top - cam.ty
      const bw = b.width / cam.s, bh = Math.max(b.height / cam.s, H)
      const px = (cx - b0x - cam.tx) / cam.s, py = (cy - b0y - cam.ty) / cam.s
      const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v))
      const tx = clamp(W / 2 - b0x - px * scale, W - b0x - bw * scale, -b0x)
      const ty = clamp(H * 0.46 - b0y - py * scale, H - b0y - bh * scale, -b0y)
      document.documentElement.style.overflow = 'hidden'
      body.style.transformOrigin = '0 0'
      body.style.transition = 'transform .75s cubic-bezier(.45,.05,.25,1)'
      body.style.transform = `translate(${tx}px,${ty}px) scale(${scale})`
      // 回傳目標點在放大後的畫面位置，用座標指定目標時要靠它找回原本那一點
      return { s: scale, tx, ty, vx: b0x + tx + px * scale, vy: b0y + ty + py * scale }
    }, { cx, cy, cam, scale, W: SIZE.width, H: SIZE.height })
    const moved = Math.abs(next.s - cam.s) > 0.01 || Math.hypot(next.tx - cam.tx, next.ty - cam.ty) > 4
    cam = { s: next.s, tx: next.tx, ty: next.ty }
    if (moved) await wait(850)
    return { x: next.vx, y: next.vy }
  }
  async function wide() {
    if (cam.s === 1 && cam.tx === 0 && cam.ty === 0) return
    await page.evaluate(() => {
      const body = document.body
      body.style.transition = 'transform .7s cubic-bezier(.45,.05,.25,1)'
      body.style.transform = 'translate(0px,0px) scale(1)'
      setTimeout(() => { body.style.transform = ''; body.style.transition = ''; document.documentElement.style.overflow = '' }, 720)
    }).catch(() => {})
    cam = { s: 1, tx: 0, ty: 0 }
    await wait(800)
  }

  // 重點框：在目標外面畫一個橘色的框，停一下再淡出。用在這一幕最重要的那顆按鈕或那一格
  async function mark(target, ms = 2200) {
    const b = await toLoc(target).boundingBox().catch(() => null)
    if (!b) return
    await page.evaluate(({ b, ms }) => {
      const m = document.createElement('div'); const pad = 7
      Object.assign(m.style, { position: 'fixed', left: b.x - pad + 'px', top: b.y - pad + 'px', width: b.width + pad * 2 + 'px', height: b.height + pad * 2 + 'px', border: '4px solid #FF8A00', borderRadius: '10px', boxShadow: '0 0 0 2px #12355B, 0 0 16px 4px rgba(255,138,0,.6)', zIndex: 2147483645, pointerEvents: 'none', opacity: '0', transform: 'scale(1.3)', transition: 'opacity .25s ease-out, transform .35s ease-out' })
      document.documentElement.appendChild(m)
      requestAnimationFrame(() => requestAnimationFrame(() => { m.style.opacity = '1'; m.style.transform = 'scale(1)' }))
      setTimeout(() => { m.style.opacity = '0' }, ms); setTimeout(() => m.remove(), ms + 300)
    }, { b, ms })
  }
  // 後製放大：錄影時畫面不動，只記下「從什麼時候開始、以哪一點為中心、放大幾倍」，包裝時才把畫面推近。
  // 所以下拉選單、浮動視窗的位置不會跑掉。一幕最多用一次，幕結束時自動拉回
  const zooms = []
  let openZoom = null
  const closeZoom = () => { if (openZoom) { openZoom.b = now(); zooms.push(openZoom); openZoom = null } }
  async function zoom(target, s = 1.35) {
    let cx, cy
    if (typeof target === 'object' && 'x' in target) { cx = target.x; cy = target.y } else {
      const loc = toLoc(target)
      // 先把目標捲到畫面中間，推近時才不會貼在邊緣被切掉
      await loc.evaluate((el) => el.scrollIntoView({ block: 'center', inline: 'nearest' })).catch(() => {})
      await wait(350)
      const b = await loc.boundingBox()
      if (!b) throw new Error('找不到元素: ' + target)
      cx = b.x + b.width / 2; cy = b.y + b.height / 2
    }
    closeZoom()
    openZoom = { a: now(), cx: cx / SIZE.width, cy: cy / SIZE.height, s }
    await wait(900)
  }
  async function unzoom() { if (!openZoom) return; await wait(850); closeZoom() }

  async function moveTo(target, opts = {}) {
    if (opts.zoom) { const at = await focus(target, opts.zoom === true ? 1.5 : opts.zoom); if (typeof target === 'object' && 'x' in target) target = at }
    let x, y
    if (typeof target === 'object' && 'x' in target) { x = target.x; y = target.y } else {
      const loc = typeof target === 'string' ? page.locator(target).first() : target
      await loc.scrollIntoViewIfNeeded({ timeout: 8000 }).catch(() => {})
      const b = await loc.boundingBox()
      if (!b) throw new Error('找不到元素: ' + target)
      // 有重點框的目標，游標停在右下角，不擋住上面的字
      x = b.x + b.width * (opts.fx ?? (opts.mark ? 0.82 : 0.5)); y = b.y + b.height * (opts.fy ?? (opts.mark ? 0.8 : 0.5))
    }
    const dist = Math.hypot(x - mx, y - my)
    const steps = Math.max(12, Math.round(dist / 14))
    await page.mouse.move(x, y, { steps })
    mx = x; my = y
    if (opts.mark && !(typeof target === 'object' && 'x' in target)) await mark(target, opts.mark === true ? 2200 : opts.mark)
    await wait(opts.pause ?? (opts.mark ? 900 : 350))
  }
  // 點擊預設不推鏡頭：鏡頭一直放大縮小會讓人跟不上。需要看清楚的段落，在那一幕開頭用 focus 放大一次並維持到段落結束
  async function click(target, opts = {}) {
    await moveTo(target, { ...opts, zoom: opts.zoom ?? false })
    await page.mouse.click(mx, my, { button: opts.button || 'left' })
    await wait(opts.after ?? 900)
  }
  async function type(target, text, opts = {}) {
    await click(target, { after: 250, zoom: opts.zoom })
    if (opts.clear) { await page.keyboard.press('Control+A'); await page.keyboard.press('Delete') }
    await page.keyboard.type(text, { delay: opts.delay ?? 90 })
    await wait(opts.after ?? 500)
  }
  async function goto(url, ms = 2500) {
    await page.goto((P.base || '') + url, { waitUntil: 'networkidle', timeout: 45000 }).catch(() => {})
    cam = { s: 1, tx: 0, ty: 0 }
    await wait(ms); await tidy(page)
  }
  // 一幕：先記下旁白開始的時間，執行動作，動作比旁白短就補足停留
  async function scene(text, run, opts = {}) {
    if (!opts.keep) await wide()
    const idx = cues.length
    const audio = path.join(dir, 'audio', String(idx).padStart(2, '0') + '.mp3')
    const dur = (await exists(audio)) ? audioDuration(audio) : estimate(text, lang)
    const start = (Date.now() - t0) / 1000
    cues.push({ idx, start, dur, text, audio: (await exists(audio)) ? audio : null })
    console.log(`  [${idx}] ${start.toFixed(1)}s  旁白 ${dur.toFixed(1)}s  ${text.slice(0, 24)}`)
    if (run) await run()
    const spent = (Date.now() - t0) / 1000 - start
    const need = dur + 0.6
    if (spent < need) await wait((need - spent) * 1000)
    await unzoom()
  }

  async function finish() {
    await wide(); await wait(800)
    const total = (Date.now() - t0) / 1000
    const video = page.video()
    await context.close(); await s.browser.close()
    const raw = path.join(dir, 'raw.webm')
    await rename(await video.path(), raw)
    await writeFile(path.join(dir, 'cues.json'), JSON.stringify({ total, cues, zooms }, null, 2), 'utf-8')
    await writeFile(path.join(dir, 'narration.txt'), cues.map((c) => c.text).join('\n'), 'utf-8')
    await writeFile(path.join(dir, 'subs.srt'), toSrt(cues, lang), 'utf-8')
    return { dir, raw, total, cues }
  }
  return { page, wait, moveTo, click, type, goto, scene, finish, focus, wide, mark, zoom, unzoom, dir }
}

const ts = (t) => {
  const ms = Math.round(t * 1000); const h = Math.floor(ms / 3600000), m = Math.floor(ms / 60000) % 60, s = Math.floor(ms / 1000) % 60
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms % 1000).padStart(3, '0')}`
}
// 把一幕的旁白依標點切成短句，照字數比例分配時間
function toSrt(cues, lang) {
  const out = []; let n = 1
  for (const c of cues) {
    const parts = lang === 'en'
      ? c.text.match(/[^.!?]+[.!?]?/g).map((x) => x.trim()).filter(Boolean)
      : c.text.split(/(?<=[。！？；])|(?<=，)(?=.{9,})/).map((x) => x.trim()).filter(Boolean)
    const merged = []
    for (const p of parts) { if (lang !== 'en' && merged.length && (merged[merged.length - 1] + p).length <= 22) merged[merged.length - 1] += p; else merged.push(p) }
    const totalLen = merged.reduce((a, p) => a + p.length, 0)
    let t = c.start
    for (const p of merged) {
      const d = c.dur * (p.length / totalLen)
      // 字幕慣例：句尾不留標點，句中的逗號改成空白
      out.push(`${n++}\n${ts(t)} --> ${ts(t + d)}\n${p.replace(/[，。；]$/, '').replace(/[，、]/g, ' ')}\n`)
      t += d
    }
  }
  return out.join('\n')
}

// 把錄好的畫面、字幕與配音（有的話）合成 mp4
export async function compose({ dir, raw, total, cues }, outFile, title) {
  const args = ['-y', '-loglevel', 'error', '-i', 'raw.webm']
  const withAudio = cues.filter((c) => c.audio)
  for (const c of withAudio) args.push('-i', path.relative(dir, c.audio))
  const font = "FontName=" + (process.platform === 'darwin' ? 'PingFang TC' : 'Microsoft JhengHei') + ",FontSize=15,PrimaryColour=&H00FFFFFF,OutlineColour=&H90000000,BorderStyle=3,Outline=3,Shadow=0,MarginV=14"
  let fc = `[0:v]subtitles=subs.srt:force_style='${font}',format=yuv420p[v]`
  if (withAudio.length) {
    fc += ';' + withAudio.map((c, i) => `[${i + 1}:a]adelay=${Math.round(c.start * 1000)}:all=1[a${i}]`).join(';')
    fc += ';' + withAudio.map((_, i) => `[a${i}]`).join('') + `amix=inputs=${withAudio.length}:normalize=0[a]`
  }
  args.push('-filter_complex', fc, '-map', '[v]')
  if (withAudio.length) args.push('-map', '[a]', '-c:a', 'aac', '-b:a', '128k')
  args.push('-t', total.toFixed(2), '-c:v', 'libx264', '-preset', 'medium', '-crf', '21', '-r', '25', '-movflags', '+faststart')
  if (title) args.push('-metadata', 'title=' + title)
  args.push(outFile)
  execFileSync(FFMPEG, args, { cwd: dir, stdio: 'inherit' })
  return outFile
}
