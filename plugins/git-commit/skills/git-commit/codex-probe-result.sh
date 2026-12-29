# codex-model-sync.sh 與 codex-model-check.sh 共用：看一次「回 PING_OK」實測，判斷那個模型怎麼了。
# 用法：probe_result <codex exec 的結束碼> <輸出檔> → 印 ok｜gone（模型不能用）｜quota（額度或頻率上限）｜error（其他）
# 四種要分開：額度用完時每個模型都會失敗，當成「不能用」就會一路換下去。
probe_result() {
  # 成敗只看結束碼（實測：有回答是 0，模型不能用、額度用完是 1），輸出的字樣只用來分辨為什麼失敗
  if [ "$1" -eq 0 ]; then echo ok
  # 只有明講不支援才算 gone；「Model metadata for X not found」只是警告，和別的失敗一起出現時看不出是不是下架
  elif grep -qE "model is not supported|model_not_found|requires a newer version of Codex" "$2"; then echo gone
  elif grep -qiE "usage limit|usage_limit|insufficient_quota|exceeded your current quota|rate limit|rate_limit|too many requests|(status|http(/[0-9.]+)?|code|error)[^0-9a-z]{0,8}(code[^0-9a-z]{0,8})?429([^0-9]|$)" "$2"; then echo quota
  else echo error
  fi
}

# 模型代號會拿去當指令參數、寫進設定：自訂模型可能含 / 和 :，其他符號、空白一律不收，也不能用 - / : 開頭或帶 ..
# （codex-model-sync.sh 的 pick_models 用同一條規則過濾清單，要改兩邊一起改）
safe_slug() { case "$1" in [!A-Za-z0-9._]*|*[!A-Za-z0-9._:/-]*|*..*|"") return 1 ;; *) return 0 ;; esac; }
slug_file() { printf '%s' "$1" | tr '/:' '__'; }   # 當檔名用
