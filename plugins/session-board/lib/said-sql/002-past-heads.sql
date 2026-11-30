-- 002: what the list of conversations not open needs of each transcript - its folder, the first and the latest thing you
-- said (lib/past.js ends) and its titles (lib/sessions.js cachedTitles) - kept, so a board just started does not read the
-- ends of every transcript again (some 1 400 files, 15 seconds and more on this computer, 2026-11-30). Written by the
-- scan (scripts/said-scan.js, a process of its own), read once by the board when it starts. Good only while the
-- transcript has the same size and time it had (size, mtime).
--
-- Only added, as 001.
CREATE TABLE IF NOT EXISTS past_head (file TEXT PRIMARY KEY, size INTEGER NOT NULL, mtime REAL NOT NULL, ends TEXT NOT NULL, titles TEXT NOT NULL);
