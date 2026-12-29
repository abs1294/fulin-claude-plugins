#!/usr/bin/env bash
# Codex 模型消失時的處理：先升級 Codex CLI，再從新清單挑夠用又省額度的模型寫回 config.toml。
#
# 解決什麼：帳號能用的模型會變動（gpt-5.4、gpt-5.6-terra 都被拿掉過），變動後 B 軌審查
# 整批失敗，錯誤是 400 "The 'X' model is not supported"。
#
# 為什麼先升級：清單只列得出「這一版 CLI 認得的」模型。2026-12-29 實例：CLI 停在 0.153.4，
# terra 消失時清單只剩 gpt-6-astra 與 gpt-5.6-luna，於是換成 astra，同樣的讀取量多吃約 5 倍
# 額度，一天用滿 4 次 5 小時額度；升到 0.180.0 後才看得到只要 astra 16% 費用的 gpt-6.2-sol。
#
# 為什麼不挑最強：priority 1 向來是最貴的 astra 系列，審查用不到。自動挑選只考慮
# AUTO_FAMILIES 列的系列，其他（最貴的、太弱的、沒見過的）一律列出來由使用者決定。
#
# 目前設定的模型還能用就不動，不會因為出了新模型就自己換掉使用者的選擇。
# 沒設定 model 時 Codex 會自己挑，通常是最貴的那個，所以當成要挑一個寫進去。
#
# 用法（需在 git repo 內，codex 拒絕在非 git 目錄啟動）：
#   bash codex-model-sync.sh                 # 目前的模型能用就不動；不能用才走「升級 → 重挑」
#   bash codex-model-sync.sh --check         # 唯讀：只看目前的模型能不能用，不改檔
#   bash codex-model-sync.sh --model <代號>  # 使用者指定要換成哪個（先實測再寫入）
#   bash codex-model-sync.sh --skip-upgrade  # 確定升不了級時才用：以現有版本的清單挑
#
# 離開碼：0＝可用（沒動或已換好）；1＝需人工處理；2＝額度用完或請求太頻繁，模型沒問題、別換；
#         3＝要先升級 Codex CLI，升完重跑本腳本。

set -u
current=""
SELF_DIR="$(cd "$(dirname "$0")" && pwd)"
. "$SELF_DIR/codex-probe-result.sh" || exit 1
. "$SELF_DIR/codex-config-model.sh" || exit 1

# 自動挑選的系列，依序找；同系列新版優先。sol＝寫程式的主力、約 astra 的 16%；terra 更省。
AUTO_FAMILIES="sol terra"

CHECK_ONLY=0; SKIP_UPGRADE=0; WANT=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --check) CHECK_ONLY=1 ;;
    --skip-upgrade) SKIP_UPGRADE=1 ;;
    --model)
      WANT="${2:-}"
      [ -n "$WANT" ] || { echo "--model 後面要接模型代號" >&2; exit 1; }
      shift ;;
    *) echo "不認得的參數：$1" >&2; exit 1 ;;
  esac
  shift
done
if [ "$CHECK_ONLY" -eq 1 ] && [ -n "$WANT" ]; then
  echo "--check 不改檔，不能和 --model 一起用" >&2; exit 1
fi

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

# 迴圈內的暫存檔在被 kill／Ctrl+C 時也要清掉（check.sh 已有對應機制）
# 探測失敗的原始輸出保留於此供回溯；成功的不留（避免堆積）
FAIL_LOG_DIR="${TMPDIR:-/tmp}/codex-model-probe-fail"
PROBE_TMP=""
cleanup() { [ -n "${PROBE_TMP:-}" ] && rm -f "$PROBE_TMP"; }
# 收到訊號時：清完立刻退出。若只清檔不退出，控制流會帶著「檔案已消失」的狀態
# 繼續跑到 grep，把探測中的模型誤判成不可用，進而換掉 config 的模型。
# 依慣例回 128+訊號值（INT=130、TERM=143、HUP=129），呼叫端才分得出中止原因。
on_signal() {
  cleanup
  # 不斷言「未變更」：中止可能發生在 Codex 剛寫完設定、這裡還沒來得及回報的時候
  echo "已中止（收到 SIG$1）。config 可能已變更也可能未變更，請自行核對（原本的 model 是 ${current:-還沒讀到}）。" >&2
  case "$1" in
    INT) exit 130 ;;
    TERM) exit 143 ;;
    HUP) exit 129 ;;
    *) exit 130 ;;
  esac
}
trap cleanup EXIT
trap 'on_signal INT' INT
trap 'on_signal TERM' TERM
trap 'on_signal HUP' HUP

if ! command -v codex >/dev/null 2>&1; then
  echo "codex CLI 不在 PATH" >&2
  exit 1
fi
if ! git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  echo "請在 git repo 內執行（codex 拒絕在非 git 目錄啟動）" >&2
  exit 1
fi
if [ ! -f "$CONFIG" ]; then
  echo "找不到 $CONFIG —— 先跑一次 codex 並登入（codex login）" >&2
  exit 1
fi

# 實測一個模型，結果放 PROBE（四種，見 codex-probe-result.sh）
probe() {
  local m="$1" out
  out="$(mktemp)"; PROBE_TMP="$out"
  run_probe 110 codex exec --model "$m" --json "回 PING_OK" < /dev/null > "$out" 2>&1
  PROBE="$(probe_result "$?" "$out")"
  if [ "$PROBE" != ok ]; then
    local log; log="$FAIL_LOG_DIR/$(slug_file "$m").log"
    mkdir -p "$FAIL_LOG_DIR" 2>/dev/null && cp "$out" "$log" 2>/dev/null && echo "  （$m 的失敗原文：${log}）"
  fi
  rm -f "$out"; PROBE_TMP=""
}
stop_unless_gone() {  # stop_unless_gone <模型>：不是「模型不能用」的失敗就停，不換模型
  case "$PROBE" in
    quota)
      echo "結論：Codex 額度用完或請求太頻繁，不是模型不能用——設定未變更，等恢復再重跑（見 SKILL.md 核心原則 5）。"
      exit 2 ;;
    error)
      echo "結論：$1 測試失敗，但不是「模型不支援」（可能是網路、登入或逾時）——設定未變更，先看上面的失敗原文。" >&2
      exit 1 ;;
  esac
}

VERSION_RE='[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?'
cli="$(codex --version 2>/dev/null | grep -oE "$VERSION_RE" | head -1)"
require_latest_cli() {   # CLI 不是最新版就以 3 結束
  local latest
  [ "$SKIP_UPGRADE" -eq 0 ] || return 0
  latest="$(run_probe 30 npm view @openai/codex version 2>/dev/null | grep -oE "$VERSION_RE" | head -1)"
  if [ -z "$latest" ] || [ -z "$cli" ]; then
    echo "結論：查不到 Codex CLI 的現有或最新版本，無法確認是不是舊版——設定未變更。"
    echo "  請先確認已升到最新版；確定升不了才加 --skip-upgrade。"
    exit 3
  fi
  # 預覽版（0.180.0-alpha.1）比同號的正式版舊
  if "$PY" -c "
import sys
a, b = [(tuple(map(int, v.split('-')[0].split('.'))), '-' not in v) for v in sys.argv[1:3]]
sys.exit(0 if a < b else 1)" "$cli" "$latest"; then
    echo "結論：先升級 Codex CLI（${cli} → ${latest}），升完重跑本腳本——舊版的清單看不到新模型，設定未變更。"
    echo "  升級：npm install -g @openai/codex@latest（用別的方式裝的，就用那個方式升級）"
    echo "  安裝來源最新只到 ${cli}、升不上去：加 --skip-upgrade，以現有版本的清單挑。"
    echo "  Windows 出現 EBUSY／EPERM／存取被拒：有 Codex 背景程序佔住檔案。先查是誰開的、"
    echo "  有沒有工作在跑；要關別的對話留下的程序，先問過使用者。"
    exit 3
  fi
}

rm -rf "$FAIL_LOG_DIR" 2>/dev/null   # 清上一輪紀錄，避免陳舊資訊誤導診斷
if ! current="$(read_model)"; then
  echo "Codex 讀不了 ${CONFIG}，設定未變更——跑 codex doctor 看是檔案格式有錯，還是 CLI 太舊要先升級" >&2
  [ "$CHECK_ONLY" -eq 1 ] || require_latest_cli   # 太舊的 CLI 沒有讀設定的介面
  exit 1
fi
echo "codex-cli : ${cli:-（讀不到版本）}"
echo "目前設定  : ${current:-（未設定）}"

# ── 1. 目前的模型還能用就不動 ────────────────────────────────
if [ -z "$WANT" ] && [ -n "$current" ]; then
  if ! safe_slug "$current"; then
    echo "config 的 model 含非預期字元，請人工確認：$current" >&2
    exit 1
  fi
  probe "$current"
  if [ "$PROBE" = ok ]; then
    echo "結論：${current} 還能用，不需更動。"
    exit 0
  fi
  stop_unless_gone "$current"
  echo "${current} 已經不能用。"
fi
if [ "$CHECK_ONLY" -eq 1 ]; then
  if [ -n "$current" ]; then echo "結論：需要換模型（--check 不改檔；要處理請不帶參數重跑）。"
  else echo "結論：config 沒設定 model，Codex 會自己挑、可能挑到最貴的（--check 不改檔；要設定請不帶參數重跑）。"; fi
  exit 1
fi

# ── 2. 先升級 Codex CLI，舊版看不到新模型 ───────────────────
require_latest_cli   # 使用者用 --model 指定時也一樣：要從新版的清單選

# ── 3. 從清單挑 ──────────────────────────────────────────────
if [ -n "$WANT" ]; then
  safe_slug "$WANT" || { echo "模型代號只接受英數與 . _ - / :，且不能用 - / : 開頭或帶 ..：$WANT" >&2; exit 1; }
  candidates="$WANT"; others=""
else
  # 印兩行：自動挑選的候選（已排序）、其他要由使用者決定的。清單讀不懂或是空的就回非 0；
  # 有給版本時，清單要是那一版 CLI 抓的才收
  pick_models() {  # pick_models <清單檔> [版本]
    "$PY" -c "
import json, re, sys
data = json.loads(sys.stdin.buffer.read().decode('utf-8'))
if len(sys.argv) > 2 and data.get('client_version') != sys.argv[2]:
    sys.exit(1)
fams = sys.argv[1].split()
ms = [m['slug'] for m in data['models']
      if m.get('visibility') == 'list' and re.fullmatch(r'(?!.*\.\.)[A-Za-z0-9._][A-Za-z0-9._:/-]*', m.get('slug') or '')]
if not ms:
    sys.exit(1)
auto, rest = [], []
for s in ms:
    g = re.fullmatch(r'gpt-(\d+(?:\.\d+)*)-([a-z]+)', s)
    if g and g.group(2) in fams:
        auto.append((fams.index(g.group(2)), [-int(x) for x in (g.group(1) + '.0.0').split('.')[:3]], s))
    else:
        rest.append(s)
sys.stdout.buffer.write((' '.join(s for _, _, s in sorted(auto)) + '\n' + ' '.join(rest) + '\n').encode('utf-8'))
" "$AUTO_FAMILIES" ${2:+"$2"} < "$1" 2>/dev/null
  }
  # codex debug models 會用現在這版 CLI 重抓清單、不花額度。失敗時（舊版沒有這個指令、連不上、內容讀不懂）
  # 只在快取檔也是這一版 CLI 抓的才拿來用，別的版本留下的清單會漏掉新模型
  PROBE_TMP="$(mktemp)"
  list_src="codex debug models"
  if ! { run_probe 60 codex debug models < /dev/null > "$PROBE_TMP" 2>/dev/null && picked="$(pick_models "$PROBE_TMP")"; }; then
    list_src="$CACHE"
    if [ ! -f "$CACHE" ] || ! picked="$(pick_models "$CACHE" "${cli:-?}")"; then
      echo "結論：抓不到模型清單，快取也不是這一版 CLI（${cli:-？}）的——設定未變更，先確認網路與登入再重跑。" >&2
      exit 1
    fi
  fi
  rm -f "$PROBE_TMP"; PROBE_TMP=""
  candidates="$(printf '%s\n' "$picked" | sed -n 1p)"
  others="$(printf '%s\n' "$picked" | sed -n 2p)"
  echo "清單來源  : $list_src"
  echo "自動候選  : ${candidates:-（沒有）}"
  echo "不自動選  : ${others:-（沒有）}"
fi

best=""
for m in $candidates; do   # 代號已濾過，不含空白與萬用字元
  probe "$m"
  if [ "$PROBE" = ok ]; then best="$m"; break; fi
  stop_unless_gone "$m"
  echo "  $m 不能用"
done
if [ -z "$best" ]; then
  if [ -n "$WANT" ]; then
    echo "結論：$WANT 不能用，設定未變更。" >&2
  else
    echo "結論：沒有適合自動選的模型，設定未變更。請使用者從「不自動選」裡決定" >&2
    echo "  （astra 系列最貴、luna 系列便宜但較弱），再跑 --model <代號>。" >&2
  fi
  exit 1
fi
if [ "$best" = "$current" ]; then
  echo "結論：config 已經是 ${best}，不需更動。"
  exit 0
fi

if ! write_model "$best"; then
  echo "Codex 沒有確認寫入，請核對 ${CONFIG} 的 model（原本是 ${current:-未設定}）——檢查檔案權限或是否被鎖定" >&2
  exit 1
fi

# 寫完回讀驗證，不靠「沒報錯」推論成功
verify="$(read_model)"
if [ "$verify" != "$best" ]; then
  echo "寫入後回讀不符：期望 ${best}，實際 ${verify:-（空）}——設定可能未生效" >&2
  exit 1
fi

echo "結論：config 已更新為 ${best}（回讀驗證通過；原本是 ${current:-未設定}）"
exit 0
