// 實拍那一段的場景。window（預設）：左邊是系統視窗、下面是字幕條，右邊一欄是集數資訊、進度條、大橘和對話泡泡
// 場景模組：這個檔同時給包裝頁面（畫畫面）和產生影片的程式（讀 meta 算時間與位置）載入，
// 所以最外層只能做 TV.register 和宣告，不可以碰 window、document；畫面的程式都寫在函式裡面
//
// 版面：meta.geom(layout) 依設定檔的 layout 算出各塊的位置，產生影片的程式用 view 把錄好的畫面疊進去。
//   layout.side  右邊那一欄的寬度（預設 312，不能更小）。加寬的話系統視窗等比例縮小、上下置中，大橘跟著放大
// 回傳 win 系統視窗 [左, 上, 寬, 高]、view 錄影畫面的位置 { x, y, w, h }（比例固定 16:9）、cap 字幕條、side 右邊那一欄
function mainGeom(L) {
  const side = Math.max(312, Math.min(900, Number((L || {}).side) || 312))
  const even = (n) => Math.round(n / 2) * 2
  const w = even(1920 - 28 - 44 - side), vh = even(w * 9 / 16), winH = 40 + vh
  const top = Math.round(20 + (1008 - (winH + 16 + 88)) / 2)
  const k = 0.88 * Math.min(1.6, side / 312)
  // 大橘放大時腳的位置不變（往上長），泡泡跟著往上移
  return { win: [28, top, w, winH], view: { x: 28, y: top + 40, w, h: vh }, cap: { x: 28, y: top + winH + 16, w },
    side: { x: 28 + w + 24, w: side, k, catTop: side === 312 ? 650 : Math.round(956 - 348 * k) } }
}
function s3(t){
  const d=D.dur.main;
  $('win').style.opacity=D.dur.flow?1:seg(t,0,0.45);$('win').style.transform='none'; /* 沒有流程圖卡時，視窗自己淡入 */
  const ui=seg(t,0.2,0.7)*(1-seg(t,d-0.5,d-0.1));
  $('s3ui').style.opacity=ui;
  let k=0; for(let i=0;i<D.scenes.length;i++) if(t>=D.scenes[i].start) k=i;
  const sc=D.scenes[k];
  /* 幕與幕之間的轉場：離哪一幕的開頭夠近，就交給轉場的場景畫（lt 是離換幕那一格的秒數，換幕前是負的） */
  const TR=SC.transition; let tri=-1;
  if(TR.render){const any=D.scenes.some(s=>s.cut);for(let i=1;i<D.scenes.length;i++){if(any&&!D.scenes[i].cut)continue;const lt=t-D.scenes[i].start;if(lt>=-TR.meta.before&&lt<TR.meta.after)tri=i}}
  $('s3tr').style.display=tri>0&&window.TRMODE!=='off'?'block':'none'; /* 正式輸出時轉場另外截成透明圖、疊在實拍畫面上面（TRMODE 是 off 時這裡不畫），預覽時直接畫 */ if(tri>0)TR.render(t-D.scenes[tri].start,tri);
  [...$('steps').children].forEach((el,i)=>el.className=i<k?'d':i===k?'c':'');
  let line=null; for(const c of sc.lines) if(t>=c.a&&t<c.b) line=c;
  if(!line&&t>=sc.start) line=sc.lines.filter(c=>t>=c.b).pop()||null;
  if(t<D.scenes[0].start){$('capb').textContent=D.scenes[0].tag;$('capt').textContent='';}
  else{$('capb').textContent=sc.tag;$('capt').textContent=line?line.text:'';$('capt').style.opacity=line?seg(t,line.a,line.a+0.2):0;}
  const mp=ob(seg(t,0.3,1.0));
  $('m3').style.cssText=`left:${G.side.x+4+(G.side.w-312)/2}px;top:${G.side.catTop+(1-mp)*520}px;transform:scale(${G.side.k});transform-origin:50% 0`;
  const before=t<D.scenes[0].start;
  cat('m3',before?'wave':(sc.pose||'point'),t,before?t:t-sc.start);
  const bs=seg(t,sc.start,sc.start+0.3)*(1-seg(t,sc.end-0.5,sc.end-0.15));
  bub('b3',before?0:(k===D.scenes.length-1?seg(t,sc.start,sc.start+0.3):bs),sc.bubble,seg(t,sc.start+0.1,sc.start+0.1+Math.max(0.8,sc.bubble.length*0.09)));
}

TV.register('main', 'window', { meta: { geom: mainGeom },
  css: `#win{left:28px;top:20px;width:1536px;height:904px;background:#fff;border-radius:18px;box-shadow:0 24px 60px rgba(18,53,91,.18);overflow:hidden}
#wbar{height:40px;background:#E8EDF0;display:flex;align-items:center;padding:0 20px;gap:10px}
#wbar i{width:14px;height:14px;border-radius:50%;display:block}
#wbar .url{margin-left:24px;background:#fff;border-radius:8px;padding:3px 20px;font-size:19px;color:var(--t-muted);width:640px;white-space:nowrap}
#view{position:absolute;top:40px;left:0;width:1536px;height:864px;background:#fff}
#cap{position:absolute;left:28px;top:940px;width:1536px;height:88px;background:var(--t-primary);border-radius:18px;color:#fff;font-size:36px;font-weight:700;display:flex;align-items:center;padding:0 30px;white-space:nowrap}
#cap b{background:var(--t-accent);border-radius:10px;padding:4px 18px;margin-right:24px;font-size:30px;flex:none}
#head{left:1588px;top:26px;width:312px}
#head .r{font-size:24px;font-weight:700;color:var(--t-ok);letter-spacing:2px}
#head .e{font-size:37px;font-weight:900;color:var(--t-primary);line-height:1.2;margin-top:6px}
#head .n{display:inline-block;margin-top:12px;font-size:22px;font-weight:700;color:#fff;background:var(--t-accent);padding:4px 16px;border-radius:10px}
#steps{left:1588px;top:196px;width:304px;display:flex;gap:5px;flex-wrap:wrap}
#steps i{display:block;height:10px;flex:1;min-width:8px;border-radius:5px;background:#D5DDE2}
#steps i.d{background:var(--t-ok)}
#steps i.c{background:var(--t-accent)}`,
  html: `  <div id="win" class="abs">
    <div id="wbar"><i style="background:#F2726B"></i><i style="background:#F5C04F"></i><i style="background:#5FC676"></i><div class="url" id="url"></div></div>
    <div id="view"></div>
  </div>`,
  setup(D){
  $('url').textContent=D.url;
  const h=$('head'); h.querySelector('.r').textContent=D.kicker; h.querySelector('.e').textContent=D.title;if(wlen(D.title)!==D.title.length&&wlen(D.title)>9){h.querySelector('.e').style.fontSize='27px';h.querySelector('.e').style.whiteSpace='normal'}else{h.querySelector('.e').style.fontSize=Math.min(37,Math.floor(310/wlen(D.title)))+'px';h.querySelector('.e').style.whiteSpace='nowrap'} h.querySelector('.n').textContent=D.tag;
  $('steps').innerHTML=D.scenes.map(()=>'<i></i>').join('');
  // 版面不是預設的寬度時，把各塊移到算出來的位置
  if(G.side.w!==312){const W=G.win,x=G.side.x,sw=G.side.w;
    $('win').style.cssText+=`;left:${W[0]}px;top:${W[1]}px;width:${W[2]}px;height:${W[3]}px`;
    $('view').style.cssText+=`;width:${G.view.w}px;height:${G.view.h}px`;
    $('cap').style.cssText+=`;left:${G.cap.x}px;top:${G.cap.y}px;width:${G.cap.w}px`;
    $('head').style.left=x+'px';$('head').style.width=sw+'px';$('steps').style.left=x+'px';$('steps').style.width=(sw-8)+'px';
    $('b3').style.top=(G.side.catTop-210)+'px';$('b3').style.left=(x-8)+'px';$('b3').style.width=(sw+12)+'px';$('b3').querySelector('.tail').style.left=(sw/2-16)+'px'}
  },
  render: (t) => s3(t) })
