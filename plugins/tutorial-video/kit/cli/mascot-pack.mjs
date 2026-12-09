// 輸出大橘素材包：表情動作總覽圖、每個動作的去背 png 與 svg、動作輪播的預覽影片。帽子上的字照專案設定
// 用法（在專案的工具資料夾）: node <工具>/kit/cli/mascot-pack.mjs [--sheet-only]，輸出到設定的 mascotDir
import path from 'path'
import { spawn } from 'child_process'
import { pathToFileURL } from 'url'
import { mkdir, rename, writeFile } from 'fs/promises'
import { P, WEB, FFMPEG, chromium } from '../project.mjs'

const out = P.mascotDir
await mkdir(out, { recursive: true })
const url = pathToFileURL(path.join(WEB, 'mascot2-sheet.html')).href + '?hat=' + encodeURIComponent(P.brand.hat) + '&hatStyle=' + encodeURIComponent(P.brand.hatStyle) + '&hatColor=' + encodeURIComponent(P.brand.hatColor || '')
const browser = await chromium.launch()
const sheet = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1.5 })
await sheet.goto(url)
await sheet.screenshot({ path: path.join(out, '大橘_表情動作總覽.png'), fullPage: true })
console.log('總覽圖完成')

// 每個動作各一張去背 PNG 與一個 SVG，檔名「編號_動作名稱」
{
  const list = await sheet.evaluate(() => [...TEACH, ...FUN, ...SIGN].map((k) => [k, Mascot2.POSES[k].label]))
  await mkdir(path.join(out, 'png'), { recursive: true }); await mkdir(path.join(out, 'svg'), { recursive: true })
  const one = await browser.newPage({ viewport: { width: 560, height: 600 } })
  await one.goto(url)
  await one.evaluate(() => { document.body.style.cssText = 'width:560px;padding:0;background:transparent'; document.body.innerHTML = '<div id="x" style="width:560px;height:600px;display:flex;align-items:flex-end;justify-content:center;padding-bottom:20px"></div>' })
  let n = 1
  for (const [k, label] of list) {
    const svg = await one.evaluate((k) => { const s = Mascot2.draw({ ...Mascot2.pose(k, 0.35, 9, false), size: 400 }); document.getElementById('x').innerHTML = s; return s }, k)
    const name = `${String(n++).padStart(2, '0')}_${label}`
    await one.screenshot({ path: path.join(out, 'png', name + '.png'), omitBackground: true })
    await writeFile(path.join(out, 'svg', name + '.svg'), svg.trim().replace(' style="overflow:visible"', ''), 'utf-8')
  }
  console.log('單張素材', list.length, '個')
}

if (!process.argv.includes('--sheet-only')) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } })
  await page.goto(url + '&play')
  const DUR = await page.evaluate(() => window.DUR)
  const FPS = 25
  const file = path.join(out, '大橘_動作預覽.mp4'), tmp = file.replace('.mp4', '.tmp.mp4')
  const ff = spawn(FFMPEG, ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(FPS), '-c:v', 'mjpeg', '-i', '-', '-c:v', 'libx264', '-crf', '20', '-preset', 'medium', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', tmp], { stdio: ['pipe', 'inherit', 'inherit'] })
  const done = new Promise((r) => ff.on('close', r))
  for (let k = 0; k < Math.round(DUR * FPS); k++) {
    await page.evaluate((x) => window.render(x), k / FPS)
    if (!ff.stdin.write(await page.screenshot({ type: 'jpeg', quality: 90 }))) await new Promise((r) => ff.stdin.once('drain', r))
  }
  ff.stdin.end()
  if ((await done) !== 0) { console.log('預覽影片失敗'); process.exit(1) }
  await rename(tmp, file)
  console.log('預覽影片完成', DUR.toFixed(1) + 's')
}
await browser.close()
