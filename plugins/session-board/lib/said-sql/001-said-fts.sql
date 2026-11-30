-- 001: a full-text index over what was said (asked 2026-11-30: the search took a second on every word - it read all
-- 440 000 lines). Trigram: any part of the words of 3 characters or more is found through it, Chinese too; shorter
-- ones are still looked for line by line (lib/saidindex.js look).
--
-- Only added to the database, nothing changed in it: a board of an older version on the same database (another of this
-- computer's boards, or one not yet updated) keeps writing into `said` as before, and the triggers keep this index with
-- it. That older board, at a version of its own, empties said_meta - then this is run again from the start, which is
-- why it begins by taking away what it makes.
--
-- The index points at said's rows by their rowid: never VACUUM said.db (it may number them again).
DROP TRIGGER IF EXISTS said_fts_ai;
DROP TRIGGER IF EXISTS said_fts_ad;
DROP TABLE IF EXISTS said_fts;
CREATE VIRTUAL TABLE said_fts USING fts5(text, content = 'said', content_rowid = 'rowid', tokenize = 'trigram');
CREATE TRIGGER said_fts_ai AFTER INSERT ON said BEGIN INSERT INTO said_fts (rowid, text) VALUES (new.rowid, new.text); END;
CREATE TRIGGER said_fts_ad AFTER DELETE ON said BEGIN INSERT INTO said_fts (said_fts, rowid, text) VALUES ('delete', old.rowid, old.text); END;
INSERT INTO said_fts (said_fts) VALUES ('rebuild');
