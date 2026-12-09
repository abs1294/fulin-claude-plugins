// 集數標題開場的辦公室：大樓裡的某一層，左邊大窗戶看得到外面的大樓和遠山，右牆掛著大樓的相框照片，地上有盆栽架。
// 專案要換自己的辦公室時，設定 window.Office（介面相同），沒有就用這個。
//   full(frameArt) 回傳 1920×1080 的整張 SVG；frameArt 是相框裡的照片（124×164 座標，用 Frame.art 產生）
//   bonsai(cut) 回傳盆栽，cut 是 0~1 剪掉那根亂長的枝條之後掉落的進度（0 是還沒剪）
//   tip 是剪刀對準的位置（畫面座標），大橘修剪時刀尖會到這裡
(function () {
  const DY = 110 // 盆栽架放在地板線上
  const WALL = '#F3EDE3', FLOOR = '#DCC19A', FLOOR_D = '#CBAE84', TRIM = '#FFFFFF'
  function outside() {
    // 窗外：天空、遠山、幾棟低一點的大樓頂
    let s = `<defs><linearGradient id="ofSky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#8EC2EE"/><stop offset="1" stop-color="#DDEFFB"/></linearGradient></defs>
     <rect x="70" y="80" width="880" height="430" fill="url(#ofSky)"/>
     <path d="M70 410 Q190 330 320 380 Q450 300 600 372 Q740 320 950 392 V510 H70Z" fill="#AFC9B8"/>
     <path d="M70 450 Q260 400 470 438 Q700 395 950 440 V510 H70Z" fill="#9CBBA8"/>
     <ellipse cx="260" cy="170" rx="70" ry="20" fill="#fff" opacity=".8"/><ellipse cx="310" cy="158" rx="46" ry="18" fill="#fff" opacity=".8"/>
     <ellipse cx="760" cy="210" rx="60" ry="16" fill="#fff" opacity=".7"/>`
    for (const [x, y, w, c] of [[110, 400, 90, '#B9CBDE'], [230, 360, 70, '#A9BFD6'], [520, 380, 110, '#B9CBDE'], [690, 340, 80, '#A3B9D1'], [820, 410, 100, '#B9CBDE']]) {
      s += `<rect x="${x}" y="${y}" width="${w}" height="${510 - y}" fill="${c}"/>`
      for (let r = y + 14; r < 500; r += 18) for (let cx = x + 10; cx < x + w - 10; cx += 18) s += `<rect x="${cx}" y="${r}" width="9" height="8" fill="#fff" opacity=".5"/>`
    }
    return s
  }
  function full(frameArt = '') {
    let planks = ''
    for (let i = 0; i < 7; i++) planks += `<path d="M0 ${750 + i * 52} H1920" stroke="${FLOOR_D}" stroke-width="2" opacity=".5"/>`
    for (let i = 0; i < 26; i++) { const y = 722 + (i % 7) * 52, x = ((i * 397) % 1920); planks += `<path d="M${x} ${y + 4} V${y + 48}" stroke="${FLOOR_D}" stroke-width="2" opacity=".45"/>` }
    return `<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080" viewBox="0 0 1920 1080">
     <rect width="1920" height="1080" fill="${WALL}"/>
     <rect y="720" width="1920" height="360" fill="${FLOOR}"/>${planks}
     <rect y="706" width="1920" height="16" fill="#E6D8C3"/>
     <path d="M150 722 L880 722 L1010 1080 L40 1080Z" fill="#FFF8EA" opacity=".22"/>
     <g transform="translate(0 80)">${outside()}
     <rect x="64" y="74" width="892" height="442" fill="none" stroke="${TRIM}" stroke-width="14" rx="4"/>
     <path d="M363 80 V510 M656 80 V510" stroke="${TRIM}" stroke-width="10"/>
     <path d="M70 80 L230 80 L120 510 L70 510Z" fill="#fff" opacity=".18"/><path d="M420 80 L520 80 L420 510 L330 510Z" fill="#fff" opacity=".12"/>
     <rect x="44" y="514" width="932" height="20" rx="4" fill="${TRIM}"/><rect x="50" y="534" width="920" height="8" fill="#000" opacity=".05"/></g>
     <g transform="translate(1590 170)">
      <rect x="-14" y="-14" width="152" height="192" rx="6" fill="#8A6A4A"/><rect x="-6" y="-6" width="136" height="176" fill="#fff"/>
      <svg x="0" y="0" width="124" height="164" viewBox="0 0 124 164">${frameArt}</svg>
     </g>
     <g transform="translate(1800 790)">
      <path d="M-46 160 L-38 250 H38 L46 160Z" fill="#E8E2D8" stroke="#C9BFB0" stroke-width="4"/>
      <path d="M0 160 C-10 100 -4 40 6 0" stroke="#4F8A55" stroke-width="7" fill="none"/>
      ${[[-40, 40, -30], [40, 20, 30], [-50, 100, -40], [46, 90, 36], [-8, -20, -5], [24, 130, 25]].map(([x, y, r]) => `<ellipse cx="${x}" cy="${y}" rx="22" ry="48" transform="rotate(${r} ${x} ${y})" fill="#5DAA66"/>`).join('')}
     </g>
    </svg>`
  }
  // 盆栽架與盆栽（畫面座標）。亂長的那根枝條在左上，大橘最後一剪把它剪掉
  function bonsai(cut = 0) {
    const pad = (x, y, rx, ry, c) => `<ellipse cx="${x}" cy="${y}" rx="${rx}" ry="${ry}" fill="${c}"/>`
    const twig = `<path d="M716 338 Q700 312 684 300" stroke="#6B4A2B" stroke-width="5" fill="none" stroke-linecap="round"/>${pad(680, 296, 14, 10, '#4E9A5A')}`
    const fall = cut > 0 ? `<g transform="translate(${(-10 * cut).toFixed(1)} ${(300 * cut * cut).toFixed(1)}) rotate(${(-120 * cut).toFixed(1)} 700 318)" opacity="${(1 - Math.max(0, cut - 0.8) * 5).toFixed(2)}">${twig}</g>` : twig
    return `<svg xmlns="http://www.w3.org/2000/svg" width="1920" height="1080" viewBox="0 0 1920 1080" style="position:absolute;left:0;top:0"><g transform="translate(0 ${DY})">
     <ellipse cx="772" cy="612" rx="96" ry="12" fill="rgba(18,53,91,.12)"/>
     <rect x="704" y="470" width="136" height="16" rx="4" fill="#8A6A4A"/><path d="M716 486 V608 M828 486 V608" stroke="#7A5C3E" stroke-width="12" stroke-linecap="round"/><path d="M716 560 H828" stroke="#7A5C3E" stroke-width="8"/>
     <path d="M716 436 H828 L818 470 H726Z" fill="#3F5A73"/><rect x="710" y="430" width="124" height="10" rx="4" fill="#4E6C88"/>
     <path d="M776 432 C770 410 790 396 776 376 C764 360 742 362 744 346 M778 402 C800 396 812 384 820 372" stroke="#6B4A2B" stroke-width="12" fill="none" stroke-linecap="round"/>
     ${fall}
     ${pad(746, 340, 56, 30, '#3E8E4E')}${pad(760, 326, 44, 24, '#4FA35D')}${pad(822, 366, 42, 22, '#3E8E4E')}${pad(830, 356, 30, 16, '#4FA35D')}${pad(796, 396, 30, 15, '#3E8E4E')}
    </g></svg>`
  }
  window.DefaultOffice = { full, bonsai, tip: [690, 322 + DY], floor: 722 }
})()
