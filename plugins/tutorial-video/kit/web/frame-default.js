// 預設的相框插畫：幾棟高低不同的辦公大樓、路和樹。專案沒有提供自己的品牌圖（window.Frame）時用這個。
// 介面和專案的品牌圖相同：
//   art(夜晚?, 代號) 回傳 124×164 座標的 SVG 內容（片頭片尾相框裡的照片）
//   full(夜晚?) 回傳 1920×1080 的整張 SVG（片頭推近相框之後、集數標題的背景），兩者畫面要一致，轉場才接得起來
//   W、H 固定是 124、164（片頭推近相框的位置是照這個大小算的）
(function () {
  const W = 124, H = 164
  const PAL = {
    day: { sky: ['#4F8FE0', '#A9CDF5'], b: ['#3D6FB8', '#5C88C8', '#2F5C9E'], win: '#DCEBFB', road: '#5E6670', tree: ['#3E8E4E', '#4FA35D'] },
    night: { sky: ['#08142E', '#1B3260'], b: ['#1E335E', '#26406E', '#182A4F'], win: '#FFD976', road: '#2A2F37', tree: ['#1E4A2B', '#25583A'] },
  }
  const TOWERS = [[6, 70, 30], [38, 40, 34], [76, 58, 40]] // [x, 頂端 y, 寬]
  function body(night) {
    const P = night ? PAL.night : PAL.day
    let s = ''
    TOWERS.forEach(([x, y, w], i) => {
      s += `<rect x="${x}" y="${y}" width="${w}" height="${H - 18 - y}" fill="${P.b[i]}"/>`
      for (let r = y + 8; r < H - 26; r += 10) for (let c = x + 4; c < x + w - 4; c += 8) {
        const lit = night ? ((r * 7 + c * 3) % 5 < 2) : true
        s += `<rect x="${c}" y="${r}" width="4" height="5" fill="${P.win}" opacity="${lit ? (night ? 0.9 : 0.7) : 0.12}"/>`
      }
    })
    s += `<rect y="${H - 18}" width="${W}" height="18" fill="${P.road}"/>`
    ;[[12, H - 22, 9], [64, H - 20, 8], [114, H - 23, 10]].forEach(([x, y, r], i) => { s += `<circle cx="${x}" cy="${y}" r="${r}" fill="${P.tree[i % 2]}"/>` })
    if (night) s += `<circle cx="104" cy="22" r="8" fill="#FFF3CF"/>` + [[14, 10], [30, 22], [52, 8], [70, 26], [118, 40]].map(([a, b]) => `<circle cx="${a}" cy="${b}" r=".9" fill="#FFF8E1"/>`).join('')
    else s += `<circle cx="104" cy="24" r="9" fill="#FFE08A"/>`
    return s
  }
  const sky = (night, id) => { const P = night ? PAL.night : PAL.day; return `<linearGradient id="dfSky${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${P.sky[0]}"/><stop offset="1" stop-color="${P.sky[1]}"/></linearGradient>` }
  function art(night, sfx = 'P') {
    return `<defs>${sky(night, sfx)}<clipPath id="dfClip${sfx}"><rect width="${W}" height="${H}"/></clipPath></defs>
    <g clip-path="url(#dfClip${sfx})"><rect width="${W}" height="${H}" fill="url(#dfSky${sfx})"/>${body(night)}</g>`
  }
  function full(night) {
    const P = night ? PAL.night : PAL.day, id = night ? 'FN' : 'FD'
    const k = 1080 / H, w = W * k, x = (1920 - w) / 2
    return `<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080" viewBox="0 0 1920 1080"><defs>${sky(night, id)}</defs>
     <rect width="1920" height="1080" fill="url(#dfSky${id})"/>
     <rect y="${(H - 18) * k}" width="1920" height="${1080 - (H - 18) * k}" fill="${P.road}"/>
     <g transform="translate(${x.toFixed(2)} 0) scale(${k.toFixed(4)})">${body(night)}</g></svg>`
  }
  window.DefaultFrame = { art, full, W, H }
})()
