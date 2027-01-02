#!/usr/bin/env node
// The prices of the other tools' models (scripts/lib-tool-price.js). Run: node hooks/tests/lib-tool-price.test.js
'use strict';
const P = require('../../scripts/lib-tool-price');
let pass = 0, fail = 0; const check = (ok, what, got) => { if (ok) pass++; else { fail++; console.log('FAIL | ' + what + ' | ' + JSON.stringify(got)); } };
const cost = (model, c, day = '2027-01-02') => P.costOf(P.priceOf(model).price, Object.assign({ in: 0, cr: 0, cw: 0, out: 0 }, c), day, P.stepOf((c.in || 0) + (c.cr || 0) + (c.cw || 0))), near = (a, b) => Math.abs(a - b) < 1e-9;
for (const [k, p] of Object.entries(P.PRICES)) check([p.in, p.cr, p.cw, p.out].every((x) => Number.isFinite(x) && x > 0) && p.cr <= p.in && p.out > p.in, 'a price whole: ' + k, p);
check(near(cost('gpt-5.6-terra', { in: 1e5, cr: 1e5, cw: 1e4, out: 1e4 }), 0.2 + 0.02 + 0.025 + 0.12), 'each part at its own price', cost('gpt-5.6-terra', { in: 1e5, cr: 1e5, cw: 1e4, out: 1e4 }));
check(near(cost('gpt-5.6-terra', { in: 272000 }), 0.544) && near(cost('gpt-5.6-terra', { in: 272001, out: 1000 }), 272001 * 4 / 1e6 + 0.018), 'dearer over 272,000, not at it');
check(near(cost('gemini-3.1-pro', { in: 2e5 }), 0.4) && near(cost('gemini-3.1-pro', { in: 200001 }), 200001 * 4 / 1e6), 'over 200,000 for this one');
check(near(cost('gpt-5.4', { in: 250000 }), 0.625) && near(cost('gpt-5.3-codex', { in: 300000 }), 0.525), 'the step of another model is not this one\'s; one without steps');
check(near(cost('gemini-3.8-flash', { in: 1e6 }, '2026-12-31'), 0.75) && near(cost('gemini-3.8-flash', { in: 1e6 }), 1.5), 'the price of its day');
for (const [name, as] of [['gemini-helium-high', 'gemini-helium'], ['GPT-5.4-2026-03-05', 'gpt-5.4'], ['gemini-3.1-pro-preview', 'gemini-3.1-pro'], ['models/gemini-3-flash', 'gemini-3-flash']]) check(P.priceOf(name).exact && P.priceOf(name).price === P.PRICES[as], 'the same model by another name: ' + name, P.priceOf(name));
for (const [name, as] of [['gpt-6.4-sol', 'gpt-6.2-sol'], ['gpt-7-terra', 'gpt-6.1-terra'], ['gpt-5.3-mini', 'gpt-5.4-mini']]) { const r = P.priceOf(name); check(!r.exact && r.price === P.PRICES[as], 'not listed: the nearest of its kind, and said so: ' + name, r); }
for (const name of ['', null, 'constructor', 'llama-9', 'gpt-9-unheard']) check(P.priceOf(name).price === null && P.priceOf(name).exact === false, 'no price to be had: ' + name, P.priceOf(name));
console.log(pass + ' passed, ' + fail + ' failed'); process.exit(fail ? 1 : 0);
