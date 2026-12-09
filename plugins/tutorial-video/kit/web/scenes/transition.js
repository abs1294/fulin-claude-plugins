// 實拍那一段，幕與幕之間的轉場。none：不加（預設）；wipe：一塊主色的色塊從左掃到右，中間帶出下一幕的標籤
// 轉場是疊在系統視窗上面的一層，不會多佔時間：在下一幕開始前 before 秒出現、開始後 after 秒消失，
// 所以最滿的那一刻要對在換幕的那一格（lt = 0），把畫面切換的那一下蓋住。
// packaging 裡某幾幕寫 cut: true 時只在那幾幕前面加；都沒寫就每一幕前面都加（第一幕除外）
// 場景模組：這個檔同時給包裝頁面和產生影片的程式載入，最外層只能做 TV.register 和宣告
function trWipe(lt, i) {
  const M = TV.scenes.transition.wipe.meta, p = seg(lt, -M.before, M.after)
  const a = io(seg(p, 0, 0.44)), b = io(seg(p, 0.56, 1)) // a 是色塊右緣掃到哪裡、b 是左緣跟到哪裡
  $('tw-band').style.cssText = `left:${WIN[0] + WIN[2] * b}px;top:${WIN[1]}px;width:${WIN[2] * (a - b)}px;height:${WIN[3]}px`
  const tag = $('tw-tag'); tag.textContent = D.scenes[i].tag
  tag.style.left = WIN[0] + 'px'; tag.style.top = WIN[1] + 'px'; tag.style.width = WIN[2] + 'px'; tag.style.height = WIN[3] + 'px'
  tag.style.opacity = seg(p, 0.3, 0.44) * (1 - seg(p, 0.56, 0.7))
}
TV.register('transition', 'none', { meta: { before: 0, after: 0 }, css: '', html: '', render: null })
TV.register('transition', 'wipe', {
  // before：換幕前幾秒開始；after：換幕後幾秒結束
  meta: { before: 0.4, after: 0.5 },
  css: `#tw-band{position:absolute;background:var(--t-primary);border-radius:18px}
#tw-tag{position:absolute;display:flex;align-items:center;justify-content:center;color:#fff;font-size:72px;font-weight:900;letter-spacing:6px;opacity:0}`,
  html: `<div id="tw-band"></div><div id="tw-tag"></div>`,
  render: (lt, i) => trWipe(lt, i),
})
