#!/usr/bin/env bash
# Codex 可用模型檢查閘。
#
# 為什麼需要這支：Codex 的帳戶可用模型會隨方案／服務端調整而變動，變動後
# B 軌（Codex 審查）會整批失敗，錯誤是 400 "The 'X' model is not supported"。
# 伺服器被拒時**不列舉替代品**，
# 過去只能靠人工逐一猜 slug 試——而猜名字會錯得很離譜：
# 2026-09-05 實測 `gpt-5.6` / `gpt-6` 都失敗，一度誤判「沒有更新的模型」，
# 但實際 slug 是 `gpt-5.6-sol` / `gpt-6-astra`。
#
# 只列出哪些能用，不替你挑：要換模型跑 codex-model-sync.sh（先升級 CLI，再挑夠用又省的）。
#
# 候選清單讀 ~/.codex/models_cache.json（CLI 自己維護，含 slug 與 priority；
# 新版 CLI 也可用 `codex debug models` 看）。本腳本以它為準列出候選、再逐一送真請求驗證，兩層都做：
# 讀 cache 解決「不知道有哪些」，實測解決「cache 可能過期」。
#
# 用法（需在 git repo 內，codex 拒絕在非 git 目錄啟動）：
#   bash .claude/skills/git-commit/codex-model-check.sh          # 依 cache 測全部可見模型
#   bash .claude/skills/git-commit/codex-model-check.sh gpt-6.2-sol ...  # 只測指定的
#
# 離開碼：0＝config 目前設定的 model 可用；1＝不可用或無可用模型；2＝額度用完，測不出目前的 model。

set -u
SELF_DIR="$(cd "$(dirname "$0")" && pwd)"
. "$SELF_DIR/codex-probe-result.sh" || exit 1
. "$SELF_DIR/codex-config-model.sh" || exit 1

# ── 跨平台前置：解析可用的 python 與 timeout ──────────────────
# macOS 預設無 timeout（coreutils 裝了才有 gtimeout）；多數現代系統只有 python3。
# 這兩者在本機都存在，但發布給別台機器不能假設，缺了要能明確報錯而非靜默誤判。
# 注意：Windows Store 會在 WindowsApps/ 放一個假的 python3 stub，
# `command -v` 找得到但執行沒有任何輸出。所以要實際跑一次確認可用，
# 只查存在會選到假的、後續解析全部靜默失敗。
PY=""
for c in python3 python py; do
  command -v "$c" >/dev/null 2>&1 || continue
  if [ "$("$c" -c "print('ok')" 2>/dev/null)" = "ok" ]; then PY="$c"; break; fi
done
if [ -z "$PY" ]; then
  echo "找不到可執行的 python（python3／python／py 皆不可用），無法解析模型清單" >&2
  exit 1
fi

# timeout 缺席時退化為不設限執行（總比整批誤判為失敗好）
TIMEOUT_BIN=""
for c in timeout gtimeout; do
  if command -v "$c" >/dev/null 2>&1; then TIMEOUT_BIN="$c"; break; fi
done
run_probe() {  # run_probe <秒數> <指令...>
  local secs="$1"; shift
  if [ -n "$TIMEOUT_BIN" ]; then
    "$TIMEOUT_BIN" "$secs" "$@"
  else
    "$@"
  fi
}


CODEX_DIR="${CODEX_HOME:-$HOME/.codex}"
CONFIG="$CODEX_DIR/config.toml"
CACHE="$CODEX_DIR/models_cache.json"

PROBE_DIR="$(mktemp -d 2>/dev/null || echo "${TMPDIR:-/tmp}/codex-model-check.$$")"
mkdir -p "$PROBE_DIR"
# 訊號版清完立刻退出，避免帶著「暫存目錄已消失」的狀態繼續做判斷
trap 'rm -rf "$PROBE_DIR"' EXIT
# 依慣例回 128+訊號值，呼叫端才分得出中止原因
trap 'rm -rf "$PROBE_DIR"; echo "已中止（收到 SIGINT）" >&2; exit 130' INT
trap 'rm -rf "$PROBE_DIR"; echo "已中止（收到 SIGTERM）" >&2; exit 143' TERM
trap 'rm -rf "$PROBE_DIR"; echo "已中止（收到 SIGHUP）" >&2; exit 129' HUP

if ! command -v codex >/dev/null 2>&1; then
  echo "codex CLI 不在 PATH，無法實測" >&2
  exit 1
fi

if ! git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  echo "請在 git repo 內執行（codex 拒絕在非 git 目錄啟動）" >&2
  exit 1
fi

# ── 候選來源：優先讀 cache（依 priority），失敗才用寫死的備援清單 ──
read_cache_models() {
  [ -f "$CACHE" ] || return 1
  # Git Bash 的 /c/... 路徑 Windows 版 python 讀不懂，需轉成 C:/... 再傳入
  # 不靠「有無 cygpath」猜環境（WSL 混用時會誤判），直接問 python 讀不讀得到
  local cache_path="$CACHE"
  if ! "$PY" -c "import io,sys; io.open(sys.argv[1], encoding='utf-8').read(1)" "$cache_path" >/dev/null 2>&1; then
    if command -v cygpath >/dev/null 2>&1; then
      cache_path="$(cygpath -m "$CACHE" 2>/dev/null || echo "$CACHE")"
    fi
  fi
  "$PY" -c "
import json, io, sys
try:
    d = json.load(io.open(sys.argv[1], encoding='utf-8'))
except Exception:
    sys.exit(1)
ms = [m for m in d.get('models', []) if m.get('visibility') == 'list' and m.get('slug')]
if not ms:
    sys.exit(1)
ms.sort(key=lambda m: m.get('priority', 9999))
sys.stdout.write(' '.join(m['slug'] for m in ms) + '\n')
" "$cache_path" 2>/dev/null | tr -d '\r'
}

current=""
if [ -f "$CONFIG" ]; then
  if ! current="$(read_model)"; then
    echo "Codex 讀不了 ${CONFIG}，先跑 codex doctor 看是檔案格式有錯，還是 CLI 太舊要先升級" >&2
    exit 1
  fi
  if [ -n "$current" ] && ! safe_slug "$current"; then
    echo "config 的 model 含非預期字元，請人工確認：$current" >&2; exit 1
  fi
fi

if [ "$#" -gt 0 ]; then
  CANDIDATES=("$@")
  SOURCE="指定參數"
else
  cached="$(read_cache_models || true)"
  if [ -n "${cached:-}" ]; then
    # set -f：未加引號的展開會被萬用字元展開（實測 `glob_test_*` 在有符合
    # 檔名的目錄下變成多個候選）。切完詞立刻恢復。
    set -f
    # shellcheck disable=SC2206
    CANDIDATES=($cached)
    set +f
    # 候選白名單：候選會被拿去組探測輸出的檔名，未驗證的值帶 ../ 能寫到目錄外。
    filtered=()
    for c in "${CANDIDATES[@]}"; do
      if safe_slug "$c"; then filtered+=("$c"); else echo "  略過含非預期字元的候選：$c" >&2; fi
    done
    CANDIDATES=("${filtered[@]}")
    if [ "${#CANDIDATES[@]}" -eq 0 ]; then
      echo "cache 內所有候選都含非預期字元，拒絕繼續——請確認 $CACHE 是否被竄改" >&2
      exit 1
    fi
    SOURCE="models_cache.json（依 priority 排序）"
  else
    CANDIDATES=(${current:+"$current"})   # 目前設定的一定要測到
    for c in gpt-6.2-sol gpt-6.1-terra gpt-6.1-sol gpt-6-luna; do
      [ "$c" = "$current" ] || CANDIDATES+=("$c")
    done
    SOURCE="內建備援清單（cache 讀不到，可能已過期）"
  fi
fi

echo "codex-cli : $(codex --version 2>&1 | head -1)"
echo "候選來源  : ${SOURCE}"
echo "目前設定  : ${current:-（未設定）}"
echo "------------------------------------------------------------"

available=(); QUOTA_HIT=0; CURRENT_GONE=0
for m in "${CANDIDATES[@]}"; do
  out="$PROBE_DIR/$(slug_file "$m").txt"
  printf '  %-18s ' "$m"
  run_probe 110 codex exec --model "$m" --json "回 PING_OK" < /dev/null > "$out" 2>&1
  case "$(probe_result "$?" "$out")" in
    ok) echo "✓ 可用"; available+=("$m") ;;
    gone) echo "✗ 不能用"; [ "$m" = "$current" ] && CURRENT_GONE=1 ;;
    quota) echo "－ 額度用完或請求太頻繁，後面的不測了"; QUOTA_HIT=1; break ;;
    *) echo "✗ 無回應／逾時或其他錯誤" ;;
  esac
done

echo "------------------------------------------------------------"
if [ "$CURRENT_GONE" -eq 1 ]; then   # 已經確定目前的不能用，後面有沒有測完都一樣
  echo "結論：目前設定的 ${current} 不能用。"
  echo "請跑同目錄的 codex-model-sync.sh 處理（先升級 Codex CLI，再重新挑模型）。"
  exit 1
fi
if [ "${#available[@]}" -eq 0 ]; then
  if [ "$QUOTA_HIT" -eq 1 ]; then
    echo "結論：測到一半額度用完，還不知道目前設定的 ${current:-（未設定）} 能不能用，等恢復再重跑。"
    exit 2
  fi
  echo "沒有任何候選可用——請確認登入狀態（codex login）與帳戶方案。"
  exit 1
fi

echo "可用：${available[*]}"

for m in "${available[@]}"; do
  if [ "$m" = "$current" ]; then
    echo "結論：目前設定的 ${current} 可用，不需更動。"
    exit 0
  fi
done

if [ "$QUOTA_HIT" -eq 1 ]; then
  echo "結論：測到一半額度用完，還不知道目前設定的 ${current:-（未設定）} 能不能用，等恢復再重跑。"
  exit 2
fi
echo
echo "結論：目前設定的 ${current:-（未設定）} 不在可用清單內。"
echo "請跑同目錄的 codex-model-sync.sh 處理（先升級 Codex CLI，再重新挑模型）。"
exit 1
