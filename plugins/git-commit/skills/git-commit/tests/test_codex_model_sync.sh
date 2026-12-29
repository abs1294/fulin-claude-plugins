#!/usr/bin/env bash
# codex-model-sync.sh（與 codex-model-check.sh）的實跑測試：模型消失時先升級 CLI、再挑夠用又省的。用法：bash test_codex_model_sync.sh
# 用假的 codex／npm 與假的 CODEX_HOME，不花額度、不碰這台電腦的 Codex 設定。
set -u
HERE="$(cd "$(dirname "$0")/.." && pwd)"
ROOT="$(mktemp -d)"; trap 'rm -rf "$ROOT"' EXIT
mkdir -p "$ROOT/bin" "$ROOT/repo" "$ROOT/tmp"; git -C "$ROOT/repo" init -q
# 假 codex：OK_MODELS 裡的能用、QUOTA=1 時一律額度用完、NET=1 時網路錯誤，其餘回模型不支援
cat > "$ROOT/bin/codex" <<'SH'
#!/usr/bin/env bash
case "$1" in
  --version) echo "codex-cli ${CLI_VER}" ;;
  app-server)   # 假的設定讀寫；REAL_CODEX 有值就交給真的 Codex（只讀寫設定，不花額度）
    [ -n "${REAL_CODEX:-}" ] && exec "$REAL_CODEX" "$@"
    f="$CODEX_HOME/config.toml"
    while IFS= read -r line; do
      case "$line" in
        *'"id":0'*) echo '{"id":0,"result":{}}' ;;
        *config/read*)
          [ "${CFG_ERR:-}" = read ] && { echo '{"error":{"message":"bad"},"id":1}'; continue; }
          m="$(sed '/^\[/,$d' "$f" | grep -m1 '^model = ' | cut -d'"' -f2)"
          [ -n "$m" ] && m="\"$m\"" || m=null
          echo "{\"id\":1,\"result\":{\"config\":{\"model\":$m}}}" ;;
        *config/value/write*)
          [ "${CFG_ERR:-}" = write ] && { echo '{"error":{"message":"denied"},"id":1}'; continue; }
          v="$(printf '%s' "$line" | sed 's/.*"value":"\([^"]*\)".*/\1/')"
          if [ "${CFG_ERR:-}" != lost ]; then
            { echo "model = \"$v\""; awk '/^\[/{t=1} t||!/^model = /' "$f"; } > "$f.new"; mv "$f.new" "$f"
          fi
          echo '{"id":1,"result":{"status":"ok"}}' ;;
      esac
    done ;;
  debug) [ "${BAD_LIST:-}" = 1 ] && { echo "not json"; exit 0; }; [ "${NO_DEBUG:-}" = 1 ] && exit 2; cat "$CODEX_HOME/live.json" ;;
  exec)
    echo "$3" >> "$CODEX_HOME/probed"
    [ "${QUOTA:-}" = 1 ] || [ "${QUOTA:-}" = "$3" ] && { echo "You've hit your usage limit. try again at 3:57 AM"; exit 1; }
    [ "${WARN:-}" = "$3" ] && echo "Model metadata for $3 not found"
    [ "${API:-}" = 1 ] && { echo '{"code":"insufficient_quota"}'; exit 1; }
    [ -n "${SAY:-}" ] && { echo "$SAY"; exit "${SAY_RC:-1}"; }
    [ "${NET:-}" = 1 ] && { echo "stream disconnected"; exit 1; }
    [ "${NEWER:-}" = "$3" ] && { echo "The '$3' model requires a newer version of Codex. Please upgrade"; exit 1; }
    case " $OK_MODELS " in *" $3 "*) echo '{"text":"PING_OK"}' ;; *) echo "The '$3' model is not supported when using Codex with a ChatGPT account."; exit 1 ;; esac ;;
esac
SH
printf '#!/usr/bin/env bash\n[ -n "${NPM_VER:-}" ] && echo "$NPM_VER"\n' > "$ROOT/bin/npm"
chmod +x "$ROOT/bin/codex" "$ROOT/bin/npm"
list() { local s='' m; for m in "$@"; do s="$s${s:+,}{\"slug\":\"$m\",\"visibility\":\"list\",\"priority\":1}"; done; printf '{"models":[%s,{"slug":"gpt-9-sol","visibility":"hide"}]}' "$s"; }
n=0; bad=0
# run <說明> <期望離開碼> <期望的 model> <輸出要有的字> [腳本參數…]；環境變數由呼叫端先設
run() {
  local name="$1" code="$2" model="$3" text="$4" out rc got; shift 4
  : > "$ROOT/home/probed"
  out="$(cd "$ROOT/repo" && PATH="$ROOT/bin:$PATH" TMPDIR="$ROOT/tmp" bash "$HERE/${SCRIPT:-codex-model-sync.sh}" "$@" 2>&1)"; rc=$?
  got="$(grep -m1 '^model = ' "$ROOT/home/config.toml" | cut -d'"' -f2)"; n=$((n+1))
  if [ "$rc" = "$code" ] && [ "$got" = "$model" ] && printf '%s' "$out" | grep -qF -- "$text"; then echo "ok    $name"
  else bad=$((bad+1)); echo "FAIL  ${name}（exit $rc 期望 ${code}；model $got 期望 ${model}）"; printf '%s\n' "$out" | sed 's/^/      /'; fi
}
is() { n=$((n+1)); if [ "$2" = "$3" ]; then echo "ok    $1"; else bad=$((bad+1)); echo "FAIL  $1：$2 ≠ $3"; fi; }
reset() {  # reset <目前的 model>
  rm -rf "$ROOT/home"; mkdir -p "$ROOT/home"; export CODEX_HOME="$ROOT/home"
  printf '# 說明\nmodel = "%s"   # 註解\nmodel_reasoning_effort = "high"\n\n[profiles.x]\nmodel = "keep-me"\n' "$1" > "$ROOT/home/config.toml"
  list gpt-6.3-astra gpt-6-astra gpt-6-sol gpt-6.1-terra gpt-6.2-sol gpt-6.10-sol gpt-6-luna > "$ROOT/home/live.json"
  list gpt-6-astra gpt-5.6-luna | sed 's/^{/{"client_version":"0.180.0",/' > "$ROOT/home/models_cache.json"
  export CLI_VER=0.180.0 NPM_VER=0.180.0 OK_MODELS="gpt-6.3-astra gpt-6-astra gpt-6-sol gpt-6.1-terra gpt-6.2-sol gpt-6-luna"
  unset CFG_ERR BAD_LIST SAY SAY_RC QUOTA NET NO_DEBUG NEWER WARN API
}
O=gpt-5.6-terra
reset gpt-6.1-terra; run "還能用就不動，即使有更新更強的" 0 gpt-6.1-terra "不需更動"
is "  而且只測目前這一個" "$(tr '\n' ' ' < "$ROOT/home/probed")" "gpt-6.1-terra "
reset $O; CLI_VER=0.153.4; run "模型消失、CLI 是舊版：要求先升級，不換模型" 3 $O "先升級 Codex CLI（0.153.4 → 0.180.0）"
is "  沒有去試別的模型" "$(tr '\n' ' ' < "$ROOT/home/probed")" "$O "
CLI_VER=0.180.0; run "升完重跑：同系列挑能用的最新版，不挑 astra" 0 gpt-6.2-sol "config 已更新為 gpt-6.2-sol"
is "  6.10 比 6.2 新，先試 6.10" "$(tr '\n' ' ' < "$ROOT/home/probed")" "$O gpt-6.10-sol gpt-6.2-sol "
is "  子表的 model 沒被改" "$(grep -c '^model = "keep-me"' "$ROOT/home/config.toml")" 1
reset $O; OK_MODELS="gpt-6.3-astra gpt-6.1-terra"; run "sol 都不能用就用 terra" 0 gpt-6.1-terra "已更新"
reset $O; OK_MODELS="gpt-6.3-astra gpt-6-luna"; run "只剩最貴的和較弱的：不自動換，交給使用者" 1 $O "請使用者從"
run "使用者指定就換成指定的" 0 gpt-6-luna "已更新" --model gpt-6-luna
reset $O; run "指定的不能用：不改" 1 $O "設定未變更" --model gpt-0-none
run "代號帶路徑字元：拒絕" 1 $O "只接受英數" --model ../x
reset $O; NPM_VER=; run "查不到最新版：不換模型" 3 $O "查不到"
run "明講升不了才跳過升級" 0 gpt-6.2-sol "已更新" --skip-upgrade
reset $O; export QUOTA=1; run "額度用完：不換模型" 2 $O "等恢復再重跑"
reset $O; export NET=1; run "網路錯誤：不換模型" 1 $O "不是「模型不支援」"
reset $O; run "--check 只回報不改檔" 1 $O "需要換模型" --check
run "不認得的參數" 1 $O "不認得" --chekc
reset $O; export NO_DEBUG=1; run "沒有 debug models 就讀快取檔" 1 $O "gpt-6-astra gpt-5.6-luna"
reset my-custom; export WARN=my-custom; OK_MODELS=my-custom; run "自訂模型有回答、只是查不到 metadata：不動" 0 my-custom "不需更動"
reset gpt-7-sol; export NEWER=gpt-7-sol; CLI_VER=0.153.4; run "錯誤說要新版 Codex：要求升級" 3 gpt-7-sol "先升級 Codex CLI"
reset gpt-6.2-sol; run "--check 能用回 0" 0 gpt-6.2-sol "不需更動" --check
export QUOTA=1; run "--check 額度用完回 2" 2 gpt-6.2-sol "等恢復再重跑" --check
reset $O; sed -i.x 1,2d "$ROOT/home/config.toml"; run "沒設 model：--check 講明原因" 1 keep-me "沒設定 model" --check
run "沒設 model：挑一個寫在最上層" 0 gpt-6.2-sol "已更新"
reset gpt-6.2-sol; awk '{printf "%s\r\n", $0}' "$ROOT/home/config.toml" > "$ROOT/c"; cp "$ROOT/c" "$ROOT/home/config.toml"; run "CRLF 的設定檔讀得對" 0 gpt-6.2-sol "不需更動"
reset my-custom; export WARN=my-custom NET=1; run "查不到 metadata 又斷線：不當成下架" 1 my-custom "不是「模型不支援」"
reset $O; export API=1; run "insufficient_quota 也算額度用完" 2 $O "等恢復再重跑"
reset $O; CLI_VER=0.153.4; run "使用者指定時舊版一樣要先升級" 3 $O "先升級 Codex CLI" --model gpt-6-luna
reset $O; export NO_DEBUG=1; CLI_VER=0.180.1; NPM_VER=0.180.1; run "抓不到清單、快取是別版的：不拿來挑" 1 $O "抓不到模型清單"
SCRIPT=codex-model-check.sh
reset gpt-6-astra; rm "$ROOT/home/models_cache.json"; run "check：讀不到快取時也會測目前的" 0 gpt-6-astra "可用，不需更動"
reset gpt-6-astra; run "check：目前的能用回 0，不建議換更強的" 0 gpt-6-astra "可用，不需更動" gpt-6.2-sol gpt-6-astra
export QUOTA=gpt-6-luna; run "check：目前的已測出能用，後面才額度用完仍回 0" 0 gpt-6-astra "可用，不需更動" gpt-6-astra gpt-6-luna
QUOTA=gpt-6-astra; run "check：還沒測到目前的就額度用完回 2" 2 gpt-6-astra "等恢復再重跑" gpt-6.2-sol gpt-6-astra
QUOTA=1; run "check：一開始就額度用完回 2" 2 gpt-6-astra "等恢復再重跑" gpt-6-astra
reset my-custom; export WARN=my-custom; OK_MODELS=my-custom; run "check：自訂模型有回答就算能用" 0 my-custom "可用，不需更動" my-custom
reset $O; run "check：目前的不能用回 1，指到 sync" 1 $O "codex-model-sync.sh" $O gpt-6.2-sol
export QUOTA=gpt-6.2-sol; run "check：已確定不能用，後面額度用完仍回 1" 1 $O "codex-model-sync.sh" $O gpt-6.2-sol
SCRIPT=codex-model-check.sh
reset gpt-6.2-sol; rm "$ROOT/home/models_cache.json"; run "check：讀不到快取" 0 gpt-6.2-sol "可用，不需更動"
is "  同一個模型只測一次" "$(grep -c '^gpt-6.2-sol$' "$ROOT/home/probed")" 1
reset "acme/coder:7b"; OK_MODELS="acme/coder:7b"; run "check：自訂代號含 / 和 :" 0 "acme/coder:7b" "可用，不需更動" "acme/coder:7b"
SCRIPT=codex-model-sync.sh
reset $O; export CFG_ERR=read; CLI_VER=0.100.0; run "舊版 CLI 讀不了設定：一樣要求先升級" 3 $O "先升級 Codex CLI"
reset $O; CLI_VER=0.180.0-alpha.1; run "預覽版比同號正式版舊：先升級" 3 $O "0.180.0-alpha.1 → 0.180.0"
reset "acme/coder:7b"; OK_MODELS="acme/coder:7b"; run "自訂代號含 / 和 :，能用就不動" 0 "acme/coder:7b" "不需更動"
OK_MODELS="gpt-6.2-sol"; run "  不能用時照樣換掉" 0 gpt-6.2-sol "acme_coder_7b.log"
reset 'a"b'; sed -i.x 's/^model = .*/model = "a$(x)"/' "$ROOT/home/config.toml"; run "代號有奇怪符號：不拿去執行" 1 'a$(x)' "非預期字元"
reset _local; OK_MODELS=_local; run "底線開頭的自訂代號也收" 0 _local "不需更動"
reset $O; run "- 開頭會被當成參數：不收" 1 $O "不能用 - / : 開頭" --model -x
reset $O; list acme/coder:7b > "$ROOT/home/live.json"; run "清單只剩自訂模型：列出來由使用者決定" 1 $O "不自動選  : acme/coder:7b"
reset $O; export BAD_LIST=1; run "清單讀不懂就用同版本的快取" 1 $O "gpt-6-astra gpt-5.6-luna"
reset $O; export SAY='{"text":"PING_OK, model_not_found"}' SAY_RC=0; run "有回答就算能用，不管內容提到什麼" 0 $O "不需更動"
reset $O; export SAY='PING_OK usage limit'; run "先回答、後來額度用完：算額度用完" 2 $O "等恢復再重跑"
reset $O; export SAY='unexpected status 429'; run "只有狀態碼 429 也算請求太頻繁" 2 $O "等恢復再重跑"
reset $O; export SAY='HTTP/1.1 429'; run "HTTP/1.1 429 也算" 2 $O "等恢復再重跑"
reset $O; export SAY='error code 42901'; run "42901 不是 429" 1 $O "不是「模型不支援」"
reset $O; export SAY='session 01a2c429-429a failed'; run "編號裡剛好有 429 不算" 1 $O "不是「模型不支援」"
reset $O; export CFG_ERR=write; run "Codex 說寫入失敗：請人核對、講明原本是哪個" 1 $O "原本是 $O"
reset $O; export CFG_ERR=lost; run "說成功但沒寫進去：回讀抓得到" 1 $O "寫入後回讀不符"
for SCRIPT in codex-model-sync.sh codex-model-check.sh; do
  reset $O; export CFG_ERR=read; run "${SCRIPT}：Codex 讀不了設定檔就停，不去測模型" 1 $O "讀不了"
  is "  沒有發出請求" "$(wc -c < "$ROOT/home/probed" | tr -d ' ')" 0
done
# 用真的 Codex 讀寫假目錄裡的設定檔，確認介面還在、其他內容不變
if REAL_CODEX="$(command -v codex)"; then
  export REAL_CODEX; SCRIPT=codex-model-sync.sh
  reset $O; { printf 'developer_instructions = """\n[重點]\nmodel = "fake"\n"""\n'; cat "$ROOT/home/config.toml"; } > "$ROOT/c"; cp "$ROOT/c" "$ROOT/home/config.toml"
  sed "s/\"$O\"/\"gpt-6.2-sol\"/" "$ROOT/c" > "$ROOT/want"; run "真的 Codex：多行字串裡有像設定的行，改對地方" 0 fake "已更新為 gpt-6.2-sol"
  is "  其餘逐字不變（含註解與子表）" "$(cmp "$ROOT/want" "$ROOT/home/config.toml" && echo same)" same
  reset $O; sed '/^model = "gpt/d' "$ROOT/home/config.toml" > "$ROOT/c"; cp "$ROOT/c" "$ROOT/home/config.toml"; run "真的 Codex：沒設 model 就補在最上層" 0 gpt-6.2-sol "已更新"
  reset $O; echo 'x = "NEXTLINE' >> "$ROOT/home/config.toml"; cp "$ROOT/home/config.toml" "$ROOT/c"; run "真的 Codex：設定檔格式有錯就停" 1 $O "讀不了"
  is "  檔案沒被動到" "$(cmp "$ROOT/c" "$ROOT/home/config.toml" && echo same)" same
else echo "略過  這台沒裝 Codex，沒測真的介面"; fi
echo "共 $n 項，失敗 $bad"; [ "$bad" = 0 ]
