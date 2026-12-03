"""測試情境總覽報告：彙整 tests/e2e 下每個資料夾的 COVERAGE.md，產出單一自包含 HTML。

用法（於 tests/e2e 下；qa-flow.sh overview 會代跑 plugin 本體）：
    python tools/coverage_overview.py [--out <路徑>] [--json]
      --out   輸出檔（相對 tests/e2e；預設取 qa-webwright.json 的 overview.out，再預設 reports/coverage-overview.html）
      --json  另把彙整資料以 JSON 印到 stdout 最後一行（驗證用）

解析規則：
  - 表頭第一欄為「使用情境（白話）」「白話使用情境」，或三欄「情境｜測試｜…」→ 情境＝第 1 欄、函式＝第 2 欄、標記＝第 3 欄起
  - 四欄「使用情境｜預期結果｜測哪裡｜對應測試」→ 情境＋預期合成一句、函式取第 4 欄、標記視為 ✅
  - 儲存格以未跳脫的 | 切分；去掉 ** 與反引號
  - 標記分類：含 ❌→未覆蓋；以 ✅ 開頭→已覆蓋；含 ⚠️／🔴／xfail／skip→部分；其餘含 ✅→已覆蓋；其餘→不適用/退役
    （標記是 COVERAGE.md 的覆蓋狀態，不是當次執行結果）
  - 資料夾標題取第一行「# <folder>/ 情境覆蓋 （標題）」；站別讀「站別」行，依 overview.site_rules（[{label, regex}]）判定，
    命中多條用 overview.site_both_label（沒設就把命中的標籤以「＋」相接），沒命中退回 overview.sites[資料夾]，再退回「未標」；
    site_rules 沒設時直接取「站別：」冒號後寫的站名（去掉括號內容與埠號，依 ＋、/ 等切開），不預設任何專案用語
  - 分組讀 qa-webwright.json 的 overview.groups（{資料夾名或前綴: 分組名}），精確名優先、再最長前綴，對不到歸「其他」；
    鍵尾加 * 表示只當前綴（例 "order_*"），同長度時優先於不帶 * 的鍵；
    groups 沒設時依資料夾名第一段（第一個 _ 之前）自動分組，根資料夾歸「其他」——任何專案不填設定也有可讀的分組
exit：0＝已產出；2＝參數錯誤或參數檔壞掉。
"""
import collections
import datetime
import json
import os
import re
import sys

sys.dont_write_bytecode = True
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import qa_config  # noqa: E402
import coverage_md as cm  # noqa: E402

STD_HEADERS = ("使用情境（白話）", "白話使用情境")
SEP_RE = re.compile(r"^\|[\s\-:|]+\|?$")


def split_row(s):
    s = s.strip().strip("|")
    cells = re.split(r"(?<!\\)\|", s)
    return [c.strip().replace("\\|", "|") for c in cells]


def clean(s):
    s = re.sub(r"\*\*(.+?)\*\*", r"\1", s)
    s = s.replace("`", "").replace("<br>", " ").replace("<br/>", " ")
    return s.strip()


def status_of(mark):
    if "❌" in mark:
        return "fail"
    if mark.startswith("✅"):
        return "pass"
    if any(k in mark for k in ("⚠️", "🔴", "xfail", "skip", "XFAIL")):
        return "warn"
    if "✅" in mark:
        return "pass"
    return "other"


def table_kind(hdr, header=None):
    # header：設定檔 coverage.header（專案自訂的情境表表頭，第一欄是情境、第二欄是測試、第三欄是覆蓋）
    if header and hdr[0] == header[0] and len(hdr) >= 3:
        return "std"
    if hdr[0] in STD_HEADERS or (hdr[0] == "情境" and len(hdr) == 3 and hdr[1] == "測試"):
        return "std"
    if hdr[0] == "使用情境" and len(hdr) == 4 and hdr[1] == "預期結果":
        return "four"
    return None


def parse_items(lines, header=None):
    items = []
    i = 0
    while i < len(lines):
        s = lines[i].strip()
        if s.startswith("|") and i + 1 < len(lines) and SEP_RE.match(lines[i + 1].strip()):
            kind = table_kind(split_row(s), header)
            i += 2
            while i < len(lines) and lines[i].strip().startswith("|"):
                if kind:
                    c = split_row(lines[i])
                    if kind == "std" and len(c) >= 3:
                        sc, fn, mk = clean(c[0]), clean(c[1]), clean(" ".join(c[2:]))
                    elif kind == "four" and len(c) >= 4:
                        sc = clean(c[0]) + " → " + clean(c[1])
                        fn, mk = clean(c[3]), "✅"
                    else:
                        sc, fn, mk = clean(" ".join(c)), "", ""
                    if sc:
                        items.append([sc, fn, status_of(mk), mk])
                i += 1
            continue
        i += 1
    return items


SITE_LABEL_MAX = 20    # 單一站名的長度上限（英數，如 Customer Portal）；超過多半是一段說明文字
SITE_LABEL_MAX_CJK = 8  # 含中日韓字的站名上限：中文站名很短，超過多半是被切開的句子
CJK_RE = re.compile(r"[぀-ヿ㐀-鿿가-힯]")
SITE_MAX_COUNT = 4     # 一行最多幾個站；超過多半是在列頁面或服務
# 行首的 Markdown 前綴：空白（含全形）、引言 >、標題 #、無序清單 - * +、有序清單 1. 1)、核取方塊 [ ] [x]，可疊用
SITE_PREFIX_RE = re.compile(r"^(?:\s+|>|#{1,6}(?=\s)|[-*+](?=\s)|\d+[.)](?=\s)|\[[ xX]\](?=\s))+")
# 剝掉前綴與粗體標記後，以「站別：」開頭的行；「站別/頁面：」、句中提到站別都不算
SITE_HEAD_RE = re.compile(r"^站別\s*[：:]\s*(.*)$")
# 只切明確的分隔符；「與」「及」不切（說明句常用，切了會把「前台及其後端」切成假站名），片段含這兩字就整行不認
SITE_SPLIT_RE = re.compile(r"[＋+、,，/／;；|｜・]|\s+(?:and|or|&)\s+", re.I)
SITE_TOKEN_RE = re.compile(r"^[^\W_][\w \-]*$")   # 字詞字元開頭，只含字詞字元、空白、連字號
SITE_PROSE_RE = re.compile(r"[與及]")
# 圍欄照 CommonMark：最多縮排 3 格、三個以上 ` 或 ~；反引號圍欄的說明字串不得再含反引號（```inline``` 是行內碼）
FENCE_OPEN_RE = re.compile(r"^ {0,3}(`{3,}|~{3,})(.*)$")


def doc_lines(text):
    """程式碼區塊以外的行：區塊裡的「站別：」是格式範例，不是這個資料夾的站別。
    收尾要同一種字元、長度不少於開頭、後面只有空白（四個反引號的區塊裡夾三個反引號的範例不會提早關掉）。
    有到檔尾都沒關的圍欄就回 None：分不出哪一行是範例、哪一行是真的站別，呼叫端不猜（沒規則時標未標並點名）。"""
    lines = text.splitlines()
    out, i = [], 0
    while i < len(lines):
        m = FENCE_OPEN_RE.match(lines[i])
        if m and not (m.group(1)[0] == "`" and "`" in m.group(2)):
            close = re.compile(r"^ {0,3}%s{%d,}\s*$" % (re.escape(m.group(1)[0]), len(m.group(1))))
            end = next((k for k in range(i + 1, len(lines)) if close.match(lines[k])), None)
            if end is None:
                return None
            i = end + 1
            continue
        out.append(lines[i])
        i += 1
    return out


def site_line_value(text):
    """第一個「站別：」行冒號後的文字；沒有就回 None。認得 Markdown 前綴與粗體（**站別**：、> 站別：、1. 站別：）。"""
    for raw in doc_lines(text) or []:
        s = SITE_PREFIX_RE.sub("", raw).replace("**", "").replace("__", "")
        m = SITE_HEAD_RE.match(s.strip())
        if m:
            return m.group(1)
    return None


def sites_in_line(value):
    """沒設 site_rules 時，把「站別：」冒號後的文字當成站名清單解析；站名照專案自己的寫法，不預設任何專案用語。
    去掉反引號片段、括號內容、網址、host:port 與獨立的數字（埠號）後，依 ＋ + 、 , / ; | ・ and or & 切開。
    只收乾淨的短清單：任一段超過長度上限（含中日韓字 SITE_LABEL_MAX_CJK、純英數 SITE_LABEL_MAX）、
    含句號引號點號等非站名字元、含「與」「及」（多半是說明句）、或超過 SITE_MAX_COUNT 段，
    就整行當成說明文字回 None（不認得）——寧可「未標」，也不要切出亂標籤。
    認得時回去重後排序的清單（排序讓同一組站別不因書寫順序變成兩種標籤）。"""
    s = re.sub(r"`[^`]*`", " ", value)           # 反引號包的是路徑、檔名、指令，不是站名
    s = re.sub(r"[（(][^）)]*[）)]", " ", clean(s))
    s = re.sub(r"https?://\S+|\S+:\d+", " ", s)
    s = re.sub(r"(?<![\w.\-])\d+(?![\w.\-])", " ", s)
    out = []
    for t in SITE_SPLIT_RE.split(s):
        t = " ".join(t.split()).strip("-—– ")
        if not t:
            continue
        limit = SITE_LABEL_MAX_CJK if CJK_RE.search(t) else SITE_LABEL_MAX
        if len(t) > limit or not SITE_TOKEN_RE.match(t) or SITE_PROSE_RE.search(t):
            return None
        if t not in out:
            out.append(t)
    if not out or len(out) > SITE_MAX_COUNT:
        return None
    return sorted(out)


def site_line_unrecognized(text):
    """沒設 site_rules 時認不出站名 → True，用來點名請專案改寫或設規則：
    有「站別：」行但內容是說明文字，或文件提到「站別」卻沒有可認的「站別：」行（例如「站別/頁面：」）。"""
    v = site_line_value(text)
    if v is None:
        lines = doc_lines(text)
        return ("站別" in text) if lines is None else any("站別" in ln for ln in lines)   # 圍欄沒關：有提到站別就點名
    return sites_in_line(v) is None


def group_of(folder, groups):
    """精確名優先；再取最長前綴。鍵尾帶 * ＝只當前綴（同一名稱要「精確一組、前綴另一組」時用），
    同長度時 * 鍵優先。groups 是空的（專案沒設）→ 資料夾名第一段（第一個 _ 之前），根資料夾歸「其他」。"""
    if not groups:
        return "其他" if folder in (".", "") else folder.split("_", 1)[0]
    if folder in groups:
        return groups[folder]
    best = None   # (前綴長度, 是否 * 鍵, 鍵)
    for key in groups:
        prefix = key[:-1] if key.endswith("*") else key
        if prefix and folder.startswith(prefix):
            cand = (len(prefix), key.endswith("*"), key)
            if best is None or cand[:2] > best[:2]:
                best = cand
    return groups[best[2]] if best is not None else "其他"


def site_of(folder, text, sites, rules, both_label):
    """站別：依序看 COVERAGE.md 含「站別」的行（從「站別」那個字起算），取第一個命中 overview.site_rules（{label, regex}）的那一行；
    前面若有「## 站別/頁面/API」這類標題或說明句、沒命中任何規則，就往下一行找，不會停在標題上；程式碼區塊裡的行不看（兩條路徑相同）。
    rules 是 None（專案沒設 site_rules）時改取第一個「站別：」開頭的行，用 sites_in_line 解析寫的站名（認不出就當沒命中）。
    命中多條時用 overview.site_both_label（沒設就把命中的標籤以「＋」相接）；一條都沒命中退回 sites[folder]，再退回「未標」。"""
    if rules is None:
        v = site_line_value(text)
        hit = (sites_in_line(v) or []) if v is not None else []
    else:
        hit = []
        lines = doc_lines(text)
        for ln in (text.splitlines() if lines is None else lines):   # 圍欄沒關：照全部行比規則
            m = re.search(r"站別.*", ln)
            hit = [r["label"] for r in rules if re.search(r["regex"], m.group(0))] if m else []
            if hit:
                break
    if len(hit) > 1:
        return both_label or "＋".join(hit)
    if hit:
        return hit[0]
    return sites.get(folder) or "未標"


def coverage_files(e2e, cfg):
    """[(資料夾名, 覆蓋文件路徑)]：資料夾清單與檔名同其他稽核工具（coverage_md.audit_folders、coverage.file；
    根資料夾依 coverage.include_root 收、名稱記為 "."；coverage.skip_dirs 略過）。"""
    name = cfg["coverage"]["file"]
    out = []
    for d in cm.audit_folders(e2e, cfg):
        p = os.path.join(e2e, d, name) if d else os.path.join(e2e, name)
        if os.path.isfile(p):
            out.append((d or ".", p))
    return out


def collect(e2e, groups, sites, rules=(), both_label=None, files=None, header=None):
    data = []
    base = os.path.normcase(os.path.realpath(e2e)) + os.sep
    for d, p in files or []:
        # 報告會發佈出去：符號連結／junction 指到 e2e 根目錄以外的資料夾不收，免得把別處的內容帶進報告
        if not os.path.normcase(os.path.realpath(p)).startswith(base):
            print("[overview] 略過指到 e2e 根目錄以外的資料夾：%s" % d, file=sys.stderr)
            continue
        with open(p, encoding="utf-8-sig") as fh:
            text = fh.read()
        lines = text.splitlines()
        first = lines[0] if lines else ""
        m = re.match(r"^#\s+%s\s*情境覆蓋\s*(.*)$" % re.escape(cm.display_name("" if d == "." else d)), first)
        title = (m.group(1).strip() if m else "").strip().strip("（）()")
        mm = re.search(r"^- 站別[^：:]*[：:]\s*(.+)$", text, re.M)
        meta = clean(mm.group(1))[:160] if mm else ""
        items = parse_items(lines, header)
        if items:
            data.append({"d": d, "e": title, "m": meta, "s": site_of(d, text, sites, rules, both_label),
                         "g": group_of(d, groups), "i": items})
    return data


def summarize(data):
    c = collections.Counter(it[2] for f in data for it in f["i"])
    return {"folders": len(data), "items": sum(len(f["i"]) for f in data),
            "pass": c.get("pass", 0), "warn": c.get("warn", 0), "fail": c.get("fail", 0),
            "other": c.get("other", 0)}


def esc_html(s):
    return (s or "").replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace('"', "&quot;")


def render(data, title, stamp, catalog_file):
    # 內嵌進 <script> 的 JSON：所有 < 一律轉成 <（</script、<!--、<script 都無從成形），JSON 解析結果不變
    js = json.dumps(data, ensure_ascii=False).replace("<", "\\u003c")
    out = TEMPLATE
    out = out.replace("__TITLE__", esc_html(title))
    out = out.replace("__STAMP__", esc_html(stamp))
    out = out.replace("__NFILES__", str(len(data)))
    out = out.replace("__CATALOG__", esc_html(catalog_file))
    return out.replace("__DATA__", js, 1)


def main(argv):
    qa_config.force_utf8_stdio()
    out = None
    want_json = False
    args = list(argv)
    while args:
        a = args.pop(0)
        if a == "--out":
            if not args:
                print("ERROR: --out 需要路徑", file=sys.stderr)
                return 2
            out = args.pop(0)
        elif a == "--json":
            want_json = True
        elif a in ("-h", "--help"):
            print(__doc__)
            return 0
        else:
            print("ERROR: 不認得的參數：%s" % a, file=sys.stderr)
            return 2
    cfg = qa_config.load_or_exit()
    e2e = cfg.root
    ov = cfg.get("overview") or {}
    # 底線開頭的鍵是註解（與參數檔其他段同一約定）
    groups = {k: v for k, v in (ov.get("groups") or {}).items() if not k.startswith("_")}
    sites = {k: v for k, v in (ov.get("sites") or {}).items() if not k.startswith("_")}
    title = ov.get("title") or "測試情境總覽"
    out = out or ov.get("out") or os.path.join("reports", "coverage-overview.html")
    if not os.path.isabs(out):
        out = os.path.join(e2e, out)
    # 沒設 site_rules＝None：站別直接取 COVERAGE.md「站別：」行寫的站名（見 sites_in_line）
    rules = [] if ov.get("site_rules") else None
    for i, r in enumerate(ov.get("site_rules") or []):
        if not isinstance(r, dict) or not isinstance(r.get("label"), str) or not isinstance(r.get("regex"), str):
            print("[overview] 參數檔錯誤：overview.site_rules[%d] 要是 {label: str, regex: str}" % i, file=sys.stderr)
            return 2
        try:
            re.compile(r["regex"])
        except re.error as exc:
            print("[overview] 參數檔錯誤：overview.site_rules[%d].regex 不是合法 regex：%s" % (i, exc), file=sys.stderr)
            return 2
        rules.append(r)
    files = coverage_files(e2e, cfg)
    if not files:
        # 沒有任何覆蓋文件多半是 e2e 根目錄找錯（直接執行 plugin 本體又沒設 QA_E2E_ROOT），
        # 產出 0 條的空報告會被誤當成真的總覽，所以直接報錯、不寫檔。
        print("[overview] 找不到任何 <資料夾>/%s：%s" % (cfg["coverage"]["file"], e2e), file=sys.stderr)
        print("[overview] 請在專案根執行 qa-flow.sh overview，或把 QA_E2E_ROOT 設成專案的 tests/e2e", file=sys.stderr)
        return 1
    data = collect(e2e, groups, sites, rules, ov.get("site_both_label"), files, cfg["coverage"]["header"])
    if not groups:
        print("[overview] 參數檔沒設 overview.groups：依資料夾名第一段自動分組（要自訂分組就在 overview.groups 設 {資料夾名或前綴: 分組名}）")
    if rules is None:
        print("[overview] 參數檔沒設 overview.site_rules：站別直接取 COVERAGE.md「站別：」行寫的站名（去掉括號與埠號；"
              "要合併別名或以埠號判斷，在 overview.site_rules 設 [{label, regex}]）")
        vague = []
        # 只看真正收進報告的資料夾：collect() 略過的（指到 e2e 根目錄以外、沒有情境表）不再打開
        used = {row["d"] for row in data}
        for d, p in files:
            if d not in used:
                continue
            with open(p, encoding="utf-8-sig") as fh:
                if site_line_unrecognized(fh.read()):
                    vague.append(d)
        if vague:
            print("[overview] 「站別：」行是說明文字、認不出站名，標成「未標」（%d）：%s——改寫成「站別：<站名>＋<站名>」"
                  "或設 overview.site_rules" % (len(vague), "、".join(vague)))
    stamp = "快照 " + datetime.date.today().isoformat()
    html = render(data, title, stamp, (cfg.get("catalog") or {}).get("file") or "CATALOG.md")
    os.makedirs(os.path.dirname(os.path.abspath(out)), exist_ok=True)
    tmp = out + ".tmp-%d" % os.getpid()
    with open(tmp, "w", encoding="utf-8", newline="") as fh:
        fh.write(html)
    os.replace(tmp, out)
    s = summarize(data)
    print("[overview] 資料夾 %d／情境 %d（已覆蓋 %d、部分 %d、未覆蓋 %d、不適用 %d）"
          % (s["folders"], s["items"], s["pass"], s["warn"], s["fail"], s["other"]))
    # 與彙整用同一份檔案清單（檔名讀 coverage.file、資料夾依 coverage 設定），不另外掃目錄
    listed = {f["d"] for f in data}
    no_table = sorted(d for d, _p in files if d not in listed)
    if no_table:
        print("[overview] 有 %s 但沒有可解析情境表的資料夾（%d）：%s"
              % (cfg["coverage"]["file"], len(no_table), "、".join(no_table)))
    print("[overview] 已產出：%s" % os.path.abspath(out))
    if ov.get("artifact_url"):
        print("[overview] 發佈目標（overview.artifact_url）：%s" % ov["artifact_url"])
    else:
        print("[overview] 尚無 overview.artifact_url：發佈成 Artifact 後把網址寫回 tests/e2e/qa-webwright.json")
    if want_json:
        print(json.dumps(s, ensure_ascii=False))
    return 0


TEMPLATE = r'''<!doctype html>
<html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>__TITLE__</title>
<style>
:root{
  --ground:#fbfbfc; --panel:#ffffff; --panel-2:#f4f5f8; --line:#dfe2ea; --line-soft:#eaecf2;
  --ink:#171a21; --ink-2:#4a5163; --ink-3:#8b93a7;
  --accent:#3d6ea8; --accent-soft:#e8eff7;
  --ok:#3f8f5f; --ok-bg:#e9f3ec; --warn:#b8862f; --warn-bg:#f7f0e0; --bad:#a8443c; --bad-bg:#f8eae9;
  --mono:"IBM Plex Mono",ui-monospace,Menlo,Consolas,monospace;
  --sans:"IBM Plex Sans",-apple-system,"Segoe UI","Noto Sans TC",sans-serif;
}
@media (prefers-color-scheme:dark){:root:not([data-theme="light"]){
  --ground:#0f1115; --panel:#161a21; --panel-2:#1c212a; --line:#2a303b; --line-soft:#232833;
  --ink:#e7eaf0; --ink-2:#a8b0c0; --ink-3:#798296;
  --accent:#6fa3dc; --accent-soft:#1b2735;
  --ok:#6cbf8a; --ok-bg:#16281d; --warn:#d8a852; --warn-bg:#2b2418; --bad:#d97a72; --bad-bg:#2c1c1b;
}}
:root[data-theme="dark"]{
  --ground:#0f1115; --panel:#161a21; --panel-2:#1c212a; --line:#2a303b; --line-soft:#232833;
  --ink:#e7eaf0; --ink-2:#a8b0c0; --ink-3:#798296;
  --accent:#6fa3dc; --accent-soft:#1b2735;
  --ok:#6cbf8a; --ok-bg:#16281d; --warn:#d8a852; --warn-bg:#2b2418; --bad:#d97a72; --bad-bg:#2c1c1b;
}
*{box-sizing:border-box}
body{margin:0;background:var(--ground);color:var(--ink);font-family:var(--sans);font-size:14px;line-height:1.55}
.wrap{max-width:1240px;margin:0 auto;padding:28px 16px 64px}
header.top{display:flex;flex-wrap:wrap;align-items:baseline;gap:10px 16px;padding-bottom:16px;border-bottom:2px solid var(--ink)}
h1{font-size:23px;font-weight:700;letter-spacing:-.01em;margin:0}
.sub{color:var(--ink-2);font-size:13px}
.stamp{margin-left:auto;font-family:var(--mono);font-size:11.5px;color:var(--ink-3);letter-spacing:.02em}
.kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(128px,1fr));gap:1px;background:var(--line);border:1px solid var(--line);margin:20px 0 0}
.kpi{background:var(--panel);padding:13px 15px}
.kpi .n{font-family:var(--mono);font-size:25px;font-weight:500;letter-spacing:-.02em;font-variant-numeric:tabular-nums}
.kpi .l{font-size:11.5px;color:var(--ink-3);letter-spacing:.04em;text-transform:uppercase;margin-top:3px}
.kpi.ok .n{color:var(--ok)} .kpi.warn .n{color:var(--warn)} .kpi.bad .n{color:var(--bad)}
.controls{position:sticky;top:0;z-index:20;background:var(--ground);padding:14px 0 12px;margin-top:18px;border-bottom:1px solid var(--line);display:flex;flex-wrap:wrap;gap:8px;align-items:center}
input[type=search]{flex:1 1 260px;min-width:0;padding:8px 11px;border:1px solid var(--line);background:var(--panel);color:var(--ink);font:inherit;border-radius:3px}
input[type=search]:focus{outline:2px solid var(--accent);outline-offset:-1px}
.chip{padding:5px 11px;border:1px solid var(--line);background:var(--panel);color:var(--ink-2);font-size:12.5px;cursor:pointer;border-radius:2px;font-family:inherit}
.chip[aria-pressed=true]{background:var(--accent);border-color:var(--accent);color:#fff}
.chip:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.hint{font-size:12px;color:var(--ink-3);margin:10px 0 0}
.grp{margin-top:26px}
.grp>h2{font-size:12px;letter-spacing:.09em;text-transform:uppercase;color:var(--ink-3);margin:0 0 8px;font-weight:600}
details.fold{border:1px solid var(--line);background:var(--panel);margin-bottom:-1px}
details.fold>summary{list-style:none;cursor:pointer;padding:10px 14px;display:flex;gap:10px;align-items:baseline}
details.fold>summary::-webkit-details-marker{display:none}
details.fold>summary:focus-visible{outline:2px solid var(--accent);outline-offset:-2px}
.fname{font-family:var(--mono);font-size:13px;font-weight:500;word-break:break-all}
.fdesc{color:var(--ink-2);font-size:12.5px;flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.tallies{display:flex;gap:5px;font-family:var(--mono);font-size:11.5px;font-variant-numeric:tabular-nums;flex:none}
.t{padding:1px 6px;border-radius:2px}
.t.ok{background:var(--ok-bg);color:var(--ok)} .t.warn{background:var(--warn-bg);color:var(--warn)} .t.bad{background:var(--bad-bg);color:var(--bad)}
.site{font-size:11px;color:var(--ink-3);border:1px solid var(--line);padding:0 5px;border-radius:2px;flex:none}
.rows{border-top:1px solid var(--line-soft)}
.row{display:grid;grid-template-columns:8px 1fr;gap:10px;padding:9px 14px 9px 10px;border-bottom:1px solid var(--line-soft)}
.row:last-child{border-bottom:none}
.bar{width:3px;border-radius:2px;margin-top:3px;height:calc(100% - 6px)}
.bar.ok{background:var(--ok)} .bar.warn{background:var(--warn)} .bar.bad{background:var(--bad)} .bar.other{background:var(--ink-3)}
.sc{font-size:13.5px;overflow-wrap:anywhere}
.fn{font-family:var(--mono);font-size:11.5px;color:var(--accent);margin-top:3px;word-break:break-all}
.note{font-size:12px;color:var(--ink-3);margin-top:3px;overflow-wrap:anywhere}
.meta{padding:8px 14px;background:var(--panel-2);font-size:11.5px;color:var(--ink-3);font-family:var(--mono);border-bottom:1px solid var(--line-soft);overflow-wrap:anywhere}
.empty{padding:30px;text-align:center;color:var(--ink-3)}
mark{background:var(--accent-soft);color:inherit;padding:0 1px}
footer{margin-top:34px;padding-top:14px;border-top:1px solid var(--line);font-size:12px;color:var(--ink-3)}
footer code{font-family:var(--mono);font-size:11.5px}
@media (max-width:640px){.stamp{margin-left:0;width:100%}.fdesc{display:none}}
</style>
</head><body>
<div class="wrap">
<header class="top">
  <h1>__TITLE__</h1>
  <span class="sub">每一列＝一個測試案例在幹嘛；標記是 COVERAGE.md 的覆蓋狀態，不是當次執行結果</span>
  <span class="stamp" id="stamp">__STAMP__</span>
</header>

<div class="kpis">
  <div class="kpi"><div class="n" id="k-total">—</div><div class="l">情境總數</div></div>
  <div class="kpi ok"><div class="n" id="k-ok">—</div><div class="l">已覆蓋 ✅</div></div>
  <div class="kpi warn"><div class="n" id="k-warn">—</div><div class="l">部分 / xfail / skip ⚠️</div></div>
  <div class="kpi bad"><div class="n" id="k-bad">—</div><div class="l">未覆蓋 ❌</div></div>
  <div class="kpi"><div class="n" id="k-other">—</div><div class="l">不適用 / 退役</div></div>
  <div class="kpi"><div class="n" id="k-folder">—</div><div class="l">模組資料夾</div></div>
</div>

<div class="controls">
  <input type="search" id="q" placeholder="搜情境、測試函式、模組名⋯⋯" autocomplete="off">
  <button class="chip" id="c-all" data-k="all" aria-pressed="true">全部</button>
  <button class="chip" data-k="pass" aria-pressed="false">已覆蓋</button>
  <button class="chip" data-k="warn" aria-pressed="false">部分/xfail/skip</button>
  <button class="chip" data-k="fail" aria-pressed="false">未覆蓋</button>
  <button class="chip" data-k="other" aria-pressed="false">不適用/退役</button>
  <button class="chip" id="expand">全部展開</button>
  <button class="chip" id="collapse">全部收合</button>
</div>
<p class="hint" id="hint"></p>

<div id="out"></div>

<footer>
  情境正本＝各資料夾 <code>COVERAGE.md</code>（人寫）；索引 <code>__CATALOG__</code> 由 <code>tools/gen_catalog.py</code> 生成、禁手改；執行事實在 <code>.runs/results.sqlite</code>。
  本頁是那 __NFILES__ 份 COVERAGE.md 的彙整快照，不是即時查詢。
</footer>
</div>

<script>
const DATA = __DATA__;
const KLABEL = {pass:'ok', warn:'warn', fail:'bad', other:'other'};
let filter = 'all', kw = '';

const norm = s => (s||'').toLowerCase();
function esc(s){return (s||'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));}
function hl(s){
  const e = esc(s);
  if(!kw) return e;
  const hay = e.toLowerCase();
  const needle = kw.toLowerCase();
  if(!needle || hay.indexOf(needle) < 0) return e;
  let out = "", from = 0, at;
  while((at = hay.indexOf(needle, from)) >= 0){
    out += e.slice(from, at) + "<mark>" + e.slice(at, at + needle.length) + "</mark>";
    from = at + needle.length;
  }
  return out + e.slice(from);
}

function matches(it, folder){
  if(filter!=='all' && it[2]!==filter) return false;
  if(!kw) return true;
  const hay = norm(it[0]+' '+it[1]+' '+it[3]+' '+folder.d+' '+folder.e+' '+folder.g);
  return hay.includes(kw);
}

function render(){
  const out = document.getElementById('out');
  const groups = {};
  let shown = 0, foldersShown = 0;
  for(const f of DATA){
    const items = f.i.filter(it=>matches(it,f));
    if(!items.length) continue;
    shown += items.length; foldersShown++;
    (groups[f.g] = groups[f.g] || []).push([f, items]);
  }
  const order = Object.keys(groups).sort((a,b)=>{
    const n = (g)=>groups[g].reduce((s,[,it])=>s+it.length,0);
    return n(b)-n(a) || a.localeCompare(b,'zh-Hant');
  });
  if(!order.length){ out.innerHTML = '<p class="empty">沒有符合的情境。換個關鍵字試試。</p>'; document.getElementById('hint').textContent=''; return; }

  let html = '';
  for(const g of order){
    const n = groups[g].reduce((s,[,it])=>s+it.length,0);
    html += '<section class="grp"><h2>'+esc(g)+' · '+n+' 條</h2>';
    for(const [f, items] of groups[g]){
      const c = {pass:0,warn:0,fail:0,other:0};
      f.i.forEach(it=>c[it[2]]++);
      const open = (kw || filter!=='all') ? ' open' : '';
      html += '<details class="fold"'+open+'><summary>';
      html += '<span class="fname">'+hl(f.d)+'/</span>';
      html += '<span class="fdesc">'+hl(f.e||'—')+'</span>';
      html += '<span class="site">'+esc(f.s)+'</span><span class="tallies">';
      if(c.pass) html += '<span class="t ok">'+c.pass+'</span>';
      if(c.warn) html += '<span class="t warn">'+c.warn+'</span>';
      if(c.fail) html += '<span class="t bad">'+c.fail+'</span>';
      html += '</span></summary>';
      if(f.m) html += '<div class="meta">'+esc(f.m)+'</div>';
      html += '<div class="rows">';
      for(const it of items){
        html += '<div class="row"><span class="bar '+KLABEL[it[2]]+'"></span><div>';
        html += '<div class="sc">'+hl(it[0])+'</div>';
        if(it[1]) html += '<div class="fn">'+hl(it[1])+'</div>';
        if(it[3] && it[3].length>2) html += '<div class="note">'+hl(it[3])+'</div>';
        html += '</div></div>';
      }
      html += '</div></details>';
    }
    html += '</section>';
  }
  out.innerHTML = html;
  document.getElementById('hint').textContent = '顯示 '+shown+' 條情境，分佈於 '+foldersShown+' 個模組。';
}

function boot(){
  let t=0,o=0,w=0,b=0;
  for(const f of DATA) for(const it of f.i){ t++; if(it[2]==='pass')o++; else if(it[2]==='warn')w++; else if(it[2]==='fail')b++; }
  document.getElementById('k-total').textContent=t;
  document.getElementById('k-ok').textContent=o;
  document.getElementById('k-warn').textContent=w;
  document.getElementById('k-bad').textContent=b;
  document.getElementById('k-other').textContent=t-o-w-b;
  document.getElementById('k-folder').textContent=DATA.length;
  render();
}

document.getElementById('q').addEventListener('input', e=>{ kw = norm(e.target.value.trim()); render(); });
document.querySelectorAll('.chip[data-k]').forEach(btn=>{
  btn.addEventListener('click', ()=>{
    document.querySelectorAll('.chip[data-k]').forEach(b=>b.setAttribute('aria-pressed','false'));
    btn.setAttribute('aria-pressed','true');
    filter = btn.dataset.k; render();
  });
});
document.getElementById('expand').addEventListener('click',()=>document.querySelectorAll('details.fold').forEach(d=>d.open=true));
document.getElementById('collapse').addEventListener('click',()=>document.querySelectorAll('details.fold').forEach(d=>d.open=false));
boot();
</script>
</body></html>
'''


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
