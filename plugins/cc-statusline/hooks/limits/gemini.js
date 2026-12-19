'use strict';
// Gemini quota provider: no figures can be gathered today. Gemini CLI's own
// /stats reads remaining quota from Google's Code Assist endpoint with the
// user's OAuth access token; cc-statusline does not read another tool's
// credentials (docs/data-boundary.md, 2026-12-19). collect() therefore returns
// null and unknownReason says why. If a supported local source appears,
// implement collect() here and nothing else changes.
module.exports = {
  id: 'gemini', label: 'Gemini',
  collect: () => null,
  unknownReason: 'Gemini 額度要向 Google 查、需要它的登入憑證，看板不讀別人的憑證',
};
