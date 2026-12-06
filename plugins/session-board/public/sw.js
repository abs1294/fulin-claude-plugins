'use strict';
// The board as an app on a phone (Tailscale's https address) or in a browser: with no way to the board - the phone's VPN
// off, the computer asleep, the board stopped - the app showed a white page and nothing else (asked 2026-11-28). This
// says so, and how to try again. Nothing is kept: only a page that could not be fetched at all is answered here, and
// everything else goes to the board as it would without this.
const PAGE = `<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><title>連不到看板</title><style>
:root { --bg: #FFFFFF; --ink: #37352F; --dim: #676664; --btn: #E1EFFB; --btn-ink: #124F88; --line: #E9E9E7; color-scheme: light }
/* (before its script has run, or with none run: a dark system gets the dark page at once - never again once it has) */
@media (prefers-color-scheme: dark) { :root:not([data-scheme]) { --bg: #191919; --ink: #E3E2E0; --dim: #9D9C99; --btn: #1E3A54; --btn-ink: #CFE6FF; --line: #2F2F2F; color-scheme: dark } }
:root[data-scheme="dark"] { --bg: #191919; --ink: #E3E2E0; --dim: #9D9C99; --btn: #1E3A54; --btn-ink: #CFE6FF; --line: #2F2F2F; color-scheme: dark }
body { margin: 0; background: var(--bg); color: var(--ink); font: 16px/1.6 -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans TC", "PingFang TC", "Microsoft JhengHei", sans-serif; }
main { max-width: 420px; margin: 0 auto; padding: max(48px, env(safe-area-inset-top)) max(24px, env(safe-area-inset-right)) 32px max(24px, env(safe-area-inset-left)); }
h1 { font-size: 22px; margin: 0 0 12px; }
p { margin: 0 0 12px; color: var(--dim); }
ul { margin: 0 0 24px; padding-left: 20px; }
li { margin-bottom: 8px; }
a.btn { display: inline-flex; align-items: center; justify-content: center; min-height: 44px; padding: 0 20px; border-radius: 8px; background: var(--btn); color: var(--btn-ink); font-weight: 600; text-decoration: none; }
small { display: block; margin-top: 24px; padding-top: 12px; border-top: 1px solid var(--line); color: var(--dim); font-size: 13px; }
</style><script>
// 明暗 as the board's page has it (its copy of the look in this browser: sb.look, a phone's sb.lookPhone; before 0.58.0
// sb.skin, c the dark one), the system's only for 跟系統 - dark rules by the root's data-scheme, as on the board's page
(function () {
  var root = document.documentElement, q = null;
  try { q = matchMedia('(prefers-color-scheme: dark)'); } catch (e) {}
  var phone = /iPhone|iPod|Android.+Mobile|Windows Phone|BlackBerry|Opera Mini|IEMobile/i.test(navigator.userAgent), mode = 'system';
  try {
    var v = JSON.parse(localStorage.getItem(phone ? 'sb.lookPhone' : 'sb.look') || 'null');
    // (an old skin read only where the look since 0.58.0 has no 明暗 of its own: as the board's page does, lookHasNew)
    var has = v && typeof v === 'object' && typeof v.mode === 'string' && v.mode !== '';
    var old = has ? '' : v && typeof v === 'object' ? String(v.skin || '') : (localStorage.getItem(phone ? 'sb.skinPhone' : 'sb.skin') || '');
    mode = v && (v.mode === 'light' || v.mode === 'dark' || v.mode === 'system') ? v.mode : old === 'c' ? 'dark' : 'system';
  } catch (e) {}
  var put = function () { root.setAttribute('data-scheme', mode === 'dark' || (mode !== 'light' && q && q.matches) ? 'dark' : 'light'); };
  put(); try { if (q) q.addEventListener('change', put); } catch (e) {}
})();
</script></head><body><main>
<h1>連不到看板</h1>
<p>這個裝置現在跟執行看板的電腦之間沒有連線。</p>
<ul>
<li>手機：確認 Tailscale（VPN）已連上。</li>
<li>電腦：確認電腦開著、沒有睡眠，看板有在執行。</li>
</ul>
<a class="btn" href="">重試</a>
<small>連上之後按「重試」就會回到看板。</small>
</main></body></html>`;
const WAIT_MS = 30000;   // a VPN half there answers nothing at all: told after this, rather than a white page for minutes (not
// sooner: a slow relay can take a while to bring the first page)

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
  // only the board's own page: an address it opens itself (an Office file being turned into a page, up to two minutes)
  // is left to answer in its own time (review 2026-11-28: it was told "cannot reach" after 30 s)
  const p = new URL(e.request.url).pathname;
  if (e.request.mode !== 'navigate' || (p !== '/' && p !== '/index.html')) return;
  const offline = () => new Response(PAGE, { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
  // (a navigation's request cannot be made again with options of its own, so not an abort: a race with a timer)
  // (the board stopped behind Tailscale serve: Tailscale answers 502 itself - the board never does for its page)
  e.respondWith(Promise.race([fetch(e.request), new Promise((resolve) => setTimeout(() => resolve(null), WAIT_MS))]).then((r) => (r && ![502, 503, 504].includes(r.status) ? r : offline()), offline));
});

// A conversation waiting for you, told by the board while you are away from the computer (lib/push.js): shown as a
// notification of this app; pressed, the board opens at that conversation - the window already open if there is one.
self.addEventListener('push', (e) => {
  let m = {}; try { m = e.data ? e.data.json() : {}; } catch (x) { m = { body: e.data ? e.data.text() : '' }; }
  e.waitUntil(self.registration.showNotification(m.title || 'Session 看板', { body: m.body || '有對話在等你', tag: m.sid || 'board', renotify: true, icon: '/icons/app-192.png', badge: '/icons/app-192.png', data: { sid: m.sid || '' } }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const sid = (e.notification.data && e.notification.data.sid) || '';
  const url = new URL('/' + (sid ? '#' + encodeURIComponent(sid) : ''), self.location.origin).href;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async (list) => {
    const w = list.find((c) => new URL(c.url).origin === self.location.origin);
    // (in front first, then to the conversation: a page loading again may outlast the moment a press lets a window come forward)
    if (w) { try { await w.focus(); } catch (x) {} try { await w.navigate(url); } catch (x) {} return w; }
    return self.clients.openWindow(url);
  }));
});
