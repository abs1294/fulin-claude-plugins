// 角色「大橘」第二版：豆子身形、大白眼、紅色棒球帽加白色 W。
// Mascot2.draw(參數) 回傳整隻的 SVG；Mascot2.pose(動作, t, lt, 說話中) 依時間算出參數，影片逐格呼叫即可動起來
(function () {
  const C = { fur: '#FFA41C', crease: '#D9720A', ear: '#FFC79E', tongue: '#FF7BAC', ink: '#1B1410', red: '#E1251B', redDark: '#B3160F', redLight: '#F2594F', blush: '#FF8A80', gold: '#F5B82E', sky: '#8FD0F2', leaf: '#3DAA63' }
  const BODY = 'M150 36 C206 36 240 74 242 128 C246 150 268 196 262 246 C256 296 214 312 150 312 C86 312 44 296 38 246 C32 196 54 150 58 128 C60 74 94 36 150 36 Z'
  const line = (d, w = 3.4, c = C.ink) => `<path d="${d}" stroke="${c}" stroke-width="${w}" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`
  const MOUTH = {
    smile: `<ellipse cx="150" cy="167" rx="6" ry="6.5" fill="${C.tongue}"/>` + line('M139 157 Q144.5 167 150 158 Q155.5 167 161 157'),
    cat: line('M137 157 Q143.5 168 150 158 Q156.5 168 163 157'),
    grin: `<path d="M136 156 H164 Q162 178 150 178 Q138 178 136 156Z" fill="${C.ink}"/><ellipse cx="150" cy="172" rx="7" ry="4.5" fill="${C.tongue}"/>`,
    laugh: `<path d="M130 154 H170 Q168 186 150 186 Q132 186 130 154Z" fill="${C.ink}"/><ellipse cx="150" cy="178" rx="10" ry="6" fill="${C.tongue}"/>`,
    teeth: `<path d="M134 155 H166 Q165 172 150 172 Q135 172 134 155Z" fill="#fff" stroke="${C.ink}" stroke-width="3.4" stroke-linejoin="round"/>` + line('M136 163 H164', 2.4),
    smirk: line('M139 162 Q152 168 163 154'),
    tongue: line('M138 157 Q150 167 162 157') + `<path d="M143 163 Q143 181 150 181 Q157 181 157 163Z" fill="${C.tongue}"/>` + line('M150 166 V174', 1.8),
    o: `<ellipse cx="150" cy="164" rx="7" ry="9" fill="${C.ink}"/>`,
    flat: line('M141 162 H159'),
    pout: line('M146 155 Q156 159 147 163 Q156 167 146 171'),
    wavy: line('M137 163 q4.3 -7 8.6 0 t8.6 0 t8.6 0'),
    frown: line('M140 167 Q150 156 160 167'),
    cry: `<path d="M136 166 Q150 152 164 166 Q160 176 150 176 Q140 176 136 166Z" fill="${C.ink}"/>`,
    drool: line('M139 157 Q144.5 167 150 158 Q155.5 167 161 157') + `<path d="M160 162 C155 172 155 178 160 180 C165 178 165 172 160 162Z" fill="${C.sky}"/>`,
    // 尷尬但有禮貌的笑：嘴角抿著往上，一邊高一邊低
    awk: line('M139 161 Q149 167 161 158') + line('M161 158 l3.5 -2.5', 2.6),
    talk1: `<ellipse cx="150" cy="162" rx="7" ry="3" fill="${C.ink}"/>`,
    talk2: `<ellipse cx="150" cy="164" rx="9" ry="7" fill="${C.ink}"/><ellipse cx="150" cy="168" rx="5" ry="2.6" fill="${C.tongue}"/>`,
    talk3: `<ellipse cx="150" cy="166" rx="11" ry="11" fill="${C.ink}"/><ellipse cx="150" cy="172" rx="6.5" ry="3.6" fill="${C.tongue}"/>`,
  }
  // 說話的嘴：k 越大張得越開，張開一點以上才看得到舌頭
  function talkMouth(k) {
    k = Math.max(0, Math.min(1, k))
    const ry = 2.5 + 9 * k, rx = 7 + 4 * k, cy = 158 + ry * 0.6
    return `<ellipse cx="150" cy="${cy.toFixed(2)}" rx="${rx.toFixed(2)}" ry="${ry.toFixed(2)}" fill="${C.ink}"/>` +
      (k > 0.35 ? `<ellipse cx="150" cy="${(cy + ry * 0.55).toFixed(2)}" rx="${(rx * 0.55).toFixed(2)}" ry="${(ry * 0.3).toFixed(2)}" fill="${C.tongue}"/>` : '')
  }
  const star = (x, y, r) => `<path d="M${x} ${y - r} Q${x + r * 0.18} ${y - r * 0.18} ${x + r} ${y} Q${x + r * 0.18} ${y + r * 0.18} ${x} ${y + r} Q${x - r * 0.18} ${y + r * 0.18} ${x - r} ${y} Q${x - r * 0.18} ${y - r * 0.18} ${x} ${y - r}Z" fill="${C.gold}"/>`

  // 手臂：肩膀到手掌目標點的兩節手臂，手肘往哪邊彎由 bend 決定（out 往外、in 往內、up、down）
  const L = 36
  // 手臂的半長。平常是 L；演奏樂器時可以用 draw 的 armLen 加長，手才搆得到身體中間
  let AL = L
  // 袖子：把手臂從肩膀往手的方向換成布料的顏色，寬度和手臂一樣，手掌露在外面。衣服款式的 sleeve() 回傳 { len, color, cuff }：
  // len 是袖長佔整條手臂的比例（0～1），cuff 是袖口的顏色（不寫就沒有袖口）
  function sleeve(sx, sy, ex, ey, tx, ty) {
    const sl = OUTFIT().sleeve && OUTFIT().sleeve()
    if (!sl || !sl.len) return ['', '']
    const lp = (a, b, t) => a + (b - a) * t
    const seg = (t0, t1) => {
      const B = (t) => [lp(lp(sx, ex, t), lp(ex, tx, t), t), lp(lp(sy, ey, t), lp(ey, ty, t), t)]
      const p0 = B(t0), p2 = B(t1), cx = lp(lp(sx, ex, t0), lp(ex, tx, t0), t1), cy = lp(lp(sy, ey, t0), lp(ey, ty, t0), t1)
      return `M${p0[0].toFixed(1)} ${p0[1].toFixed(1)} Q${cx.toFixed(1)} ${cy.toFixed(1)} ${p2[0].toFixed(1)} ${p2[1].toFixed(1)}`
    }
    const dark = edge(sl.color), n = sl.len, cw = 0.13
    // 手舉到肩膀旁邊時手臂折得很短，沿著手臂畫會把手掌蓋住；改成畫一截從下面伸上來的前臂，墊在手掌後面
    if (Math.hypot(tx - sx, ty - sy) < AL * 1.1) {
      const bx = sx + (sx < 150 ? 8 : -8), by = sy + 44, d = `M${bx} ${by} L${tx.toFixed(1)} ${(ty + 6).toFixed(1)}`
      const k = (t) => `M${(bx + (tx - bx) * t).toFixed(1)} ${(by + (ty + 6 - by) * t).toFixed(1)} L${tx.toFixed(1)} ${(ty + 6).toFixed(1)}`
      return [`<path d="${d}" stroke="${dark}" stroke-width="35" fill="none" stroke-linecap="round"/><path d="${d}" stroke="${sl.color}" stroke-width="30" fill="none" stroke-linecap="round"/>` +
        (sl.cuff ? `<path d="${k(0.5)}" stroke="${dark}" stroke-width="37" fill="none"/><path d="${k(0.56)}" stroke="${sl.cuff}" stroke-width="32" fill="none"/>` : ''), '']
    }
    return ['', `<circle cx="${sx}" cy="${sy}" r="17.5" fill="${dark}"/><path d="${seg(0, n)}" stroke="${dark}" stroke-width="35" fill="none"/>` +
      `<circle cx="${sx}" cy="${sy}" r="15" fill="${sl.color}"/><path d="${seg(0, n - 0.012)}" stroke="${sl.color}" stroke-width="30" fill="none"/>` +
      (sl.cuff ? `<path d="${seg(n - cw - 0.02, n)}" stroke="${dark}" stroke-width="37" fill="none"/><path d="${seg(n - cw - 0.005, n - 0.015)}" stroke="${sl.cuff}" stroke-width="32" fill="none"/>` : '')]
  }
  function arm(sx, sy, tx, ty, bend = 'out', thumb = false) {
    const L = AL
    let dx = tx - sx, dy = ty - sy, d = Math.hypot(dx, dy)
    const max = 2 * L * 0.995
    if (d > max) { tx = sx + dx / d * max; ty = sy + dy / d * max; d = max }
    const base = Math.atan2(ty - sy, tx - sx), off = Math.acos(Math.min(1, d / (2 * L)))
    const e = [1, -1].map((s) => [sx + L * Math.cos(base + s * off), sy + L * Math.sin(base + s * off)])
    const score = { out: (p) => Math.abs(p[0] - 150), in: (p) => -Math.abs(p[0] - 150), up: (p) => -p[1], down: (p) => p[1] }[bend]
    const [ex, ey] = score(e[0]) >= score(e[1]) ? e[0] : e[1]
    // 用曲線連過手肘，手臂看起來是軟軟的一條，不會有尖尖的關節
    const p = `M${sx} ${sy} Q${ex.toFixed(1)} ${ey.toFixed(1)} ${tx.toFixed(1)} ${ty.toFixed(1)}`
    const [slUnder, slOver] = sleeve(sx, sy, ex, ey, tx, ty)
    return slUnder + `<path d="${p}" stroke="${C.crease}" stroke-width="35" fill="none" stroke-linecap="round" stroke-linejoin="round"/>` +
      `<path d="${p}" stroke="${C.fur}" stroke-width="30" fill="none" stroke-linecap="round" stroke-linejoin="round"/>` +
      slOver +
      (thumb ? `<ellipse cx="${tx}" cy="${ty - 17}" rx="7.5" ry="10" fill="${C.fur}" stroke="${C.crease}" stroke-width="2.6"/>` : '') +
      `<path d="M${tx - 6} ${ty + 6} v5 M${tx + 1} ${ty + 8} v5" stroke="${C.crease}" stroke-width="2.4" stroke-linecap="round" opacity=".8"/>`
  }

  function eyes(o) {
    const kind = o.eyes || 'open', [lx, ly] = o.look || [0, 0], bl = 1 - (o.blink || 0) * 0.9
    const R = kind === 'wow' ? 30 : 26, pr = kind === 'wow' ? 4.6 : 6.5
    const white = (cx) => `<ellipse cx="${cx}" cy="126" rx="${R}" ry="${R * bl}" fill="#fff"/>`
    const pupil = (cx) => bl < 0.4 ? '' : `<circle cx="${cx + lx}" cy="${129 + ly}" r="${pr}" fill="${C.ink}"/>`
    const up = (a, b) => line(`M${a} 134 Q${(a + b) / 2} 104 ${b} 134`, 7)
    const down = (a, b) => line(`M${a} 128 Q${(a + b) / 2} 142 ${b} 128`, 6)
    const pair = white(120) + white(180) + pupil(127) + pupil(173)
    if (kind === 'happy') return up(98, 142) + up(158, 202)
    if (kind === 'sleep') return down(100, 140) + down(160, 200)
    // 沉浸：閉眼，眉頭微微往上，像被音樂打動
    if (kind === 'tender') return down(100, 140) + down(160, 200) + line('M102 114 Q118 104 138 103 M162 103 Q182 104 198 114', 4.5, C.crease)
    if (kind === 'wink') return white(120) + pupil(127) + up(158, 202)
    if (kind === 'half') return pair + `<path d="M90 96 H210 V122 H90Z" fill="${C.fur}"/>` + line('M95 122 H145 M155 122 H205', 5, C.crease)
    if (kind === 'sad') return white(120) + white(180) + pupil(124) + pupil(176) + `<path d="M90 104 L142 92 L150 104 L90 122Z M210 104 L158 92 L150 104 L210 122Z" fill="${C.fur}"/>` + line('M96 118 L140 106 M204 118 L160 106', 4.5, C.crease)
    if (kind === 'firm') return pair + `<path d="M90 96 L150 96 L142 114 L90 104Z M210 96 L150 96 L158 114 L210 104Z" fill="${C.fur}"/>` + line('M96 106 L140 114 M204 106 L160 114', 4.5, C.crease)
    return pair
  }

  // 帽子款式：window.HAT_STYLE，cap 是紅色棒球帽（預設），conductor 是列車長／機長帽（硬帽簷、金色帽繩，金框徽章的底是帽子的顏色，字母是白色）
  //   crown 是帽冠外形（轉身時臉部圖案用它裁切）；base 是帽冠本體；front 是正面的字或徽章；back 是背面的樣子；rim 是帽冠下緣；brim(正面程度) 是帽簷
  //   列車長帽的顏色用 window.HAT_COLOR（專案的品牌色），沒有就是深藍色；帽頂的亮面、帽身的暗面從這個顏色調出來
  const GOLD = '#E8BE4F', GOLD_D = '#B8892A', VISOR = '#10151F'
  const shade = (hex, f) => '#' + [1, 3, 5].map((i) => { const v = parseInt(hex.slice(i, i + 2), 16); return Math.round(f < 0 ? v * (1 + f) : v + (255 - v) * f).toString(16).padStart(2, '0') }).join('')
  const HC = () => (typeof window !== 'undefined' && window.HAT_COLOR) || '#22355E'
  // 其他款式：有設 window.HAT_COLOR 就用它，沒有就用那一款自己的預設色
  const HX = (d) => (typeof window !== 'undefined' && window.HAT_COLOR) || d
  const HATS = {
    cap: {
      crown: 'M86 64 C82 4 218 4 214 64 Q150 82 86 64Z',
      base: () => `<path d="M86 64 C82 4 218 4 214 64 Q150 82 86 64Z" fill="${C.red}"/>
     <path d="M104 50 C102 26 120 14 140 12 C122 20 114 34 116 54Z" fill="${C.redLight}" opacity=".75"/>
     <path d="M150 10 C136 26 132 50 134 72 M150 10 C164 26 168 50 166 72" stroke="${C.redDark}" stroke-width="2.6" fill="none" opacity=".45"/>`,
      front: (L) => `<text x="150" y="58" font-size="34" font-weight="900" fill="#fff" text-anchor="middle" font-family="'Arial Black','Segoe UI Black',Arial,sans-serif">${L}</text>`,
      back: () => `<path d="M128 75 Q150 44 172 75Z" fill="${C.fur}"/><path d="M124 72 Q150 80 176 72" stroke="${C.redDark}" stroke-width="6" fill="none" stroke-linecap="round"/>`,
      rim: () => `<path d="M86 64 Q150 82 214 64" stroke="${C.redDark}" stroke-width="5" fill="none" stroke-linecap="round"/><circle cx="150" cy="10" r="6.5" fill="${C.redDark}"/>`,
      brim: (k = 1) => `<path d="M76 68 Q150 90 224 68 Q240 86 218 100 Q150 120 82 100 Q60 86 76 68Z" fill="${C.redDark}"/><path d="M84 76 Q150 98 216 76 Q226 86 212 92 Q150 108 88 92 Q74 86 84 76Z" fill="#C81E15" opacity="${k}"/>`,
    },
    conductor: {
      crown: 'M90 70 L74 24 Q150 2 226 24 L210 70 Q150 86 90 70Z',
      base: () => `<path d="M90 70 L74 24 Q150 2 226 24 L210 70 Q150 86 90 70Z" fill="${HC()}"/>
     <ellipse cx="150" cy="22" rx="76" ry="14" fill="${shade(HC(), 0.18)}"/><ellipse cx="150" cy="21" rx="62" ry="9" fill="${shade(HC(), 0.4)}" opacity=".45"/>
     <path d="M84 34 L94 64" stroke="#fff" stroke-width="5" opacity=".12" stroke-linecap="round"/>
     <path d="M88 54 Q150 70 212 54 L210 70 Q150 86 90 70Z" fill="#141B2E"/>`,
      front: (L) => `<path d="M92 60 Q150 76 208 60" stroke="${GOLD}" stroke-width="4" fill="none" stroke-linecap="round"/>
     <circle cx="94" cy="61" r="4.5" fill="${GOLD}" stroke="${GOLD_D}" stroke-width="1.2"/><circle cx="206" cy="61" r="4.5" fill="${GOLD}" stroke="${GOLD_D}" stroke-width="1.2"/>
     <path d="M134 36 Q118 26 100 30 Q112 34 118 37 Q108 39 102 44 Q118 46 136 42Z M166 36 Q182 26 200 30 Q188 34 182 37 Q192 39 198 44 Q182 46 164 42Z" fill="${GOLD}" stroke="${GOLD_D}" stroke-width="1"/>
     <circle cx="150" cy="38" r="17" fill="${GOLD}" stroke="${GOLD_D}" stroke-width="1.6"/><circle cx="150" cy="38" r="13.5" fill="${HC()}"/>
     <text x="150" y="46" font-size="21" font-weight="900" fill="#fff" text-anchor="middle" font-family="'Arial Black','Segoe UI Black',Arial,sans-serif">${L}</text>`,
      back: () => `<path d="M96 62 Q150 78 204 62" stroke="${GOLD}" stroke-width="3" fill="none" opacity=".7"/>`,
      rim: () => '',
      brim: (k = 1) => `<path d="M84 68 Q150 88 216 68 Q226 82 210 92 Q150 108 90 92 Q74 82 84 68Z" fill="${VISOR}"/><path d="M96 80 Q150 96 204 80" stroke="#4A5570" stroke-width="3" fill="none" stroke-linecap="round" opacity="${(0.8 * k).toFixed(2)}"/>`,
    },
    // 以下五款是平塗的畫法：色塊加少量同色系的線條，不加外框線和高光
    // 毛帽：冬天戴的毛帽，往下拉到蓋住耳朵。淺藍綠的帽身配珊瑚紅的直條紋與毛球，帽緣是深一階的藍綠；字母放在一塊深色的布標上
    beanie: {
      crown: 'M70 86 C52 -22 248 -22 230 86 Q150 108 70 86Z',
      base: () => { const c = HX('#8FD0C9'), r = '#E8677B'; return `<circle cx="150" cy="-8" r="19" fill="${r}"/>
     <path d="M70 86 C52 -22 248 -22 230 86 Q150 108 70 86Z" fill="${c}"/>
     <path d="M98 20 Q84 46 84 76 M124 8 Q116 42 116 82 M150 4 V86 M176 8 Q184 42 184 82 M202 20 Q216 46 216 76" stroke="${r}" stroke-width="6" fill="none" stroke-linecap="round"/>` },
      front: (L) => `<rect x="126" y="26" width="48" height="34" rx="8" fill="${shade(HX('#8FD0C9'), -0.3)}"/><text x="150" y="53" font-size="27" font-weight="900" fill="#fff" text-anchor="middle" font-family="'Arial Black','Segoe UI Black',Arial,sans-serif">${L}</text>`,
      back: () => '',
      rim: () => `<path d="M64 62 Q150 86 236 62 L236 92 Q150 118 64 92Z" fill="${shade(HX('#8FD0C9'), -0.3)}"/>`,
      brim: () => '',
    },
    // 漁夫帽：圓筒帽身，一圈往下斜的帽簷
    bucket: {
      ring: true, r: 38, /* r：帽身比較窄的款式，轉身時字母繞的半徑要小一點，才不會跑出帽身被切掉（沒寫是 62） */
      crown: 'M94 66 C90 12 210 12 206 66 Q150 82 94 66Z',
      base: () => { const c = HX('#D8C49A'); return `<path d="M94 66 C90 12 210 12 206 66 Q150 82 94 66Z" fill="${c}"/>
     <path d="M94 52 Q150 68 206 52 L206 66 Q150 82 94 66Z" fill="${shade(c, -0.3)}"/>` },
      front: (L) => `<text x="150" y="47" font-size="27" font-weight="900" fill="#fff" text-anchor="middle" font-family="'Arial Black','Segoe UI Black',Arial,sans-serif">${L}</text>`,
      back: () => '',
      rim: () => '',
      brim: (k = 1) => { const c = HX('#D8C49A'); return `<path d="M92 62 Q150 80 208 62 Q240 78 234 102 Q150 128 66 102 Q60 78 92 62Z" fill="${shade(c, -0.14)}"/>
     <path d="M80 92 Q150 114 220 92" stroke="${shade(c, -0.3)}" stroke-width="3" fill="none" stroke-linecap="round" opacity="${(0.8 * k).toFixed(2)}"/>` },
    },
    // 鴨舌帽（報童帽）：扁扁的帽身往前鼓，前面一片短帽舌
    flatcap: {
      crown: 'M82 68 C76 30 124 10 158 10 C200 10 226 36 218 68 Q150 86 82 68Z',
      base: () => { const c = HX('#8A7460'); return `<path d="M82 68 C76 30 124 10 158 10 C200 10 226 36 218 68 Q150 86 82 68Z" fill="${c}"/>
     <path d="M152 16 Q120 34 104 66 M152 16 Q150 44 150 76 M152 16 Q184 34 198 66" stroke="${shade(c, -0.28)}" stroke-width="3" fill="none" stroke-linecap="round"/>
     <circle cx="152" cy="15" r="6" fill="${shade(c, -0.35)}"/>` },
      front: (L) => `<text x="150" y="61" font-size="22" font-weight="900" fill="#fff" text-anchor="middle" font-family="'Arial Black','Segoe UI Black',Arial,sans-serif">${L}</text>`,
      back: () => '',
      rim: () => '',
      brim: () => `<path d="M90 70 Q150 90 210 70 Q222 84 206 94 Q150 110 94 94 Q78 84 90 70Z" fill="${shade(HX('#8A7460'), -0.35)}"/>`,
    },
    // 貝雷帽：軟軟的一片往一邊垂，頂上一小截蒂頭
    beret: {
      crown: 'M84 64 C64 18 236 6 224 58 Q150 86 84 64Z',
      base: () => { const c = HX('#B5525E'); return `<path d="M150 12 q3 -13 11 -9" stroke="${shade(c, -0.3)}" stroke-width="6" fill="none" stroke-linecap="round"/>
     <path d="M84 64 C64 18 236 6 224 58 Q150 86 84 64Z" fill="${c}"/>` },
      front: (L) => `<text x="150" y="56" font-size="28" font-weight="900" fill="#fff" text-anchor="middle" font-family="'Arial Black','Segoe UI Black',Arial,sans-serif">${L}</text>`,
      back: () => '',
      rim: () => `<path d="M84 64 Q150 86 224 58" stroke="${shade(HX('#B5525E'), -0.3)}" stroke-width="8" fill="none" stroke-linecap="round"/>`,
      brim: () => '',
    },
    // 草帽：平頂、寬帽簷、一圈緞帶（緞帶用品牌色）
    straw: {
      ring: true, r: 34,
      crown: 'M100 64 C98 20 202 20 200 64 Q150 78 100 64Z',
      base: () => { const c = '#F0D896', r = HX('#E8677B'); return `<path d="M100 64 C98 20 202 20 200 64 Q150 78 100 64Z" fill="${c}"/>
     <path d="M100 48 Q150 62 200 48 L200 64 Q150 78 100 64Z" fill="${r}"/>` },
      front: (L) => `<text x="150" y="44" font-size="21" font-weight="900" fill="${shade('#F0D896', -0.5)}" text-anchor="middle" font-family="'Arial Black','Segoe UI Black',Arial,sans-serif">${L}</text>`,
      back: () => '',
      rim: () => '',
      brim: (k = 1) => { const c = '#F0D896'; return `<path d="M100 62 Q150 78 200 62 L248 72 Q266 92 230 106 Q150 130 70 106 Q34 92 52 72Z" fill="${shade(c, -0.12)}"/>
     <path d="M74 94 Q150 118 226 94" stroke="${shade(c, -0.3)}" stroke-width="3" fill="none" stroke-linecap="round" opacity="${(0.8 * k).toFixed(2)}"/>` },
    },
  }
  // ── 衣服：貼著身體畫（被身體的輪廓裁切），從臉頰下面（y 204）到大腿（y 282），下面露出一截毛和腳；袖子跟著手臂走 ──
  // 設定檔 brand.outfit 寫款式、brand.outfitColor 寫顏色。每一款的零件（沒有的不用寫）：
  //   all()    正面背面都看得到的衣身
  //   front()  只有正面看得到的：門襟、扣子、口袋、外套敞開的前襟
  //   back()   只有背面看得到的：後領、背上的剪接線、燕尾
  //   collar() 只有正面看得到、不裁切的：領子、領結（可以稍微超出身體）
  //   sleeve() 袖子，回傳 { len, color, cuff }
  //   tails()  只有背面看得到、垂到身體外面的：燕尾。回傳兩段：[不跟著轉的外形, 跟著背面轉的細節]
  // 臉在 y 200 以上；身體最寬處大約 x 38～262、底部在 y 312
  const OC = (d) => (typeof window !== 'undefined' && window.OUTFIT_COLOR) || d
  // 外框線的顏色：淺色布料用深一點的線，深色布料用淺一點的線，才看得出袖子和衣身的分界
  const edge = (col) => { const v = [1, 3, 5].reduce((a, i) => a + parseInt(col.slice(i, i + 2), 16), 0); return v < 260 ? shade(col, 0.2) : shade(col, -0.24) }
  const TOP = 'M-10 205 C80 209 220 208 310 203', HEM = 'C250 287 210 282 150 284 C100 282 60 287 -10 281'
  const tube = (col, hem = true) => `<path d="${TOP} V280 ${HEM}Z" fill="${col}"/>` + (hem ? `<path d="M310 280 ${HEM}" stroke="${edge(col)}" stroke-width="3" fill="none"/>` : '')
  const buttons = (ys, x, fill, line) => ys.map((y) => `<circle cx="${x}" cy="${y}" r="3" fill="${fill}"${line ? ` stroke="${line}" stroke-width="1.4"` : ''}/>`).join('')
  // 預設顏色：襯衫用沉穩的藍、燕尾服用黑，其他用莫蘭迪色系（帶灰的紫、綠、藍），和大橘的橘色放在一起不會搶
  const MORANDI = { purple: '#9B8DAE', green: '#8DA690', blue: '#7D96B0' }
  const SKY = '#4F74A8', INK = '#23262D'
  const OUTFITS = {
    none: { all: () => '', front: () => '', back: () => '' },
    // 襯衫：尖領、門襟一排扣子、胸前口袋、長袖有袖口
    shirt: {
      all: () => tube(OC(SKY)),
      front: () => { const c = OC(SKY), e = edge(c); return `<path d="M150 212 V284" stroke="${e}" stroke-width="3"/>` + buttons([229, 245, 261, 276], 155, '#FFFFFF', e) +
        `<path d="M166 236 L187 235 L188 252 C182 258 173 258 167 252Z" fill="none" stroke="${e}" stroke-width="3" stroke-linejoin="round"/>` },
      collar: () => { const c = OC(SKY), e = edge(c); return `<path d="M120 204 L150 212 L137 229Z M180 203 L150 212 L163 229Z" fill="${c}" stroke="${e}" stroke-width="3" stroke-linejoin="round"/>` },
      back: () => { const e = edge(OC(SKY)); return `<path d="M28 214 Q150 226 272 212" stroke="${e}" stroke-width="3" fill="none"/><path d="M66 232 Q150 240 234 230" stroke="${e}" stroke-width="2.6" fill="none"/><path d="M146 238 L145 262 M154 238 L157 258" stroke="${e}" stroke-width="2.4" stroke-linecap="round"/>` },
      sleeve: () => ({ len: 0.8, color: OC(SKY), cuff: shade(OC(SKY), 0.5) }),
    },
    // 燕尾服：黑外套前襟敞開、白襯衫、黑領結，背面兩片燕尾垂到腳邊
    tux: {
      all: () => tube(OC(INK), false) + `<path d="M-10 270 H62 L57 330 H-10Z M310 270 H238 L243 330 H310Z" fill="${OC(INK)}"/>`,
      front: () => { const c = OC(INK); return `<path d="M62 279 C85 271 115 268 150 274 C185 268 215 271 238 278 V300 H62Z" fill="${C.fur}"/>
        <path d="M124 204 H176 L163 257 L150 274 L137 257Z" fill="#FFFFFF"/><path d="M115 204 H127 L141 260 L150 274 L134 260Z M185 204 H173 L159 260 L150 274 L166 260Z" fill="${shade(c, 0.14)}"/>` +
        buttons([230, 243, 256], 150, c) + `<circle cx="131" cy="266" r="2.8" fill="${shade(c, 0.3)}"/><circle cx="169" cy="266" r="2.8" fill="${shade(c, 0.3)}"/>` },
      collar: () => `<path d="M136 204 L150 211 L144 218Z M164 204 L150 211 L156 218Z" fill="#FFFFFF"/><path d="M150 212 L131 203 C128 209 128 217 131 223Z M150 212 L169 203 C172 209 172 217 169 223Z" fill="#111111"/><rect x="145" y="207.5" width="10" height="9" rx="3" fill="${shade(OC(INK), 0.06)}"/>`,
      back: () => { const c = OC(INK), e = edge(c); return `<path d="M28 214 Q150 226 272 212" stroke="${e}" stroke-width="3" fill="none"/>
        <path d="M150 222 V262" stroke="${e}" stroke-width="2.4" fill="none" opacity=".8"/>` },
      // 燕尾：從腰往下垂到腳邊，下襬比身體稍寬，中間開衩往下尖，腰上兩顆扣子。畫在腳的前面，腳從下襬露出來
      tails: () => { const c = OC(INK), e = edge(c); return [`<path d="M40 258 C32 286 34 304 52 314 Q102 320 143 334 L150 280 L157 334 Q198 320 248 314 C266 304 268 286 260 258Z" fill="${c}" stroke="${e}" stroke-width="2.6" stroke-linejoin="round"/>`,
        `<path d="M150 262 V280" stroke="${e}" stroke-width="2.4" opacity=".8"/><path d="M134 264 Q150 269 166 264" stroke="${e}" stroke-width="2.4" fill="none"/><circle cx="134" cy="263" r="4" fill="${shade(c, 0.12)}" stroke="${e}" stroke-width="1.6"/><circle cx="166" cy="263" r="4" fill="${shade(c, 0.12)}" stroke="${e}" stroke-width="1.6"/>`] },
      sleeve: () => ({ len: 0.8, color: OC(INK), cuff: '#FFFFFF' }),
    },
    // 外套：翻領、兩顆扣子、長袖
    coat: {
      all: () => tube(OC(MORANDI.blue)),
      front: () => { const c = OC(MORANDI.blue), e = edge(c); return `<path d="M128 204 L150 244 L172 204Z" fill="${C.fur}"/><path d="M128 204 L150 244 L131 236 L112 206Z M172 204 L150 244 L169 236 L188 205Z" fill="${shade(c, 0.2)}" stroke="${e}" stroke-width="2.6" stroke-linejoin="round"/>
        <path d="M150 244 V284" stroke="${e}" stroke-width="3"/>` + buttons([256, 272], 157, e) + `<path d="M178 258 h24 v13 q-12 6 -24 0Z" fill="none" stroke="${e}" stroke-width="2.6"/>` },
      back: () => { const e = edge(OC(MORANDI.blue)); return `<path d="M28 214 Q150 226 272 212" stroke="${e}" stroke-width="3" fill="none"/><path d="M150 222 V284" stroke="${e}" stroke-width="2.4"/>` },
      sleeve: () => ({ len: 0.8, color: OC(MORANDI.blue), cuff: shade(OC(MORANDI.blue), 0.25) }),
    },
    // 背心：V 領、兩顆扣子，沒有袖子
    vest: {
      all: () => tube(OC(MORANDI.purple)),
      front: () => { const c = OC(MORANDI.purple), e = edge(c); return `<path d="M124 204 L150 246 L176 204Z" fill="${C.fur}"/><path d="M124 204 L150 246 L176 204" stroke="${e}" stroke-width="3.4" fill="none" stroke-linejoin="round"/>
        <path d="M150 246 V284" stroke="${e}" stroke-width="3"/>` + buttons([258, 272], 157, '#FFF6D8') },
      back: () => `<path d="M150 208 V284" stroke="${edge(OC(MORANDI.purple))}" stroke-width="2.4" opacity=".7"/>`,
    },
    // T 恤：圓領、短袖
    tee: {
      all: () => tube(OC(MORANDI.green)),
      front: () => { const c = OC(MORANDI.green), e = edge(c); return `<path d="M124 204 Q150 234 176 204Z" fill="${C.fur}"/><path d="M124 205 Q150 234 176 205" stroke="${e}" stroke-width="4.5" fill="none"/>` },
      back: () => `<path d="M116 207 Q150 218 184 206" stroke="${edge(OC(MORANDI.green))}" stroke-width="4" fill="none"/>`,
      sleeve: () => ({ len: 0.42, color: OC(MORANDI.green) }),
    },
    // 圍巾：繞脖子一圈，正面垂下一段
    scarf: {
      all: () => `<path d="M30 200 Q150 226 270 200 V222 Q150 250 30 222Z" fill="${OC(MORANDI.green)}"/><path d="M30 211 Q150 238 270 211" stroke="${shade(OC(MORANDI.green), -0.25)}" stroke-width="2.4" fill="none" opacity=".6"/>`,
      front: () => `<path d="M182 228 L196 278 L172 284 L164 234Z" fill="${OC(MORANDI.green)}" stroke="${shade(OC(MORANDI.green), -0.25)}" stroke-width="2.4" stroke-linejoin="round"/><path d="M176 280 v8 M184 278 v8 M192 276 v8" stroke="${OC(MORANDI.green)}" stroke-width="3" stroke-linecap="round"/>`,
      back: () => '',
    },
    // 領結
    bowtie: {
      all: () => '',
      front: () => `<path d="M150 212 L122 198 V228Z M150 212 L178 198 V228Z" fill="${OC(MORANDI.purple)}" stroke="${shade(OC(MORANDI.purple), -0.25)}" stroke-width="2.6" stroke-linejoin="round"/><circle cx="150" cy="212" r="7" fill="${shade(OC(MORANDI.purple), -0.15)}"/>`,
      back: () => '',
    },
  }
  const OUTFIT = () => OUTFITS[(typeof window !== 'undefined' && window.OUTFIT_STYLE) || 'none'] || OUTFITS.none
  const HAT = () => HATS[(typeof window !== 'undefined' && window.HAT_STYLE) || 'cap'] || HATS.cap
  const LETTER = () => (typeof window !== 'undefined' && window.HAT_LETTER) || 'W'

  function hat() {
    // 帽冠罩住頭頂，下緣順著額頭的弧度；帽簷朝前，帽簷下方在臉上留一道陰影，看起來是真的戴在頭上
    const H = HAT()
    return `<g transform="rotate(-4 150 62)">
     <path d="M84 100 Q150 122 216 100 Q214 110 150 124 Q86 110 84 100Z" fill="rgba(120,50,0,.16)"/>
     ${H.base()}${H.rim()}${H.front(LETTER())}${H.brim(1)}
    </g>`
  }

  // 腳：f = [左右位移, 上下位移（負的是抬起）, 旋轉角度]。side 1 是左腳、-1 是右腳
  function foot(cx, f, side) {
    const [dx, dy, rot] = f, x = cx + dx, y = 312 + dy
    return `<g transform="rotate(${rot} ${x} ${y})"><ellipse cx="${x}" cy="${y}" rx="27" ry="14" fill="${C.fur}" stroke="${C.crease}" stroke-width="3.2"/>` +
      `<path d="M${x - 7} ${y - 6} v7 M${x + 5} ${y - 6} v7" stroke="${C.crease}" stroke-width="2.6" stroke-linecap="round"/></g>`
  }

  // 尾巴的各種造型。sway 是擺動角度；front 為真時畫在身體前面
  function tailSvg(kind, sway) {
    const stroke = (d, w = 26, outline = false) => (outline ? `<path d="${d}" stroke="${C.crease}" stroke-width="${w + 5}" fill="none" stroke-linecap="round" stroke-linejoin="round"/>` : '') +
      `<path d="${d}" stroke="${C.fur}" stroke-width="${w}" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`
    const rot = (inner, deg) => `<g transform="rotate(${deg.toFixed(1)} 236 286)">${inner}</g>`
    const heart = (x, y, k = 1) => `<path transform="translate(${x} ${y}) scale(${k})" d="M0 6 C-14 -6 -10 -20 0 -12 C10 -20 14 -6 0 6Z" fill="${C.tongue}"/>`
    switch (kind) {
      case 'up': return { svg: rot(stroke('M236 284 C266 280 276 240 270 196 C268 176 282 166 294 176'), sway) }
      case 'question': return { svg: rot(stroke('M236 286 C268 282 282 246 278 212 C275 180 302 166 316 182 C328 198 316 218 298 216'), sway * 0.4) }
      case 'curl': return { svg: rot(stroke('M236 286 C276 286 298 250 286 214 C278 190 250 196 254 216 C258 232 280 228 276 210'), sway) }
      case 'droop': return { svg: rot(stroke('M236 288 C262 298 272 318 268 338'), sway * 0.3) }
      case 'puff': return { svg: rot(stroke('M236 284 C262 278 272 230 266 172', 40) + `<path d="M248 166 l-12 -10 M268 152 v-16 M288 166 l12 -10 M292 196 l14 -4" stroke="${C.crease}" stroke-width="4" stroke-linecap="round"/>`, sway * 0.3) }
      case 'point': return { svg: rot(stroke('M236 288 C272 296 302 272 344 262') + `<path d="M344 262 l-10 -12 M344 262 l-14 6" stroke="${C.crease}" stroke-width="4" stroke-linecap="round"/>`, sway * 0.3) }
      case 'heart': return { svg: rot(stroke('M236 284 C266 280 276 240 270 196'), sway) + heart(272 + sway * 0.8, 170, 1.6) }
      case 'wrap': return { front: true, svg: stroke('M232 292 C262 324 214 342 150 338 C112 336 90 328 96 314', 24, true) }
      default: return { svg: rot(stroke('M236 286 C278 290 300 262 288 226'), sway * 2) }
    }
  }

  const PROPS = {
    glass: (h) => `<g transform="translate(${h[0]} ${h[1]}) rotate(-30)"><rect x="-6" y="-4" width="12" height="44" rx="6" fill="#6B4A2B"/><circle cx="0" cy="-30" r="27" fill="rgba(180,225,255,.45)" stroke="#3E4C59" stroke-width="7"/><path d="M-12 -40 Q-6 -48 4 -48" stroke="#fff" stroke-width="4" fill="none" stroke-linecap="round"/></g>`,
    treat: () => `<g transform="rotate(-8 150 214)"><rect x="140" y="176" width="20" height="70" rx="8" fill="#F2B84B"/><rect x="143" y="168" width="14" height="14" rx="4" fill="#fff"/><path d="M144 206 h12 M144 218 h12" stroke="#C7861A" stroke-width="3" stroke-linecap="round"/></g>`,
    box: () => `<path d="M14 254 L44 222 H256 L286 254 Z" fill="#B98A55"/><path d="M28 254 H272 V318 Q272 328 262 328 H38 Q28 328 28 318 Z" fill="#D2A26A"/><path d="M14 254 H286" stroke="#A9793F" stroke-width="6" stroke-linecap="round"/><path d="M150 254 V328" stroke="#B98A55" stroke-width="5"/><rect x="116" y="272" width="68" height="32" rx="6" fill="#fff" opacity=".85"/><path d="M150 278 C143 282 143 292 150 296 C157 292 157 282 150 278Z" fill="${C.leaf}"/>`,
  }

  // 剪刀：(x, y) 是握把的位置，ang 是刀尖朝的方向，open 0~1 是刀刃張開的程度
  function scissors(x, y, ang, open = 0) {
    const a = 3 + 26 * Math.max(0, Math.min(1, open))
    const piece = (r) => `<g transform="rotate(${r.toFixed(1)})"><path d="M2 -2.8 L48 -0.6 Q50 0 48 0.8 L2 2.8Z" fill="#D5DCE2" stroke="#56636E" stroke-width="1.6" stroke-linejoin="round"/><ellipse cx="-15" cy="0" rx="10" ry="6.5" fill="none" stroke="${C.red}" stroke-width="5"/></g>`
    return `<g transform="translate(${x.toFixed(1)} ${y.toFixed(1)}) rotate(${ang.toFixed(1)}) translate(14 0)">${piece(a / 2)}${piece(-a / 2)}<circle r="2.6" fill="#56636E"/></g>`
  }

  // 轉身：o.turn 是轉過的角度（0 正面、180 背對鏡頭、270 是側面）。臉、帽簷、耳朵、腳、尾巴都繞著身體的中軸移動，
  // 轉到側面時臉和帽子上的字被壓窄、帽簷往旁邊伸出去，背面看得到帽子後面的開口、後腦的虎斑紋、腳底的肉球，尾巴換到身體前面。
  // 其他參數和 draw 相同；背對時手畫在身體後面，scissors {ang, open} 是右手拿的剪刀
  let UID = 0
  function drawTurn(o = {}) {
    AL = L
    const size = o.size || 300, sq = o.squash || 0, id = 'm2t' + (++UID)
    const ph = (o.turn || 0) * Math.PI / 180, c = Math.cos(ph), sn = Math.sin(ph), front = c >= 0
    const hands = o.hands || {}
    const Lh = hands.L || [50, 266, 'out'], Rh = hands.R || [250, 266, 'out']
    const feet = o.feet || {}, fL = feet.L || [0, 0, 0], fR = feet.R || [0, 0, 0]
    const f3 = (x) => x.toFixed(3)
    // 貼在身體表面、正對方位角 a 的東西：水平位置照圓柱投影移動、寬度照轉過去的角度壓窄
    const wrap = (cx, a, R) => { const a2 = a + ph, k = Math.max(0.001, Math.abs(Math.cos(a2)) / Math.cos(a)), dx = R * (Math.sin(a2) - Math.sin(a)); return { tr: `translate(${f3(cx + dx)} 0) scale(${f3(k)} 1) translate(${-cx} 0)`, facing: Math.cos(a2) } }
    const op = (x) => Math.max(0, Math.min(1, x)).toFixed(2)
    const faceT = `translate(${f3(150 + 84 * sn)} 0) scale(${f3(Math.max(0.001, c))} 1) translate(-150 0)`
    const backT = `translate(${f3(150 - 84 * sn)} 0) scale(${f3(Math.max(0.001, -c))} 1) translate(-150 0)`
    // 耳朵從背面看是左右鏡像的（寬度帶正負號），轉 180 度時剛好落在另一隻耳朵的位置
    const earW = (cx, a) => { const a2 = a + ph, cc = Math.cos(a2) / Math.cos(a), k = (cc < 0 ? -1 : 1) * Math.max(0.3, Math.abs(cc)), dx = 81 * (Math.sin(a2) - Math.sin(a)); return { tr: `translate(${f3(cx + dx)} 0) scale(${f3(k)} 1) translate(${-cx} 0)`, facing: Math.cos(a2) } }
    const earL = earW(95, -0.75), earR = earW(205, 0.75)
    const ear = (e, outer, inner) => `<g transform="${e.tr}"><path d="${outer}" fill="${C.fur}"/><path d="${inner}" fill="${C.ear}" opacity="${op(e.facing * 3)}"/><path d="${inner}" fill="${C.crease}" opacity="${op(-e.facing * 0.7)}"/></g>`
    const ft = (cx, f, a) => {
      const w = wrap(cx, a, 60), [dx, dy, rot] = f, x = cx + dx, y = 312 + dy
      return `<g transform="${w.tr}"><g transform="rotate(${rot} ${x} ${y})"><ellipse cx="${x}" cy="${y}" rx="27" ry="14" fill="${C.fur}" stroke="${C.crease}" stroke-width="3.2"/>` +
        (w.facing < 0 ? `<ellipse cx="${x}" cy="${y + 2}" rx="10" ry="6" fill="${C.tongue}" opacity="${op(-w.facing)}"/>` : `<path d="M${x - 7} ${y - 6} v7 M${x + 5} ${y - 6} v7" stroke="${C.crease}" stroke-width="2.6" stroke-linecap="round"/>`) + '</g></g>'
    }
    // 背面的尾巴：從屁股往右伸出身體外面再往上捲，和正面一樣在右邊，衣服的開衩才不會被蓋住
    const tailD = 'M150 298 C222 306 280 292 286 248 C290 218 272 202 258 214'
    const tail = front
      ? `<g transform="translate(${f3(-8 * sn)} 0)">${tailSvg(o.tail || 'swish', o.sway || 0).svg}</g>`
      : `<g transform="translate(${f3(-55 * sn)} 0) rotate(${(o.sway || 0).toFixed(1)} 150 300)"><path d="${tailD}" stroke="${C.crease}" stroke-width="31" fill="none" stroke-linecap="round"/><path d="${tailD}" stroke="${C.fur}" stroke-width="26" fill="none" stroke-linecap="round"/></g>`
    const arms = arm(74, 200, Lh[0], Lh[1], Lh[2] || 'out', Lh[3]) + arm(226, 200, Rh[0], Rh[1], Rh[2] || 'out', Rh[3]) + (o.scissors ? scissors(Rh[0], Rh[1], o.scissors.ang, o.scissors.open) : '')
    const H = HAT(), CROWN = H.crown
    const brimK = 0.4 + 0.6 * Math.abs(c)
    // 一整圈的帽簷（漁夫帽、草帽，款式寫 ring: true）轉身時不會像帽舌那樣甩到旁邊，正面背面都看得到
    const brim = H.ring ? H.brim(op(Math.abs(c) * 3)) : `<g transform="translate(${f3(150 + 70 * sn)} 0) scale(${f3(brimK)} 1) translate(-150 0)">${H.brim(op(c * 3))}</g>`
    const hatSvg = `<g transform="rotate(-4 150 62)">
     ${H.base()}
     <g clip-path="url(#${id}h)">
      ${c > 0.02 ? `<g transform="translate(${f3(150 + (H.r || 62) * sn)} 0) scale(${f3(c)} 1) translate(-150 0)">${H.front(LETTER())}</g>` : ''}
      ${c < -0.02 ? `<g transform="translate(${f3(150 - (H.r || 62) * sn)} 0) scale(${f3(-c)} 1) translate(-150 0)">${H.back()}</g>` : ''}
     </g>
     ${H.rim()}
     ${front || H.ring ? brim : ''}
    </g>`
    const face = c > 0.02 ? `<g transform="${faceT}">
      <path d="M84 100 Q150 122 216 100 Q214 110 150 124 Q86 110 84 100Z" fill="rgba(120,50,0,.16)"/>
      <g transform="translate(0 10)">
      ${o.blush ? `<ellipse cx="86" cy="160" rx="15" ry="8.5" fill="${C.blush}" opacity="${(0.45 + 0.35 * o.blush).toFixed(2)}"/><ellipse cx="214" cy="160" rx="15" ry="8.5" fill="${C.blush}" opacity="${(0.45 + 0.35 * o.blush).toFixed(2)}"/>` : ''}
      ${eyes(o)}
      <g transform="translate(0 6)">${o.mouth === 'talkv' ? talkMouth(o.talk || 0) : MOUTH[o.mouth || 'smile']}</g>
      </g></g>` : ''
    const stripes = c < -0.02 ? `<g transform="${backT}">${line('M116 104 Q150 116 184 104', 5, C.crease)}${line('M122 124 Q150 134 178 124', 5, C.crease)}${line('M132 143 Q150 150 168 143', 4.5, C.crease)}</g>` : ''
    const sx = 0.9 + 0.1 * Math.abs(c)
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${(size * 1.16).toFixed(0)}" viewBox="0 0 300 348" style="overflow:visible">
 <defs><clipPath id="${id}b"><path d="${BODY}"/></clipPath><clipPath id="${id}h"><path d="${CROWN}"/></clipPath></defs>
 <ellipse cx="150" cy="322" rx="112" ry="12" fill="rgba(18,53,91,.12)"/>
 <g transform="translate(0 ${(-(o.bob || 0)).toFixed(2)}) rotate(${(o.tilt || 0).toFixed(2)} 150 318) translate(150 318) scale(${f3(sx * (1 + sq * 0.5))} ${f3(1 - sq)}) translate(-150 -318)">
  ${front ? tail : arms}
  ${ear(earL, 'M66 96 C62 62 62 30 76 20 C88 14 116 36 128 52 Z', 'M76 84 C74 62 74 42 81 34 C90 34 106 46 114 56 Z')}
  ${ear(earR, 'M234 96 C238 62 238 30 224 20 C212 14 184 36 172 52 Z', 'M224 84 C226 62 226 42 219 34 C210 34 194 46 186 56 Z')}
  ${front || H.ring ? '' : `<g transform="translate(0 ${(o.nod || 0).toFixed(2)}) rotate(-4 150 62)">${brim}</g>`}
  <path d="${BODY}" fill="${C.fur}"/>
  <path d="M96 304 Q84 268 108 248 M204 304 Q216 268 192 248" stroke="${C.crease}" stroke-width="4" fill="none" stroke-linecap="round" opacity="${op(Math.abs(c) * 1.5)}"/>
  ${front ? '' : tail}
  <g clip-path="url(#${id}b)">${OUTFIT().all()}${c > 0.02 ? `<g transform="${faceT}">${OUTFIT().front()}</g>` : ''}${c < -0.02 ? `<g transform="${backT}">${OUTFIT().back()}</g>` : ''}</g>${c > 0.02 && OUTFIT().collar ? `<g transform="${faceT}">${OUTFIT().collar()}</g>` : ''}
  ${ft(112, fL, -0.45)}${ft(188, fR, 0.45)}${c < -0.2 && OUTFIT().tails ? `<g opacity="${op((-c - 0.2) * 3)}">${OUTFIT().tails()[0]}<g transform="${backT}">${OUTFIT().tails()[1]}</g></g>` : ''}
  <g transform="translate(0 ${(o.nod || 0).toFixed(2)})">
   <g clip-path="url(#${id}b)">${face}${stripes}</g>
   ${hatSvg}
   ${o.sweat && c > 0.3 ? `<path transform="translate(${f3(84 * sn)} 0)" d="M236 104 C227 120 225 128 236 132 C247 128 245 120 236 104Z" fill="${C.sky}" opacity="${o.sweat}"/>` : ''}
  </g>
  ${front ? arms : ''}
 </g>
</svg>`
  }
  const drawBack = (o = {}) => drawTurn({ ...o, turn: 180 })

  // o: tilt 身體傾斜、bob 往上、squash 壓扁、nod 低頭、hands {L:[x,y,彎法,比讚], R:[...]}、eyes、look、blink、mouth、
  //    blush、tears、sweat、emote、emoteP、sparkle、twinkle、prop、size
  // o.under、o.over：畫在手臂後面、前面的東西（300×348 的角色座標），樂器用這兩層讓大橘拿在手上
  // o.behind：畫在大橘身體後面、不跟著身體晃的東西（例如椅子）
  function draw(o = {}) {
    const size = o.size || 300, sq = o.squash || 0
    AL = o.armLen || L
    const oid = 'm2o' + (++UID)
    const hands = o.hands || {}
    const Lh = hands.L || [50, 266, 'out'], Rh = hands.R || [250, 266, 'out']
    const tw = o.twinkle || 0, sp = o.sparkle || 0
    const stars = sp ? [[24, 70, 18, 0], [286, 120, 14, 2.1], [262, 4, 20, 4.2]].map(([x, y, r, ph]) => {
      const s = sp * (0.7 + 0.3 * Math.sin(tw * 6 + ph))
      return `<g transform="translate(${x} ${y}) scale(${s.toFixed(3)}) rotate(${(tw * 40 + ph * 30).toFixed(1)}) translate(${-x} ${-y})">${star(x, y, r)}</g>`
    }).join('') : ''
    const ep = o.emoteP ?? 1
    const feet = o.feet || {}, fL = feet.L || [0, 0, 0], fR = feet.R || [0, 0, 0]
    const tail = tailSvg(o.tail || 'swish', o.sway || 0)
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${(size * 1.16).toFixed(0)}" viewBox="0 0 300 348" style="overflow:visible">
 <ellipse cx="150" cy="322" rx="${(112 - Math.min(40, (o.bob || 0) * 0.8)).toFixed(1)}" ry="12" fill="rgba(18,53,91,.12)"/>
 ${o.behind || ''}
 <g transform="translate(0 ${(-(o.bob || 0)).toFixed(2)}) rotate(${(o.tilt || 0).toFixed(2)} 150 318) translate(150 318) scale(${(1 + sq * 0.5).toFixed(3)} ${(1 - sq).toFixed(3)}) translate(-150 -318)">
  ${tail.front ? '' : tail.svg}
  <path d="M66 96 C62 62 62 30 76 20 C88 14 116 36 128 52 Z" fill="${C.fur}"/><path d="M234 96 C238 62 238 30 224 20 C212 14 184 36 172 52 Z" fill="${C.fur}"/>
  <path d="M76 84 C74 62 74 42 81 34 C90 34 106 46 114 56 Z" fill="${C.ear}"/><path d="M224 84 C226 62 226 42 219 34 C210 34 194 46 186 56 Z" fill="${C.ear}"/>
  <path d="${BODY}" fill="${C.fur}"/>
  <path d="M96 304 Q84 268 108 248 M204 304 Q216 268 192 248" stroke="${C.crease}" stroke-width="4" fill="none" stroke-linecap="round"/>
  <clipPath id="${oid}"><path d="${BODY}"/></clipPath><g clip-path="url(#${oid})">${OUTFIT().all()}${OUTFIT().front()}</g>${OUTFIT().collar ? OUTFIT().collar() : ''}
  ${foot(112, fL, 1)}${foot(188, fR, -1)}
  ${tail.front ? tail.svg : ''}
  <g transform="translate(0 ${(o.nod || 0).toFixed(2)})">
   <g transform="translate(0 10)">
   ${o.blush ? `<ellipse cx="86" cy="160" rx="15" ry="8.5" fill="${C.blush}" opacity="${(0.45 + 0.35 * o.blush).toFixed(2)}"/><ellipse cx="214" cy="160" rx="15" ry="8.5" fill="${C.blush}" opacity="${(0.45 + 0.35 * o.blush).toFixed(2)}"/>` : ''}
   ${eyes(o)}
   <g transform="translate(0 6)">${o.mouth === 'talkv' ? talkMouth(o.talk || 0) : MOUTH[o.mouth || 'smile']}</g>
   ${o.tears ? `<path d="M104 150 C97 164 97 172 104 175 C111 172 111 164 104 150Z M196 150 C189 164 189 172 196 175 C203 172 203 164 196 150Z" fill="${C.sky}"/>` : ''}
   </g>
   ${hat()}
   ${o.sweat ? `<path d="M236 104 C227 120 225 128 236 132 C247 128 245 120 236 104Z" fill="${C.sky}" opacity="${o.sweat}"/>` : ''}
  </g>
  ${o.prop === 'box' ? PROPS.box() : ''}
  ${o.under || ''}${arm(74, 200, Lh[0], Lh[1], Lh[2] || 'out', Lh[3])}${arm(226, 200, Rh[0], Rh[1], Rh[2] || 'out', Rh[3])}${o.over || ''}
  ${o.prop === 'glass' ? PROPS.glass(Rh) : ''}
  ${o.prop === 'treat' ? PROPS.treat() : ''}
  ${stars}
  ${o.emote ? `<text x="268" y="52" font-size="70" font-weight="900" fill="${C.red}" text-anchor="middle" opacity="${Math.min(1, ep * 2).toFixed(2)}" transform="translate(268 30) scale(${ep.toFixed(3)}) rotate(8) translate(-268 -30)" font-family="'Microsoft JhengHei','PingFang TC',sans-serif">${o.emote}</text>` : ''}
 </g>
</svg>`
  }

  const cl = (x) => Math.max(0, Math.min(1, x))
  const seg = (t, a, b) => cl((t - a) / (b - a))
  const ob = (x) => { const c1 = 1.70158, c3 = c1 + 1; return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2) }
  const blinkAt = (t, period = 3.4, off = 1.7) => { const d = Math.abs(((t + off) % period) - period / 2); return d < 0.14 ? 1 - d / 0.14 : 0 }
  const s = Math.sin

  // 每個動作：表情配肢體（手、腳、尾巴）。t 是整體時間，lt 是換到這個動作後經過的秒數
  const U = (x) => Math.abs(s(x)), P0 = Math.max
  const POSES = {
    idle: { label: '微笑待機', note: '雙手垂下，尾巴慢慢擺', f: (t) => ({ mouth: 'smile', sway: 6 * s(t * 2), hands: { L: [50, 266 + 2 * s(t * 2.2)], R: [250, 266 + 2 * s(t * 2.2)] } }) },
    talk: { label: '說明中', note: '一手攤開比劃，腳尖跟著打拍子', f: (t) => ({ mouth: 'cat', blush: 0.4, sway: 8 * s(t * 3), feet: { R: [4, -6 * U(t * 4), -14 * U(t * 4)] }, hands: { L: [50, 266], R: [272, 214 + 8 * s(t * 4), 'down'] } }) },
    wave: { label: '打招呼', note: '揮手，墊起一隻腳，尾巴快速搖', f: (t) => ({ eyes: 'happy', mouth: 'grin', blush: 1, tilt: -4 + 3 * s(t * 8), sway: 14 * s(t * 10), feet: { L: [-4, -16, 18] }, hands: { L: [50, 266], R: [262 + 14 * s(t * 8), 140, 'down'] } }) },
    point: { label: '指向畫面', note: '手指左邊，尾巴也伸直跟著指', f: (t) => ({ mouth: 'smile', look: [-6, 0], tilt: -5, tail: 'point', sway: 4 * s(t * 5), feet: { L: [-14, 0, -10] }, hands: { L: [4 + 4 * s(t * 5), 196, 'down'], R: [250, 266] } }) },
    pointUp: { label: '指向上方', note: '手往上指，尾巴也豎直往上指', f: (t) => ({ mouth: 'o', look: [4, -6], tilt: 3, tail: 'up', sway: 3 * s(t * 5), feet: { R: [6, -10, -12] }, hands: { L: [50, 266], R: [250, 134 + 4 * s(t * 5), 'out'] } }) },
    notice: { label: '提醒注意', note: '嚇一跳跳起來，尾巴炸毛', f: (t, lt) => ({ eyes: 'wow', mouth: 'o', emote: '!', emoteP: ob(seg(lt, 0.1, 0.5)), tail: 'puff', sway: 3 * s(t * 30), jump: 22 * Math.sin(Math.PI * seg(lt, 0, 0.4)), feet: { L: [-10, -10 * Math.sin(Math.PI * seg(lt, 0, 0.4)), -20], R: [10, -10 * Math.sin(Math.PI * seg(lt, 0, 0.4)), 20] }, hands: { L: [44, 154, 'down'], R: [256, 154, 'down'] } }) },
    think: { label: '思考', note: '托下巴、腳尖點地，尾巴彎成問號', f: (t, lt) => ({ mouth: 'pout', look: [6, -6], tilt: 6, tail: 'question', sway: 4 * s(t * 2), emote: '?', emoteP: ob(seg(lt, 0.2, 0.6)), feet: { L: [24, -8 + 4 * U(t * 3), 24] }, hands: { L: [196, 240, 'down'], R: [182, 196 + 2 * s(t * 3), 'down'] } }) },
    nod: { label: '點頭認同', note: '手放肚子，點頭時尾巴也跟著點', f: (t) => ({ eyes: 'happy', mouth: 'cat', blush: 0.6, nod: 6 * U(t * 6), tail: 'curl', sway: 6 * U(t * 6), hands: { L: [124, 246, 'down'], R: [176, 246, 'down'] } }) },
    thumb: { label: '比讚', note: '比讚加眨眼，一隻腳往後勾', f: (t, lt) => ({ eyes: 'wink', mouth: 'teeth', tilt: 6, tail: 'curl', sway: 4 * s(t * 4), sparkle: seg(lt, 0.2, 0.5), feet: { R: [22, -34, -40] }, hands: { L: [50, 266], R: [204, 206 + 3 * s(t * 5), 'down', true] } }) },
    encourage: { label: '加油打氣', note: '握拳舉高，用力跺腳，尾巴豎直', f: (t) => ({ eyes: 'firm', mouth: 'grin', sparkle: 0.7, nod: 3 * U(t * 7), tail: 'up', sway: 5 * s(t * 7), feet: { R: [6, -18 * U(t * 7), 0] }, hands: { L: [130, 240, 'down'], R: [258, 150 + 10 * U(t * 7), 'out'] } }) },
    cheer: { label: '歡呼', note: '雙手高舉跳起來，空中踢腿', f: (t) => { const j = U(t * 6.5); return { eyes: 'happy', mouth: 'laugh', blush: 1, sparkle: 1, jump: 22 * j, sway: 16 * s(t * 13), feet: { L: [-16 * j, -14 * j, -30 * j], R: [16 * j, -14 * j, 30 * j] }, hands: { L: [36 - 6 * s(t * 13), 132, 'down'], R: [264 + 6 * s(t * 13), 132, 'down'] } } } },
    dance: { label: '跳舞慶祝', note: '左右踏步扭屁股，尾巴跟著甩', f: (t) => { const k = s(t * 6); return { eyes: 'happy', mouth: 'grin', blush: 0.8, tilt: 9 * k, sway: 18 * k, tail: 'curl', emote: '♪', emoteP: 0.9 + 0.1 * U(t * 6), feet: { L: [0, -16 * P0(0, k), -10 * P0(0, k)], R: [0, -16 * P0(0, -k), 10 * P0(0, -k)] }, hands: { L: [30, 170 + 30 * k, 'down'], R: [270, 170 - 30 * k, 'down'] } } } },
    walk: { label: '走路', note: '原地小碎步，換場景時用', f: (t) => { const k = s(t * 9); return { mouth: 'smile', tilt: 3 * k, sway: 8 * k, feet: { L: [0, -12 * P0(0, k), 0], R: [0, -12 * P0(0, -k), 0] }, bobExtra: 3 * U(t * 9), hands: { L: [50 - 8 * k, 262, 'out'], R: [250 - 8 * k, 262, 'out'] } } } },
    balance: { label: '金雞獨立', note: '單腳站穩，象徵數據要平衡', f: (t) => { const w = s(t * 2.4); return { eyes: 'firm', mouth: 'flat', tilt: 5 * w, tail: 'up', sway: -6 * w, feet: { R: [26, -64, -60] }, hands: { L: [8, 200 - 8 * w, 'down'], R: [292, 200 + 8 * w, 'down'] } } } },
    tailPoint: { label: '用尾巴指', note: '懶得動手，直接用尾巴指', f: (t) => ({ eyes: 'half', mouth: 'smirk', look: [6, 0], tail: 'point', sway: 3 * s(t * 4), tilt: 2, hands: { L: [124, 246, 'down'], R: [176, 246, 'down'] } }) },
    comfort: { label: '別擔心', note: '一手按胸口、一手輕拍，尾巴輕輕搖', f: (t) => ({ eyes: 'happy', mouth: 'smile', blush: 0.5, tilt: -3, sway: 5 * s(t * 2), feet: { L: [-6, 0, -8] }, hands: { L: [118, 222, 'down'], R: [276, 222 + 8 * U(t * 4), 'down'] } }) },
    oops: { label: '不好意思', note: '抓頭冒汗，內八腳，尾巴垂下', f: (t) => ({ eyes: 'sad', mouth: 'wavy', sweat: 1, tilt: 4, tail: 'droop', sway: 2 * s(t * 3), feet: { L: [6, 0, 18], R: [-6, 0, -18] }, hands: { L: [50, 266], R: [248 + 3 * s(t * 14), 148, 'down'] } }) },
    slip: { label: '滑一跤', note: '踩空往後倒，雙腳朝天', f: (t, lt) => { const p = ob(seg(lt, 0, 0.5)); return { eyes: 'wow', mouth: 'o', sweat: 1, emote: '!', emoteP: ob(seg(lt, 0.3, 0.7)), tilt: 22 * p, tail: 'droop', feet: { L: [-30 * p, -58 * p, -50 * p], R: [-4 * p, -70 * p, -30 * p] }, hands: { L: [20, 170 + 10 * s(t * 14), 'down'], R: [282, 160 - 10 * s(t * 14), 'down'] } } } },
    sad: { label: '被退件', note: '雙手摀嘴、腳併攏，尾巴垂下', f: (t) => ({ eyes: 'sad', mouth: 'cry', tears: 1, tilt: -2 + 1.5 * s(t * 9), tail: 'droop', feet: { L: [8, 0, 10], R: [-8, 0, -10] }, hands: { L: [134, 184, 'down'], R: [166, 184, 'down'] } }) },
    proud: { label: '自信', note: '叉腰、一腳跨前，尾巴捲起來', f: (t) => ({ eyes: 'half', mouth: 'smirk', look: [3, 0], tilt: 3 * s(t * 2), tail: 'curl', sway: 4 * s(t * 2), feet: { L: [-14, 4, -22] }, hands: { L: [62, 258, 'out'], R: [238, 258, 'out'] } }) },
    audit: { label: '例行稽核', note: '拿放大鏡檢查，踮腳湊近看', f: (t) => ({ eyes: 'half', mouth: 'flat', look: [4, 2], tilt: -3 + 2 * s(t * 1.5), tail: 'question', sway: 3 * s(t * 2), prop: 'glass', bobExtra: 6, feet: { L: [0, -6, 14], R: [0, -6, -14] }, hands: { L: [50, 266], R: [236 + 10 * s(t * 2), 176 + 6 * s(t * 3), 'down'] } }) },
    nap: { label: '午睡充電', note: '抱肚子，尾巴圍住腳，慢慢呼吸', f: (t) => ({ eyes: 'sleep', mouth: 'cat', blush: 0.7, tilt: 5, nod: 6, squash: 0.03 + 0.02 * s(t * 1.6), emote: 'z', emoteP: 0.8 + 0.15 * s(t * 2), calm: true, tail: 'wrap', feet: { L: [-8, 0, -14], R: [8, 0, 14] }, hands: { L: [122, 254, 'down'], R: [178, 254, 'down'] } }) },
    box: { label: '紙箱壓力測試', note: '坐進紙箱，尾巴在後面猛搖', f: (t) => ({ eyes: 'happy', mouth: 'grin', blush: 0.8, prop: 'box', tilt: 3 * s(t * 3), tail: 'up', sway: 16 * s(t * 10), hands: { L: [44, 236, 'out'], R: [256, 236, 'out'] } }) },
    // 集數標題開場用：修剪盆栽被撞見，轉過身先往旁邊瞄一下再看鏡頭，抿嘴笑、冒一滴汗，一手放在肚子前、另一手小小揮一下
    hello: { label: '開心微笑', note: '轉過身來，一手放肚子、一手小小揮一下，開心地笑', f: (t) => ({ eyes: 'happy', mouth: 'smile', blush: 0.6, tilt: -2 + 1.5 * s(t * 2), sway: 3 * s(t * 2), hands: { L: [124, 246, 'down'], R: [250 + 5 * s(t * 5), 190, 'down'] } }) },
    snack: { label: '肉泥時間', note: '捧著肉泥，開心到腳一直踩，尾巴冒愛心', f: (t) => ({ eyes: 'happy', mouth: 'drool', blush: 1, sparkle: 0.6, prop: 'treat', nod: 2 * s(t * 5), tail: 'heart', sway: 8 * s(t * 5), feet: { L: [0, -8 * P0(0, s(t * 8)), 0], R: [0, -8 * P0(0, -s(t * 8)), 0] }, hands: { L: [138, 226, 'down'], R: [162, 226, 'down'] } }) },
  }
  function pose(name, t, lt = 9, speaking = false) {
    const p = POSES[name] || POSES.idle
    const o = p.f(t, lt)
    const hop = Math.sin(Math.PI * seg(lt, 0, 0.42)), land = Math.sin(Math.PI * seg(lt, 0.42, 0.6))
    const r = { sway: (o.calm ? 3 : 8) * s(t * (o.calm ? 1.4 : 3.2)), blink: o.calm || o.eyes === 'happy' ? 0 : blinkAt(t), twinkle: t, ...o }
    r.bob = (o.calm ? 1.5 * Math.abs(s(t * 0.9)) : 3 * Math.abs(s(t * 2.2)) + 18 * hop) + (o.jump || 0) + (o.bobExtra || 0)
    r.squash = (o.squash || 0) + 0.05 * land
    // 說話：speaking 是 0~1 的數字時，代表這一格配音的音量，嘴巴張開的程度跟著它連續變化；
    // 只給 true 時（沒有配音可參考）用平緩的開合代替
    if (speaking !== false && speaking != null && !o.calm && !['cry', 'drool', 'flat'].includes(o.mouth)) {
      const k = typeof speaking === 'number' ? speaking : 0.5 * (1 - Math.cos(t * 10)) * (0.55 + 0.45 * Math.abs(s(t * 2.3)))
      if (k > 0.06) { r.mouth = 'talkv'; r.talk = k } else if (typeof speaking === 'number') r.mouth = 'cat'
    }
    return r
  }

  // HATS、OUTFITS、POSES、COLORS 都可以由專案的品牌檔增加或覆蓋（例如 Mascot2.HATS.beret = {...}，再把設定檔的 hatStyle 寫成 beret；衣服同理用 OUTFITS 與 outfit）
  window.Mascot2 = { draw, drawTurn, drawBack, scissors, pose, POSES, COLORS: C, MOUTH, HATS, OUTFITS, shade }
})()
