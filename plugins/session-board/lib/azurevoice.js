'use strict';
// The secretary's voice from Microsoft's own speech service (asked 2026-12-31: 「你聲音好難聽」, in Chrome, which has no
// natural Chinese voice of its own). The board asks for the sound with your key and the page plays it, so any browser has it.
// Azure Speech, https://learn.microsoft.com/azure/ai-services/speech-service/rest-text-to-speech - 2026-12-31: half a
// million characters a month free (tier F0; a Chinese character counts as two), 20 requests a minute there; what is sent to
// be read is not kept by Microsoft. Not Edge's own read-aloud address, which needs no key: only a program that says it is
// Edge gets in there.
const fs = require('fs');
const path = require('path');

const VOICES = [['zh-TW-HsiaoChenNeural', '曉臻'], ['zh-TW-HsiaoYuNeural', '曉雨'], ['zh-TW-YunJheNeural', '雲哲（男聲）']];
const MAX = 1000;   // characters in one go; an answer read aloud is some 240 (lib/voicesec.js spoken)

const ssml = (text, voice) => '<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="zh-TW"><voice name="' + voice + '">'
  // (what XML does not allow at all: control characters, half an emoji)
  + String(text).toWellFormed().replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c])) + '</voice></speak>';

const WHY = { 400: '微軟不接受這段文字', 401: '金鑰不對，或區域跟金鑰不是同一個', 403: '金鑰沒有權限，或這個月的免費額度用完了', 429: '太頻繁，或這個月的免費額度用完了' };

class AzureVoice {
  constructor(file, o = {}) { this.file = file; this.fetch = o.fetch || ((...a) => fetch(...a)); this.wait = o.wait || 10000; this.turn = 0; }

  // { key, region }, or null with none
  kept() { try { const x = JSON.parse(fs.readFileSync(this.file, 'utf8')); return x && x.key && x.region ? { key: String(x.key), region: String(x.region) } : null; } catch (e) { return null; } }

  async say(text, voice, as) {
    const k = as || this.kept(); if (!k) return { ok: false, status: 409, error: '還沒有設定微軟語音的金鑰（設定 → 小秘書）' };
    if (!VOICES.some((v) => v[0] === voice)) return { ok: false, status: 400, error: '沒有這個聲音' };
    if (!String(text || '').trim() || String(text).length > MAX) return { ok: false, status: 400, error: '沒有內容，或太長' };
    try {
      const r = await this.fetch('https://' + k.region + '.tts.speech.microsoft.com/cognitiveservices/v1', { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(this.wait),
        headers: { 'Ocp-Apim-Subscription-Key': k.key, 'Content-Type': 'application/ssml+xml', 'X-Microsoft-OutputFormat': 'audio-24khz-48kbitrate-mono-mp3', 'User-Agent': 'session-board' }, body: ssml(text, voice) });
      if (!r.ok) return { ok: false, status: 502, error: WHY[r.status] || '微軟語音回了 ' + r.status };
      const audio = Buffer.from(await r.arrayBuffer()); return audio.length ? { ok: true, audio } : { ok: false, status: 502, error: '微軟語音沒有給聲音' };
    } catch (e) { return { ok: false, status: 502, error: e && e.name === 'TimeoutError' ? '微軟語音太久沒回' : '連不上微軟語音（網路不通，或區域打錯）' }; }
  }

  // Kept only once it has said something with it; an empty key: taken away
  async keep(key, region) {
    key = String(key || '').trim(); region = String(region || '').trim().toLowerCase().replace(/\s+/g, '');
    const turn = ++this.turn;
    if (!key) { fs.rmSync(this.file, { force: true }); return { ok: true, set: false }; }
    if (!/^[A-Za-z0-9]{32,128}$/.test(key)) return { ok: false, status: 400, error: '這不像微軟語音的金鑰（32 個字以上的英文和數字）' };
    if (!/^[a-z][a-z0-9]{2,30}$/.test(region)) return { ok: false, status: 400, error: '區域要填英文代號，例如 eastasia' };
    const r = await this.say('你好', VOICES[0][0], { key, region }); if (!r.ok) return r;
    if (turn !== this.turn) return { ok: false, status: 409, error: '試金鑰的時候又改過一次，這一次的沒有存' };   // (taken away meanwhile: it stays away)
    fs.mkdirSync(path.dirname(this.file), { recursive: true }); const tmp = this.file + '.' + process.pid + '.tmp';
    try { fs.writeFileSync(tmp, JSON.stringify({ key, region }), { mode: 0o600 }); fs.renameSync(tmp, this.file); } catch (e) { fs.rmSync(tmp, { force: true }); throw e; }
    return { ok: true, set: true };
  }
}

module.exports = { AzureVoice, ssml, VOICES };
