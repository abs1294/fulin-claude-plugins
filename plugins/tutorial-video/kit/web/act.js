// 集數標題開場小戲共用的部分：片頭最後鏡頭穿過相框進到辦公室，集數標題接著演，兩邊要畫得一模一樣才接得起來
//   back(t, 覆寫) 是大橘背對鏡頭、拿著剪刀還沒剪之前的樣子（t 是集數標題的秒數，片頭裡用負的秒數）
//   scene(t) 回傳整個辦公室畫面（1920×1080，含盆栽與大橘），給片頭畫在相框裡
(function () {
  const OF = () => ({ ...window.DefaultOffice, ...(window.Office || {}) })
  const fy = () => (OF().floor || 722) - 638 // 大橘的腳踩在辦公室地板線上
  function back(t, o = {}) {
    return { size: 300, bob: 2 * Math.abs(Math.sin(t * 2)), tilt: 3, sway: 6 * Math.sin(t * 2),
      hands: { L: [176, 190, 'down'], R: [290 + 3 * Math.sin(t * 1.3), 166, 'down'] }, scissors: { ang: -24, open: 0 }, ...o }
  }
  function scene(t, frameArt) {
    return `<div style="position:absolute;left:0;top:0;width:1920px;height:1080px">${OF().full(frameArt)}</div>
      ${OF().bonsai(0)}
      <div style="position:absolute;left:240px;top:${330 + fy()}px;transform:scale(1.55);transform-origin:50% 100%">${Mascot2.drawBack(back(t))}</div>`
  }
  window.Act = { back, scene, fy }
})()
