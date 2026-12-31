#!/usr/bin/env bash
# 0.15.0 審查收斂四項的實跑測試。用法：bash test_review_convergence_0_15.sh <flow.sh 路徑>
# 涵蓋：①review-log 多記 rounds／risk 兩欄（含舊表頭就地升級）；②第 2 輪起產出前幾輪意見與增量 diff；
#       ③第 rethink_round 輪起 prepare 要 --rethink；④風險分級（低／一般／高）與「skipped: 低風險」只收低風險。
set -u
FLOW="$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"
ROOT="$(mktemp -d)"
export CLAUDE_PROJECT_DIR="$ROOT/ws"
mkdir -p "$CLAUDE_PROJECT_DIR/.claude"
winp() { cygpath -m "$1" 2>/dev/null || printf '%s' "$1"; }
export GIT_COMMIT_TICKET_DIR="$(winp "$ROOT/tickets")"
pass=0; fail=0; failed=()

ok()   { pass=$((pass+1)); echo "PASS  $1"; }
bad()  { fail=$((fail+1)); failed+=("$1"); echo "FAIL  $1"; [ -z "${2:-}" ] || echo "      $2"; }
expect() {
  local name="$1" want="$2"; shift 2
  local out rc
  out="$("$@" 2>&1)"; rc=$?
  if [ "$rc" -eq "$want" ]; then ok "$name (exit $rc)"; else bad "$name" "期望 exit $want，實際 $rc：$(printf '%s' "$out" | tail -4 | tr '\n' '|')"; fi
  LAST_OUT="$out"
}
has()  { if printf '%s' "$LAST_OUT" | grep -qF -- "$2"; then ok "$1"; else bad "$1" "輸出沒有「$2」：$(printf '%s' "$LAST_OUT" | tail -6 | tr '\n' '|')"; fi; }
hasnt(){ if printf '%s' "$LAST_OUT" | grep -qF -- "$2"; then bad "$1" "輸出不該有「$2」"; else ok "$1"; fi; }
flow() { bash "$FLOW" "$@"; }
R() { echo "$CLAUDE_PROJECT_DIR/$1"; }
new_repo() {
  local r; r="$(R "$1")"
  mkdir -p "$r"; git -C "$r" init -q -b main
  git -C "$r" config user.email t@example.com; git -C "$r" config user.name tester
  git -C "$r" config core.autocrlf false
  echo base > "$r/base.txt"; git -C "$r" add base.txt
  GIT_COMMIT_FLOW=1 git -C "$r" commit -q -m "Chore: init"
}
put() { mkdir -p "$(dirname "$(R "$1")/$2")"; printf '%s\n' "$3" >> "$(R "$1")/$2"; }
setf() { mkdir -p "$(dirname "$(R "$1")/$2")"; printf '%s\n' "$3" > "$(R "$1")/$2"; }
PASS_REPLY=$'VERDICT: PASS\n- a.txt:1 觀察點'
BLOCK_REPLY=$'VERDICT: BLOCK\n- a.txt:1 [一般] 邏輯錯'
REVIEW_LOG="$CLAUDE_PROJECT_DIR/.claude/.git-commit-tmp/review-log.tsv"
TMPD="$CLAUDE_PROJECT_DIR/.claude/.git-commit-tmp"
state() { echo "$(git -C "$(R "$1")" rev-parse --absolute-git-dir)/git-commit-flow"; }
# 模擬 SubagentStop hook 抓到某一軌的回覆（格式同 hooks/capture-review-reply.js 寫的檔）
fake_reply() {
  local repo="$1" track="$2" verdict="$3" text="$4" sd id
  sd="$(state "$repo")"
  id="$(sed -n 1p "$sd/ticket" | tr -d '\r')"; id="${id#*=}"
  printf 'ticket=%s\ntrack=%s\nverdict=%s\nagent_type=test\ncaptured_at=now\n---\n%s\n' "$id" "$track" "$verdict" "$text" > "$sd/reply-$id-$track"
}
last_log() { tail -n 1 "$REVIEW_LOG" | tr -d '\r'; }
col() { last_log | awk -F'\t' -v c="$1" '{ print $c }'; }

# ================= 1. review-log 多記 rounds／risk =================
new_repo l1
put l1 a.js "const a = 1;"
expect "L01 prepare 第 1 輪" 0 flow prepare l1 a.js
has "L01b 印出風險等級：一般（新增檔）" "風險等級：一般"
expect "L02 review-record 通過" 0 flow review-record l1 --codex "$PASS_REPLY" --reviewer "$PASS_REPLY"
[ "$(head -n 1 "$REVIEW_LOG" | tr -d '\r' | awk -F'\t' '{ print NF }')" = "11" ] && ok "L02b 表頭 11 欄" || bad "L02b 表頭 11 欄" "$(head -n 1 "$REVIEW_LOG")"
[ "$(col 10)" = "1" ] && ok "L02c rounds 欄＝1" || bad "L02c rounds 欄＝1" "$(last_log)"
[ "$(col 11)" = "normal" ] && ok "L02d risk 欄＝normal" || bad "L02d risk 欄＝normal" "$(last_log)"
flow ship l1 Feat "第一顆" >/dev/null 2>&1

# 舊版 9 欄表頭：就地升級，舊資料列原樣保留
{ printf 'recorded_at\trepo\tdiff_hash\tmode\tcodex\treviewer\texempt_reason\tqa\tallow_overrides\n'
  printf '2026-01-01 00:00:00\told\tabc\treview\tPASS\tPASS\t-\t-\t-\n'; } > "$REVIEW_LOG"
put l1 a.js "const b = 2;"
flow prepare l1 a.js >/dev/null 2>&1
expect "L03 舊表頭時 review-record 照常" 0 flow review-record l1 --codex "$PASS_REPLY" --reviewer "$PASS_REPLY"
[ "$(head -n 1 "$REVIEW_LOG" | tr -d '\r' | awk -F'\t' '{ print NF }')" = "11" ] && ok "L03b 舊表頭升級成 11 欄" || bad "L03b 舊表頭升級成 11 欄" "$(head -n 1 "$REVIEW_LOG")"
grep -q $'^2026-01-01 00:00:00\told\tabc' "$REVIEW_LOG" && ok "L03c 舊資料列保留" || bad "L03c 舊資料列保留"
flow ship l1 Feat "第二顆" >/dev/null 2>&1

# ================= 2. 前幾輪意見與增量 diff ＋ 3. 方案重想 =================
new_repo c1
put c1 a.js "const first = 1;"
flow prepare c1 a.js >/dev/null 2>&1
fake_reply c1 codex BLOCK "$BLOCK_REPLY"
fake_reply c1 reviewer PASS "$PASS_REPLY"
expect "C01 第 1 輪 BLOCK 記類別" 0 flow review-record c1 --codex "$BLOCK_REPLY" --reviewer "$PASS_REPLY" --block-classes "邊界漏判"
put c1 a.js "const second = 2;"
expect "C02 第 2 輪 prepare（未達重想門檻）" 0 flow prepare c1 a.js
has "C02b 印出第 2 輪重審段" "第 2 輪重審"
has "C02c 指出前幾輪意見檔" "staged-c1.prev-findings.md"
grep -qF "根因類別：邊界漏判" "$TMPD/staged-c1.prev-findings.md" 2>/dev/null && ok "C02d 前幾輪意見含根因類別" || bad "C02d 前幾輪意見含根因類別" "$(cat "$TMPD/staged-c1.prev-findings.md" 2>/dev/null)"
grep -qF "[一般] 邏輯錯" "$TMPD/staged-c1.prev-findings.md" 2>/dev/null && ok "C02e 前幾輪意見含 hook 抓到的 Codex 原文" || bad "C02e 前幾輪意見含 hook 抓到的 Codex 原文"
grep -qF "+const second = 2;" "$TMPD/staged-c1.incremental.diff" 2>/dev/null && ok "C02f 增量 diff 有這一輪新加的行" || bad "C02f 增量 diff 有這一輪新加的行" "$(cat "$TMPD/staged-c1.incremental.diff" 2>/dev/null)"
grep -qF "+const first" "$TMPD/staged-c1.incremental.diff" 2>/dev/null && bad "C02g 上一輪就加的行不算這一輪的新增" || ok "C02g 上一輪就加的行不算這一輪的新增"

fake_reply c1 codex BLOCK "$BLOCK_REPLY"
fake_reply c1 reviewer PASS "$PASS_REPLY"
flow review-record c1 --codex "$BLOCK_REPLY" --reviewer "$PASS_REPLY" --block-classes "訊息不清" >/dev/null 2>&1
put c1 a.js "const third = 3;"
expect "C03 第 3 輪沒帶 --rethink 被擋" 1 flow prepare c1 a.js
has "C03b 訊息說明要送第 3 輪" "要送第 3 輪審查了"
has "C03c 訊息列出前幾輪的根因類別" "第 1 輪：邊界漏判"
[ -z "$(git -C "$(R c1)" diff --cached --name-only -- a.js | xargs -r git -C "$(R c1)" diff --cached -- | grep -F 'third')" ] && ok "C03d 被擋時沒 git add" || bad "C03d 被擋時沒 git add"
expect "C04 --rethink 太短被擋" 1 flow prepare c1 a.js --rethink "無"
has "C04b 訊息說明太短" "收到的內容太短"
expect "C05 --rethink 寫清楚放行" 0 flow prepare c1 a.js --rethink "兩輪都在補邊界，做法本身是逐案列舉，改成放行清單一次涵蓋"
has "C05b 第 3 輪" "審查第 3 輪"
grep -qF "第 3 輪送審前的方案重想" "$TMPD/staged-c1.prev-findings.md" && ok "C05c 方案重想進前幾輪意見" || bad "C05c 方案重想進前幾輪意見"
grep -qF "第 2 輪" "$TMPD/staged-c1.prev-findings.md" && grep -qF "第 1 輪" "$TMPD/staged-c1.prev-findings.md" && ok "C05d 前幾輪意見累積兩輪" || bad "C05d 前幾輪意見累積兩輪"
[ "$(col 4)" = "rethink" ] && [ "$(col 10)" = "3" ] && ok "C05e review-log 記一列 rethink（第 3 輪）" || bad "C05e review-log 記一列 rethink（第 3 輪）" "$(last_log)"
expect "C06 同一輪 --redo 不必再寫重想" 0 flow prepare c1 a.js --redo
has "C06b 仍是第 3 輪" "審查第 3 輪"
rows_before="$(grep -c $'\trethink\t' "$REVIEW_LOG")"
expect "C06c 同一輪 --redo 又帶 --rethink" 0 flow prepare c1 a.js --redo --rethink "兩輪都在補邊界，做法本身是逐案列舉，改成放行清單一次涵蓋"
[ "$(grep -c '第 3 輪送審前的方案重想' "$TMPD/staged-c1.prev-findings.md")" = 1 ] && ok "C06d 方案重想不重複附加" || bad "C06d 方案重想不重複附加" "$(grep -c '第 3 輪送審前的方案重想' "$TMPD/staged-c1.prev-findings.md")"
[ "$(grep -c $'\trethink\t' "$REVIEW_LOG")" = "$rows_before" ] && ok "C06e review-log 不多記一列 rethink" || bad "C06e review-log 不多記一列 rethink"
# 上一輪的 tree 讀不到（被 gc）時 prepare 照常、只是沒有增量 diff
sd="$(state c1)"; sed 's/^tree=.*/tree=0123456789abcdef0123456789abcdef01234567/' "$sd/ticket" > "$sd/ticket.x" && mv "$sd/ticket.x" "$sd/ticket"
fake_reply c1 codex BLOCK "$BLOCK_REPLY"; fake_reply c1 reviewer PASS "$PASS_REPLY"
flow review-record c1 --codex "$BLOCK_REPLY" --reviewer "$PASS_REPLY" --block-classes "第三類" >/dev/null 2>&1
put c1 a.js "const fourth = 4;"
expect "C06f 上一輪 tree 讀不到時 prepare 照常" 0 flow prepare c1 a.js --rethink "前三輪是不同類別，做法本身沒問題，維持寫法逐類修完"
has "C06g 說明沒有增量 diff" "這一輪沒有增量 diff"
[ ! -e "$TMPD/staged-c1.incremental.diff" ] && ok "C06h 不留空的增量 diff" || bad "C06h 不留空的增量 diff"

# ---- 0.18.0：第 2 輪起只審新改的部分，起點是「那一軌上次真的審完」的版本 ----
setf_big() { local i; : > "$(R "$1")/a.js"; for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do echo "const old$i = $i;" >> "$(R "$1")/a.js"; done; }
CX="$TMPD/staged-s1.incremental-codex.diff"; CR="$TMPD/staged-s1.incremental.diff"
new_repo s1; setf_big s1
expect "S01 第 1 輪" 0 flow prepare s1 a.js
has "S01b Codex 審整份" "B 軌 Codex 這一輪審：整份 diff"
has "S01c reviewer 審整份" "C 軌 reviewer 這一輪審：整份 diff"
# 第 1 輪：Codex 額度用完沒審到（沒有回覆），reviewer 審完了
fake_reply s1 reviewer PASS "$PASS_REPLY"
put s1 a.js "const second = 2;"
expect "S02 第 1 輪 Codex 沒審到就重新準備" 0 flow prepare s1 a.js --redo
flow review-record s1 --codex "$BLOCK_REPLY" --reviewer "$PASS_REPLY" --block-classes "甲" >/dev/null 2>&1
has "S02b 還在第 1 輪，審整份" "B 軌 Codex 這一輪審：整份 diff"
put s1 a.js "const third = 3;"
CODEX_HOME="$(winp "$ROOT/nocfg")" GIT_COMMIT_CODEX_PLATFORM=linux expect "S03 第 2 輪" 0 flow prepare s1 a.js
has "S03b Codex 只審新改的" "B 軌 Codex 這一輪審：只審新改的部分"
has "S03c reviewer 只審新改的" "C 軌 reviewer 這一輪審：只審新改的部分"
grep -qF "+const third" "$CX" && ! grep -qF "+const second" "$CX" && ok "S03d Codex 增量只有第 2 輪新加的" || bad "S03d Codex 增量只有第 2 輪新加的" "$(cat "$CX" 2>/dev/null)"
if printf '%s' "$LAST_OUT" | grep '給 codex 的 diff 路徑' | grep -qF "staged-s1.incremental-codex.diff"; then ok "S03e 給 codex 的路徑是增量那份"; else bad "S03e 給 codex 的路徑是增量那份" "$(printf '%s' "$LAST_OUT" | grep '給 codex')"; fi
# 第 2 輪：只有 reviewer 審完；Codex 降級沒審 → 第 3 輪 Codex 要連第 2 輪的一起看
fake_reply s1 reviewer BLOCK "$BLOCK_REPLY"
flow review-record s1 --codex "skipped: 連不上" --reviewer "$BLOCK_REPLY" --block-classes "乙" >/dev/null 2>&1
put s1 a.js "const fourth = 4;"
expect "S04 第 3 輪" 0 flow prepare s1 a.js --rethink "兩輪是不同類別，做法本身沒問題，維持寫法逐類修完"
grep -qF "+const third" "$CX" && grep -qF "+const fourth" "$CX" && ok "S04b Codex 沒審到的第 2 輪改動補進來" || bad "S04b Codex 沒審到的第 2 輪改動補進來" "$(cat "$CX" 2>/dev/null)"
grep -qF "+const fourth" "$CR" && ! grep -qF "+const third" "$CR" && ok "S04c reviewer 只看第 3 輪新加的" || bad "S04c reviewer 只看第 3 輪新加的" "$(cat "$CR" 2>/dev/null)"
# commit 之後是新的一批：審過的版本要清掉，重新審整份
flow review-record s1 --codex "$PASS_REPLY" --reviewer "$PASS_REPLY" >/dev/null 2>&1
expect "S05 ship" 0 flow ship s1 Feat "收斂測試"
put s1 a.js "const nextbatch = 5;"
expect "S06 下一批" 0 flow prepare s1 a.js
has "S06b 下一批 Codex 審整份" "B 軌 Codex 這一輪審：整份 diff"
[ ! -e "$CX" ] && [ ! -e "$CR" ] && ok "S06c 不留上一批的增量檔" || bad "S06c 不留上一批的增量檔"
# 新改的不比整份少（整段改寫）→ 審整份
new_repo s2; setf_big s2
flow prepare s2 a.js >/dev/null 2>&1
flow review-record s2 --codex "$BLOCK_REPLY" --reviewer "$PASS_REPLY" --block-classes "甲" >/dev/null 2>&1
setf s2 a.js "const rewritten = 1;"
expect "S07 整段改寫" 0 flow prepare s2 a.js
has "S07b 改審整份並說明原因" "不比整份"

# 第 2 輪起：從沒審完過的那一軌仍審整份；沒跑 review-record、只有 hook 抓到回覆也算審完；--redo 保留已抓到的意見
SX="$TMPD/staged-s3.incremental-codex.diff"; SR="$TMPD/staged-s3.incremental.diff"
new_repo s3; setf_big s3
flow prepare s3 a.js >/dev/null 2>&1
flow review-record s3 --codex "skipped: 連不上" --reviewer "$BLOCK_REPLY" --block-classes "甲" >/dev/null 2>&1
put s3 a.js "const second = 2;"
expect "S08 第 2 輪" 0 flow prepare s3 a.js
has "S08b Codex 從沒審完過，仍審整份並說明" "這一軌前幾輪都沒有審完的紀錄"
[ ! -e "$SX" ] && [ -s "$SR" ] && ok "S08c 只有 reviewer 有增量檔" || bad "S08c 只有 reviewer 有增量檔"
fake_reply s3 reviewer PASS $'VERDICT: PASS\n- a.js:2 [Minor] 第二輪的小建議'
put s3 a.js "const third = 3;"
expect "S09 hook 已抓到 reviewer 回覆後 --redo" 0 flow prepare s3 a.js --redo
grep -qF "+const third" "$SR" && ! grep -qF "+const second" "$SR" && ok "S09b hook 抓到的回覆就算審完" || bad "S09b hook 抓到的回覆就算審完" "$(cat "$SR" 2>/dev/null)"
grep -qF "第二輪的小建議" "$TMPD/staged-s3.prev-findings.md" && ok "S09c --redo 保留已抓到的意見" || bad "S09c --redo 保留已抓到的意見"
# prepare 被打斷：輪數檔已改、審查單還是舊的 → 起點仍是舊審查單那一版，中間的改動不會漏
fake_reply s3 reviewer PASS "$PASS_REPLY"
put s3 a.js "const interrupted = 4;"; git -C "$(R s3)" add a.js
echo 3 > "$(state s3)/round"
put s3 a.js "const fifth = 5;"
expect "S10 打斷後 --redo" 0 flow prepare s3 a.js --redo --rethink "前兩輪都在補同一個常數檔，做法沒有問題，維持現在的做法並一次補齊"
grep -qF "+const interrupted" "$SR" && grep -qF "+const fifth" "$SR" && ok "S10b 被打斷那一版的改動仍會審到" || bad "S10b 被打斷那一版的改動仍會審到" "$(cat "$SR" 2>/dev/null)"
fake_reply s3 reviewer PASS "$PASS_REPLY"
expect "S11 內容沒變就重新準備" 0 flow prepare s3 a.js --redo
has "S11b 內容相同時不用再送" "不用送——這一軌上次已通過，之後改動完全沒變"
# 同一輪重送前抓到、重送後沒抓到：兩段標題分開，也不說這一輪都沒抓到
PF="$TMPD/staged-s4.prev-findings.md"
new_repo s4; setf_big s4
flow prepare s4 a.js >/dev/null 2>&1
fake_reply s4 reviewer PASS $'VERDICT: PASS\n- a.js:1 [Minor] 重送前的意見'
put s4 a.js "const second = 2;"
expect "S13 第 1 輪 --redo、已有意見" 0 flow prepare s4 a.js --redo
has "S13b 提醒把意見附給兩軌" "照貼這份"
has "S13c 審完的那一軌（reviewer）第 1 輪重送也只審新改的" "C 軌 reviewer 這一輪審：只審新改的部分"
has "S13d 沒審完的那一軌（Codex）仍審整份，不說沒有紀錄" "B 軌 Codex 這一輪審：整份 diff"
hasnt "S13e 第 1 輪不印「沒有審完的紀錄」" "這一軌前幾輪都沒有審完的紀錄"
has "S13f 提醒只給新改的那個檔" "審查範圍照上面兩行"
flow review-record s4 --codex "$BLOCK_REPLY" --reviewer "$PASS_REPLY" --block-classes "甲" >/dev/null 2>&1
put s4 a.js "const third = 3;"
expect "S12 重送後換輪" 0 flow prepare s4 a.js
[ "$(grep -cxF "## 第 1 輪" "$PF")" = 1 ] && grep -qxF "## 第 1 輪（重送後第 1 份）" "$PF" && ok "S12b 重送前後的標題分開" || bad "S12b 重送前後的標題分開" "$(cat "$PF" 2>/dev/null)"
grep -qF "重送前的意見" "$PF" && ! grep -qF "hook 沒抓到這一輪兩軌的回覆原文" "$PF" && ok "S12c 不說這一輪都沒抓到" || bad "S12c 不說這一輪都沒抓到" "$(cat "$PF" 2>/dev/null)"
# 兩軌都通過、照小建議改完再送：review-record 因內容不同拒收、不帶 --redo 的 prepare 也擋；--redo 只審新改的部分
P6X="$TMPD/staged-s6.incremental-codex.diff"; P6R="$TMPD/staged-s6.incremental.diff"
new_repo s6; setf_big s6
expect "S20 第 1 輪" 0 flow prepare s6 a.js
has "S20b 還沒送審的第 1 輪不印沒有紀錄" "B 軌 Codex 這一輪審：整份 diff → "
hasnt "S20c 第 1 輪不印「沒有審完的紀錄」" "這一軌前幾輪都沒有審完的紀錄"
fake_reply s6 codex PASS "$PASS_REPLY"; fake_reply s6 reviewer PASS $'VERDICT: PASS\n- a.js:3 [Minor] 通過但有小建議'
put s6 a.js "const fixed = 1;"; git -C "$(R s6)" add a.js
expect "S21 改完才登記：內容不同拒收" 1 flow review-record s6 --codex "$PASS_REPLY" --reviewer "$PASS_REPLY"
has "S21b 拒收原因是內容跟送審時不同" "與 prepare 時送審的版本不符"
expect "S22 不帶 --redo 開不了下一輪" 1 flow prepare s6 a.js
has "S22b 訊息指出這種情況要帶 --redo" "兩軌 PASS 之後又照建議改了內容"
expect "S23 --redo 重新準備" 0 flow prepare s6 a.js --redo
has "S23b Codex 只審新改的" "B 軌 Codex 這一輪審：只審新改的部分"
has "S23c reviewer 只審新改的" "C 軌 reviewer 這一輪審：只審新改的部分"
has "S23d 仍是第 1 輪" "=== 審查第 1 輪 ==="
grep -F "redo" "$REVIEW_LOG" | tail -n 1 | grep -qF "已有審完的回覆（Codex：PASS／reviewer：PASS）" && ok "S23h 稽核紀錄寫審完後重送，不寫未送審" || bad "S23h 稽核紀錄寫審完後重送，不寫未送審" "$(tail -n 2 "$REVIEW_LOG")"
grep -qF "+const fixed" "$P6X" && ! grep -qF "+const old1 " "$P6X" && ok "S23e Codex 增量只有改完新加的行" || bad "S23e Codex 增量只有改完新加的行" "$(cat "$P6X" 2>/dev/null)"
grep -qF "+const fixed" "$P6R" && ! grep -qF "+const old1 " "$P6R" && ok "S23f reviewer 增量只有改完新加的行" || bad "S23f reviewer 增量只有改完新加的行" "$(cat "$P6R" 2>/dev/null)"
grep -qF "通過但有小建議" "$TMPD/staged-s6.prev-findings.md" && ok "S23g 上一份的意見留給重審" || bad "S23g 上一份的意見留給重審"
fake_reply s6 codex PASS "$PASS_REPLY"; fake_reply s6 reviewer PASS "$PASS_REPLY"
expect "S24 重審通過後登記" 0 flow review-record s6 --codex "$PASS_REPLY" --reviewer "$PASS_REPLY"
expect "S25 ship" 0 flow ship s6 Feat "通過後照建議改完再送"
put s6 a.js "const nextbatch = 9;"
expect "S26 提交後的下一批" 0 flow prepare s6 a.js
has "S26b 下一批 Codex 審整份" "B 軌 Codex 這一輪審：整份 diff"
has "S26c 下一批 reviewer 審整份" "C 軌 reviewer 這一輪審：整份 diff"
[ ! -e "$P6X" ] && [ ! -e "$P6R" ] && ok "S26d 不留上一批的增量檔" || bad "S26d 不留上一批的增量檔"
# 同一輪重送兩次、每次都抓到意見：標題逐份編號
PF="$TMPD/staged-s5.prev-findings.md"
new_repo s5; setf_big s5
expect "S14 第 1 輪第一次送審" 0 flow prepare s5 a.js
hasnt "S14b 沒有意見時不印意見段" "已回報的意見"
for i in 1 2 3; do
  fake_reply s5 reviewer PASS "VERDICT: PASS"$'\n'"- a.js:1 [Minor] 第 $i 次的意見"
  put s5 a.js "const again$i = $i;"; flow prepare s5 a.js --redo >/dev/null 2>&1
done
[ "$(grep '^## 第 1 輪' "$PF" | tr '\n' '|')" = "## 第 1 輪|## 第 1 輪（重送後第 1 份）|## 第 1 輪（重送後第 2 份）|" ] && ok "S14c 標題逐份編號" || bad "S14c 標題逐份編號" "$(cat "$PF" 2>/dev/null)"

# rethink_round=0 關閉
new_repo c2
printf 'rethink_round=0\n' > "$CLAUDE_PROJECT_DIR/.claude/git-commit.conf"
put c2 a.js "x1"; flow prepare c2 a.js >/dev/null 2>&1; flow review-record c2 --codex "$BLOCK_REPLY" --reviewer "$PASS_REPLY" --block-classes "類一" >/dev/null 2>&1
put c2 a.js "x2"; flow prepare c2 a.js >/dev/null 2>&1; flow review-record c2 --codex "$BLOCK_REPLY" --reviewer "$PASS_REPLY" --block-classes "類二" >/dev/null 2>&1
put c2 a.js "x3"
expect "C07 rethink_round=0 時第 3 輪不必重想" 0 flow prepare c2 a.js
printf 'rethink_round=1\n' > "$CLAUDE_PROJECT_DIR/.claude/git-commit.conf"
expect "C08 rethink_round=1 是設定錯誤" 1 flow prepare c2 a.js --redo
rm -f "$CLAUDE_PROJECT_DIR/.claude/git-commit.conf"

# ================= 4. 風險分級 =================
new_repo k1
setf k1 docs/readme.md "# title"; setf k1 src/i18n/zh.json $'{\n  "a": "一",\n  "b": "二"\n}'
setf k1 src/app.js $'// 說明\nconst v = 1;'; setf k1 src/App.cs $'#region x\nclass A {}\n#endregion'
setf k1 scripts/run.sh $'#!/bin/bash\n# 說明\necho hi'
setf k1 src/i18n/en.json $'{\n "s1": {\n  "title": "T",\n  "a": "x", "b": "y"\n },\n "s2": {\n  "k": "2"\n }\n}'
setf k1 conf/app.yml $'name: a\nurl: x'; setf k1 src/App.vue $'<template>\n<!-- 說明 -->\n<div/>\n</template>'
git -C "$(R k1)" add -A
# symlink 直接寫進 index（Windows 不一定能建 symlink），工作區放同內容的文字檔
setf k1 docs/link.md "readme.md"
LINK_SHA="$(printf %s readme.md | git -C "$(R k1)" hash-object -w --stdin)"
git -C "$(R k1)" update-index --add --cacheinfo "120000,$LINK_SHA,docs/link.md"
GIT_COMMIT_FLOW=1 git -C "$(R k1)" commit -q -m "Chore: base"

setf k1 docs/readme.md "# 新標題"
expect "K01 只改 .md" 0 flow prepare k1 docs/readme.md
has "K01b 低風險" "風險等級：低"
fake_reply k1 reviewer PASS $'VERDICT: PASS\n- docs/readme.md:1 [Minor] 用詞'
expect "K01f 低風險 --redo、已有意見" 0 flow prepare k1 docs/readme.md --redo
has "K01g 只叫 C 軌附意見" "→ C 軌派工加【前幾輪已回報"
has "K01e 低風險時說明 Codex 讀檔方式只給仲裁用" "只有派極端情境仲裁時才用得到"
expect "K01c 低風險時 Codex 填 skipped: 低風險 收下" 0 flow review-record k1 --codex "skipped: 低風險" --reviewer "$PASS_REPLY"
[ "$(col 11)" = "low" ] && ok "K01d review-log risk 欄＝low" || bad "K01d review-log risk 欄＝low" "$(last_log)"
flow ship k1 Docs "改標題" >/dev/null 2>&1

setf k1 src/i18n/zh.json $'{\n  "a": "壹",\n  "b": "二"\n}'
expect "K02 i18n 只改值" 0 flow prepare k1 src/i18n/zh.json
has "K02b 低風險" "風險等級：低"
git -C "$(R k1)" restore --staged src/i18n/zh.json; git -C "$(R k1)" checkout -- src/i18n/zh.json
setf k1 src/i18n/zh.json $'{\n  "a": "一",\n  "b": "二",\n  "c": "三"\n}'
expect "K03 i18n 加鍵" 0 flow prepare k1 src/i18n/zh.json
has "K03b 一般風險" "風險等級：一般"
expect "K03c 一般風險時 skipped: 低風險 拒收" 1 flow review-record k1 --codex "skipped: 低風險" --reviewer "$PASS_REPLY"
has "K03d 訊息說明不是低風險" "不是低風險"
git -C "$(R k1)" restore --staged src/i18n/zh.json; git -C "$(R k1)" checkout -- src/i18n/zh.json

setf k1 src/app.js $'// 新的說明\nconst v = 1;'
expect "K04 .js 只改單行註解" 0 flow prepare k1 src/app.js
has "K04b 低風險" "風險等級：低"
git -C "$(R k1)" restore --staged src/app.js; git -C "$(R k1)" checkout -- src/app.js
setf k1 src/app.js $'// 說明\nconst v = 2;'
expect "K05 .js 改程式" 0 flow prepare k1 src/app.js
has "K05b 一般風險" "風險等級：一般"
git -C "$(R k1)" restore --staged src/app.js; git -C "$(R k1)" checkout -- src/app.js
setf k1 src/App.cs $'#region y\nclass A {}\n#endregion'
expect "K06 .cs 改 #region（# 在 C# 不算註解）" 0 flow prepare k1 src/App.cs
has "K06b 一般風險" "風險等級：一般"
git -C "$(R k1)" restore --staged src/App.cs; git -C "$(R k1)" checkout -- src/App.cs
setf k1 scripts/run.sh $'#!/bin/bash\n# 新說明\necho hi'
expect "K07 .sh 改 # 註解" 0 flow prepare k1 scripts/run.sh
has "K07b 低風險" "風險等級：低"
git -C "$(R k1)" restore --staged scripts/run.sh; git -C "$(R k1)" checkout -- scripts/run.sh
# 低風險判定的範圍：整行只能是一組「鍵: 單一值」、鍵在同一段改動內比對、註解寫法依副檔名認、只改權限不算
low_case() {  # low_case <名稱> <期望等級字樣> <檔> <新內容>
  setf k1 "$3" "$4"
  expect "$1" 0 flow prepare k1 "$3"
  has "$1b $2" "風險等級：$2"
  git -C "$(R k1)" restore --staged "$3"; git -C "$(R k1)" checkout -- "$3"
}
low_case "K11 i18n 同一行改第二個鍵名" 一般 src/i18n/en.json $'{\n "s1": {\n  "title": "T",\n  "a": "x", "c": "y"\n },\n "s2": {\n  "k": "2"\n }\n}'
low_case "K12 i18n 值後面接結構" 一般 src/i18n/zh.json $'{\n  "a": "一" }, "z": {\n  "b": "二"\n}'
low_case "K13 i18n 同名鍵搬到別的區段" 一般 src/i18n/en.json $'{\n "s1": {\n  "a": "x", "b": "y"\n },\n "s2": {\n  "title": "T",\n  "k": "2"\n }\n}'
low_case "K14 i18n 兩個區段各改一個值" 低 src/i18n/en.json $'{\n "s1": {\n  "title": "T2",\n  "a": "x", "b": "y"\n },\n "s2": {\n  "k": "3"\n }\n}'
low_case "K15 .yml 以 // 開頭的行是資料不是註解" 一般 conf/app.yml $'name: a\n// x'
low_case "K16 .vue 改 <!-- --> 註解" 低 src/App.vue $'<template>\n<!-- 新說明 -->\n<div/>\n</template>'
low_case "K17 .vue 註解後面接標籤" 一般 src/App.vue $'<template>\n<!-- 說明 --><span/>\n<div/>\n</template>'
git -C "$(R k1)" update-index --chmod=+x scripts/run.sh
expect "K18 只改檔案權限" 0 flow prepare k1 --staged
has "K18b 一般風險" "風險等級：一般"
git -C "$(R k1)" update-index --chmod=-x scripts/run.sh
# i18n 改用解析比對：壞掉的 JSON、葉節點換型別
low_case "K19 i18n 非法數字 1e" 一般 src/i18n/zh.json $'{\n  "a": 1e,\n  "b": "二"\n}'
low_case "K20 i18n 非法數字 1..2" 一般 src/i18n/zh.json $'{\n  "a": 1..2,\n  "b": "二"\n}'
low_case "K21 i18n 非法跳脫" 一般 src/i18n/zh.json $'{\n  "a": "x\\q",\n  "b": "二"\n}'
low_case "K22 i18n 拿掉中間的逗號" 一般 src/i18n/zh.json $'{\n  "a": "壹"\n  "b": "二"\n}'
low_case "K23 i18n 最後一個值後面多一個逗號" 一般 src/i18n/zh.json $'{\n  "a": "一",\n  "b": "貳",\n}'
low_case "K24 i18n 字串值改成數字" 低 src/i18n/zh.json $'{\n  "a": 1,\n  "b": "二"\n}'
low_case "K25 i18n 值改成物件" 一般 src/i18n/zh.json $'{\n  "a": {"x": "一"},\n  "b": "二"\n}'
# .md 也只認修改：新增、刪除算一般
setf k1 docs/new.md "# 新文件"
expect "K26 新增 .md" 0 flow prepare k1 docs/new.md
has "K26b 一般風險" "風險等級：一般"
git -C "$(R k1)" restore --staged docs/new.md; rm -f "$(R k1)/docs/new.md"
rm -f "$(R k1)/docs/readme.md"
expect "K27 刪除 .md" 0 flow prepare k1 docs/readme.md
has "K27b 一般風險" "風險等級：一般"
git -C "$(R k1)" restore --staged docs/readme.md; git -C "$(R k1)" checkout -- docs/readme.md
# symlink 改指向：內容是路徑文字，git 照樣算修改（M），不能當成 .md 內容修改
NEW_LINK_SHA="$(printf %s other.md | git -C "$(R k1)" hash-object -w --stdin)"
git -C "$(R k1)" update-index --cacheinfo "120000,$NEW_LINK_SHA,docs/link.md"
expect "K28 .md symlink 改指向" 0 flow prepare k1 --staged
has "K28b 一般風險" "風險等級：一般"
git -C "$(R k1)" update-index --cacheinfo "120000,$LINK_SHA,docs/link.md"

printf 'high_risk_paths=*Auth*Controller.cs *.sql\n' > "$CLAUDE_PROJECT_DIR/.claude/git-commit.conf"
# 樣式不能被 shell 展開成當下目錄的檔名：在工作目錄放一個會被 *.sql 命中的檔
touch "$CLAUDE_PROJECT_DIR/decoy.sql"
setf k1 src/Api/FooAuthController.cs "class FooAuthController {}"
expect "K08 命中高風險路徑" 0 flow prepare k1 src/Api/FooAuthController.cs
has "K08b 高風險並列出命中的檔" "命中 high_risk_paths：src/Api/FooAuthController.cs"
has "K08c 沒有高風險附加要求檔時提醒派工寫明" "C 軌派工時寫明這次碰到哪些高風險路徑"
printf '必讀 FLOWS.md，逐條對照架構鐵則\n' > "$CLAUDE_PROJECT_DIR/.claude/git-commit-reviewer-addendum-high.md"
expect "K09 有高風險附加要求檔" 0 flow prepare k1 src/Api/FooAuthController.cs --redo
has "K09b 印出高風險附加要求原文" "必讀 FLOWS.md，逐條對照架構鐵則"
git -C "$(R k1)" restore --staged src/Api/FooAuthController.cs; rm -f "$(R k1)/src/Api/FooAuthController.cs"
setf k1 src/app.js $'// 說明\nconst v = 3;'
expect "K10 沒命中高風險路徑（decoy.sql 不影響比對）" 0 flow prepare k1 src/app.js
has "K10b 一般風險" "風險等級：一般"
hasnt "K10c 沒有高風險段" "風險等級：高"
rm -f "$CLAUDE_PROJECT_DIR/.claude/git-commit.conf" "$CLAUDE_PROJECT_DIR/decoy.sql"

echo ""
echo "合計 PASS $pass / FAIL $fail"
[ "$fail" -eq 0 ] || { printf '  - %s\n' "${failed[@]}"; }
rm -rf "$ROOT"
exit "$fail"
