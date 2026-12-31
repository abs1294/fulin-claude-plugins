#!/usr/bin/env bash
# 一次跑完這個目錄的全部測試。用法：bash run_all.sh <flow.sh 路徑> [留紀錄的目錄]
# 最長的 test_feedback_0_13.sh 自己會分段同時跑，先單獨跑它；其餘各支再同時跑。每一支都用自己的暫存目錄，互不影響。
set -u
unset TEST_PART   # 繼承到就只會跑其中一段
[ -n "${1:-}" ] && [ -f "$1" ] || { echo "用法：bash run_all.sh <flow.sh 路徑> [留紀錄的目錄]" >&2; exit 2; }
FLOW="$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
LOGS="${2:-$(mktemp -d)}"; mkdir -p "$LOGS"
run() { local t0=$SECONDS; bash "$DIR/$1.sh" "$FLOW" > "$LOGS/$1.log" 2>&1; echo "$? $((SECONDS-t0))" > "$LOGS/$1.rc"; }
names=()
for f in "$DIR"/test_*.sh; do n="$(basename "$f" .sh)"; names+=("$n"); rm -f "$LOGS/$n.rc"; done
run test_feedback_0_13
# 其餘一次最多 4 支：再多只會把 CPU 占滿，每一支都變慢
k=0
for n in "${names[@]}"; do
  [ "$n" != test_feedback_0_13 ] || continue
  if [ "$k" -ge 4 ]; then if wait -n 2>/dev/null; then k=$((k-1)); else wait; k=0; fi; fi   # macOS 的 bash 3.2 沒有 wait -n，改等整批
  run "$n" & k=$((k+1))
done
wait
bad=0
for n in "${names[@]}"; do
  read -r rc sec < "$LOGS/$n.rc" || { rc=沒跑完; sec=?; }
  printf '%-40s exit %s  %ss  PASS %s  FAIL %s\n' "$n" "$rc" "$sec" "$(grep -cE '^(PASS  |ok    )' "$LOGS/$n.log")" "$(grep -c '^FAIL  ' "$LOGS/$n.log")"
  [ "$rc" = 0 ] || { bad=1; grep -A1 '^FAIL  ' "$LOGS/$n.log"; tail -3 "$LOGS/$n.log"; }
done
echo "紀錄：$LOGS（共 $SECONDS 秒）"
exit "$bad"
