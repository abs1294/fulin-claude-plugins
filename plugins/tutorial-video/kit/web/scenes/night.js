// 內容段結尾的場景。moonrise：天色變暗、星星出現、月亮升起，接夜晚的片尾；有下集預告時在夜空上放標題
// 場景模組：這個檔同時給包裝頁面（畫畫面）和產生影片的程式（讀 meta 算時間）載入，
// 所以最外層只能做 TV.register，不可以碰 window、document；畫面的程式都寫在函式裡面
// 本集重點之後：天色變暗、星星出現、月亮從右下方升起，停在和片尾相同的位置，再淡到夜空的深藍接固定片尾
function s4(t){
  const d=D.dur.outro, nightAt=0.1, n=io(seg(t,nightAt,nightAt+1.6));
  $('s4day').style.opacity=1-n;
  const sky=$('s4sky');sky.style.opacity=n;
  let seed=5;const rnd=()=>{seed=(seed*16807)%2147483647;return seed/2147483647};
  let stars='';for(let i=0;i<60;i++){const x=rnd()*1920,y=rnd()*600,r=0.8+rnd()*2,ph=rnd()*6;if(Math.hypot(x-1560,y-210)<160)continue;stars+=`<circle cx="${x.toFixed(0)}" cy="${y.toFixed(0)}" r="${r.toFixed(1)}" fill="#FFF8E1" opacity="${(seg(t,nightAt+0.6+ph*0.08,nightAt+1.4+ph*0.08)*(0.4+0.5*Math.abs(Math.sin(t*1.3+ph)))).toFixed(2)}"/>`}
  const mq=io(seg(t,nightAt+0.2,nightAt+2.0)),mx=lerp(1840,1560,mq),my=lerp(420,210,mq);
  sky.innerHTML=`<defs><linearGradient id="ng" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#0B1A3A"/><stop offset=".55" stop-color="#14284F"/><stop offset="1" stop-color="#1E3560"/></linearGradient><radialGradient id="mg"><stop offset="0" stop-color="#FFF6D8" stop-opacity=".55"/><stop offset="1" stop-color="#FFF6D8" stop-opacity="0"/></radialGradient></defs>
    <rect width="1920" height="1080" fill="url(#ng)"/>${stars}<circle cx="${mx}" cy="${my}" r="150" fill="url(#mg)"/><circle cx="${mx}" cy="${my}" r="78" fill="#FFF3CF"/>`;
  $('s4').style.opacity=D.dur.recap?1:seg(t,0,0.5); /* 沒有本集重點時，從實拍的畫面淡進天黑 */
  $('nx').style.opacity=D.next?seg(t,1.5,2.0)*(1-seg(t,d-0.7,d-0.4)):0; $('nx').style.transform=`translateY(${(1-oc(seg(t,1.5,2.1)))*24}px)`;
  const f=$('f4');f.style.background='#0B1A3A';f.style.opacity=seg(t,d-0.4,d);
}

TV.register('night', 'moonrise', { meta: { dur: 2.6, next: 2.4, chimeAt: 0.4 },
  css: `#s4sky{position:absolute;inset:0;opacity:0}
#s4day{position:absolute;inset:0;background:radial-gradient(circle at 35% 55%,#E3F4EA 0,var(--t-bg) 60%)}
#end{left:940px;top:370px}
#end .a{font-size:40px;font-weight:700;color:var(--t-ok)}
#end .b{font-size:92px;font-weight:900;color:var(--t-primary);margin-top:8px;white-space:nowrap}
#end .c{font-size:34px;color:var(--t-muted);margin-top:18px}`,
  html: `  <div id="s4day"></div>
  <svg id="s4sky" width="1920" height="1080"></svg>
  <div id="nx" style="position:absolute;left:0;right:0;top:400px;text-align:center;opacity:0"><div id="nxk" style="font-size:40px;font-weight:700;letter-spacing:8px;color:#9FD9B8"></div><div id="nxt" style="font-size:84px;font-weight:900;color:#F3F0E4;margin-top:14px;text-shadow:0 0 24px rgba(255,244,214,.25)"></div></div>
    <div class="fade" id="f4"></div>`,
  setup(D){
  if(D.next){$('nxk').textContent=D.next.label;$('nxt').textContent=D.next.title;$('nxt').style.fontSize=Math.min(84,Math.floor(1500/wlen(D.next.title)))+'px'}
  },
  render: (t) => s4(t) })
