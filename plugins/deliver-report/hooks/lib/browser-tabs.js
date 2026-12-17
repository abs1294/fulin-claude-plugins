/**
 * 哪個瀏覽器分頁開著哪個網站。
 *
 * 打字工具的參數只有 tabId 和要打的字，沒有網址；網址在前面開網頁、列分頁、點擊等呼叫回傳的
 * 「Tab Context:」段裡。PostToolUse 記下來，PreToolUse 的格式閘查。
 * 只存主機名稱，不存完整網址。任何一步失敗都當作「不知道」（FAIL-OPEN）。
 */
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const MAIL_HOSTS = /^(?:mail\.google\.com|outlook\.live\.com|outlook\.office\.com|outlook\.office365\.com|outlook\.cloud\.microsoft)$/i;
const MAX_SESSIONS = 30;
// 一個分頁一個檔、只寫不合併：同時寫入不會互相蓋掉

function stateDir() { return path.join(os.homedir(), '.claude', 'deliver-report', 'browser-tabs'); }
function sessionDir(sessionId) { return path.join(stateDir(), crypto.createHash('sha1').update(String(sessionId)).digest('hex')); }
function tabFile(sessionId, tabId) { return path.join(sessionDir(sessionId), String(tabId).replace(/\D/g, '') || '_'); }

// 只留最近用過的 MAX_SESSIONS 個對話
function prune() {
  const dirs = fs.readdirSync(stateDir()).map((d) => path.join(stateDir(), d));
  if (dirs.length <= MAX_SESSIONS) return;
  dirs.map((d) => [d, fs.statSync(d).mtimeMs]).sort((x, y) => y[1] - x[1])
    .slice(MAX_SESSIONS).forEach(([d]) => fs.rmSync(d, { recursive: true, force: true }));
}

function hostOf(url) {
  const s = String(url || '').trim();
  // navigate 允許省略 https://
  try { return new URL(/^[a-z][a-z0-9+.-]*:/i.test(s) ? s : 'https://' + s).hostname.toLowerCase(); } catch (_) { return ''; }
}

function textsOf(res, out, depth) {
  if (depth > 6) return out;
  if (typeof res === 'string') out.push(res);
  else if (Array.isArray(res)) for (const x of res) textsOf(x, out, depth + 1);
  else if (res && typeof res === 'object') {
    if (typeof res.text === 'string') out.push(res.text);
    else if (res.content !== undefined) textsOf(res.content, out, depth + 1);
  }
  return out;
}

// 只認工具自己附的「Tab Context:」段（列分頁、導覽、點擊、打字的回傳都有）。
// 頁面文字或腳本回傳的同樣字樣，要整段文字就以它開頭才會被讀到；不另外解析 JSON，少一個可偽造的入口。
function tabsIn(res) {
  const found = {};
  for (const raw of textsOf(res, [], 0)) {
    const t = raw.trim();
    if (!t.startsWith('Tab Context:')) continue;
    for (const line of t.split('\n')) {
      const m = line.match(/^\s*[•‧] tabId (\d+): .*\("([^"\s]*)"\)\s*$/);
      if (m) found[m[1]] = hostOf(m[2]);
    }
  }
  return found;
}

// 會點到連結、可能換頁的點擊：left／double／right／triple click 與拖放。
// mouse_move、key 不換頁，不算。PreToolUse 閘與 PostToolUse recorder 共用同一判準，免得兩邊漂移。
// 兩邊對 click 的處置一致：已知信件網站仍當信件網站（多半是點內文框），
// 別的網站／不知道才作廢、退回稱謂判準（可能點到連結換去信件網站）。
const CLICK_ACTIONS = /^(?:left_click|double_click|right_click|triple_click|left_click_drag|click)$/;
function isClickStep(name, input) {
  const action = input && typeof input === 'object' ? String(input.action || '') : '';
  return CLICK_ACTIONS.test(action) || /(?:^|__)(?:browser_click|left_click|double_click|right_click|triple_click|left_click_drag)$/.test(String(name || ''));
}

// stale＝這次呼叫 navigate 換了網址的分頁：回傳裡認不出它的新網站，就刪掉舊紀錄、當作不知道。
// clicked＝這次呼叫 click 過的分頁：回傳認不出新網站時，已知信件網站的紀錄留著
// （多半是點內文框，丟掉會讓下一次打字退回稱謂判準而漏擋），別的網站才刪掉退回稱謂判準。
// 同一分頁同時 navigate 又 click，以 navigate 為準。回傳認得出新網站時一律以回傳為準。
function record(sessionId, response, stale, clicked) {
  try {
    if (!sessionId) return;
    const found = tabsIn(response);
    const staleIds = (stale || []).map(String);
    for (const id of (clicked || []).map(String)) {
      if (found[id] || staleIds.includes(id)) continue;
      let host = '';
      try { host = fs.readFileSync(tabFile(sessionId, id), 'utf8').trim(); } catch (_) { /* 沒紀錄 */ }
      if (!MAIL_HOSTS.test(host)) fs.rmSync(tabFile(sessionId, id), { force: true });
    }
    for (const id of staleIds) {
      if (!found[id]) fs.rmSync(tabFile(sessionId, id), { force: true });
    }
    if (!Object.keys(found).length) return;
    fs.mkdirSync(sessionDir(sessionId), { recursive: true });
    for (const [id, host] of Object.entries(found)) {
      const file = tabFile(sessionId, id);
      const tmp = file + '.' + process.pid + '.tmp';
      try {
        fs.writeFileSync(tmp, host, 'utf8');
        fs.renameSync(tmp, file);
      } catch (_) {
        fs.rmSync(tmp, { force: true });
      }
    }
    prune();
  } catch (_) { /* 記不下來＝之後當作不知道 */ }
}

/**
 * 回傳 true＝信件網站、false＝別的網站、null＝不知道。
 * url：同一批呼叫裡先 navigate 再打字時的目的網址；給 null 表示跳到哪裡還不知道
 * （上一頁／下一頁，或同批在別的網站先 click 可能點了連結換頁）。
 */
function isMailTab(sessionId, tabId, url) {
  try {
    if (url === null) return null;
    let host = '';
    if (url) host = hostOf(url);
    else if (sessionId) host = fs.readFileSync(tabFile(sessionId, tabId), 'utf8').trim();
    return host ? MAIL_HOSTS.test(host) : null;
  } catch (_) { return null; }
}

module.exports = { record, isMailTab, tabsIn, hostOf, isClickStep };
