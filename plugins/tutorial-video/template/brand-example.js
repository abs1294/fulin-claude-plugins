// 專案的品牌檔（範本）。在 tutorial.config.mjs 的 brand.scripts 加上這個檔名就會載入。
// 這裡只寫想換的零件，沒寫的沿用工具的預設。每個零件的規格見工具的「客製指南.md」。
;(function () {
  const M = window.Mascot2, C = M.COLORS

  // ── 帽子：加一個新款式，設定檔的 brand.hatStyle 寫成 'beret' 就會戴上 ──
  // 座標是大橘頭部的 300×330 畫布，頭頂大約在 (150, 40)。六個零件：
  //   crown  帽身的外框路徑（轉身時用來裁切）    base()  帽身
  //   front(字母)  正面才看得到的東西（字、徽章）  back()  背面才看得到的東西
  //   rim()  帽身下緣的收邊                        brim(k)  帽簷，k 是 0~1 的顯示程度
  // 顏色用 window.HAT_COLOR（設定檔的 brand.hatColor）
  M.HATS.beret = {
    crown: 'M82 62 C70 14 230 10 222 60 Q150 84 82 62Z',
    base: () => `<path d="M82 62 C70 14 230 10 222 60 Q150 84 82 62Z" fill="${window.HAT_COLOR || '#2F5C9E'}"/><path d="M150 12 q4 -12 10 -8" stroke="${M.shade(window.HAT_COLOR || '#2F5C9E', -0.3)}" stroke-width="5" fill="none" stroke-linecap="round"/>`,
    front: (L) => `<text x="150" y="56" font-size="30" font-weight="900" fill="#fff" text-anchor="middle" font-family="'Arial Black',Arial,sans-serif">${L}</text>`,
    back: () => '',
    rim: () => `<path d="M82 62 Q150 84 222 60" stroke="${M.shade(window.HAT_COLOR || '#2F5C9E', -0.3)}" stroke-width="7" fill="none" stroke-linecap="round"/>`,
    brim: () => '',
  }

  // ── 衣服：加新款式的寫法和帽子一樣，M.OUTFITS.<名稱> = { all, front, back }，設定檔的 brand.outfit 寫那個名稱 ──
  // 內建款式與規格見工具的「客製指南.md」

  // ── 辦公室的盆栽：只換盆栽，辦公室其他部分沿用預設 ──
  // bonsai(cut)：cut 是 0~1，大橘剪下那根枝條之後掉落的進度（0 是還沒剪）。
  // 要讓剪刀對得準，被剪的枝條尖端要在預設的位置附近（DefaultOffice.tip）
  // window.Office = { bonsai: (cut) => `<svg ...>...</svg>` }

  // ── 相框裡的照片與鋼琴上的擺飾 ──
  // window.Frame = { W: 124, H: 164, art: (夜晚, 代號) => '相框內的 SVG 內容', full: (夜晚) => '1920×1080 的整張 SVG' }
  // window.Brand = {
  //   badges: () => '琴身正面的徽章 SVG',
  //   plant: (x, y) => '琴上右邊的擺飾 SVG（預設是小樹苗）',
  //   stage: ({ instrument, night }) => '舞台上想多放的東西，1920×1080 座標的 SVG，內容自由發揮',
  // }
})()
