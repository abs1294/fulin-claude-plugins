#!/usr/bin/env bash
# 0.16.0「Codex 讀不讀得到檔」的實跑測試。用法：bash test_codex_read_mode.sh <flow.sh 路徑>
# 涵蓋：flow.sh prepare 印的「Codex 讀檔：可以／不可以」那一行，與 hooks/guard-codex-diff-embed.js 對同一個環境的判斷一致
#       （兩邊共用 hooks/codex-sandbox.js；這支測試把「共用」鎖住——哪天有人在 flow.sh 另寫一套判斷，結果不一致就紅）。
# 環境一律用 CODEX_HOME／GIT_COMMIT_CODEX_PLATFORM 注入假的，不讀這台電腦的真設定。
set -u
FLOW="$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"
HOOK="$(cd "$(dirname "$FLOW")/../../hooks" && pwd)/guard-codex-diff-embed.js"
ROOT="$(mktemp -d)"
export CLAUDE_PROJECT_DIR="$ROOT/ws"
mkdir -p "$CLAUDE_PROJECT_DIR"
pass=0; fail=0; failed=()
ok()  { pass=$((pass+1)); echo "PASS  $1"; }
bad() { fail=$((fail+1)); failed+=("$1"); echo "FAIL  $1"; [ -n "${2:-}" ] && echo "      $2"; }
winp() { cygpath -m "$1" 2>/dev/null || printf '%s' "$1"; }

n=0
# scenario <名稱> <平台> <config.toml 內容；寫 NONE＝不建檔> <期望：可以|不可以>
scenario() {
  local name="$1" plat="$2" cfg="$3" want="$4" ch r out line hook_out hook_says
  n=$((n+1))
  ch="$ROOT/codexhome-$n"; mkdir -p "$ch"
  [ "$cfg" = "NONE" ] || printf '%s' "$cfg" > "$ch/config.toml"
  r="$CLAUDE_PROJECT_DIR/repo$n"
  mkdir -p "$r"; git -C "$r" init -q; git -C "$r" config core.autocrlf false
  echo "const v = $n;" > "$r/a.js"
  out="$(cd "$CLAUDE_PROJECT_DIR" && CODEX_HOME="$(winp "$ch")" GIT_COMMIT_CODEX_PLATFORM="$plat" bash "$FLOW" prepare "repo$n" a.js 2>&1)"
  line="$(printf '%s\n' "$out" | grep '^Codex 讀檔：' | head -n 1)"
  case "$line" in
    "Codex 讀檔：$want（"*) ok "$name：prepare 印「$want」" ;;
    *) bad "$name：prepare 應印「$want」" "實際：${line:-（沒有這一行）}" ;;
  esac
  if [ "$want" = "可以" ]; then
    printf '%s\n' "$out" | grep -q '^  給 codex 的 diff 路徑：.*staged-repo'"$n"'\.diff$' \
      && ok "$name：附 diff 路徑" || bad "$name：應附 diff 路徑" "$(printf '%s\n' "$out" | grep -A1 '^Codex 讀檔' | tail -n 1)"
    printf '%s\n' "$out" | grep -q '^  給 codex 的讀檔指令：node ".*/read-lines\.js" <檔案> <起始行> <結束行>' \
      && ok "$name：附讀檔指令" || bad "$name：應附讀檔指令" "$(printf '%s\n' "$out" | grep '讀檔指令')"
  else
    printf '%s\n' "$out" | grep -q 'sandbox = "unelevated"，設好後所有專案的 Codex 審查都能讀檔' \
      && ok "$name：附設定方法" || bad "$name：應附設定方法"
  fi
  # 同一個環境丟給 hook：帶 diff 路徑的 codex 派工
  hook_out="$(printf '%s' '{"tool_name":"Agent","tool_input":{"subagent_type":"codex:codex-rescue","prompt":"請審查 .claude/.git-commit-tmp/staged-x.diff"}}' \
    | CODEX_HOME="$(winp "$ch")" GIT_COMMIT_CODEX_PLATFORM="$plat" node "$HOOK" 2>&1)"
  if printf '%s' "$hook_out" | grep -q '"permissionDecision":"deny"'; then hook_says="不可以"; else hook_says="可以"; fi
  [ "$hook_says" = "$want" ] && ok "$name：hook 判斷一致（$hook_says）" || bad "$name：hook 與 prepare 不一致" "hook：$hook_says，期望：$want"
}

scenario "Windows 沒有設定檔"             win32  NONE                                           不可以
scenario "Windows 設定檔沒設 windows 沙箱" win32  $'model = "x"\n[features]\nfoo = true\n'      不可以
scenario "Windows [windows] unelevated"    win32  $'model = "x"\n\n[windows]\nsandbox = "unelevated"\n' 可以
scenario "Windows 頂層 windows.sandbox elevated" win32 $'windows.sandbox = "elevated"\n'         可以
scenario "Windows 值不認得"                win32  $'[windows]\nsandbox = "off"\n'                不可以
scenario "macOS 沒有設定檔"                darwin NONE                                           可以
scenario "Linux 沒有設定檔"                linux  NONE                                           可以

# read-lines.js 本身：UTF-8 輸出、行號、分段、最後一行標記、CRLF 與 BOM
READER="$(cd "$(dirname "$FLOW")" && pwd)/read-lines.js"
printf '\xef\xbb\xbf第一行中文\r\n第二行\r\n第三行\r\n' > "$ROOT/zh.txt"
o="$(node "$READER" "$ROOT/zh.txt" 1 2)"
[ "$(printf '%s\n' "$o" | sed -n 2p)" = "1: 第一行中文" ] && ok "read-lines：去 BOM、中文原樣" || bad "read-lines：第 1 行應為「1: 第一行中文」" "$o"
printf '%s\n' "$o" | grep -q '第 1–2 行，共 3 行' && ok "read-lines：表頭行數" || bad "read-lines：表頭應為第 1–2 行，共 3 行" "$o"
printf '%s\n' "$o" | grep -q '已讀到最後一行' && bad "read-lines：沒到最後一行不該印結尾標記" "$o" || ok "read-lines：沒到最後一行不印結尾標記"
printf '%s\n' "$o" | grep -q $'\r' && bad "read-lines：CR 應去掉" || ok "read-lines：CRLF 去掉 CR"
o="$(node "$READER" "$ROOT/zh.txt" 2)"
printf '%s\n' "$o" | tail -n 1 | grep -q '已讀到最後一行（第 3 行）' && ok "read-lines：讀到最後一行有標記" || bad "read-lines：應印已讀到最後一行（第 3 行）" "$o"
node "$READER" "$ROOT/zh.txt" 0 >/dev/null 2>&1; [ $? -eq 2 ] && ok "read-lines：行號 0 拒絕" || bad "read-lines：行號 0 應 exit 2"
node "$READER" "$ROOT/zh.txt" 2 1 >/dev/null 2>&1; [ $? -eq 2 ] && ok "read-lines：結束行小於起始行拒絕" || bad "read-lines：2 1 應 exit 2"
node "$READER" "$ROOT/zh.txt" 4 >/dev/null 2>&1; [ $? -eq 2 ] && ok "read-lines：起始行超過總行數拒絕" || bad "read-lines：起始行 4（共 3 行）應 exit 2"
o="$(node "$READER" "$ROOT/zh.txt" 3 99)"
printf '%s\n' "$o" | grep -q '第 3–3 行，共 3 行' && printf '%s\n' "$o" | tail -n 1 | grep -q '已讀到最後一行（第 3 行）' \
  && ok "read-lines：結束行超過總行數讀到最後一行" || bad "read-lines：3 99 應讀第 3–3 行並印結尾標記" "$o"
: > "$ROOT/empty.txt"
o="$(node "$READER" "$ROOT/empty.txt")"
printf '%s\n' "$o" | tail -n 1 | grep -q '已讀到最後一行（第 0 行）' && ok "read-lines：空檔印結尾標記" || bad "read-lines：空檔應印已讀到最後一行（第 0 行）" "$o"
node "$READER" "$ROOT/none.txt" >/dev/null 2>&1; [ $? -eq 1 ] && ok "read-lines：檔案不存在 exit 1" || bad "read-lines：檔案不存在應 exit 1"

rm -rf "$ROOT"
echo ""
echo "合計 PASS $pass / FAIL $fail"
if [ "$fail" -gt 0 ]; then printf '  - %s\n' "${failed[@]}"; exit 1; fi
exit 0
