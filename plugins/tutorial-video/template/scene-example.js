// 自己寫一個場景的範例：一張最簡單的集數標題（素色底、標題淡入、大橘從下面冒出來打招呼）。
// 用法：在 tutorial.config.mjs 寫
//   scenes: ['scene-example.js'],      // 要載入的場景檔
//   style: { cover: 'plain' },         // 集數標題改用這一個
// 可以換的位置：cover 集數標題、flow 流程圖卡、recap 本集重點、night 結尾、transition 幕與幕之間的轉場，
// 以及固定片頭 intro、固定片尾 outro（範例在這個檔的最後）。規格見工具的「客製指南.md」。
//
// 這個檔會被兩邊載入：包裝頁面（畫畫面）和產生影片的程式（只讀 meta 算時間）。
// 所以最外層只能呼叫 TV.register，不可以碰 window、document；畫面的程式都寫在 setup、render 裡面。
TV.register('cover', 'plain', {
  // lead：幾秒後旁白才開口；minDur：這一段最短幾秒；tail：旁白講完再留幾秒；sfx：音效（沒有就空的）
  meta: { lead: 1.2, minDur: 6, tail: 1.4, act: null, sfx: [] },
  css: `
#px-bg{position:absolute;inset:0;background:linear-gradient(135deg,var(--t-ok-light),var(--t-bg) 60%)}
#px-title{position:absolute;left:880px;top:330px}
#px-title .k{font-size:44px;font-weight:700;color:var(--t-ok);letter-spacing:4px}
#px-title .t{font-size:104px;font-weight:900;color:var(--t-primary);line-height:1.15;margin-top:10px;white-space:nowrap}
#px-title .s{display:inline-block;margin-top:28px;font-size:44px;font-weight:700;color:#fff;background:var(--t-accent);padding:10px 28px;border-radius:14px}`,
  html: `
<div id="px-bg"></div>
<div id="px-in" style="position:absolute;inset:0">
  <div id="px-cat" class="abs"></div>
  <div id="px-bub" class="bubble" style="left:600px;top:170px"><span></span><div class="tail" style="left:60px;bottom:-21px;transform:rotate(45deg)"></div></div>
  <div id="px-title"><div class="k"></div><div class="t"></div><div class="s"></div></div>
</div>`,
  // 第一格的樣子（不含標題文字）：片頭最後會換成這一張，接到這個場景時畫面才不會跳。t 是負的秒數，不會動的畫面可以不管它
  first: () => `<div style="position:absolute;inset:0;background:linear-gradient(135deg,var(--t-ok-light),var(--t-bg) 60%)"></div>`,
  // D 是這一集的資料：D.kicker 角色名稱、D.title 標題、D.tag 集數、D.bubble.intro 大橘的泡泡、D.dur.intro 這一段的長度
  setup(D) {
    const t = $('px-title')
    t.querySelector('.k').textContent = D.kicker
    t.querySelector('.t').textContent = D.title
    t.querySelector('.t').style.fontSize = Math.min(104, Math.floor(900 / wlen(D.title))) + 'px'
    t.querySelector('.s').textContent = D.tag
  },
  // t 是這一段開始後的秒數。可以用的工具：$(id)、seg(t,a,b) 0~1 的進度、io/ob/oc 緩動、lerp、
  // cat(id, 動作, t, 動作開始後的秒數) 畫大橘、bub(id, 顯示程度, 文字, 打字進度) 對話泡泡
  render(t) {
    const d = D.dur.intro, out = seg(t, d - 0.8, d)
    const pop = ob(seg(t, 0.3, 1.1))
    $('px-cat').style.cssText = `left:260px;top:${330 + (1 - pop) * 720}px;transform:scale(1.5);transform-origin:50% 100%`
    cat('px-cat', out > 0 ? 'walk' : 'wave', t, out > 0 ? t - (d - 0.8) : t)
    bub('px-bub', seg(t, 1.0, 1.4) * (1 - seg(t, d - 1.0, d - 0.8)), D.bubble.intro, seg(t, 1.2, 2.8))
    const p = oc(seg(t, 0.6, 1.4)), tt = $('px-title')
    tt.style.opacity = p; tt.style.transform = `translateX(${(1 - p) * 120}px)`
    // 最後 0.8 秒整個往左推出去，接下一段
    $('px-in').style.transform = `translateX(${-io(out) * 1920}px)`
  },
})

// ── 幕與幕之間的轉場（選用） ──
// 預設不加，一般的短影片不建議加；長影片要把幾個大段落分開時才用。
// 用法：style: { transition: 'flash' }，並在 packaging 裡要加轉場的那幾幕寫 cut: true（都沒寫就每一幕前面都加）。
// 這個範例是最簡單的一種：系統視窗閃一下白。想要別的樣子就改 css、html、render，顏色與速度都自己決定。
TV.register('transition', 'flash', {
  // before：換幕前幾秒開始；after：換幕後幾秒結束。兩個都短一點，旁白不會為轉場停下來
  meta: { before: 0.25, after: 0.35 },
  css: `#fx-white{position:absolute;left:28px;top:20px;width:1536px;height:904px;border-radius:18px;background:#fff;opacity:0}`,
  html: `<div id="fx-white"></div>`,
  // lt 是離換幕那一格的秒數（換幕前是負的），i 是下一幕的編號（D.scenes[i].tag 是它的標籤）。最滿的那一刻要對在 lt = 0
  render(lt, i) {
    $('fx-white').style.opacity = lt < 0 ? io(seg(lt, -0.25, 0)) : 1 - io(seg(lt, 0, 0.35))
  },
})

// ── 片頭與片尾也可以整段換掉 ──
// 用法：style: { intro: 'card', outro: 'card' }，改完用 node bumper.mjs all zh 重產片頭片尾。
// 這兩個場景在片頭片尾的頁面執行，沒有 cat()、bub() 這些內容段的工具，大橘直接用 Mascot2.draw(Mascot2.pose(動作, t, t, 嘴巴)) 畫。
// D 裡可以用的：D.texts（設定檔 brand.texts 這個語言的字）、D.dur 整支幾秒、D.finalAt 音樂的主要段落結束的秒數、D.rh／D.lh 音樂裡每個音 [秒數, 音高, 長度]
TV.register('intro', 'card', {
  // handoff：最後交接給集數標題的那一段幾秒
  meta: { handoff: 1.0 },
  css: `
#bx-bg{position:absolute;inset:0;background:linear-gradient(135deg,var(--t-ok-light),var(--t-bg) 60%)}
#bx-t{position:absolute;left:0;right:0;top:150px;text-align:center;font-weight:900}
#bx-t .a{font-size:56px;letter-spacing:6px;color:var(--t-ok)}
#bx-t .b{font-size:110px;letter-spacing:8px;margin-top:10px;color:var(--t-primary)}
#bx-cat{position:absolute;left:750px;top:520px}
#bx-next{position:absolute;inset:0;opacity:0}`,
  html: `<div id="bx-bg"></div><div id="bx-t"><div class="a"></div><div class="b"></div></div><div id="bx-cat"></div><div id="bx-next"></div>`,
  setup(D) {
    const [a, b] = D.texts.loopTitle || D.texts.curtain || ['', '']
    $('bx-t').querySelector('.a').textContent = a
    $('bx-t').querySelector('.b').textContent = b
  },
  render(t) {
    const p = oc(seg(t, 0.3, 1.1))
    $('bx-t').style.opacity = p; $('bx-t').style.transform = `translateY(${(1 - p) * -40}px)`
    $('bx-cat').innerHTML = Mascot2.draw({ ...Mascot2.pose('wave', t, t), size: 420 })
    // 交接：D.handoffAt 起花 D.handoffDur 秒，淡入集數標題的第一格（D.coverFirst 由集數標題的場景提供，沒有就用整張品牌圖）
    const nx = $('bx-next')
    nx.innerHTML = D.coverFirst ? D.coverFirst(t - D.dur) : (window.Frame || window.DefaultFrame).full(false)
    nx.style.opacity = io(seg(t, D.handoffAt, D.handoffAt + D.handoffDur * 0.9))
  },
})
TV.register('outro', 'card', {
  // tail：台詞講完之後再停幾秒
  meta: { tail: 1.6 },
  css: `
#bx-bg{position:absolute;inset:0;background:linear-gradient(180deg,#0B1A3A 0,#14284F 55%,#1E3560 100%)}
#bx-t{position:absolute;left:0;right:0;top:150px;text-align:center;font-weight:900}
#bx-t .a{font-size:48px;letter-spacing:6px;color:#9FD9B8}
#bx-t .b{font-size:96px;letter-spacing:6px;margin-top:10px;color:#F3F0E4}
#bx-cat{position:absolute;left:750px;top:520px}
#bx-fade{position:absolute;inset:0;background:#0B1A3A}`,
  html: `<div id="bx-bg"></div><div id="bx-t"><div class="a"></div><div class="b"></div></div><div id="bx-cat"></div><div id="bx-fade"></div>`,
  setup(D) {
    $('bx-t').querySelector('.a').textContent = D.texts.kicker || ''
    $('bx-t').querySelector('.b').textContent = D.texts.title || ''
  },
  render(t) {
    // D.env 是片尾台詞每一格的音量（一秒 25 格），拿來讓嘴巴跟著開合
    const k = D.env ? (D.env[Math.min(D.env.length - 1, Math.round(t * 25))] || 0) : 0
    $('bx-cat').innerHTML = Mascot2.draw({ ...Mascot2.pose('wave', t, t, k), size: 420 })
    const p = oc(seg(t, 1.0, 1.7)); $('bx-t').style.opacity = p
    // 內容段的結尾停在深藍色，這裡從同樣的深藍淡入；最後再淡出
    $('bx-fade').style.opacity = Math.max(1 - seg(t, 0, 0.5), seg(t, D.dur - 0.5, D.dur))
  },
})
