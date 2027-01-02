'use strict';
// The secretary you call by name (asked 2026-12-30: 「類似嘿 Siri 這樣子，直接把你叫醒，然後問你一些狀況…就跟你做 LINE
// 秘書是一樣的」): you say 「嘿，小秘書」 to the board's page and ask about everything on the board, or hand something out.
//
// Its mind is the LINE secretary's (lib/line.js Secretary): the same view of the board, the same things it can do, and
// the same rule - what you hand it is done at once; only a command another conversation wants to run, and what is forgotten, waits for your yes. What it keeps of you is one with LINE's (lib/secmem.js);
// what waits for a yes is its own (voice-state.json): one
// said here is never a yes to something asked in LINE, and it works without LINE set up.
//
// Its ears are on this computer (server.js /api/secretary/hear): a keyword spotter waits for the name (lib/nameear.js),
// and only what is said once it is called is written out, by Whisper. What is said in the room meanwhile never leaves this
// computer and is not kept.
const os = require('os'), path = require('path');
const Line = require('./line');

const STATE = path.join(os.homedir(), '.claude', 'session-board', 'voice-state.json');
const NAME = '小秘書';
const NEWS_MS = 3 * 86400000, NEWS_MAX = 20;
const SPOKEN = 220;   // about 45 seconds read out; the rest is on the screen

// Is its name called, and what is said after it. The name as Whisper hears it, too (小蜜書, 小祕書). With a 嘿 it may come
// anywhere; without one only at the beginning - 「那個小秘書壞了」 is about it, not to it.
const CALLED = '小\\s*[秘祕蜜密咪米泌]\\s*[書书]';
const HEY = '(?:嘿+|嗨|黑|欸|誒|诶|哎|喂|hey|hi)';
function called(text) {
  const t = String(text || ''), m = new RegExp(HEY + '[\\s,，、。.!！]*' + CALLED, 'i').exec(t) || new RegExp('^[\\s,，、。.!！]*' + CALLED, 'i').exec(t);
  return m ? { rest: t.slice(m.index + m[0].length).replace(/^[\s,，、。.!！?？]+/, '').trim() } : null;
}
// A yes or a no as it is said aloud, in the words the secretary's own check knows (lib/line.js think)
function answer(text) {
  const t = String(text || '').replace(/[\s,，、。.!！~～]+/g, '');
  if (/^(好+|好的|好啊|好喔|好哦|好吧|對|對啊|是|是的|可以|可以啊|沒問題|確定|執行|做吧|就這樣做?|好就這樣做?|好你做吧|好執行|OK|okay|yes|y|go)$/i.test(t)) return '好';
  if (/^(不+|不要|不用|不用了|不要了|先不要|先不用|取消|算了|不行|不可以|別|no|n)$/i.test(t)) return '不要';
  return String(text || '').trim();
}
// A yes or a no and nothing else. The page asks here and has no list of its own: its own was shorter (review 2026-12-31)
const yesNo = (text) => /^(好|不要)$/.test(answer(text));
// What is read aloud of an answer: no numbers, marks, paths or addresses, and not all of a long one
function spoken(reply) {
  let t = String(reply || '').replace(/（10 分鐘內有效[^）]*）|（說「詳細」[^）]*）/g, '')
    .replace(/https?:\/\/[^\s）)」]+/g, '').replace(/#\d+\s*/g, '')
    // (a path is said by its last part - only what is surely one: 「12/30 先別刪/先停」 is not, and lost its first half - review 2026-12-30)
    .replace(/[A-Za-z]:[\\/](?:[^\\/\s「」（），。：]+[\\/])*/g, '').replace(/[\\/]?(?:[\w.@~-]+[\\/]){2,}(?=[^\\/\s「」（），。：]*\.[A-Za-z]\w{0,4}(?!\w))/g, '')
    .replace(new RegExp(CALLED, 'g'), '我').replace(/[*_`~#>|]+/g, '').replace(/\p{Extended_Pictographic}|\uFE0F/gu, '')
    .split(/\n+/).map((x) => x.replace(/^[\s・•\-]+/, '').trim()).filter(Boolean).map((x) => (/[。！？!?：:，,；;]$/.test(x) ? x : x + '。')).join('');
  if (t.length <= SPOKEN) return t;
  const ask = /(說「好」[^。]*。)$/.exec(t), room = SPOKEN - (ask ? ask[1].length : 0) - 10;
  const head = t.slice(0, room), k = Math.max(...['。', '！', '？', '；'].map((c) => head.lastIndexOf(c)));
  return (k > 40 ? head.slice(0, k + 1) : head + '…') + '其他的寫在畫面上。' + (ask ? ask[1] : '');
}
const ALOUD = [
  '【這次他是用說的，你的 reply 會唸給他聽】',
  '- 他的話由語音辨識轉成，可能有同音錯字，照上下文理解；真的聽不懂就問一句。',
  '- reply 用口語，一句講完最好，最多兩句、40 字，先講結論。提到對話只說標題，不說 #編號；不用條列符號、括號、網址、完整路徑。',
  '- 問「有哪些」時先說總數，再講最要緊的兩三個，不要全部唸。',
  '- 不要提到 LINE；交代出去的事做完，會用說的告訴他。',
].join('\n');

// One more thing it can say, beside those in the LINE secretary's own rules: that was not said to me
const IGNORE = ['', '除了上面的 action，另外還有一個：',
  '- {"type":"ignore"} 這句不是對你說的。他常在旁邊放音樂或影片，收進來的可能不是他的話。整句明顯是歌詞、詞曲或字幕資訊、影片旁白、別人閒聊，而且不是在問你或交代你：只輸出 {"reply":"","action":{"type":"ignore"}}，不要回應它。只要有可能是對你說的（包括「好」「不要」、短句、聽不太懂的話），就照常回答。',
].join('\n');
// What the model writes by itself on music, word for word (seen 2026-12-31), at times as sure as of real words
const invented = (text) => /^(?:(?:作?[詞词]|作?曲|[詞词]曲|[編编]曲)[\s:：]*李宗[盛聖圣][\s，,。.]*)+$/.test(String(text || '').trim());

class VoiceSecretary extends Line.Secretary {
  constructor(o = {}) {
    super(Object.assign({ config: {}, stateFile: STATE, via: 'voice' }, o, { line: async () => ({ status: 200, json: {} }) }));
    if (!Array.isArray(this.state.news)) this.state.news = [];
    if (!this.state.asks || typeof this.state.asks !== 'object') this.state.asks = {};
    this.state.pending = null; this.system = Line.SYSTEM + '\n' + IGNORE;
    this.words = { say: '說', cannot: '不能用說的核准' };   // (put in as it is written, never changed in it afterwards: what is to be sent is shown as it goes out - review 2026-12-30)
  }
  // what the one it is made from would send to LINE by itself (something handed out is done, or waits for a yes): kept
  // until the page has read it aloud
  async say(text) {
    this.state.newsId = (this.state.newsId || 0) + 1;
    this.state.news = this.news().concat([{ id: this.state.newsId, text: String(text), speak: spoken(text), at: this.now(), job: this.about || undefined }]); { const rest = this.state.news.filter((n) => !n.job).slice(0, -NEWS_MAX); this.state.news = this.state.news.filter((n) => !rest.includes(n)); } this.save();   // (what came of something handed out is never pushed out by more of it)
    return { status: 200, json: {} };
  }
  // An approval something handed out waits for goes with its own words, and becomes what a 「好」 answers only when the page
  // reads them to you (open). Put there as soon as it was found, a 「好」 to another question approved what you had never
  // been told (review 2026-12-30)
  free() { return true; }
  later(text) { const n = this.state.news[this.state.news.length - 1]; if (n) { this.laters = this.laters || new Map(); this.laters.set(n.id, text); if (this.laters.size > 200) this.laters.delete(this.laters.keys().next().value); } }
  hold(act) { const n = this.state.news[this.state.news.length - 1]; if (n) n.act = act; }
  open(id) {
    const n = this.news().find((x) => x.id === id); if (!n) return null;
    const all = this.laters && this.laters.get(id); this.more = all ? { text: all, at: this.now() } : null;
    return Object.assign({ id: n.id, text: n.text, speak: n.speak }, this.asked(n.act && Object.assign({}, n.act, { at: this.now() })));
  }
  // Each thing that waits for your yes is kept by itself, under a number; the page gives back the number of what it has just
  // read to you, and that one alone is what a 「好」 is for. Put away, broken in on, asked on another device: the number is
  // not given, and nothing is done. (One place for all of them let one device's yes reach what another was told - review 2026-12-30)
  keep(act) {
    const l = this.state.asks; for (const k of Object.keys(l)) if (this.now() - l[k].at >= Line.ASK_MS) delete l[k];
    let id = 0; if (act) { id = this.state.askId = (this.state.askId || 0) + 1; l[id] = act; } this.save(); return id;
  }
  // what the page is told of it: its number, how long it still waits (ms), and only: it can be refused by voice, not approved
  asked(act) {
    const ask = this.keep(act); if (!ask) return { ask };
    return Object.assign({ ask, left: act.at + Line.ASK_MS - this.now() }, act.type === 'answer' && act.allow && act.lineCan === false ? { only: 'no' } : {});
  }
  news(read) {
    const was = this.state.news.length;
    this.state.news = this.state.news.filter((x) => this.now() - x.at < NEWS_MS && x.id !== read);
    if (this.state.news.length !== was) this.save();
    return this.state.news;
  }
  // Nobody listens (no page with it on): what was handed out is looked after by the LINE secretary from here on, and what was
  // not read to you yet is told there (asked 2027-01-02: 「交辦下去之後，不會再自動把結果收回來」). It knows of them all the same
  handOver(to) {
    const open = (this.state.jobs || []).filter((j) => j.open), news = this.news().filter((n) => n.job), live = (n) => open.find((j) => j.sid === n.job.sid && j.at === n.job.at && j.key === n.job.key);
    // what is over is told as it was put here; of what goes on, LINE's looks for itself (an approval asks its own yes there)
    const over = news.filter((n) => !live(n) && n.job.over).map((n) => Object.assign({}, n.job, { open: true, told: [], said: n.text.replace('（說「詳細」看全文）', '（回「詳細」看全文）'), saidOf: n.job.of, saidAt: n.at })); for (const o of over) { delete o.of; delete o.over; }
    const more = over.concat(open.map((j) => Object.assign({}, j, { told: [], retryAt: 0, slow: j.slow && !news.some((n) => live(n) === j) }))); if (!more.length || !to.adopt(more)) return 0;
    for (const j of open) j.open = false; this.state.news = this.state.news.filter((n) => !news.includes(n)); this.save(); return more.length;
  }
  async model(snap, t, extra) {
    const r = await super.model(snap, t, [extra, ALOUD].filter(Boolean).join('\n\n'));
    if (r.action && r.action.type === 'ignore') throw Object.assign(new Error('not to it'), { ignored: true }); return r;
  }
  // what you said -> { reply, speak, ask }, or { ignored, ask }: a song or a talk in the room, not to it - nothing is
  // answered or remembered, and what waited for your yes still does. ask: the number of what waits for your yes, 0: nothing does. One at a time, with what it looks after (follow)
  talk(text, ask) {
    const at = this.now(), t = answer(String(text || '').slice(0, 2000));
    const go = async () => {
      const was = this.state.asks[ask] || null; this.state.pending = was; delete this.state.asks[ask]; this.save();
      this.heard = String(text || '').trim();   // (「對」 is 「好」 to what waits; to what is kept it is 「對」)
      let out; try { out = await this.think(t, at); } catch (e) { if (e.ignored) { this.state.pending = null; return Object.assign({ ignored: true }, this.asked(was && this.now() - was.at < Line.ASK_MS ? was : null)); } out = '出錯了：' + (/[\u4e00-\u9fff]/.test(String(e.message)) ? e.message : '這次沒有處理成功，稍後再試') + '。'; }
      this.exchange(t, out, at);
      const p = this.state.pending; this.state.pending = null; return Object.assign({ reply: out, speak: spoken(out) }, this.asked(p));
    };
    const r = this.queue.then(go); this.queue = r.catch(() => {}); return r;
  }
}

module.exports = { VoiceSecretary, called, answer, yesNo, spoken, invented, NAME, STATE };
