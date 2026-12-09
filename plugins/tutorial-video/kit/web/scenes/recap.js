// 本集重點的場景。checklist：條列這一集的步驟，旁白講到哪一步就打勾
// 場景模組：這個檔同時給包裝頁面（畫畫面）和產生影片的程式（讀 meta 算時間）載入，
// 所以最外層只能做 TV.register，不可以碰 window、document；畫面的程式都寫在函式裡面
// 本集重點：瀏覽器視窗縮成重點卡，條列這一集的步驟，旁白講到哪一步就打勾
function s5(t){
  const d=D.dur.recap;
  morph($('mo5'),WIN,RC,t<0.7?Math.max(0.001,t/0.7):1,18,36);
  const rc=$('rc'),show=seg(t,0.6,0.9);
  rc.style.opacity=show;rc.style.background='#fff';rc.style.borderRadius='36px';rc.style.boxShadow='0 24px 60px rgba(18,53,91,.14)';
  $('rch').style.opacity=seg(t,0.8,1.2);
  D.recap.items.forEach((x,i)=>{const li=$('ri'+i),p=seg(t,x.at,x.at+0.35);li.style.opacity=p;li.style.transform=`translateX(${(1-oc(p))*40}px)`;li.className=t>x.at+0.4?'ok':'';li.querySelector('b').textContent=t>x.at+0.4?'✓':String(i+1)});
  $('chips').style.opacity=seg(t,D.recap.chipsAt,D.recap.chipsAt+0.4);
  const mp=ob(seg(t,0.8,1.5));
  $('m5').style.cssText=`left:1420px;top:${520+(1-mp)*560}px;transform:scale(1.15);transform-origin:50% 0`;
  const pose=t<D.recap.items[D.recap.items.length-1].at+0.6?'nod':'thumb';
  cat('m5',pose,t,pose==='thumb'?t-(D.recap.items[D.recap.items.length-1].at+0.6):t);
  bub('b5',seg(t,1.2,1.5)*(1-seg(t,d-0.6,d-0.3)),D.recap.bubble,seg(t,1.3,2.3));
  $('f5').style.opacity=seg(t,d-0.4,d);
}

TV.register('recap', 'checklist', { meta: { lead: 1.3, minDur: 7, tail: 1.8 },
  css: `#rc{left:160px;top:120px;width:1180px;height:820px}
#rc h3{font-size:64px;font-weight:900;color:var(--t-primary);padding:56px 70px 0}
#rc h3 span{color:var(--t-ok)}
#rc ul{list-style:none;padding:34px 70px 0}
#rc li{display:flex;align-items:center;gap:28px;font-size:44px;font-weight:700;color:var(--t-ink);height:104px;opacity:0}
#rc li b{flex:none;width:68px;height:68px;border-radius:50%;background:#E6ECEF;color:var(--t-muted);font-size:34px;display:flex;align-items:center;justify-content:center}
#rc li.ok b{background:var(--t-ok);color:#fff}
#chips{position:absolute;left:70px;bottom:50px;display:flex;gap:16px}
#chips span{font-size:26px;font-weight:700;padding:8px 22px;border-radius:30px;background:#EEF2F4;color:#7A8893}
#chips span.on{background:var(--t-ok-light);color:var(--t-ok-dark)}`,
  html: `  <div class="morph" id="mo5"></div>
  <div id="rc" class="abs"><h3 id="rch"></h3><ul id="rcl"></ul><div id="chips"></div></div>
  <div id="m5" class="abs"></div>
  <div id="b5" class="bubble" style="left:1380px;top:250px;font-size:32px;padding:16px 24px"><span></span><div class="tail" style="left:120px;bottom:-21px;transform:rotate(45deg)"></div></div>
  <div class="fade" id="f5"></div>`,
  setup(D){
  if(D.recap)$('rch').innerHTML=D.recap.heading;
  if(D.recap)$('rcl').innerHTML=D.recap.items.map((x,i)=>`<li id="ri${i}"><b>${i+1}</b>${x.text}</li>`).join('');
  $('chips').innerHTML=D.flow.cards.map((c,i)=>`<span id="ch${i}">${[].concat(D.flow.active).includes(i)?'✓ ':''}${c.label}</span>`).join('');
  },
  render: (t) => s5(t) })
