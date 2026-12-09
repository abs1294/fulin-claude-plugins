// 集數標題的場景。office：大橘在辦公室修剪盆栽、轉身打招呼（預設）；wave：原地揮手
// 場景模組：這個檔同時給包裝頁面（畫畫面）和產生影片的程式（讀 meta 算時間）載入，
// 所以最外層只能做 TV.register，不可以碰 window、document；畫面的程式都寫在函式裡面
// 集數標題：背景是整張的大樓（和片頭最後一格一樣），白色薄紗慢慢蓋上去讓字看得清楚
function s1(t){
  if(D.act) return s1act(t);
  const d=D.dur.intro, out=seg(t,d-0.8,d);
  $('s1veil').style.opacity=Math.min(1,io(seg(t,0.1,0.9))+out);
  const pop=ob(seg(t,0.3,1.1));
  const walking=out>0;
  $('m1').style.cssText=`left:240px;top:${330+(1-pop)*720}px;transform:scale(1.55);transform-origin:50% 100%`;
  cat('m1',walking?'walk':'wave',t,walking?t-(d-0.8):t,walking?0:undefined);
  bub('b1',seg(t,1.0,1.4)*(1-seg(t,d-1.0,d-0.8)),D.bubble.intro,seg(t,1.2,2.8));
  const tt=$('title1');const p=oc(seg(t,1.6,2.4));
  tt.style.opacity=p;tt.style.transform=`translateX(${(1-p)*120}px)`;
  const s=tt.querySelector('.s');s.style.transform=`scale(${ob(seg(t,2.3,2.9))})`;s.style.transformOrigin='0 50%';
  // 往左推出畫面
  $('s1in').style.transform=`translateX(${-io(out)*1920}px)`;
}
// 開場小戲：鏡頭從大樓推進某一層，大橘背對鏡頭修剪盆栽，剪三下（最後一下剪掉亂長的枝條），
// 把剪刀放到窗台上、跳起來轉身，轉過來後剪刀消失，開心地笑，接著才開口打招呼、標題滑進來
function s1act(t){
  const A=D.act, L0=D.introLead, d=D.dur.intro, out=seg(t,d-0.8,d);
  // 片頭推近相框後最後一格已經換成辦公室，這裡第一格就是辦公室，和片頭最後一格一樣
  $('s1bg').style.display='none';
  const ofa=1; $('s1office').style.opacity=ofa;
  const last=A.snips[A.snips.length-1];
  $('s1bonsai').innerHTML=OF().bonsai(seg(t,last,last+1.1));
  // 每剪一下掉兩片葉子
  const [tx,ty]=OF().tip; let lv='';
  A.snips.forEach((sn,i)=>[0,1].forEach(k=>{const u=(t-sn)/1.3;if(u<=0||u>=1)return;
    const x=tx+(k?18:-6)+(k?1:-1)*14*Math.sin(u*9+i),y=ty+8+270*u*u;
    lv+=`<ellipse cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" rx="9" ry="5" transform="rotate(${(u*300+i*40+k*90).toFixed(0)} ${x.toFixed(1)} ${y.toFixed(1)})" fill="${k?'#4FA35D':'#3E8E4E'}" opacity="${(1-seg(u,0.75,1)).toFixed(2)}"/>`}));
  $('s1leaf').innerHTML=lv;
  $('s1veil').style.opacity=Math.min(1,seg(t,L0+0.2,L0+1.0)+out);
  const tb=A.turn, te=A.turn+A.turnDur, m=$('m1'), fy=(OF().floor||722)-638; /* 大橘的腳踩在辦公室地板線上 */
  $('b1').style.top=(150+fy)+'px';
  // 剪刀放到窗台上（和大橘同一套座標，畫在背景層），大橘轉過來之後縮小淡出，打招呼時畫面上不留剪刀
  const SC={x:288,y:236,ang:4};
  const ms=$('m1s'); ms.style.cssText=`left:240px;top:${330+fy}px;transform:scale(1.55);transform-origin:50% 100%;width:300px;height:348px`;
  const gone=io(seg(t,te,te+0.35));
  ms.innerHTML=t>=A.put&&gone<1?`<svg width="300" height="348" viewBox="0 0 300 348" style="overflow:visible"><g opacity="${(1-gone).toFixed(2)}" transform="translate(${SC.x} ${SC.y}) scale(${(1-0.7*gone).toFixed(3)}) translate(${-SC.x} ${-SC.y})">${Mascot2.scissors(SC.x,SC.y,SC.ang,0)}</g></svg>`:'';
  let sx=1, hop=0;
  const AW={L:[124,246,'down'],R:[250,190,'down']};
  if(t<tb){
    // 剪刀：剪下去之前慢慢張開，剪的那一刻很快合起來；剪完把剪刀放到窗台上，手收回來
    let op=0, lift=0;
    A.snips.forEach((sn,i)=>{if(t>=sn-0.5&&t<sn)op=t<sn-0.12?io(seg(t,sn-0.5,sn-0.12)):1-seg(t,sn-0.12,sn); if(t>=sn-0.7&&t<sn+0.3)lift=[0,-6,-16][i%3]});
    const put=io(seg(t,last+0.25,A.put)), back=io(seg(t,A.put+0.05,tb));
    const hx=lerp(lerp(290+3*Math.sin(t*1.3),SC.x,put),250,back), hy=lerp(lerp(166+4*op+lift,SC.y,put),266,back);
    m.innerHTML=Mascot2.drawBack({size:300,bob:2*Math.abs(Math.sin(t*2)),tilt:3+3*put*(1-back),sway:6*Math.sin(t*2),
      hands:{L:[176,190,'down'],R:[hx,hy,'down']},scissors:t<A.put?{ang:lerp(-24,SC.ang,put),open:op}:null});
  }else if(t<te){
    // 轉身：從背面經過側面轉到正面，臉、帽簷、耳朵、尾巴繞著身體移動；起跳前先蹲一下
    const p=seg(t,tb,te), q=io(p);
    hop=16*Math.sin(Math.PI*p);
    const o=Mascot2.pose('hello',t,0,0);
    m.innerHTML=Mascot2.drawTurn({...o,size:300,turn:180+180*q,squash:0.05*Math.sin(Math.PI*seg(p,0,0.25))+0.04*Math.sin(Math.PI*seg(p,0.8,1)),
      hands:{L:[lerp(176,AW.L[0],q),lerp(190,AW.L[1],q),'down'],R:[lerp(250,AW.R[0],q),lerp(266,AW.R[1],q),'down']}});
  }else if(out>0) cat('m1','walk',t,t-(d-0.8),0);
  else cat('m1','hello',t,t-te);
  m.style.cssText=`left:240px;top:${330+fy-hop}px;transform:scale(${(1.55*Math.max(0.04,sx)).toFixed(3)},1.55);transform-origin:50% 100%;opacity:${ofa}`;
  bub('b1',seg(t,L0-0.2,L0+0.2)*(1-seg(t,d-1.0,d-0.8)),D.bubble.intro,seg(t,L0,L0+1.6));
  const tt=$('title1');const p=oc(seg(t,L0+0.4,L0+1.2));
  tt.style.opacity=p;tt.style.transform=`translateX(${(1-p)*120}px)`;
  const s=tt.querySelector('.s');s.style.transform=`scale(${ob(seg(t,L0+1.1,L0+1.7))})`;s.style.transformOrigin='0 50%';
  $('s1in').style.transform=`translateX(${-io(out)*1920}px)`;
}

const COVER_CSS = `#s1bg{position:absolute;inset:0}
#s1veil{position:absolute;inset:0;background:linear-gradient(90deg,rgba(244,248,245,.92) 0,rgba(244,248,245,.8) 45%,rgba(244,248,245,.55) 100%)}
#s1in{position:absolute;inset:0}
#title1{left:1000px;top:320px}
#title1 .k{font-size:44px;font-weight:700;color:var(--t-ok);letter-spacing:4px}
#title1 .t{font-size:108px;font-weight:900;color:var(--t-primary);line-height:1.15;margin-top:10px;white-space:nowrap}
#title1 .s{display:inline-block;margin-top:28px;font-size:44px;font-weight:700;color:#fff;background:var(--t-accent);padding:10px 28px;border-radius:14px}`
const COVER_HTML = `  <div id="s1bg"></div><div id="s1office" class="abs" style="inset:0;opacity:0"><div id="s1room"></div><div id="s1bonsai"></div><svg id="s1leaf" class="abs" style="left:0;top:0" width="1920" height="1080"></svg><div id="m1s" class="abs"></div></div><div id="s1veil"></div>
  <div id="s1in">
    <div id="m1" class="abs"></div>
    <div id="b1" class="bubble" style="left:620px;top:150px"><span></span><div class="tail" style="left:60px;bottom:-21px;transform:rotate(45deg)"></div></div>
    <div id="title1" class="abs"><div class="k"></div><div class="t"></div><div class="s"></div></div>
  </div>`
function coverSetup(D){
  $('s1bg').innerHTML=FR().full(false);
  /* 開場小戲：大橘在大樓某一層的辦公室修剪盆栽（D.act 沒給就是舊的直接揮手） */
  if(D.act){$('s1room').innerHTML=OF().full(FR().art(false,'O'));$('s1bg').style.transformOrigin=(FR().zoomTo||[960,480]).map(v=>v+'px').join(' ');
    $('s1veil').style.background='linear-gradient(90deg,rgba(243,237,227,0) 0,rgba(243,237,227,0) 46%,rgba(243,237,227,.6) 60%,rgba(243,237,227,.75) 100%)'}
  const t1=$('title1'); t1.querySelector('.k').textContent=D.kicker; t1.querySelector('.t').textContent=D.title;t1.querySelector('.t').style.fontSize=Math.min(108,Math.floor(880/wlen(D.title)))+'px'; /* 標題字數多的時候縮小，不要超出畫面 */ t1.querySelector('.s').textContent=D.tag;
}
// meta：lead 幾秒後才開口（旁白與字幕從這裡開始）、minDur 這一段最短幾秒、act 開場小戲的時間點、sfx 音效
// first(t)：這個場景第一格的樣子（整張 1920×1080 的 HTML，不含這一集的標題文字）。片頭最後會畫它，兩邊才接得起來；
//   t 是負的秒數（0 是集數標題開始），要動的東西用它算。在片頭的頁面裡執行，所以只能用品牌圖與大橘，不能用這個場景自己的版面
TV.register('cover', 'office', { meta: { lead: 4.75, minDur: 9.55, tail: 1.4, act: { snips: [1.6, 2.2, 2.8], put: 3.45, turn: 3.7, turnDur: 0.65 }, sfx: [{ kind: 'snip', at: 1.56 }, { kind: 'snip', at: 2.16 }, { kind: 'snip', at: 2.76 }] },
  css: COVER_CSS, html: COVER_HTML, setup: coverSetup, render: (t) => s1(t),
  first: (t) => Act.scene(t, (window.Frame || window.DefaultFrame).art(false, 'O')) })
TV.register('cover', 'wave', { meta: { lead: 1.2, minDur: 6, tail: 1.4, act: null, sfx: [] },
  css: COVER_CSS, html: COVER_HTML, setup: coverSetup, render: (t) => s1(t),
  first: () => (window.Frame || window.DefaultFrame).full(false) })
