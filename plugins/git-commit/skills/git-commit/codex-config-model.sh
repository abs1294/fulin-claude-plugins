# codex-model-sync.sh 與 codex-model-check.sh 共用：讀寫 Codex 設定檔最上層的 model。
# 交給 Codex 自己讀寫（app-server 的 config/read、config/value/write，不花額度），不自己解析或改寫
# config.toml：註解、多行字串、檔案權限、寫到一半中斷這些都由它負責。0.153.4 與 0.180.0 實測都有。
# 呼叫端要先設好 PY（可用的 python）與 run_probe（限時執行）。

# codex_config <method> <params>：印出 model（寫入成功時不印）；失敗或逾時（30 秒）回非 0。
# 回覆裡有整份設定、可能含金鑰，所以只在管線裡過，不存檔、不印出來。
codex_config() {
  local waiting; waiting="$(mktemp)" || return 1
  {
    printf '%s\n' '{"id":0,"method":"initialize","params":{"clientInfo":{"name":"git-commit","version":"1"}}}' \
      '{"method":"initialized"}' "{\"id\":1,\"method\":\"$1\",\"params\":$2}"
    # 輸入一關 Codex 就結束，所以等收到回覆（waiting 被刪掉）才關
    local i=0
    while [ -e "$waiting" ] && [ "$i" -lt 100 ]; do sleep 0.2; i=$((i+1)); done
  } 2>/dev/null | run_probe 30 codex app-server 2>/dev/null | {
    "$PY" -c "
import json, sys
for line in sys.stdin.buffer:
    try:
        reply = json.loads(line.decode('utf-8'))
    except ValueError:
        continue
    if reply.get('id') == 1:
        break
else:
    sys.exit(1)
if 'result' not in reply:
    sys.exit(1)
if 'config' in reply['result']:
    sys.stdout.buffer.write(((reply['result']['config'].get('model') or '') + '\n').encode('utf-8'))
"
    local rc=$?
    rm -f "$waiting"
    exit "$rc"
  }
}
read_model() { codex_config config/read '{"includeLayers":false}'; }
write_model() { codex_config config/value/write "{\"keyPath\":\"model\",\"value\":\"$1\",\"mergeStrategy\":\"replace\"}"; }   # 代號要先過 safe_slug
