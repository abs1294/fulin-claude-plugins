// 流程圖卡的場景。cards：2～4 張階段卡，這一集的那張亮起來，放大成瀏覽器視窗
// 場景模組：這個檔同時給包裝頁面（畫畫面）和產生影片的程式（讀 meta 算時間）載入，
// 所以最外層只能做 TV.register，不可以碰 window、document；畫面的程式都寫在函式裡面
function s2(t){
  const d=D.dur.flow, acts=[].concat(D.flow.active), act=acts[0], M=0.8; /* 一集可以橫跨兩個階段：兩張卡都亮，放大成視窗的是第一張 */
  // 從右邊推進來
  $('s2in').style.transform=`translateX(${(1-io(seg(t,0,0.8)))*1920}px)`;
  const leave=seg(t,d-M,d);
  $('h2').style.opacity=seg(t,0.2,0.6)*(1-leave);
  for(let i=0;i<NC;i++){const p=seg(t,0.6+i*0.6,1.1+i*0.6);const c=$('c'+i);
    const on=acts.includes(i);const dim=on?1:lerp(1,0.45,seg(t,3.4,4.0));
    c.style.opacity=cl(p*3)*dim*(i===act?(leave>0.05?0:1):(1-leave));
    c.style.transform=`scale(${ob(p)*(on?1+0.06*io(seg(t,3.4,4.0)):1)}) translateY(${Math.sin(Math.max(0,t-1-i*0.6)*2.2)*4}px)`;
    $('r'+i).style.opacity=on?seg(t,3.4,3.8)*(0.6+0.4*Math.abs(Math.sin(t*4))):0;}
  for(let i=0;i<NC-1;i++){$('ar'+i).setAttribute('stroke-dashoffset',100*(1-io(seg(t,1.0+i*0.6,1.35+i*0.6))));$('ar'+i).style.opacity=1-leave}
  const hp=seg(t,3.7,4.1);const he=$('here');he.style.left=(X0+150+acts.reduce((a,b)=>a+b,0)/acts.length*400)+'px';he.style.opacity=cl(hp*3)*(1-leave);he.style.transform=`translateX(-50%) scale(${ob(hp)}) rotate(-4deg)`;
  const mp=oc(seg(t,2.4,3.0));
  $('m2').style.cssText=`left:1615px;top:${770+(1-mp)*340}px;transform:scale(.72);transform-origin:50% 0;opacity:${1-leave}`;
  cat('m2',t<2.9?'idle':'point',t,t<2.9?t:t-2.9);
  bub('b2',seg(t,3.0,3.3)*(1-leave),D.bubble.flow,seg(t,3.1,4.4),'90% 100%');
  // 這一集的階段卡放大成瀏覽器視窗
  const cx=X0+act*400; morph($('mo2'),[cx,300,300,330],WIN,leave<=0?0:Math.min(0.999,leave),32,18);
}

TV.register('flow', 'cards', { meta: { lead: 0.8, minDur: 6.8, tail: 1.4 },
  css: `#s2in{position:absolute;inset:0}
#s2 h2{position:absolute;left:0;right:0;top:110px;text-align:center;font-size:72px;font-weight:900;color:var(--t-primary)}
#s2 h2 span{color:var(--t-ok)}
.card{position:absolute;top:300px;width:300px;height:330px;background:#fff;border-radius:32px;box-shadow:0 14px 30px rgba(18,53,91,.12);text-align:center;padding-top:36px}
.card .num{position:absolute;top:-26px;left:50%;margin-left:-28px;width:56px;height:56px;border-radius:50%;background:var(--t-primary);color:#fff;font-size:32px;font-weight:900;line-height:56px}
.card .ic{width:150px;height:150px;margin:0 auto;border-radius:40px;display:flex;align-items:center;justify-content:center}
.card .lb{font-size:44px;font-weight:900;margin-top:24px}
.card .sb{font-size:26px;color:var(--t-muted);margin-top:6px}
.card .ring{position:absolute;inset:-10px;border:6px solid var(--t-accent);border-radius:40px;opacity:0}
#here{position:absolute;top:668px;background:var(--t-accent);color:#fff;font-size:34px;font-weight:900;padding:8px 26px;border-radius:40px;white-space:nowrap}`,
  html: `  <div id="s2in">
    <h2 id="h2"></h2>
    <svg id="arrows" class="abs" style="left:0;top:0" width="1920" height="1080"></svg>
    <div id="cards"></div>
    <div id="here"></div>
    <div id="m2" class="abs"></div>
    <div id="b2" class="bubble" style="right:330px;top:840px;font-size:32px;padding:16px 24px"><span></span><div class="tail" style="right:30px;bottom:-21px;transform:rotate(45deg)"></div></div>
  </div>
  <div class="morph" id="mo2"></div>`,
  setup(D){
  NC=D.flow.cards.length; X0=960-(NC*400-100)/2;
  $('h2').innerHTML=D.flow.heading;
  /* 卡片圖示：icon 用內建的名稱（assign、fill、send、approve），或用 svg 直接給 80×80 的圖，顏色寫 C 會換成卡片的主色 */
  $('cards').innerHTML=D.flow.cards.map((c,i)=>{const T=TONE[i%TONE.length];return `<div class="card" id="c${i}" style="left:${X0+i*400}px"><div class="ring" id="r${i}"></div><div class="num">${i+1}</div><div class="ic" style="background:${T[0]}"><svg width="96" height="96" viewBox="0 0 80 80">${(c.svg||ICONS[c.icon]||'').replaceAll('"C"','"'+T[1]+'"')}</svg></div><div class="lb" style="color:${T[1]}">${c.label}</div><div class="sb">${c.sub}</div></div>`}).join('');
  $('arrows').innerHTML=Array.from({length:NC-1},(_,i)=>`<path id="ar${i}" d="M${X0+315+i*400} 465 H${X0+385+i*400} M${X0+371+i*400} 451 L${X0+387+i*400} 465 L${X0+371+i*400} 479" stroke="#9AA7B0" stroke-width="7" fill="none" stroke-linecap="round" stroke-linejoin="round" pathLength="100" stroke-dasharray="100" stroke-dashoffset="100"/>`).join('');
  $('here').textContent=D.flow.here;
  },
  render: (t) => s2(t) })
