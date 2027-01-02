'use strict';
// What the secretary sends into a conversation for you begins with these words, so that it is never taken for what you typed
// yourself (asked 2027-01-02: 「沒辦法確認到底是我問的還是小秘書問的」). In the message itself, as 「（看板自動送出）」 is: it is
// there after a restart, with every provider, in a terminal - and the one it is sent to knows it too. The page draws it as
// a line above the words (public/index.html secSent has the same rule).
const MARK = '（小秘書代傳，使用者交代的）', HEAD = /^((?:\s*<bash-(?:input|stdout|stderr)>(?:(?!<\/bash-)[\s\S])*<\/bash-(?:input|stdout|stderr)>)*)\s*（小秘書代傳[^（）]*）\s*/;   // (after what 「!」 commands printed, which goes ahead of the next message)
const NOTES = /^(?:\s*<bash-(?:input|stdout|stderr)>(?:(?!<\/bash-)[\s\S])*<\/bash-(?:input|stdout|stderr)>)+\s*/;
const is = (t) => HEAD.test(String(t || '')), bare = (t) => String(t || '').replace(HEAD, (m, notes) => (notes ? notes + '\n' : ''));
// (a command has to begin with its slash: sent as it is)
const put = (t) => (is(t) || /^\s*[/!]/.test(t) ? t : MARK + '\n' + t);
// (only what was sent: without the mark, nor what commands printed before it)
const words = (t) => String(t || '').replace(HEAD, '').replace(NOTES, '');
module.exports = { MARK, is, bare, words, put };
