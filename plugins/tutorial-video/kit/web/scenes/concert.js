// 片頭與片尾的場景「concert」（預設）：大橘在舞台上演奏樂器。片頭彈完鏡頭推近桌上的相框，接集數標題；片尾是夜晚，彈完說再見。
// 場景模組：這個檔同時給片頭片尾頁面（畫畫面）和產生影片的程式（讀 meta 算時間）載入，
// 所以最外層只能做 TV.register 和宣告，不可以碰 window、document；畫面的程式都寫在函式裡面
// 鍵盤：音高對應到畫面上的橫向位置
// 鍵盤：音高對應到畫面上的橫向位置，範圍依曲子設定，超出範圍的音停在邊上
const KX=m=>{const k=D.keys;return 760+(Math.max(k.min,Math.min(k.hi,m))-k.lo)/(k.hi-k.lo)*400}, KY=612;
const CAT={x:750,y:230,k:1.4};
const FR=()=>window.Frame||window.DefaultFrame;
const toCat=(x,y)=>[(x-CAT.x)/CAT.k,(y-CAT.y)/CAT.k];
// 樂器：設定檔的 music.instrument。沒寫或寫 piano 是下面內建的鋼琴；其他的照 instruments.js 的介面
const INS=()=>(D&&D.instrument&&D.instrument!=='piano'&&window.Instruments&&window.Instruments[D.instrument])||null;
// 專案想在舞台上加自己的東西（徽章、標語、吉祥物的朋友……）時，在品牌檔寫 Brand.stage({ instrument, night })，回傳 1920×1080 座標的 SVG
const stageExtra=()=>window.Brand&&Brand.stage?Brand.stage({instrument:(D&&D.instrument)||'piano',night:!!(D&&D.night)}):'';
const thePlant=(x,y)=>window.Brand&&Brand.plant?Brand.plant(x,y):plant(x,y);
// 不是鋼琴時，相框與小盆栽各放在一張小桌上。相框的位置和鋼琴版一樣（片頭最後鏡頭推近的地方）
function sideTables(){
  const tb=(x,w)=>`<ellipse cx="${x+w/2}" cy="1000" rx="${w*0.62}" ry="12" fill="rgba(18,53,91,.14)"/>
    <path d="M${x+14} 656 L${x+4} 992 H${x+20} L${x+30} 656Z M${x+w-14} 656 L${x+w-4} 992 H${x+w-20} L${x+w-30} 656Z" fill="#7A4E26"/>
    <rect x="${x+10}" y="760" width="${w-20}" height="10" rx="3" fill="#7A4E26"/>
    <rect x="${x-8}" y="638" width="${w+16}" height="22" rx="7" fill="#9C6B2E"/><rect x="${x-8}" y="638" width="${w+16}" height="7" rx="3.5" fill="#C9963E"/>`;
  return tb(398,180)+photoFrame(432,471)+tb(1392,156)+thePlant(1470,640);
}

// 鋼琴：深色琴身、斜斜朝前的鍵盤，琴身上有一片葉子
function piano(){
  let keys='';
  for(let i=0;i<=28;i++){const x=640+i*22.9;keys+=`<line x1="${x}" y1="600" x2="${x-(x-960)*0.06}" y2="646" stroke="#C9CFD6" stroke-width="2"/>`}
  const black=[1,2,4,5,6];let bk='';
  for(let o=0;o<4;o++)for(const b of black){const i=o*7+b;if(i>=28)continue;const x=640+i*22.9-7;bk+=`<path d="M${x} 600 h14 l${-(x-960)*0.02} 26 h-14 z" fill="#1B1F2A"/>`}
  return `<defs><linearGradient id="pb" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2E3647"/><stop offset="1" stop-color="#1A1F2B"/></linearGradient></defs>
   <ellipse cx="960" cy="1002" rx="680" ry="24" fill="rgba(18,53,91,.14)"/>
   <path d="M324 640 H1596 Q1610 640 1610 654 V976 Q1610 996 1590 996 H330 Q310 996 310 976 V654 Q310 640 324 640Z" fill="url(#pb)"/>
   <path d="M310 640 H1610 V652 H310Z" fill="#3A4357"/>
   <path d="M340 672 H1580 V700 H340Z" fill="#fff" opacity=".05"/>
   <path d="M610 640 H1310 L1330 660 H590Z" fill="#11151D"/>
   <path d="M628 596 H1292 L1312 648 H608Z" fill="#FAFAF7"/>
   ${keys}${bk}
   <path d="M608 648 H1312" stroke="#11151D" stroke-width="5"/>
   <rect x="596" y="584" width="30" height="72" rx="6" fill="#2A3242"/><rect x="1294" y="584" width="30" height="72" rx="6" fill="#2A3242"/>
   ${window.Brand&&Brand.badges?Brand.badges():''}
   ${photoFrame(432,471)}
   ${thePlant(1470,640)}`; /* 琴上的小盆栽：專案可以用 Brand.plant(x,y) 換成自己的擺飾 */
}

// 琴身正面的徽章由專案的品牌圖提供（Brand.badges() 回傳 SVG，畫在 y=820 附近、x 約 800～1120 之間）

// 相框：裡面是專案的品牌插畫（Frame.art），沒有就用預設的城市插畫
// 照片跟著場景走：片頭是白天的藍天；片尾是夜晚，夜空裡有月亮和星星，大樓窗戶亮著燈
function photoFrame(x,y){
  const F=FR(),W=F.W,H=F.H,night=!!(D&&D.night);
  const art=F.art(night,night?'PN':'PD');
  // 相框正放，底下兩支短腳架穩穩站在琴面上
  return `<g transform="translate(${x} ${y}) scale(.9)">
    <path d="M8 ${H+10} H24 L22 ${H+24} H10Z M${W-24} ${H+10} H${W-8} L${W-10} ${H+24} H${W-22}Z" fill="#9C6B2E"/>
    <rect x="-14" y="-14" width="${W+28}" height="${H+28}" rx="6" fill="#C9963E"/>
    <rect x="-9" y="-9" width="${W+18}" height="${H+18}" rx="3" fill="#E8C273"/>
    <rect x="-5" y="-5" width="${W+10}" height="${H+10}" fill="#FFFDF6"/>
    ${art}
    <path d="M6 6 L40 6 L6 40Z" fill="#fff" opacity=".18"/>
  </g>`;
}

// 片尾的場景：預設是夜晚的海邊。專案可以在品牌檔用 Brand.outro 換掉，三個都可以只寫其中幾個：
//   ground(t)  只換地面（海和沙灘那一塊），夜空、星星、月亮照舊。回傳 1920×1080 座標的 SVG，t 是秒數（要動的東西用它算）
//   scene(t,c) 整個場景自己畫（連夜空、星星、月亮都不要預設的）。c 有 stars（預設的星星）、moon（預設的月亮）可以拿來用
//   sky        夜空的底色（CSS 的 background 寫法）
const OUT=()=>(window.Brand&&Brand.outro)||{};
// 片尾的夜晚海邊：鋼琴擺在沙灘上，後面是月光照著的海，浪一波一波打上岸
function beach(t){
  const H=600; // 海平線
  let s=`<defs><linearGradient id="sea" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2A4C80"/><stop offset="1" stop-color="#173563"/></linearGradient>
    <linearGradient id="sand" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#B9A57E"/><stop offset="1" stop-color="#8E7D5E"/></linearGradient></defs>
    <rect x="0" y="${H}" width="1920" height="${1080-H}" fill="url(#sea)"/>
    <path d="M0 ${H} H1920" stroke="#5F80B0" stroke-width="2" opacity=".6"/>`;
  // 海面上的月光倒影：月亮正下方一條條橫的亮紋，越近越寬，閃爍
  s+=`<defs><linearGradient id="refl" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FFF3CF" stop-opacity=".35"/><stop offset="1" stop-color="#FFF3CF" stop-opacity="0"/></linearGradient></defs>
    <path d="M1515 ${H} H1605 L1700 840 H1420Z" fill="url(#refl)" opacity=".7"/>`;
  // 碎光：寬窄、左右位置都錯開，各自慢慢閃，越靠近岸邊越散越淡
  for(let i=0;i<26;i++){const r=(i*7919)%97/97,q=(i*104729)%89/89,y=H+6+i*8.5,sp=18+i*5.5,x=1560+(r-0.5)*sp*1.6+10*Math.sin(t*1.1+i*2.3),w=(14+q*46)*(1+i*0.03)*(0.75+0.25*Math.sin(t*2.4+i*1.9));
    s+=`<ellipse cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" rx="${(w/2).toFixed(1)}" ry="${(1.6+i*0.06).toFixed(2)}" fill="#FFF3CF" opacity="${Math.max(0,0.7-i*0.022+0.25*Math.sin(t*3.1+i*2.7)).toFixed(2)}"/>`}
  // 遠一點的小浪花
  for(let i=0;i<9;i++){const x=(i*233+t*18)%2040-60,y=H+30+(i%4)*34;s+=`<path d="M${x.toFixed(1)} ${y} q14 -6 28 0" stroke="#8FB0DA" stroke-width="2" fill="none" opacity=".45"/>`}
  // 浪：海水往上打到沙灘再退回去，前緣有一條白色浪花
  const wv=(ph,amp)=>{const k=Math.sin(t*1.1+ph);let d=`M0 1080 V${830+amp*k}`;for(let x=0;x<=1920;x+=80)d+=` L${x} ${(830+amp*k+10*Math.sin(x/170+t*1.6+ph)).toFixed(1)}`;return d+' V1080Z'};
  s+=`<path d="${wv(0,14)}" fill="#E9F1FA" opacity=".85"/><path d="${wv(0,14)}" transform="translate(0 8)" fill="#3D6297"/>`;
  // 沙灘：從右下往左上微微隆起，鋼琴放在上面
  s+=`<path d="M0 1080 V872 Q480 846 960 858 Q1440 870 1920 852 V1080Z" fill="url(#sand)"/>
    <path d="M0 872 Q480 846 960 858 Q1440 870 1920 852" stroke="#D9C9A4" stroke-width="3" fill="none" opacity=".7"/>`;
  for(const [x,y,r] of [[180,960,5],[260,1010,3],[1700,940,4],[1780,1020,6],[120,1050,3],[1640,1050,3]])s+=`<ellipse cx="${x}" cy="${y}" rx="${r*1.6}" ry="${r}" fill="#7E6E52" opacity=".5"/>`;
  return s;
}

// 小盆栽：象徵永續的小樹苗
function plant(x,y){
  return `<g transform="translate(${x} ${y}) scale(1.25)">
    <path d="M-34 -64 H34 L26 0 H-26Z" fill="#E9E3D6"/><path d="M-38 -70 H38 V-58 H-38Z" fill="#D8CFBC"/>
    <path d="M-10 -40 h20" stroke="#3DAA63" stroke-width="3" opacity=".6"/>
    <path d="M0 -70 C0 -96 2 -112 0 -128" stroke="#4E8B3A" stroke-width="5" fill="none" stroke-linecap="round"/>
    <path d="M0 -104 C-30 -118 -44 -100 -38 -88 C-24 -84 -8 -92 0 -104Z" fill="#5DBB6E"/>
    <path d="M0 -118 C26 -138 46 -120 40 -106 C26 -102 10 -108 0 -118Z" fill="#3DAA63"/>
    <path d="M0 -128 C-6 -146 4 -156 12 -150 C14 -140 8 -132 0 -128Z" fill="#7FD3A0"/>
  </g>`;
}

function concertSetup(d){
  if(d.loop){ // 風景循環的每一格先載好，逐格畫的時候才不用等
    window.loopImgs=d.loop.frames.map(src=>{const im=new Image();im.src=src;return im});
    window.loopReady=(async()=>{for(const im of window.loopImgs){await new Promise((ok,no)=>{if(im.complete&&im.naturalWidth)ok();else{im.onload=ok;im.onerror=()=>no(new Error("載入失敗 "+im.src))}})}})(); /* 一張一張等，不要同時解碼九十張大圖 */
    $('loopT1').textContent=d.loop.title[0];$('loopT1').style.fontSize=Math.min(104,Math.floor(830/[...d.loop.title[0]].reduce((n,c)=>n+(c.charCodeAt(0)>0x2E80?1:0.6),0)))+'px'; /* 英文、日文標題比較長，縮小到不會碰到太陽 */$('loopT2').textContent=d.loop.title[1];
  }
  const t=$('title'); t.querySelector('.k').textContent=d.kicker; t.querySelector('.t').textContent=d.title;t.querySelector('.t').style.fontSize=Math.min(90,Math.floor(900/Math.max(1,[...d.title].reduce((n,c)=>n+(c.charCodeAt(0)>0x2E80?1:0.55),0))))+'px'; t.querySelector('.s').textContent=d.tag||''; t.querySelector('.s').style.display=d.tag?'inline-block':'none';
  if(INS()){const c=INS().cat;$('cat').style.left=c.left+'px';$('cat').style.top=c.top+'px';$('piano').innerHTML=INS().stage({sideTables,night:!!d.night})}
  else $('piano').innerHTML=piano();
  if(d.stage){$('floor').innerHTML=stageFloor();$('title').style.display='none';$('glows').style.display='none'}
  if(d.night){
    document.body.classList.add('night'); if(OUT().sky)$('bg').style.background=OUT().sky;
    // 星星：位置固定（用簡單的亂數表），避開標題和月亮
    let seed=7;const rnd=()=>{seed=(seed*16807)%2147483647;return seed/2147483647};
    D.stars=[];for(let i=0;i<70;i++){const x=rnd()*1920,y=rnd()*560;if(x>620&&x<1300&&y<230)continue;if(Math.hypot(x-1560,y-210)<170)continue;D.stars.push([x,y,0.8+rnd()*2.2,rnd()*6.28,0.6+rnd()*1.6])}
  }
  $('glows').innerHTML=[[300,260,90,'#FFE3B3'],[1620,300,70,'#CFE8DA'],[1500,820,110,'#FFE9C7'],[380,820,80,'#D9E9F5']].map(([x,y,r,c])=>`<div class="glow" style="left:${x-r}px;top:${y-r}px;width:${r*2}px;height:${r*2}px;background:${c};opacity:.7"></div>`).join('');
}

// 某隻手在時間 t 的位置：落在上一個音，往下一個音移動時手抬起來畫弧線
function hand(evs,t,rest){
  let i=-1;for(let k=0;k<evs.length;k++)if(evs[k][0]<=t)i=k;
  if(i<0){const n=evs[0];return {x:KX(n[1]),y:KY-18*(1-seg(t,n[0]-0.3,n[0])),press:0}}
  const cur=evs[i],nx=evs[i+1];
  const press=Math.exp(-(t-cur[0])*12);
  if(!nx||t>cur[0]+(cur[2]||9)){return {x:KX(cur[1]),y:KY+5*press,press}}
  const gap=nx[0]-cur[0],p=seg(t,cur[0]+gap*0.35,nx[0]);
  const x=KX(cur[1])+(KX(nx[1])-KX(cur[1]))*io(p);
  return {x,y:KY+5*press-18*Math.sin(Math.PI*p),press};
}
function paw(x,y){return `<ellipse cx="${x}" cy="${y}" rx="24" ry="19" fill="#FFA41C" stroke="#D9720A" stroke-width="4"/><path d="M${x-8} ${y-14} v8 M${x+6} ${y-14} v8" stroke="#D9720A" stroke-width="3" stroke-linecap="round"/>`}

// 舞台地板：木頭地板，鋼琴後方地上一圈聚光燈的光
function stageFloor(){
  let planks='';for(let i=0;i<9;i++){const y=944+i*16+i*i*0.8;planks+=`<path d="M0 ${y.toFixed(1)} H1920" stroke="#7A4E26" stroke-width="2" opacity=".35"/>`}
  return `<defs><linearGradient id="wood" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#C98E55"/><stop offset="1" stop-color="#9A6233"/></linearGradient>
    <radialGradient id="spot" cx=".5" cy=".5"><stop offset="0" stop-color="#FFF4D6" stop-opacity=".75"/><stop offset="1" stop-color="#FFF4D6" stop-opacity="0"/></radialGradient>
    <linearGradient id="beam" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FFF6DC" stop-opacity=".0"/><stop offset=".4" stop-color="#FFF6DC" stop-opacity=".28"/><stop offset="1" stop-color="#FFF6DC" stop-opacity=".1"/></linearGradient></defs>
    <path d="M760 120 L1160 120 L1440 1000 L480 1000Z" fill="url(#beam)"/>
    <rect y="940" width="1920" height="140" fill="url(#wood)"/>${planks}
    <rect y="936" width="1920" height="8" fill="#6E4422"/>
    <ellipse cx="960" cy="1010" rx="620" ry="60" fill="url(#spot)"/>`;
}
// 紅色布幕：p=0 全關，p=1 拉開並在兩側束起來；上方一排帷幔，繡著金色的標題
function curtainSVG(p){
  const q=p;
  // 內緣的形狀：關著時是直的；拉開後在束帶處收窄、下襬散開
  const wT=lerp(990,250,q), wTie=lerp(990,135,q), wB=lerp(990,300,q), tieY=640;
  const panel=(flip)=>{
    const d=`M0 0 L${wT} 0 C${wT} 360 ${wTie} ${tieY-120} ${wTie} ${tieY} C${wTie} ${tieY+120} ${wB} 860 ${wB} 1080 L0 1080Z`;
    return `<g transform="${flip?'translate(1920 0) scale(-1 1)':''}">
      <path d="${d}" fill="url(#velvet)"/><path d="${d}" fill="url(#folds)"/>
      <path d="M${wT} 0 C${wT} 360 ${wTie} ${tieY-120} ${wTie} ${tieY} C${wTie} ${tieY+120} ${wB} 860 ${wB} 1080" stroke="#E8B84A" stroke-width="8" fill="none"/>
      <g opacity="${seg(q,0.6,1)}"><path d="M0 ${tieY-8} Q${wTie*0.6} ${tieY+14} ${wTie+6} ${tieY}" stroke="#E8B84A" stroke-width="10" fill="none" stroke-linecap="round"/><circle cx="${wTie+8}" cy="${tieY+4}" r="14" fill="#F2C75C"/><path d="M${wTie+8} ${tieY+16} v46" stroke="#E8B84A" stroke-width="6"/></g>
    </g>`;
  };
  let scallop='M0 0 H1920 V118';
  for(let i=8;i>0;i--){const x1=i*240,x0=x1-240;scallop+=` Q${x1-120} 196 ${x0} 118`}
  scallop+=' Z';
  return `<defs><linearGradient id="velvet" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#8E0D18"/><stop offset=".5" stop-color="#B5121F"/><stop offset="1" stop-color="#7A0A14"/></linearGradient>
    <pattern id="folds" width="70" height="1080" patternUnits="userSpaceOnUse"><rect width="70" height="1080" fill="url(#fg)"/></pattern>
    <linearGradient id="fg" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#000" stop-opacity=".28"/><stop offset=".45" stop-color="#fff" stop-opacity=".10"/><stop offset=".6" stop-color="#fff" stop-opacity=".14"/><stop offset="1" stop-color="#000" stop-opacity=".28"/></linearGradient>
    <linearGradient id="val" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#7A0A14"/><stop offset="1" stop-color="#B5121F"/></linearGradient></defs>
    ${panel(false)}${panel(true)}
    <path d="${scallop}" fill="url(#val)"/><path d="${scallop}" fill="url(#folds)" opacity=".6"/>
    <path d="${scallop.replace('M0 0 H1920 V118','M1920 118').replace(' Z','')}" stroke="#E8B84A" stroke-width="7" fill="none"/>
    <text x="960" y="58" text-anchor="middle" font-size="40" font-weight="900" fill="#F2C75C" letter-spacing="${D.curtain?5:8}" font-family="'Microsoft JhengHei','PingFang TC',sans-serif">${D.curtain?D.curtain[0]:''}</text>
    <text x="960" y="112" text-anchor="middle" font-size="48" font-weight="900" fill="#FFE19A" letter-spacing="${D.curtain?10:16}" font-family="'Microsoft JhengHei','PingFang TC',sans-serif">${D.curtain?D.curtain[1]:''}</text>`;
}

function concertRender(t){
  if(D.loop){
    // p=0 風景佔滿畫面；p=1 縮成牆上的畫（金色畫框），舞台、大橘、鋼琴同時淡入。畫裡的動畫一直循環
    const L=D.loop,p=io(seg(t,L.until-0.4,L.until+0.6)),cv=$('loop'),lt=$('loopTitle'),R=[550,84,820,461],bw=12*p;
    cv.style.display='block';
    cv.style.left=(R[0]*p-bw)+'px';cv.style.top=(R[1]*p-bw)+'px';cv.style.width=(1920+(R[2]-1920)*p)+'px';cv.style.height=(1080+(R[3]-1080)*p)+'px';
    cv.style.border=bw+'px solid #C9973B';cv.style.borderRadius=(6*p)+'px';cv.style.boxShadow=p>0?`0 ${10*p}px ${26*p}px rgba(60,40,10,${0.28*p}), inset 0 0 0 ${3*p}px #8A6420`:'none';
    const cx=cv.getContext('2d');cx.drawImage(window.loopImgs[Math.floor(t*L.fps)%window.loopImgs.length],0,0,1920,1080);
    if(p>0){cx.fillStyle='rgba(246,248,244,'+(0.5*p)+')';cx.fillRect(0,0,1920,1080)} /* 掛到牆上之後蓋一層淡淡的白，畫面變淡，不搶大橘的焦點 */
    for(const id of ['cat','piano','notes','floor'])$(id).style.opacity=p;
    const tp=oc(seg(t,0.35,1.0))*(1-seg(t,L.until-0.5,L.until));lt.style.display=tp>0?'block':'none';lt.style.opacity=tp;lt.style.transform=`translateY(${(1-oc(seg(t,0.35,1.0)))*-30}px)`;
  }
  const end=D.finalAt;
  // 大橘
  const beat=60/D.bpm;
  const playing=t<end+0.25;
  const L=hand(D.lh,t),R=hand(D.rh,t);
  // 片頭（巴哈）：閉眼微笑、跟著拍子輕快地晃。片尾（月光）：閉眼、眉頭微微上揚、嘴巴輕輕抿著，身體隨著一整小節慢慢地前後搖，像沉浸在音樂裡
  const moon=D.mode==='outro';
  let o=moon
    ?{eyes:'tender',mouth:'cat',blush:0.3,tilt:7*Math.sin(t*Math.PI/(beat*4)),bob:1.5*Math.abs(Math.sin(t*Math.PI/(beat*2))),sway:5*Math.sin(t*Math.PI/(beat*2)),nod:4+3*Math.sin(t*Math.PI/(beat*2))}
    :{eyes:'sleep',mouth:'smile',blush:0.9,tilt:6*Math.sin(t*Math.PI/beat/2),bob:4*Math.abs(Math.sin(t*Math.PI/beat)),sway:12*Math.sin(t*Math.PI/beat),nod:3*Math.abs(Math.sin(t*Math.PI/beat))};
  let pawsOn=true;
  const lc=toCat(L.x,L.y+8),rc=toCat(R.x,R.y+8);
  o.hands={L:[lc[0],lc[1],'down'],R:[rc[0],rc[1],'down']};
  // 片尾或片頭各自的收尾動作
  const e=t-end;
  // 彈完（片頭與片尾相同）：手停在最後的和弦上，眼睛仍閉著，頭慢慢回正、微微低頭，平靜地呼吸。片尾的台詞也是閉著眼睛微笑說
  if(e>0){
    const s=io(seg(e,0,1.2));
    const tilt0=6*Math.sin(end*Math.PI/beat/2);
    const tiltNow=moon?7*Math.sin(end*Math.PI/(beat*4)):tilt0;
    o=moon
      ?{...o,eyes:'tender',mouth:'smile',blush:0.4,tilt:tiltNow*(1-s),nod:4+2*s,bob:1*Math.abs(Math.sin(t*0.9)),sway:3*Math.sin(t*1.0)}
      :{...o,eyes:'sleep',mouth:'smile',blush:0.8,tilt:tilt0*(1-s),nod:3*s,bob:1.5*Math.abs(Math.sin(t*1.1)),sway:4*Math.sin(t*1.3)};
  }
  const talkK=D.env?(D.env[Math.min(D.env.length-1,Math.round(t*25))]||0):0;
  if(talkK>0.06){o.mouth='talkv';o.talk=talkK}
  const ins=INS(); let noteAt=null;
  if(ins){
    // 其他樂器：姿勢、拿在手上的東西都由樂器決定
    if(!D.allNotes)D.allNotes=[...D.lh,...D.rh].sort((a,b)=>a[0]-b[0]);
    const c={t,end,playing,night:!!D.night,beat,notes:D.allNotes,pose:o,seg,io,cl,lerp,sideTables};
    const r=ins.play(c)||{};
    o={...o,...(r.pose||{}),under:r.under||'',over:r.over||''};
    if(talkK>0.06){o.mouth='talkv';o.talk=talkK} /* 片尾說話時嘴型以配音為準 */
    $('cat').innerHTML=Mascot2.draw({...o,size:ins.cat.size});
    $('piano').innerHTML=ins.stage(c)+stageExtra();
    if(r.note){const k=ins.cat.size/300;noteAt=[ins.cat.left+r.note[0]*k,ins.cat.top+r.note[1]*k]}
  } else {
  $('cat').innerHTML=Mascot2.draw({...o,size:420});
  // 鋼琴與貓掌
  let svg=piano();
  // 手放在琴鍵上時，在鍵盤上補畫貓掌（手臂末端被琴身擋住）
  svg+=paw(L.x,L.y)+paw(R.x,R.y);
  $('piano').innerHTML=svg+stageExtra();
  }
  // 音符：每個右手的音飄出一個
  const col=D.night?['#BFD8FF','#D9C8FF','#FFF1C1','#A8E6CF']:['#E1251B','#2E9E6A','#2463A8','#F5B82E'];
  let ns='';
  D.rh.forEach((n,i)=>{const a=t-n[0];if(a<0||a>1.8)return;const x=(noteAt?noteAt[0]:KX(n[1]))+(i%2?40:-30)+18*Math.sin(a*4+i);const y=(noteAt?noteAt[1]:560)-170*oc(a/1.8);
    ns+=`<text x="${x}" y="${y}" font-size="${44+(i%3)*8}" fill="${col[i%4]}" opacity="${(1-a/1.8)*cl(a*6)}" font-family="'Segoe UI Symbol','Microsoft JhengHei','PingFang TC',sans-serif" text-anchor="middle">${i%3===1?'♫':'♪'}</text>`});
  $('notes').innerHTML=ns;
  // 標題
  const tp=oc(seg(t,D.titleAt,D.titleAt+0.7));const ti=$('title');ti.style.opacity=tp;ti.style.transform=`translateY(${(1-tp)*-40}px)`;
  ti.querySelector('.s').style.transform=`scale(${ob(seg(t,D.titleAt+0.5,D.titleAt+1.0))})`;
  if(D.stage&&!D.noCurtain)$('curtain').innerHTML=curtainSVG(io(seg(t,D.curtainAt,D.curtainAt+D.curtainDur)));
  // 片頭結尾：鏡頭推近桌上的大樓照片，照片填滿畫面後換成整張的大樓背景，接下一段的集數標題
  if(D.zoomAt){
    const p=io(seg(t,D.zoomAt,D.zoomAt+D.zoomDur)),cx=487.8,cy=544.8,k=1080/147.6;
    const sc=1+(k-1)*p,X=cx+(960-cx)*p,Y=cy+(540-cy)*p;
    $('world').style.transform=`translate(${X-cx*sc}px,${Y-cy*sc}px) scale(${sc})`;
    // 集數標題是辦公室開場時，相框填滿畫面後直接換成辦公室（大橘背對鏡頭拿著剪刀，和集數標題第一格一樣）；否則換成整張的大樓背景
    if(D.coverFirst) $('photoBg').innerHTML=D.coverFirst(t-D.dur);
    else if(!$('photoBg').innerHTML)$('photoBg').innerHTML=FR().full(false);
    $('photoBg').style.opacity=seg(t,D.zoomAt+D.zoomDur*0.6,D.zoomAt+D.zoomDur);
    $('fade').style.opacity=D.stage?0:1-seg(t,0,0.5);
  } else $('fade').style.opacity=Math.max(1-seg(t,0,0.5),seg(t,D.dur-0.5,D.dur));
  if(D.night){
    const stars=D.stars.map(([x,y,r,ph,sp])=>`<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${r.toFixed(2)}" fill="#FFF8E1" opacity="${(0.35+0.55*Math.abs(Math.sin(t*sp+ph))).toFixed(2)}"/>`).join('');
    // 滿月加一圈光暈，大橘背後一圈淡淡的月光
    const defs=`<defs><radialGradient id="mg"><stop offset="0" stop-color="#FFF6D8" stop-opacity=".55"/><stop offset="1" stop-color="#FFF6D8" stop-opacity="0"/></radialGradient>
      <radialGradient id="cg" cx=".5" cy=".5"><stop offset="0" stop-color="#FFE9B8" stop-opacity=".22"/><stop offset="1" stop-color="#FFE9B8" stop-opacity="0"/></radialGradient>
      <linearGradient id="beam" x1="1" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FFF6D8" stop-opacity=".16"/><stop offset="1" stop-color="#FFF6D8" stop-opacity="0"/></linearGradient></defs>`, moonSvg=`<circle cx="1560" cy="210" r="${(150+6*Math.sin(t*1.2)).toFixed(1)}" fill="url(#mg)"/>
      <circle cx="1560" cy="210" r="78" fill="#FFF3CF"/>
      <circle cx="1536" cy="190" r="14" fill="#EFDDAA" opacity=".7"/><circle cx="1585" cy="232" r="10" fill="#EFDDAA" opacity=".6"/><circle cx="1572" cy="176" r="7" fill="#EFDDAA" opacity=".6"/>`;
    $('sky').innerHTML=OUT().scene?defs+OUT().scene(t,{stars,moon:moonSvg,seg,io,cl,lerp}):`${defs}${stars}${moonSvg}
      <ellipse cx="960" cy="470" rx="330" ry="300" fill="url(#cg)"/>${OUT().ground?OUT().ground(t):beach(t)}`;
  }
}

const CONCERT={
  // handoff：片頭停手之後，交接到集數標題的那一段幾秒（這裡是鏡頭推近相框）；tail：片尾台詞講完之後再停幾秒
  meta:{handoff:1.6,tail:1.6},
  css:`
#bg{position:absolute;inset:0;background:radial-gradient(ellipse at 50% 62%,#FFF6E6 0,var(--t-bg) 48%,#E3F0EA 100%)}
.glow{position:absolute;border-radius:50%;filter:blur(2px)}
#title{position:absolute;left:0;right:0;top:34px;text-align:center}
#title .k{font-size:42px;font-weight:700;color:var(--t-ok);letter-spacing:6px}
#title .t{font-size:90px;font-weight:900;color:var(--t-primary);margin-top:4px;letter-spacing:4px}
#title .s{display:inline-block;margin-top:14px;font-size:34px;font-weight:700;color:#fff;background:var(--t-accent);padding:6px 26px;border-radius:12px}
#cat{position:absolute;left:750px;top:230px}
#piano{position:absolute;left:0;top:0}
#notes{position:absolute;left:0;top:0}
#fade{position:absolute;inset:0;background:var(--t-bg);pointer-events:none}
#world{position:absolute;inset:0;transform-origin:0 0}
#photoBg{position:absolute;inset:0;opacity:0}
/* 夜色（片尾，配月光奏鳴曲）：深藍夜空、一輪滿月、閃爍的星星，大橘背後一圈淡淡的月光 */
#sky{position:absolute;left:0;top:0;display:none}
body.night #sky{display:block}
body.night #bg{background:linear-gradient(180deg,#0B1A3A 0,#14284F 55%,#1E3560 100%)}
body.night #glows{display:none}
body.night #title .k{color:#9FD9B8}
body.night #title .t{color:#F3F0E4;text-shadow:0 0 24px rgba(255,244,214,.25)}
body.night #fade{background:#0B1A3A}
`,
  html:`
<div id="world">
<div id="bg"></div>
<div id="glows"></div>
<svg id="floor" width="1920" height="1080" style="position:absolute;left:0;top:0"></svg>
<svg id="sky" width="1920" height="1080"></svg>
<canvas id="loop" width="1920" height="1080" style="position:absolute;left:0;top:0;display:none;box-sizing:content-box"></canvas>
<div id="title"><div class="k"></div><div class="t"></div><div class="s"></div></div>
<div id="cat"></div>
<svg id="piano" width="1920" height="1080"></svg>
<svg id="notes" width="1920" height="1080"></svg>
<svg id="curtain" width="1920" height="1080" style="position:absolute;left:0;top:0"></svg>
</div>
<!-- 風景開場（另一版片頭）：先全畫面播風景循環動畫加標題，接著風景縮成一幅掛在牆上的大畫，留在大橘後面繼續動。平常不顯示 -->
<div id="loopTitle" style="position:absolute;left:0;right:0;top:92px;text-align:center;display:none"><div style="font-size:104px;font-weight:900;color:var(--t-primary);letter-spacing:6px;text-shadow:0 0 18px #fff,0 0 18px #fff,0 4px 0 rgba(255,255,255,.9)" id="loopT1"></div><div style="display:inline-block;margin-top:18px;font-size:52px;font-weight:900;color:#fff;background:var(--t-accent);padding:8px 40px;border-radius:16px;letter-spacing:12px;box-shadow:0 8px 20px rgba(18,53,91,.2)" id="loopT2"></div></div>
<div id="photoBg"></div>
<div id="fade"></div>
`,
  setup:concertSetup, render:concertRender,
};
TV.register('intro','concert',CONCERT);
TV.register('outro','concert',CONCERT);
