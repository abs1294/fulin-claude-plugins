// 片頭片尾可以換的樂器。設定檔的 music.instrument 寫名稱（不寫是鋼琴，鋼琴畫在 scenes\concert.js 裡）。
// 專案要用自己的樂器時，在品牌檔加 Instruments.<名稱> = {...}，介面如下：
//   cat      大橘在畫面上的位置與大小 { left, top, size }（size 是寬度，角色座標 300×348 會放大到這個寬度）
//   stage(c) 回傳舞台上的東西（1920×1080 的 SVG 內容），畫在大橘前面一層。一定要包含 c.sideTables()：
//            片頭最後鏡頭推近的相框就在左邊那張小桌上，位置不能動
//   play(c)  回傳這一刻的演奏姿勢 { pose, under, over, note }：
//            pose  要蓋掉的角色選項（hands、tilt、sway、bob、feet……見 mascot2.js 的 draw）
//            under 畫在手臂後面的東西（樂器本體、弓），over 畫在手臂前面的東西，都用 300×348 的角色座標，會跟著身體一起晃
//            note  音符從哪裡飄出來（角色座標 [x, y]）
// c 是當下的資料：t 秒、end 停手的時間、playing 是否還在演奏、night 是否片尾的夜晚、beat 一拍幾秒、
//   notes 全部的音 [[秒, 音高, 長度], ...]（左右手合併、照時間排好）、stroke(t) 來回的進度、
//   還有 seg、io、cl、lerp 這幾個補間函式與 sideTables()
;(function () {
  const WOOD = '#9C6B2E', WOOD_D = '#7A4E26', WOOD_L = '#C9963E'

  // 弓或撥弦的來回：每個音換一次方向，太密的音併成一弓（至少 minGap 秒）。回傳 0~1，0 和 1 是兩端
  function strokes(notes, minGap) {
    const ts = []
    for (const n of notes) if (!ts.length || n[0] - ts[ts.length - 1] >= minGap) ts.push(n[0])
    return ts
  }
  function strokeAt(ts, t, end) {
    if (!ts.length) return { p: 0.5, i: 0, moving: false }
    let i = -1
    for (let k = 0; k < ts.length; k++) if (ts[k] <= t) i = k
    if (i < 0) return { p: 0, i: 0, moving: false }
    const next = ts[i + 1] ?? Math.min(end, ts[i] + 1.2), len = Math.max(0.2, Math.min(1.6, next - ts[i]))
    const u = Math.max(0, Math.min(1, (t - ts[i]) / len)), e = u < 0.5 ? 2 * u * u : 1 - Math.pow(-2 * u + 2, 2) / 2
    return { p: i % 2 ? 1 - e : e, i, moving: u < 1 }
  }

  // 手掌：樂器畫在手臂前面時，在握住的位置補一個手掌，看起來才像拿著
  const paw = (x, y, r = 16) => `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${r}" fill="#FFA41C" stroke="#D9720A" stroke-width="2.6"/><path d="M${(x - 5).toFixed(1)} ${(y + 4).toFixed(1)} v5 M${(x + 2).toFixed(1)} ${(y + 6).toFixed(1)} v5" stroke="#D9720A" stroke-width="2.2" stroke-linecap="round" opacity=".8"/>`
  const rot = (deg, cx, cy, inner) => `<g transform="rotate(${deg} ${cx} ${cy})">${inner}</g>`

  // ── 小提琴：站著拉。琴夾在畫面右邊的肩上、琴頭朝右上，右邊的手按弦，左邊的手拿弓來回拉 ──
  // 琴用自己的座標畫（原點在琴身中心，x 軸朝琴頭），再轉到肩上的角度
  const VIOLIN = `
    <path d="M-46 0 C-46 -32 -14 -32 -6 -18 C-2 -13 4 -13 8 -18 C16 -28 42 -25 42 0 C42 25 16 28 8 18 C4 13 -2 13 -6 18 C-14 32 -46 32 -46 0Z" fill="#B8651F" stroke="#7A3E10" stroke-width="3.2"/>
    <path d="M-38 -10 C-34 -22 -18 -24 -10 -16 M14 -18 C22 -22 34 -18 36 -8" stroke="#E3A055" stroke-width="3.4" fill="none" opacity=".75" stroke-linecap="round"/>
    <path d="M-4 -10 q3 -4 7 -1 M-4 10 q3 4 7 1" stroke="#4A2409" stroke-width="2.2" fill="none" stroke-linecap="round"/>
    <path d="M-44 -7 L-22 -4 V4 L-44 7Z" fill="#2B1A10"/>
    <rect x="-15" y="-10" width="5" height="20" rx="2" fill="#EAD7AE"/>
    <rect x="4" y="-5.5" width="104" height="11" rx="3" fill="#2B1A10"/>
    <path d="M-22 -2.4 H108 M-22 2.4 H108" stroke="#F6EEDB" stroke-width="1.3"/>
    <path d="M108 -7 h10 q12 -1 12 8 q0 8 -9 7 q-5 -1 -4 -5 q1 -3 4 -2" fill="#7A3E10" stroke="#5A2C0A" stroke-width="2"/>
    <rect x="110" y="-14" width="5" height="8" rx="2" fill="#2B1A10"/><rect x="118" y="7" width="5" height="8" rx="2" fill="#2B1A10"/>
    <ellipse cx="-36" cy="17" rx="13" ry="8" fill="#2B1A10"/>`
  const violin = {
    cat: { left: 660, top: 346, size: 600 },
    stage: (c) => c.sideTables(),
    play(c) {
      const ts = this._ts || (this._ts = strokes(c.notes, 0.3))
      const s = strokeAt(ts, Math.min(c.t, c.end), c.end)
      const C = [214, 204], ang = -44                     // 琴身中心與琴的方向
      const a = [Math.cos(ang * Math.PI / 180), Math.sin(ang * Math.PI / 180)]
      const P = [C[0] - a[0] * 3, C[1] - a[1] * 3]        // 弓和弦接觸的位置
      const bu = [0.955, -0.297], blen = 196              // 弓的方向（從手到弓尖）與長度
      // 手沿著弓的方向來回：d 是手到接觸點的距離
      const rest = c.playing ? 0 : c.io(c.seg(c.t, c.end, c.end + 0.8))
      const d = c.lerp(c.lerp(84, 134, s.p), 110, rest)
      const hand = [P[0] - bu[0] * d, P[1] - bu[1] * d + 4 * rest]
      const tip = [hand[0] + bu[0] * blen, hand[1] + bu[1] * blen]
      // 按弦的手：照音高在琴頸上前後移動一點
      const cur = c.notes.filter((n) => n[0] <= c.t).pop()
      const k = cur ? ((cur[1] % 12) / 12) : 0.5
      const fing = [C[0] + a[0] * (62 + 12 * k), C[1] + a[1] * (62 + 12 * k)]
      const body = `<g transform="translate(${C[0]} ${C[1]}) rotate(${ang})">${VIOLIN}</g>`
      const bdeg = Math.atan2(bu[1], bu[0]) * 180 / Math.PI
      const bow = `<g transform="translate(${hand[0].toFixed(1)} ${hand[1].toFixed(1)}) rotate(${bdeg.toFixed(1)})">
        <path d="M-10 0 H${blen}" stroke="#6B3A18" stroke-width="5" stroke-linecap="round"/>
        <path d="M6 6 H${blen - 4} L${blen} 0" stroke="#FBF6EA" stroke-width="2.6" fill="none"/>
        <rect x="-4" y="-2" width="16" height="10" rx="2.5" fill="#2B1A10"/></g>`
      const lean = (s.p - 0.5) * 2
      return {
        pose: {
          hands: { L: [hand[0], hand[1], 'down'], R: [fing[0], fing[1], 'down'] },
          tilt: 3 + (c.pose.tilt || 0) * 0.35 + 2 * lean * (1 - rest), sway: (c.pose.sway || 0) * 0.5,
          bob: (c.pose.bob || 0) * 0.5, nod: 2 + (c.pose.nod || 0) * 0.4,
        },
        over: body + bow + paw(hand[0], hand[1]) + paw(fing[0], fing[1], 15),
        note: [P[0] + 40, P[1] - 60],
      }
    },
  }

  // 現在這個音與按下去的程度（剛按下是 1，很快退回 0），管樂與按弦的手用
  function nowNote(c) {
    const cur = c.notes.filter((n) => n[0] <= c.t).pop()
    return { cur, press: cur && c.playing ? Math.exp(-(c.t - cur[0]) * 9) : 0, k: cur ? (cur[1] % 12) / 12 : 0.5, i: cur ? c.notes.indexOf(cur) : 0 }
  }
  const D2R = Math.PI / 180
  const dir = (deg) => [Math.cos(deg * D2R), Math.sin(deg * D2R)]
  const at = (C, a, d, n = 0) => [C[0] + a[0] * d - a[1] * n, C[1] + a[1] * d + a[0] * n]   // 沿著樂器方向 d、垂直方向 n 的位置
  const place = (C, deg, inner) => `<g transform="translate(${C[0].toFixed(1)} ${C[1].toFixed(1)}) rotate(${deg})">${inner}</g>`
  const bowSvg = (hand, bu, blen) => `<g transform="translate(${hand[0].toFixed(1)} ${hand[1].toFixed(1)}) rotate(${(Math.atan2(bu[1], bu[0]) / D2R).toFixed(1)})">
        <path d="M-10 0 H${blen}" stroke="#6B3A18" stroke-width="5" stroke-linecap="round"/>
        <path d="M6 6 H${blen - 4} L${blen} 0" stroke="#FBF6EA" stroke-width="2.6" fill="none"/>
        <rect x="-4" y="-2" width="16" height="10" rx="2.5" fill="#2B1A10"/></g>`
  const calm = (c, k = 0.5) => ({ sway: (c.pose.sway || 0) * k, bob: (c.pose.bob || 0) * k, nod: 2 + (c.pose.nod || 0) * 0.4 })

  // ── 大提琴：琴立在身體前面、琴頭靠在畫面右邊的肩上，右邊的手按弦，左邊的手拿弓橫著拉 ──
  const CELLO = `<g transform="scale(1.42)">
    <path d="M-46 0 C-46 -32 -14 -32 -6 -18 C-2 -13 4 -13 8 -18 C16 -28 42 -25 42 0 C42 25 16 28 8 18 C4 13 -2 13 -6 18 C-14 32 -46 32 -46 0Z" fill="#A04E1C" stroke="#6A300C" stroke-width="2.6"/>
    <path d="M-38 -10 C-34 -22 -18 -24 -10 -16 M14 -18 C22 -22 34 -18 36 -8" stroke="#D08A4A" stroke-width="3" fill="none" opacity=".75" stroke-linecap="round"/>
    <path d="M-4 -11 q3 -4 7 -1 M-4 11 q3 4 7 1" stroke="#3E1D07" stroke-width="2" fill="none" stroke-linecap="round"/>
    <path d="M-44 -6 L-24 -4 V4 L-44 6Z" fill="#2B1A10"/><rect x="-16" y="-10" width="4.5" height="20" rx="2" fill="#EAD7AE"/>
    <path d="M-46 0 H-64" stroke="#8D949C" stroke-width="2.4" stroke-linecap="round"/></g>
    <rect x="6" y="-6" width="104" height="12" rx="3" fill="#2B1A10"/>
    <path d="M-32 -2.6 H110 M-32 2.6 H110" stroke="#F6EEDB" stroke-width="1.4"/>
    <path d="M110 -7.5 h10 q13 -1 13 9 q0 8 -10 7 q-5 -1 -4 -5 q1 -3 4 -2" fill="#6A300C" stroke="#4E2208" stroke-width="2"/>
    <rect x="112" y="-15" width="5" height="9" rx="2" fill="#2B1A10"/><rect x="120" y="7" width="5" height="9" rx="2" fill="#2B1A10"/>`
  // 椅子：畫在大橘後面，看得到兩邊的椅背柱、椅面兩端和椅腳
  const CHAIR = `<g transform="translate(150 336) scale(0.84) translate(-150 -336)">
    <path d="M22 150 Q22 138 32 138 Q42 138 42 150 V300 H22Z M258 150 Q258 138 268 138 Q278 138 278 150 V300 H258Z" fill="#8A5A2B"/>
    <rect x="22" y="168" width="256" height="16" rx="6" fill="#9C6B2E"/><rect x="22" y="204" width="256" height="12" rx="5" fill="#9C6B2E"/>
    <path d="M24 296 L16 336 H30 L38 296Z M276 296 L284 336 H270 L262 296Z" fill="#7A4E26"/>
    <rect x="10" y="282" width="280" height="20" rx="8" fill="#B07A3A"/><rect x="10" y="282" width="280" height="7" rx="3.5" fill="#C9963E"/></g>`
  const cello = {
    cat: { left: 660, top: 346, size: 600 },
    stage: (c) => c.sideTables(),
    play(c) {
      const ts = this._ts || (this._ts = strokes(c.notes, 0.38))
      const s = strokeAt(ts, Math.min(c.t, c.end), c.end), nn = nowNote(c)
      const C = [166, 250], ang = -62, a = dir(ang)
      const P = at(C, a, -4), bu = [0.97, 0.243], blen = 170
      const rest = c.playing ? 0 : c.io(c.seg(c.t, c.end, c.end + 0.8))
      const d = c.lerp(c.lerp(44, 90, s.p), 66, rest)
      const hand = [P[0] - bu[0] * d, P[1] - bu[1] * d]
      const fing = at(C, a, 72 + 14 * nn.k)
      return {
        pose: { behind: CHAIR, hands: { L: [hand[0], hand[1], 'down'], R: [fing[0], fing[1], 'down'] }, tilt: 2 + (c.pose.tilt || 0) * 0.3 + 2 * (s.p - 0.5) * (1 - rest), ...calm(c, 0.4) },
        over: place(C, ang, CELLO) + bowSvg(hand, bu, blen) + paw(hand[0], hand[1]) + paw(fing[0], fing[1], 15),
        note: [C[0] + 70, C[1] - 110],
      }
    },
  }

  // ── 吉他：橫抱在身前、琴頸朝畫面右上，右邊的手按和弦，左邊的手在音孔上下刷 ──
  const GUITAR = `
    <path d="M-52 0 C-52 -40 -14 -38 -4 -25 C2 -19 10 -19 16 -25 C24 -34 48 -30 48 0 C48 30 24 34 16 25 C10 19 2 19 -4 25 C-14 38 -52 40 -52 0Z" fill="#E2A75A" stroke="#9A6424" stroke-width="3.2"/>
    <path d="M-44 -12 C-40 -26 -22 -28 -12 -20" stroke="#F4CE94" stroke-width="3.6" fill="none" opacity=".8" stroke-linecap="round"/>
    <circle cx="8" cy="0" r="12" fill="#3A2412"/><circle cx="8" cy="0" r="15.5" fill="none" stroke="#9A6424" stroke-width="2"/>
    <rect x="-30" y="-11" width="7" height="22" rx="2" fill="#4A2E18"/>
    <rect x="20" y="-6.5" width="108" height="13" rx="2" fill="#5A3A1E"/>
    <path d="M44 -6.5 v13 M62 -6.5 v13 M78 -6.5 v13 M92 -6.5 v13 M104 -6.5 v13 M114 -6.5 v13" stroke="#D9C9A4" stroke-width="1.4"/>
    <path d="M-27 -4 H128 M-27 0 H128 M-27 4 H128" stroke="#F6EEDB" stroke-width="1.1"/>
    <path d="M128 -8.5 h22 q6 0 6 8.5 q0 8.5 -6 8.5 h-22Z" fill="#4A2E18"/>
    <circle cx="134" cy="-12" r="3" fill="#D8DCE2"/><circle cx="144" cy="-12" r="3" fill="#D8DCE2"/><circle cx="134" cy="12" r="3" fill="#D8DCE2"/><circle cx="144" cy="12" r="3" fill="#D8DCE2"/>`
  const guitar = {
    cat: { left: 660, top: 346, size: 600 },
    stage: (c) => c.sideTables(),
    play(c) {
      const ts = this._ts || (this._ts = strokes(c.notes, 0.24))
      const s = strokeAt(ts, Math.min(c.t, c.end), c.end), nn = nowNote(c)
      const C = [112, 250], ang = -19, a = dir(ang), G = 1.3   // G：琴的放大倍數
      const rest = c.playing ? 0 : c.io(c.seg(c.t, c.end, c.end + 0.8))
      const strum = at(C, a, 8 * G, (s.p - 0.5) * 26 * (1 - rest))
      const fing = at(C, a, (88 + 18 * Math.round(nn.k * 3) / 3) * G)
      return {
        pose: { armLen: 44, hands: { L: [strum[0], strum[1], 'down'], R: [fing[0], fing[1] + 2, 'down'] }, tilt: (c.pose.tilt || 0) * 0.6, ...calm(c, 0.7) },
        over: place(C, ang, `<g transform="scale(${G})">${GUITAR}</g>`) + paw(strum[0], strum[1]) + paw(fing[0], fing[1] + 2, 15),
        note: [C[0] + 40, C[1] - 70],
      }
    },
  }

  // 管樂共用：按鍵的兩隻手隨每個音輕輕按一下，樂器隨樂句微微上下擺
  // 吹的時候身體跟著音樂輕輕左右搖，頻率慢（四拍一個來回），不上下跳動（試過每個音身體一沉，看起來像抽搐）；停手後收回來
  function windPose(c, up, low, extra = {}) {
    const nn = nowNote(c), tap = 3 * nn.press, live = 1 - lowered(c)
    const U = [up[0], up[1] + (nn.i % 2 ? tap : 0)], Lw = [low[0], low[1] + (nn.i % 2 ? 0 : tap)]
    const ph = c.t * Math.PI / (c.beat * 4)
    return { nn, U, Lw, pose: { armLen: 50, ...(c.playing ? { mouth: 'flat' } : {}), hands: { L: [Lw[0], Lw[1], 'down'], R: [U[0], U[1], 'down'] },
      tilt: 3.5 * Math.sin(ph) * live, sway: 6 * Math.sin(ph) * live, bob: 0, nod: 2, ...extra } }
  }
  // 樂器隨樂句擺動的角度；停手後不擺
  const swing = (c) => 3.5 * Math.sin(c.t * Math.PI / (c.beat * 4)) * (1 - lowered(c))
  // 停手後把樂器從嘴邊放下來（0 還在嘴上，1 放到胸前），片尾才能開口說話
  const lowered = (c) => (c.playing ? 0 : c.io(c.seg(c.t, c.end + 0.05, c.end + 0.5)))
  const mouthAt = (c, M, dx, dy) => [M[0] + dx * lowered(c), M[1] + dy * lowered(c)]

  // ── 單簧管：黑色直管含在嘴上、朝下，兩隻手一上一下按鍵 ──
  const CLARINET = `
    <path d="M0 -4 H12 L14 -6 H22 V6 H14 L12 4 H0Z" fill="#1E1E24"/><path d="M1 3 H12" stroke="#E8D2A8" stroke-width="2.4"/>
    <rect x="22" y="-6.5" width="74" height="13" rx="3" fill="#1E1E24"/>
    <rect x="30" y="-7.5" width="4" height="15" fill="#C8CED6"/><rect x="60" y="-7.5" width="4" height="15" fill="#C8CED6"/>
    <path d="M96 -6.5 C104 -7 110 -13 116 -15 V15 C110 13 104 7 96 6.5Z" fill="#1E1E24"/><path d="M116 -15 V15" stroke="#C8CED6" stroke-width="3" stroke-linecap="round"/>
    <circle cx="40" cy="-1" r="3.2" fill="#C8CED6"/><circle cx="50" cy="-1" r="3.2" fill="#C8CED6"/><circle cx="72" cy="-1" r="3.2" fill="#C8CED6"/><circle cx="82" cy="-1" r="3.2" fill="#C8CED6"/><circle cx="90" cy="-1" r="2.6" fill="#C8CED6"/>
    <path d="M36 -9 H56 M68 -9 H88" stroke="#AEB6C0" stroke-width="2" stroke-linecap="round"/>`
  const clarinet = {
    cat: { left: 660, top: 346, size: 600 },
    stage: (c) => c.sideTables(),
    play(c) {
      const M = mouthAt(c, [150, 177], 20, 28), ang = 93 + swing(c) + 32 * lowered(c), a = dir(ang)
      const w = windPose(c, at(M, a, 52, -2), at(M, a, 92, -2))
      return { pose: w.pose, over: place(M, ang, `<g transform="scale(1.2)">${CLARINET}</g>`) + paw(w.U[0], w.U[1], 15) + paw(w.Lw[0], w.Lw[1], 15), note: [M[0] + 30, M[1] + 60] }
    },
  }

  // ── 薩克斯風：金色的彎管，吹嘴含在嘴上，管身斜向畫面左下，喇叭口往上翹 ──
  const SAX = `<g transform="scale(0.98)">
    <path d="M-2 0 C8 -4 16 -2 20 8" stroke="#2A2A30" stroke-width="7" fill="none" stroke-linecap="round"/>
    <path d="M20 8 C24 16 28 12 36 10" stroke="#A87A18" stroke-width="9" fill="none" stroke-linecap="round"/><path d="M20 8 C24 16 28 12 36 10" stroke="#E8B63A" stroke-width="6" fill="none" stroke-linecap="round"/>
    <path d="M124 36 L88 26 V78 L124 64Z" fill="#E8B63A" stroke="#A87A18" stroke-width="3" stroke-linejoin="round"/>
    <ellipse cx="88" cy="52" rx="7" ry="26" fill="#7A560E" stroke="#F8DC8A" stroke-width="2.6"/>
    <path d="M34 10 H118 C142 10 148 50 122 50" fill="none" stroke="#A87A18" stroke-width="20" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="M34 10 H118 C142 10 148 50 122 50" fill="none" stroke="#E8B63A" stroke-width="15" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="M40 5 H112" stroke="#F8DC8A" stroke-width="3" stroke-linecap="round" opacity=".85"/>
    <circle cx="48" cy="11" r="4.4" fill="#FBF1D2" stroke="#A87A18" stroke-width="1.4"/><circle cx="60" cy="11" r="4.4" fill="#FBF1D2" stroke="#A87A18" stroke-width="1.4"/><circle cx="72" cy="11" r="4.4" fill="#FBF1D2" stroke="#A87A18" stroke-width="1.4"/>
    <circle cx="90" cy="11" r="4.4" fill="#FBF1D2" stroke="#A87A18" stroke-width="1.4"/><circle cx="102" cy="11" r="4.4" fill="#FBF1D2" stroke="#A87A18" stroke-width="1.4"/><circle cx="114" cy="11" r="4.4" fill="#FBF1D2" stroke="#A87A18" stroke-width="1.4"/></g>`
  const saxophone = {
    cat: { left: 660, top: 346, size: 600 },
    stage: (c) => c.sideTables(),
    play(c) {
      const M = mouthAt(c, [152, 179], 16, 10), ang = 72 + swing(c) + 10 * lowered(c), a = dir(ang)
      const w = windPose(c, at(M, a, 52, 10), at(M, a, 88, 10))
      return { pose: w.pose, over: place(M, ang, SAX) + paw(w.U[0], w.U[1], 15) + paw(w.Lw[0], w.Lw[1], 15), note: [M[0] - 60, M[1] + 70] }
    },
  }

  // ── 法國號：金色的圓形盤管抱在身前，喇叭口朝畫面右下，左邊的手按活塞，右邊的手扶著喇叭口 ──
  const HORN = `
    <path d="M0 0 C-4 14 -10 22 -4 34" stroke="#A87A18" stroke-width="8.5" fill="none" stroke-linecap="round"/><path d="M0 0 C-4 14 -10 22 -4 34" stroke="#E8B63A" stroke-width="5.5" fill="none" stroke-linecap="round"/>
    <path d="M0 -3 h-9 v6 h9Z" fill="#D8DCE2"/>
    <path d="M44 62 C70 54 84 62 96 92 C74 108 52 104 38 86Z" fill="#E8B63A" stroke="#A87A18" stroke-width="3"/>
    <ellipse cx="68" cy="96" rx="31" ry="13" fill="#7A560E" transform="rotate(18 68 96)"/><ellipse cx="68" cy="96" rx="31" ry="13" fill="none" stroke="#F8DC8A" stroke-width="3" transform="rotate(18 68 96)"/>
    <circle cx="22" cy="58" r="32" fill="none" stroke="#A87A18" stroke-width="12"/><circle cx="22" cy="58" r="32" fill="none" stroke="#E8B63A" stroke-width="8.5"/>
    <circle cx="22" cy="58" r="18" fill="none" stroke="#A87A18" stroke-width="9"/><circle cx="22" cy="58" r="18" fill="none" stroke="#E8B63A" stroke-width="6"/>
    <path d="M-2 36 C10 26 30 24 44 34" stroke="#F8DC8A" stroke-width="2.6" fill="none" opacity=".8" stroke-linecap="round"/>
    <rect x="-6" y="40" width="7" height="16" rx="3" fill="#D8DCE2"/><rect x="3" y="36" width="7" height="16" rx="3" fill="#D8DCE2"/><rect x="12" y="34" width="7" height="16" rx="3" fill="#D8DCE2"/>`
  const horn = {
    cat: { left: 660, top: 346, size: 600 },
    stage: (c) => c.sideTables(),
    play(c) {
      const M = mouthAt(c, [154, 178], 0, 20), sw = swing(c) * 0.6
      const w = windPose(c, [M[0] + 70, M[1] + 92], [M[0] + 2, M[1] + 48])
      return { pose: w.pose, over: place(M, sw, `<g transform="scale(1.15)">${HORN}</g>`) + paw(w.Lw[0], w.Lw[1], 15) + paw(w.U[0], w.U[1], 15), note: [M[0] + 90, M[1] + 60] }
    },
  }

  window.Instruments = { ...(window.Instruments || {}), violin, cello, guitar, clarinet, saxophone, horn }
  window.InstrumentKit = { strokes, strokeAt, nowNote, rot, place, at, dir, paw, bowSvg, windPose, WOOD, WOOD_D, WOOD_L }
})()
