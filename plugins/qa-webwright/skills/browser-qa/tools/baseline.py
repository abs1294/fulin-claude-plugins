"""所有稽核工具共用的 baseline（存量豁免）模組。

## 為什麼要有 baseline

存量違規不可能一次清完；全量零容忍的閘會變成永遠告警，最後一定被關掉。
baseline 把「當下存量」記成指紋清單，`--baseline` 模式只擋**新增**。

## 為什麼 baseline 需要保護

`--write-baseline` 是整套閘的**單點永久失效開關**：一旦把當下水位記進去，
那些違規就永久合法，而且不留痕跡。故統一加四道機械保護（各工具共用、不各寫一份）：

  ① 理由必填：`--write-baseline --why "<清掉了什麼>"`，寫進檔案供下一個人稽核。
  ② 不得夾帶新增：判準是**集合差**，不是總數比較——總數可能因清掉一批而下降，
     卻同時混進本輪新寫的違規一起被蓋章。新指紋只要有一個不在舊 baseline 內就拒寫，
     除非加 `--allow-raise`（僅限判準本身改變、指紋重算的情形，且 --why 要說明）。
  ③ 部分掃描不得重產：只掃一個資料夾就寫回去，會把**其他範圍的指紋整批抹掉**，
     水位假性歸零。只有全範圍掃描（all）才准寫。
  ④ 指紋不含行號：行號會隨無關編輯漂移（上面插一行註解，下面全部「變成新增」），
     baseline 就永遠對不上。指紋由各工具組成「類別|檔案|內容」。

⚠ 舊檔判斷一律用 `is not None`：檔案存在但 fingerprints 為空時是空 set（falsy），
  寫成 `if old:` 會讓水位歸零後整條保護被跳過——而那正是最該守的時候。

⚠ 檔案存在但壞掉（不是 JSON、fingerprints 不是字串清單）≠ 沒有 baseline：
  當成「沒有」會讓 `--write-baseline` 跳過集合差檢查、把新增一起蓋章。
  故壞檔一律明確報錯：`--baseline` 印 `QA-TOOL-RESULT: baseline-error` 並 exit 2（hook 據此擋下）；
  `--write-baseline` 拒寫，除非加 `--allow-raise` 並在 --why 說明。

已知限制（機器擋不住，靠文件與提示）：直接刪掉 baseline 檔再重產＝回到「首次產生」，
集合差無從比對；直接手改 JSON 加指紋也不經過本模組。hook 對 `_reports/*-baseline.json`
的直接寫入會提示改用 --write-baseline；刪檔與手改請在 code review 時看 git diff。

JSON 欄位：tool / generated_at / count / prev_count / why / fingerprints。

兩種格式（讀取端兩種都認）：
  清單格式：fingerprints＝[指紋…]（drift／skip／i18n_locator 用 write()／load()）
  計數式（format 2）：fingerprints＝{指紋: 登記處數}，另有 format=2、total（hardcode 用
    write_counts()／load_counts()）。同一指紋超出登記處數的部分算新增——解決「同檔同表多寫一處
    被摺疊成存量」。load_counts() 讀到清單格式時每個指紋以 1 處計並回報 legacy；
    write_counts() 轉換舊檔時以當下實際處數登記。load() 讀計數式檔只取指紋集合（向下相容）。

指紋組成改版時（例：0.10 的 skip_audit 指紋含類別、0.11 拿掉），舊 baseline 裡的存量會全部對不上而被當成新增。
各工具對**當下每一處命中**算出它在舊版的指紋，組成 {舊版指紋: 本版指紋} 交給 upgrade()：
閘端把 baseline 裡的舊版指紋換成本版再比；write() 收到同一份對照時，舊版指紋換成本版不算新增。
只換得到「這次還掃得到」的命中——已清掉的舊指紋留原樣，重產時自然消失。
"""
import json
import os
import sys
from datetime import datetime

EXIT_REFUSED = 2
RESULT_ERROR = "QA-TOOL-RESULT: baseline-error"


class BaselineError(Exception):
    """baseline 檔存在但內容壞掉。"""


class BaselineUnreadable(BaselineError):
    """baseline 檔存在但讀不到（權限、被鎖）：閘端當「無從判斷」（scan-error），寫入端照樣拒寫。"""


def default_path(e2e_root, tool):
    return os.path.join(e2e_root, "_reports", "%s-baseline.json" % tool)


def add_args(parser, default_path_value):
    """給 argparse 加上統一的 baseline 旗標。"""
    parser.add_argument("--baseline", nargs="?", const=default_path_value, default=None,
                        metavar="PATH", help="只報 baseline 以外的**新增**（接閘用）")
    parser.add_argument("--write-baseline", nargs="?", const=default_path_value, default=None,
                        metavar="PATH", help="把當前存量寫成 baseline（必須帶 --why，只降不升）")
    parser.add_argument("--why", default=None, help="重產 baseline 的理由（--write-baseline 必填）")
    parser.add_argument("--allow-raise", action="store_true",
                        help="允許把新增一起收進 baseline（僅限判準本身改變時，--why 要說明）")


def load(path):
    """回傳指紋 set；檔案不存在回 None（＝沒有 baseline，走全量）；存在但壞掉丟 BaselineError。

    計數式（format 2，fingerprints 為 {指紋: 處數}）的檔也讀得動：只取指紋集合。"""
    counts, _legacy = load_counts(path)
    return None if counts is None else set(counts)


def _read_json(path):
    """讀 baseline JSON；不存在回 None，讀不到丟 BaselineUnreadable，壞掉丟 BaselineError。"""
    if not path:
        return None
    try:
        os.stat(path)
    except FileNotFoundError:
        return None                     # 真的不存在＝沒有 baseline
    except OSError as exc:
        # 上層目錄沒權限等：os.path.exists 會回 False，但這不是「不存在」而是讀不到 → 無從判斷
        raise BaselineUnreadable("%s 讀不到（%s: %s）" % (path, type(exc).__name__, exc))
    try:
        with open(path, encoding="utf-8-sig") as fh:
            data = json.load(fh)
    except OSError as exc:
        # 讀不到（權限、被鎖）≠ 內容壞掉：無從判斷，閘端 fail-open（不擋、不當成沒有 baseline）
        raise BaselineUnreadable("%s 讀不到（%s: %s）" % (path, type(exc).__name__, exc))
    except ValueError as exc:
        raise BaselineError("%s 不是合法 JSON（%s）" % (path, exc))
    if not isinstance(data, dict):
        raise BaselineError("%s 頂層不是 JSON 物件" % path)
    return data


def load_counts(path):
    """回傳 ({指紋: 登記處數}, 是否舊清單格式)；檔案不存在回 (None, False)；存在但壞掉丟 BaselineError。

    format 2（計數式）：fingerprints 為 {指紋: 非負整數}。
    舊清單格式：fingerprints 為字串清單，每個指紋以 1 處計（legacy=True）。"""
    data = _read_json(path)
    if data is None:
        return None, False
    fps = data.get("fingerprints")
    if isinstance(fps, dict):
        if not all(isinstance(k, str) and isinstance(v, int) and not isinstance(v, bool) and v >= 0
                   for k, v in fps.items()):
            raise BaselineError("%s 的 fingerprints 不是「指紋: 處數（非負整數）」對照表" % path)
        return dict(fps), False
    if not isinstance(fps, list) or not all(isinstance(x, str) for x in fps):
        raise BaselineError("%s 的 fingerprints 不是字串清單，也不是「指紋: 處數」對照表" % path)
    return {k: 1 for k in fps}, True


def load_for_gate(path):
    """`--baseline` 用：壞檔明確報錯並 exit 2（印 QA-TOOL-RESULT: baseline-error，hook 據此擋下）。"""
    counts, _legacy = load_counts_for_gate(path)
    return None if counts is None else set(counts)


def load_counts_for_gate(path):
    """計數式 `--baseline` 用：回傳 ({指紋: 處數}|None, 是否舊格式)；壞檔處理同 load_for_gate。"""
    try:
        return load_counts(path)
    except BaselineUnreadable as exc:
        print("[錯誤] baseline 檔讀不到：%s——本次無從判斷新增與存量，不當成「沒有 baseline」，也不當成違規。" % exc)
        print("QA-TOOL-RESULT: scan-error")
        sys.exit(EXIT_REFUSED)
    except BaselineError as exc:
        print("[錯誤] baseline 檔壞掉：%s" % exc)
        print("       壞檔不能當成「沒有 baseline」——那會讓新增違規被當成存量豁免、或讓重產跳過集合差檢查。")
        print("       修法：從版控還原該檔；確定要重建就跑 `--write-baseline --why \"<原因>\" --allow-raise`。")
        print(RESULT_ERROR)
        sys.exit(EXIT_REFUSED)


def add_legacy(legacy, old, new):
    """legacy_map 用：記下「舊版指紋 old 對應本版指紋 new」。同一個舊指紋可對到多處本版指紋
    （舊版把同一呼叫的多處算成一筆，本版逐處分開），全部都要收，不能後寫的蓋掉先寫的。"""
    legacy.setdefault(old, set()).add(new)


def upgrade(baseline, legacy):
    """把 baseline 裡的舊版指紋換成本版。legacy＝{舊版指紋: 本版指紋 set}（由當下命中算出，見 add_legacy）。
    回傳 (換過的指紋 set, 換了幾筆)；baseline 為 None 時原樣回傳。
    舊版指紋剛好也是某處命中的本版指紋時不換（它本來就對得上）。"""
    if baseline is None or not legacy:
        return baseline, 0
    current = set()
    for news in legacy.values():
        current |= news
    out, n = set(), 0
    for fp in baseline:
        news = legacy.get(fp)
        if news and news != {fp} and fp not in current:
            out |= news
            n += 1
        else:
            out.add(fp)
    return out, n


def split(fingerprints, baseline):
    """回傳 (新增指紋 set, 存量豁免指紋 set)。baseline 為 None 時全部算新增。"""
    fps = set(fingerprints)
    if baseline is None:
        return fps, set()
    return fps - baseline, fps & baseline


def _atomic_write_json(path, payload):
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    tmp = path + ".tmp-%d" % os.getpid()
    with open(tmp, "w", encoding="utf-8", newline="\n") as fh:
        json.dump(payload, fh, ensure_ascii=False, indent=1)
        fh.write("\n")
    os.replace(tmp, path)


def write(path, fingerprints, why, allow_raise=False, full_scan=True, tool="", unit="處", legacy=None):
    """依四道保護決定是否寫入。回傳 (exit_code, 訊息行 list)。exit 0＝已寫；2＝拒絕。
    legacy＝{舊版指紋: 本版指紋}：舊 baseline 裡的舊版指紋先換成本版再做集合差（見 upgrade）。"""
    msgs = []
    if not full_scan:
        msgs.append("[拒絕] --write-baseline 只能對全範圍（all）跑。")
        msgs.append("       部分掃描寫回去會抹掉其他範圍的存量指紋，讓水位假性歸零。")
        return EXIT_REFUSED, msgs
    if not why or not str(why).strip():
        msgs.append('[拒絕] --write-baseline 必須帶 --why "<這批清掉了什麼>"。')
        msgs.append("       baseline 是這道閘的失效開關，改動要留給下一個人稽核的理由。")
        return EXIT_REFUSED, msgs
    new_fps = set(fingerprints)
    try:
        old = load(path)
    except BaselineError as exc:
        if not allow_raise:
            msgs.append("[拒絕] 舊 baseline 檔壞掉，無法做「不得夾帶新增」的集合差檢查：%s" % exc)
            msgs.append("       先從版控還原；確定要整份重建，加 --allow-raise 並在 --why 說明。")
            return EXIT_REFUSED, msgs
        old = None
    old, n_up = upgrade(old, legacy)
    if n_up:
        msgs.append("[轉換] %s 有 %d 筆舊版指紋，已換成本版格式後再比對。" % (path, n_up))
    old_n = len(old) if old is not None else None
    added = sorted(new_fps - old) if old is not None else []
    if added and not allow_raise:
        msgs.append("[拒絕] 這次重產會把 %d %s**新增**蓋章成合法存量"
                    "（總數 %s → %d，總數下降不代表沒有新增）：" % (len(added), unit, old_n, len(new_fps)))
        for fp in added[:15]:
            msgs.append("         %s" % fp)
        if len(added) > 15:
            msgs.append("         …另有 %d %s" % (len(added) - 15, unit))
        msgs.append("       這表示本輪新寫了違規——修掉再重產，而不是把它蓋章成合法存量。")
        msgs.append("       真的要收（判準本身改了導致指紋重算）：加 --allow-raise 並在 --why 說明。")
        return EXIT_REFUSED, msgs
    fps = sorted(new_fps)
    _atomic_write_json(path, {
        "_comment": ("存量豁免清單（%s --write-baseline 產生）。指紋不含行號。"
                     "清掉一批後重產，讓水位跟著降——只降不升。"
                     "⚠ 這不是水位：看真實水位跑不帶 --baseline 的那次。" % (tool or "qa-webwright")),
        "tool": tool,
        "generated_at": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "count": len(fps),
        "prev_count": old_n,
        "why": why,
        "fingerprints": fps,
    })
    delta = "" if old_n is None else "（%d → %d，%+d）" % (old_n, len(fps), len(fps) - old_n)
    msgs.append("baseline 已寫入 %s：%d 筆存量指紋%s" % (path, len(fps), delta))
    msgs.append("理由：%s" % why)
    msgs.append("往後 --baseline 只報 baseline 以外的**新增**。")
    return 0, msgs


def split_counts(rows, baseline):
    """計數式比對：rows＝[(指紋, 原資料)…]（依掃描順序）；baseline＝{指紋: 登記處數}|None。

    同一指紋依順序取前 N 處當存量、其餘算新增（不看行號，行號漂移不影響；多寫一處就多一處新增）。
    回傳 (新增 list, 存量 list)，元素為原資料。"""
    new, old, used = [], [], {}
    for fp, item in rows:
        if baseline is not None and used.get(fp, 0) < baseline.get(fp, 0):
            used[fp] = used.get(fp, 0) + 1
            old.append(item)
        else:
            new.append(item)
    return new, old


def write_counts(path, counts, why, allow_raise=False, full_scan=True, tool="", unit="處"):
    """計數式（format 2）baseline 的寫入：保護同 write()，集合差改比「處數」。

    counts＝{指紋: 當下處數}。夾帶進來的新增＝處數超過舊登記的指紋（總數可能同時因清理而下降）。
    舊檔是清單格式時，以「當下實際處數」當既有指紋的登記數（只在這次轉換時用一次）：
    若當成 1 處，現有同檔同表的摺疊存量會一次全變新增而被拒寫。回傳 (exit_code, 訊息行 list)。"""
    msgs = []
    if not full_scan:
        msgs.append("[拒絕] --write-baseline 只能對全範圍（all）跑。")
        msgs.append("       部分掃描寫回去會抹掉其他範圍的存量指紋，讓水位假性歸零。")
        return EXIT_REFUSED, msgs
    if not why or not str(why).strip():
        msgs.append('[拒絕] --write-baseline 必須帶 --why "<這批清掉了什麼>"。')
        msgs.append("       baseline 是這道閘的失效開關，改動要留給下一個人稽核的理由。")
        return EXIT_REFUSED, msgs
    counts = dict(counts)
    try:
        old, legacy = load_counts(path)
    except BaselineError as exc:
        if not allow_raise:
            msgs.append("[拒絕] 舊 baseline 檔壞掉，無法做「不得夾帶新增」的處數比對：%s" % exc)
            msgs.append("       先從版控還原；確定要整份重建，加 --allow-raise 並在 --why 說明。")
            return EXIT_REFUSED, msgs
        old, legacy = None, False
    if old is not None and legacy:
        folded = {fp: n for fp, n in counts.items() if fp in old and n > 1}
        old = {fp: counts.get(fp, 1) for fp in old}
        msgs.append("[轉換] %s 是舊格式（無處數）：%d 個既有指紋以當下實際處數登記，"
                    "其中 %d 個指紋共 %d 處是同檔同類摺疊的存量。"
                    % (path, len(old), len(folded), sum(folded.values())))
        msgs.append("       轉換後改記處數，往後同一指紋多寫一處即算新增。")
    old_n = len(old) if old is not None else None
    added = sorted((fp, old.get(fp, 0), n) for fp, n in counts.items() if n > old.get(fp, 0)) \
        if old is not None else []
    if added and not allow_raise:
        n_added = sum(n - o for _, o, n in added)
        msgs.append("[拒絕] 這次重產會把 %d %s**新增**蓋章成合法存量"
                    "（指紋 %s → %d，總數下降不代表沒有新增）：" % (n_added, unit, old_n, len(counts)))
        for fp, o, n in added[:15]:
            msgs.append("         %s（登記 %d 處 → 現在 %d 處）" % (fp, o, n))
        if len(added) > 15:
            msgs.append("         …另有 %d 個指紋" % (len(added) - 15))
        msgs.append("       這表示本輪新寫了違規——修掉再重產，而不是把它蓋章成合法存量。")
        msgs.append("       真的要收（判準本身改了導致指紋重算）：加 --allow-raise 並在 --why 說明。")
        return EXIT_REFUSED, msgs
    total = sum(counts.values())
    _atomic_write_json(path, {
        "_comment": ("存量豁免清單（%s --write-baseline 產生）。指紋＝類別|檔案|違規內容，不含行號；"
                     "值＝該指紋登記的處數，超過即算新增。清掉一批後重產，讓水位跟著降——只降不升。"
                     "⚠ 這不是水位：看真實水位跑不帶 --baseline 的那次。" % (tool or "qa-webwright")),
        "tool": tool,
        "format": 2,
        "generated_at": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "count": len(counts),
        "total": total,
        "prev_count": old_n,
        "why": why,
        "fingerprints": dict(sorted(counts.items())),
    })
    delta = "" if old_n is None else "（指紋 %d → %d，%+d）" % (old_n, len(counts), len(counts) - old_n)
    msgs.append("baseline 已寫入 %s：%d 筆存量指紋、共 %d 處%s" % (path, len(counts), total, delta))
    msgs.append("理由：%s" % why)
    msgs.append("往後 --baseline 只報 baseline 以外的**新增**（含同一指紋超過登記處數的部分）。")
    return 0, msgs
