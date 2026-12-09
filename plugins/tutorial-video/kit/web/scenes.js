// 場景模組的註冊表。可以換的位置（slot）有七個：
//   內容段五個：cover 集數標題、flow 流程圖卡、recap 本集重點、night 結尾（天色變暗）、transition 實拍那一段幕與幕之間的轉場
//   固定片頭與片尾兩個：intro、outro
// 每個位置可以有好幾種場景，設定檔的 style 寫要用哪一種，例如 style: { cover: 'wave' }。
// 一個場景是一個物件：{ meta, css, html, setup(D), render(t) }
//   meta   時間參數，產生影片的程式用它算每一段多長、旁白幾秒開始、哪些時間點有音效
//   css    這個場景自己的樣式（字串）
//   html   這個場景的版面，會放進那一段的容器裡
//   setup  影片資料 D 進來時做一次的準備（填字、畫固定的東西）
//   render 每一格呼叫一次，t 是這一段開始後的秒數
// 這個檔和 scenes\ 底下的檔，包裝頁面與 Node 都會載入，最外層不可以碰 window、document
;(function (g) {
  if (g.TV) return
  g.TV = {
    scenes: {},
    DEFAULTS: { cover: 'office', flow: 'cards', recap: 'checklist', main: 'window', night: 'moonrise', transition: 'none', intro: 'concert', outro: 'concert' },
    CONTENT: ['cover', 'flow', 'main', 'recap', 'night', 'transition'],
    register(slot, name, mod) { (this.scenes[slot] = this.scenes[slot] || {})[name] = mod },
    // 依設定挑出各個位置用哪一個場景（slots 沒給就是內容段的五個）；名稱不存在就報錯，不默默換成預設
    pick(style, slots) {
      const out = {}
      for (const slot of slots || this.CONTENT) {
        const name = (style && style[slot]) || this.DEFAULTS[slot], mod = (this.scenes[slot] || {})[name]
        if (!mod) throw new Error(`沒有這個場景：${slot} 的 ${name}，可用的有 ${Object.keys(this.scenes[slot] || {}).join('、')}`)
        out[slot] = { name, ...mod }
      }
      return out
    },
  }
})(globalThis)
