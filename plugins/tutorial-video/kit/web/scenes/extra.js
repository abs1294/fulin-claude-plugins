// 加進來的新段落（extra）。note：一張說明卡，標題加幾行條列，大橘在旁邊講解
// 用法：packaging 那一集寫
//   extras: [{ after: 'main', scene: 'note', say: '旁白', heading: '注意事項', items: ['第一點', '第二點'], bubble: '記得喔！', chapter: '注意事項' }]
//   after 是接在哪一段後面（cover、flow、main、recap，沒寫是 main）；chapter 是 YouTube 章節的名稱（沒寫就不另外分章節）
// 這個位置的場景和別的位置有一點不同：同一集可以放好幾個，所以 setup(D, X)、render(t, X) 多一個 X，
//   X 是這一個新段落的資料：packaging 裡寫的欄位，加上 dur 這一段幾秒、lead 幾秒後開口、voice 旁白幾秒
// 場景模組：這個檔同時給包裝頁面和產生影片的程式載入，最外層只能做 TV.register 和宣告
function xNote(t, X) {
  const d = X.dur, n = (X.items || []).length
  $('xn-card').style.opacity = seg(t, 0, 0.4)
  $('xn-card').style.transform = `translateY(${(1 - oc(seg(t, 0, 0.5))) * 40}px)`
  // 條列照旁白的進度一行一行出現
  for (let i = 0; i < n; i++) { const at = X.lead + X.voice * i / n, p = seg(t, at, at + 0.35), li = $('xn-i' + i); li.style.opacity = p; li.style.transform = `translateX(${(1 - oc(p)) * 40}px)` }
  const mp = ob(seg(t, 0.3, 1.0))
  $('xn-cat').style.cssText = `left:1420px;top:${520 + (1 - mp) * 560}px;transform:scale(1.15);transform-origin:50% 0`
  cat('xn-cat', 'point', t, t)
  bub('xn-bub', X.bubble ? seg(t, 0.9, 1.2) * (1 - seg(t, d - 0.6, d - 0.3)) : 0, X.bubble || '', seg(t, 1.0, 2.0))
  $('xn-fade').style.opacity = seg(t, d - 0.4, d)
}
TV.register('extra', 'note', {
  // lead 幾秒後旁白才開口、minDur 這一段最短幾秒、tail 旁白講完再留幾秒
  meta: { lead: 1.0, minDur: 5, tail: 1.4 },
  css: `#xn-card{position:absolute;left:160px;top:120px;width:1180px;height:820px;background:#fff;border-radius:36px;box-shadow:0 24px 60px rgba(18,53,91,.14)}
#xn-card h3{font-size:64px;font-weight:900;color:var(--t-primary);padding:56px 70px 0}
#xn-card ul{list-style:none;padding:34px 70px 0}
#xn-card li{display:flex;align-items:center;gap:28px;font-size:44px;font-weight:700;color:var(--t-ink);min-height:104px;opacity:0}
#xn-card li b{flex:none;width:22px;height:22px;border-radius:50%;background:var(--t-accent)}`,
  html: `<div id="xn-card"><h3 id="xn-h"></h3><ul id="xn-l"></ul></div>
  <div id="xn-cat" class="abs"></div>
  <div id="xn-bub" class="bubble" style="left:1380px;top:250px;font-size:32px;padding:16px 24px"><span></span><div class="tail" style="left:120px;bottom:-21px;transform:rotate(45deg)"></div></div>
  <div class="fade" id="xn-fade"></div>`,
  setup(D, X) {
    $('xn-h').textContent = X.heading || ''
    $('xn-l').innerHTML = (X.items || []).map((x, i) => `<li id="xn-i${i}"><b></b>${x}</li>`).join('')
  },
  render: (t, X) => xNote(t, X),
})
