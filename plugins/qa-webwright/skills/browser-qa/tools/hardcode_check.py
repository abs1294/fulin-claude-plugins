"""測試資產硬編檢查：掃出「換一個庫、換一顆 token、清空業務資料就死」的測試。

用法（於 tests/e2e 下）：
    python tools/hardcode_check.py all
    python tools/hardcode_check.py <folder|.>
    python tools/hardcode_check.py all --md <路徑>       # 另輸出逐檔違規清單 markdown（全量）
    python tools/hardcode_check.py all --review-db       # G 類覆核狀態寫進 .runs/results.sqlite（衍生總表）
    python tools/hardcode_check.py <folder> --baseline   # 只擋 baseline 以外的新增（接閘用）
    python tools/hardcode_check.py all --write-baseline --why "<清掉了什麼>"
    python tools/hardcode_check.py all --write-baseline --why "<判準改了>" --allow-raise

    # 例外類別正本（SCAN-REVIEWED 標籤可用的類別、限制與別名；派工閘與文件都讀這份，不另抄）
    python tools/hardcode_check.py --list-categories
    python tools/hardcode_check.py --list-categories --json

總判準：**換 token、換身分、清空業務資料只留 schema 與字典，測試都要能跑過。**
「宣告一個常數讓大家引用」不算修好——常數仍是寫死，換身分還是要人工同步、還是會漏。

## 類別（專案專屬值一律讀 tests/e2e/qa-webwright.json 的 hardcode 段與頂層鍵）

  A   業務資料列 Id 寫死（HARD）            `ORDER_ID = 1133` → DB 重建即失效（名稱後綴＝hardcode.id_name_suffixes）
  B   外部種子 SQL 依賴（SEED）              明講「要先人工跑 xxx.sql」→ 換機器／換庫就死
  D   業務代碼字面值寫死（VENDOR）           hardcode.code_patterns 描述的代碼格式（沒設＝不檢查）
  E   直接寫入資料表（DBWRITE）              fail-closed：任何 schema、任何表的 INSERT／UPDATE／MERGE／SELECT INTO
                                             （hardcode.write_scope="listed" 時只看 biz_tables）；`.sql` 檔引用視同執行該檔
  E'  直接寫入骨架表（DBWRITE_SKELETON）     skeleton_tables 內的表，放行規則同 E
  E'' 呼叫會寫 DB 的共用函式（HELPER_WRITE） 函式內寫入未全數掛合格標籤 → 呼叫端列 E''-B（HELPER_WRITE_BLOCK）
  F   寫死帳號／信箱（ALIAS）                hardcode.account_rule："structural"（預設，看欄位名與登入呼叫）
                                             ｜"uppercase_alias"（全大寫代號＋語境詞，hardcode.alias_*）
  F'  帳號出現在斷言（ALIAS_ASSERT）
  G   helper 替產品補欄位（AUTOFILL）／G' 已覆核（AUTOFILL_REVIEWED）
  H   借一筆現成的（HBORROW）                fail-closed：任何表的 TOP n／MAX・MIN／OFFSET-FETCH／LIMIT 1／結果取 [0]，
                                             未綁定自造列、查無沒有自種後路（字典／骨架表、系統目錄除外）
  H'  同 H 但在共用層（HBORROW_SHARED）      hardcode.shared_helper_dirs
  H-FB／H-OTHER／H-LOOSE                    無綁定但有查無自種／刻意取別的身分／綁定只是排除條件（參考）
  I   禁用 helper／禁寫表（INVITE_BYPASS）   hardcode.forbidden_helpers／forbidden_write_tables（沒設＝不檢查）
  R   SCAN-REVIEWED 標籤不合格或不生效（REVIEW_TAG_INVALID，參考）

C 類（teardown 還原他人資料，RESTORE）預設退役（hardcode.retire_categories 含 "RESTORE"）：
它靠註解字樣命中，措辭一改就掉，從來不是可機械判定的類別；真正要抓的「以 UPDATE 寫回原值」
本身就是一筆 UPDATE，E／E' 已逐處列出。

## 放行：就地、固定格式、附產品端證據的標籤（唯一放行方式）

    # SCAN-REVIEWED: safe[<類別>] — <為什麼產品入口造不出來> — 證據 <產品端檔>:<行>

  - <類別> 只能是 hardcode.review_categories 列出的代碼（`--list-categories` 印出；增減由使用者裁定）
  - 證據＝產品端檔案 `檔:行`，相對 hardcode.evidence_root（預設 tests/e2e 的上兩層＝專案根）；
    副檔名限 hardcode.evidence_exts，不可指向 hardcode.evidence_forbidden_dirs；工具驗「檔存在、行號不超過檔長」
  - 單行、貼在語句正上方一行、必須是真註解；只管緊接其下的那一條語句（跨行 SQL 算一條）
  - 一個標籤只能罩一張表（語句寫入 ≥2 張不同表時不放行）
  - write_only 類別只放行寫入，同一條語句的 D／F／H 命中不因此放行；各類別的機械限制見 release 欄
  - 整檔豁免、函式 docstring 裡的標籤、`finally:` 內寫入豁免、自由文字 `SCAN-REVIEWED: safe — 理由` 一律不放行
  - G 類另用 `# G-REVIEWED: safe|real — <產品端證據>（YYYY-MM-DD）`（hardcode.g_reviewed_strict=true 時日期必填）
  - 刻意值命名慣例：名稱含 intentional_prefixes 的 A 類不列；假身分前綴 fake_identity_prefixes 開頭的帳號不列

## 阻擋類與升級規則

阻擋類（計入 exit code）：A、B、D、E、E'、F、H、H'、I、E''-B，另加 hardcode.extra_blocking，
扣掉 hardcode.reference_only。參考類升為阻擋類走事件驅動：連續 N 次 `--baseline` 新增 0、
抽驗 15 處零誤判，兩者都成立才加進 extra_blocking。

baseline 為計數式（format 2）：`{"format": 2, "fingerprints": {指紋: 登記處數}}`，同指紋超出登記處數的算新增；
讀到舊的清單格式時每個指紋以 1 處計，`--write-baseline` 轉換時以當下實際處數登記。

（`--probe` 連 DB 實查模式不提供；傳入會明確報錯。）

全乾淨 exit 0；有阻擋類命中 exit 1；參數錯誤／拒寫 baseline／掃描不完整 exit 2。
"""
import argparse
import ast
import os
import re
import sys

try:
    from . import baseline as bl
    from . import qa_config
except ImportError:
    import baseline as bl
    import qa_config

TOOL = "hardcode"

# ---------------- 設定層（configure(cfg) 依參數檔改寫下列模組變數）----------------
#
# 判定函式一律讀模組變數，configure() 在每次掃描前依 tests/e2e/qa-webwright.json 重設。
# 同一個 cfg 物件只設定一次：自測可以在 configure 之後再覆寫個別變數（例：H_LOOSE_PROMOTE）。

E2E_ROOT = qa_config.e2e_root()
WORKSPACE_ROOT = os.path.dirname(os.path.dirname(E2E_ROOT))
_CONFIGURED = None

# 例外類別的 plugin 預設（通用中性範例）；專案以 hardcode.review_categories 整份取代。
# 類別與 release 的鍵名寫錯（拼錯的鍵會被當成沒寫＝不限制）一律回設定錯誤；底線開頭的鍵當註解
_CAT_KEYS = frozenset(("code", "name", "limit", "aliases", "write_only", "decided", "release"))
_RELEASE_KEYS = frozenset(("verbs", "exclude_verbs", "tables", "tables_from", "forbidden_tables", "columns_regex",
                           "insert_select_only"))
#   release（選填）：機械限制。省略＝放行該語句的所有寫入。
#     verbs[]            只放行這些動詞（INSERT／UPDATE／MERGE／SELECT INTO／EXEC-SQL）
#     exclude_verbs[]    這些動詞不放行
#     tables[]           只放行寫入這些表；tables_from="dict_tables" ＝只放行字典表
#     forbidden_tables[] 寫入這些表一律不放行
#     columns_regex      UPDATE 的 SET 欄位必須全部符合（解析不出欄位＝不放行）
#     insert_select_only INSERT 只放行 INSERT … SELECT（複製）形態
DEFAULT_REVIEW_CATEGORIES = [
    {"code": "WORKFLOW", "name": "簽核流程中間狀態",
     "limit": "只由外部簽核系統回呼產生的中間態（送審中、回呼到達順序）；產品端沒有入口造出",
     "aliases": ["簽核系統", "送審鏈", "approval workflow", "workflow callback"], "write_only": False,
     "decided": "plugin 預設"},
    {"code": "UPSTREAM", "name": "上游推送建立",
     "limit": "只由上游系統推送（webhook）產生的資料",
     "aliases": ["webhook", "上游推送", "upstream push"], "write_only": False, "decided": "plugin 預設"},
    {"code": "EXTERNAL", "name": "外部系統 mock",
     "limit": "外部系統回應的 mock，含產品自己的故障注入點",
     "aliases": ["外部主檔", "external master data", "mock master", "故障注入"], "write_only": False,
     "decided": "plugin 預設"},
    {"code": "DIR", "name": "目錄服務的組織與人員",
     "limit": "人員與組織只由目錄服務同步寫入，本系統唯讀",
     "aliases": ["ldap", "目錄服務", "directory service"], "write_only": False, "decided": "plugin 預設"},
    {"code": "TIME", "name": "時間戳釘選",
     "limit": "自種資料、UPDATE 的 SET 子句只改時間欄（欄名以 At／Date／Time／Timestamp 結尾）；"
              "夾帶非時間欄或用 INSERT 造整列不算",
     "aliases": ["時間戳釘選", "時間戳"], "write_only": True, "decided": "plugin 預設",
     "release": {"verbs": ["UPDATE"], "columns_regex": "(?:At|Date|Time|Timestamp)$"}},
    {"code": "BADDATA", "name": "異常資料注入",
     "limit": "只改測試自己走產品入口造出的列，或對自造列複製一筆；INSERT 只放行 INSERT … SELECT（複製）形態",
     "aliases": ["異常資料注入", "異常資料"], "write_only": False, "decided": "plugin 預設",
     "release": {"insert_select_only": True, "exclude_verbs": ["EXEC-SQL"], "forbidden_tables": []}},
    {"code": "DICT", "name": "字典種子",
     "limit": "只寫字典表（hardcode.dict_tables）；限缺才補或測試專用編號區間，不得修改／刪除既有項目",
     "aliases": ["字典種子"], "write_only": True, "decided": "plugin 預設",
     "release": {"tables_from": "dict_tables"}},
]

# 預設值（參數檔 hardcode 段沒寫的鍵用這些；qa_config.DEFAULTS 已有的鍵以那邊為準）
HC_DEFAULTS = {
    "write_scope": "all_tables",          # "all_tables"（fail-closed）｜"listed"（只看 biz_tables）
    "dict_tables": [],
    "evidence_root": "../..",             # 相對 tests/e2e
    "evidence_exts": [".cs", ".ts", ".tsx", ".vue", ".js", ".jsx", ".mjs", ".py", ".java", ".kt", ".go",
                      ".rb", ".php", ".sql"],
    "evidence_forbidden_dirs": ["tests", ".claude", "node_modules"],
    "review_categories": None,            # None＝DEFAULT_REVIEW_CATEGORIES
    "code_patterns": [],
    "account_rule": "structural",
    "alias_regex": r"""["']([A-Z]{2,}\d{0,3})["']""",
    "alias_context": None,                # None＝沿用 hardcode.account_context
    "alias_stop": ["TRUE", "FALSE", "NULL", "ASC", "DESC", "POST", "GET", "PUT", "JSON", "HTTP", "HTTPS",
                   "HTML", "UTF", "SQL", "API", "URL", "OK", "AND", "OR", "NOT", "IN", "IS", "AS", "ON",
                   "BY", "TO"],
    "alias_min_len": 4,
    "g_reviewed_strict": False,
    "retire_categories": ["RESTORE"],
    "reference_only": [],
    "marker_regex": "QA|E2E",
    "identity_columns": [],
    "other_identity_funcs": [],
    "global_singletons": [],
    "cross_identity_helper": None,        # {"name": "...", "module": "helpers.xxx", "require_purpose": true}
    "max_plus_one": True,
    "h_loose_promote": True,
    "helper_scan": True,
    "forbidden_helpers": [],
    "forbidden_write_tables": [],
    "forbidden_release_category": None,   # 禁寫表只允許這個類別＋其機械限制放行（例 "TIME"）
    "fix_hint_lines": None,
}


class HardcodeConfigError(Exception):
    """hardcode 段的新鍵型別或 regex 不合法。"""


# 沒有預設值、直接讀取的 hardcode 鍵（與 HC_DEFAULTS 合起來是全部可用的鍵）
_HC_EXTRA_KEYS = frozenset(("account_context", "dict_hints", "extra_blocking", "id_name_suffixes",
                            "identity_lookup_patterns", "self_seed_patterns", "shared_helper_dirs"))


def _hc(cfg, key):
    hc = cfg.get("hardcode") or {}
    if key in hc and hc[key] is not None:
        return hc[key]
    return HC_DEFAULTS.get(key)


def _rx(value, where, flags=0):
    try:
        return re.compile(value, flags)
    except (re.error, TypeError) as exc:
        raise HardcodeConfigError("`hardcode.%s` 不是合法的 regex：%r（%s）" % (where, value, exc))


def _str_list(cfg, key):
    v = _hc(cfg, key)
    if v is None:
        return []
    if not isinstance(v, list) or not all(isinstance(x, str) for x in v):
        raise HardcodeConfigError("`hardcode.%s` 型別應為 list[str]" % key)
    return v


def _str_items(value, where):
    """巢狀欄位的字串清單（null＝空）；型別不對丟 HardcodeConfigError 並指出欄位。"""
    if value is None:
        return []
    if not isinstance(value, list) or not all(isinstance(x, str) for x in value):
        raise HardcodeConfigError("`hardcode.%s` 型別應為 list[str]，實際是 %r" % (where, value))
    return value


def _alt(words):
    words = [re.escape(w) for w in words if w]
    return "|".join(words)


def configure(cfg):
    """依參數檔設定模組變數。

    個別欄位有明確檢查與錯誤訊息；沒逐一檢查到的欄位寫錯型別（字串寫成數字、清單寫成物件）時，
    設定階段丟出的 TypeError／AttributeError／ValueError 一律轉成 HardcodeConfigError（exit 2），不丟 Traceback。
    """
    try:
        _configure(cfg)
    except HardcodeConfigError:
        raise
    except (TypeError, AttributeError, ValueError, KeyError) as exc:
        import sysconfig
        import traceback
        # 出錯位置取最後一個不在標準函式庫的 frame：錯誤在 re／json 內部丟出時，要指回呼叫它的那一行
        std = os.path.normcase(os.path.realpath(sysconfig.get_paths()["stdlib"])) + os.sep
        frames = traceback.extract_tb(exc.__traceback__)
        tb = next((f for f in reversed(frames)
                   if not os.path.normcase(os.path.realpath(f.filename)).startswith(std)), frames[-1])
        raise HardcodeConfigError("`hardcode` 區段有欄位型別不對（%s：%s）；請對照範例設定檔 qa-webwright.example.json。"
                                  "參數檔確認無誤時，是工具本身的問題，出錯位置 %s:%d"
                                  % (type(exc).__name__, exc, os.path.basename(tb.filename), tb.lineno))


def _configure(cfg):
    """依參數檔設定模組變數。同一個 cfg 物件不重設（自測可在之後覆寫個別變數）。"""
    global _CONFIGURED, E2E_ROOT, WORKSPACE_ROOT, BIZ_ID_RE, DICT_HINT, INTENTIONAL_HINT
    global SKELETON_TABLES, _SKELETON_LOWER, DICT_TABLES, _DICT_LOWER, WRITE_SCOPE, _BIZ_LOWER
    global REVIEW_CATEGORY_SPECS, REVIEW_CATEGORIES, _WRITE_ONLY_CATEGORIES, _CAT_RELEASE
    global _EVIDENCE_EXT, _EVIDENCE_NOT_PRODUCT, CODE_PATTERNS, ACCOUNT_RULE, ALIAS_RE, ALIAS_CTX, ALIAS_STOP
    global ALIAS_MIN_LEN, ALIAS_FAKE_PREFIX, G_REVIEWED_STRICT, _G_ENV_LOOKUP, RETIRED, H_SEED_RE
    global _H_MARKER_RE, _HB_MARKER_VALUE_RE, _HB_IDENTITY_COL_RE, _HB_OTHER_FUNC_RE, GLOBAL_SINGLETON_KEYS
    global CROSS_VENDOR_HELPER, CROSS_VENDOR_MODULE, CROSS_VENDOR_REQUIRE_PURPOSE, MAX_PLUS_ONE, H_LOOSE_PROMOTE
    global HELPER_SCAN, INVITE_BYPASS_RE, INVITE_SQL_RE, INVITE_TABLE_RE, INVITE_RELEASE_CATEGORY, SHARED_DIRS
    global ORDER, LABELS, BLOCKING, FIX_HINT_LINES, _ACCOUNT_RULES, INTENTIONAL_LIST
    if cfg is _CONFIGURED:
        return
    hc = cfg.get("hardcode") or {}
    # 鍵名寫錯（forbiden_write_tables）會被當成沒寫＝那一類檢查靜默關掉；底線開頭的鍵當註解
    bad = sorted(k for k in hc if k not in HC_DEFAULTS and k not in _HC_EXTRA_KEYS and not str(k).startswith("_"))
    if bad:
        raise HardcodeConfigError("`hardcode` 有不認得的鍵 %s（鍵名寫錯會讓那一項設定靜默失效；可用的鍵見 plugin README「專案參數檔」）"
                                  % bad)
    E2E_ROOT = os.path.abspath(cfg.root or qa_config.e2e_root())
    ev_root = _hc(cfg, "evidence_root")
    if not isinstance(ev_root, str):
        raise HardcodeConfigError("`hardcode.evidence_root` 型別應為 str")
    WORKSPACE_ROOT = os.path.normpath(os.path.join(E2E_ROOT, ev_root))

    suffixes = [re.escape(s) for s in hc.get("id_name_suffixes") or [] if s]
    BIZ_ID_RE = re.compile(r"^[ \t]*(_?[A-Z][A-Z0-9_]*(?:%s))[ \t]*(?::[ \t]*[A-Za-z_][\w\[\]., ]*)?=[ \t]*(\d+)"
                           % "|".join(suffixes or ["_ID"]), re.M)
    DICT_HINT = re.compile(_alt(hc.get("dict_hints") or []), re.I) if _alt(hc.get("dict_hints") or []) else None
    INTENTIONAL_LIST = list(cfg.get("intentional_prefixes") or [])
    INTENTIONAL_HINT = qa_config.intentional_regex(cfg)

    SKELETON_TABLES = set(cfg.get("skeleton_tables") or [])
    _SKELETON_LOWER = {t.lower() for t in SKELETON_TABLES}
    DICT_TABLES = set(_str_list(cfg, "dict_tables"))
    _DICT_LOWER = {t.lower() for t in DICT_TABLES}
    WRITE_SCOPE = _hc(cfg, "write_scope")
    if WRITE_SCOPE not in ("all_tables", "listed"):
        raise HardcodeConfigError("`hardcode.write_scope` 只能是 \"all_tables\" 或 \"listed\"")
    _BIZ_LOWER = {t.lower() for t in cfg.get("biz_tables") or []}

    cats = _hc(cfg, "review_categories")
    cats = DEFAULT_REVIEW_CATEGORIES if cats is None else cats
    if not isinstance(cats, list) or not all(isinstance(c, dict) and isinstance(c.get("code"), str) for c in cats):
        raise HardcodeConfigError("`hardcode.review_categories` 型別應為 list[{code, name, …}]")
    specs, release = [], {}
    for c in cats:
        bad = sorted(k for k in c if k not in _CAT_KEYS and not str(k).startswith("_"))
        if bad:
            raise HardcodeConfigError("`hardcode.review_categories[%s]` 有不認得的鍵 %s（可用：%s）"
                                      % (c["code"], bad, "、".join(sorted(_CAT_KEYS))))
        spec = {"code": c["code"], "name": str(c.get("name") or c["code"]), "limit": str(c.get("limit") or ""),
                "aliases": tuple(_str_items(c.get("aliases"), "review_categories[%s].aliases" % c["code"])),
                "write_only": bool(c.get("write_only")),
                "decided": str(c.get("decided") or "")}
        rel = c.get("release")
        if rel is not None:
            if not isinstance(rel, dict):
                raise HardcodeConfigError("`hardcode.review_categories[%s].release` 型別應為物件" % c["code"])
            rw = "review_categories[%s].release." % c["code"]
            bad = sorted(k for k in rel if k not in _RELEASE_KEYS and not str(k).startswith("_"))
            if bad:
                raise HardcodeConfigError("`hardcode.%s` 有不認得的鍵 %s（可用：%s）"
                                          % (rw.rstrip("."), bad, "、".join(sorted(_RELEASE_KEYS))))
            if rel.get("tables_from") not in (None, "dict_tables"):
                raise HardcodeConfigError("`hardcode.%stables_from` 只能是 \"dict_tables\"，實際是 %r"
                                          % (rw, rel.get("tables_from")))
            # 放行條件的型別寫錯不得當成沒設：columns_regex 寫成 ""／0／[] 會讓欄位限制整個消失、放行更多寫入
            cols_rx = rel.get("columns_regex")
            if cols_rx is not None and not (isinstance(cols_rx, str) and cols_rx):
                raise HardcodeConfigError("`hardcode.%scolumns_regex` 要是非空字串（不限制就整個鍵拿掉），實際是 %r"
                                          % (rw, cols_rx))
            # verbs／tables 是「只放行這些」：寫成空陣列不得當成沒設（會變成不限動詞／不限表）
            for lk in ("verbs", "tables"):
                if lk in rel and isinstance(rel[lk], list) and not rel[lk]:
                    raise HardcodeConfigError("`hardcode.%s%s` 至少要列一個值（不限制就整個鍵拿掉）" % (rw, lk))
            iso = rel.get("insert_select_only")
            if iso is not None and not isinstance(iso, bool):
                raise HardcodeConfigError("`hardcode.%sinsert_select_only` 要是 true／false，實際是 %r" % (rw, iso))
            r = {"verbs": {v.upper() for v in _str_items(rel.get("verbs"), rw + "verbs")},
                 "exclude_verbs": {v.upper() for v in _str_items(rel.get("exclude_verbs"), rw + "exclude_verbs")},
                 "tables": {t.lower() for t in _str_items(rel.get("tables"), rw + "tables")},
                 "tables_from": rel.get("tables_from"),
                 "forbidden_tables": {t.lower() for t in _str_items(rel.get("forbidden_tables"),
                                                                      rw + "forbidden_tables")},
                 "columns_regex": _rx(cols_rx, "review_categories[%s].release.columns_regex" % c["code"])
                 if cols_rx else None,
                 "insert_select_only": bool(iso)}
            release[c["code"]] = r
            spec["release"] = rel
        specs.append(spec)
    REVIEW_CATEGORY_SPECS = tuple(specs)
    REVIEW_CATEGORIES = tuple(c["code"] for c in specs)
    _WRITE_ONLY_CATEGORIES = tuple(c["code"] for c in specs if c["write_only"])
    _CAT_RELEASE = release
    _EVIDENCE_EXT = tuple(e.lower() for e in _str_list(cfg, "evidence_exts"))
    _EVIDENCE_NOT_PRODUCT = tuple(_str_list(cfg, "evidence_forbidden_dirs"))

    pats = _hc(cfg, "code_patterns")
    if not isinstance(pats, list) or not all(isinstance(p, dict) and isinstance(p.get("regex"), str) for p in pats):
        raise HardcodeConfigError("`hardcode.code_patterns` 型別應為 list[{name, regex, …}]")
    CODE_PATTERNS = []
    for k, p in enumerate(pats):
        where = "code_patterns[%d]" % k
        CODE_PATTERNS.append({
            "name": p.get("name") or "code",
            "regex": _rx(p["regex"], where + ".regex"),
            "numeric": _rx(p["numeric_regex"], where + ".numeric_regex") if p.get("numeric_regex") else None,
            "context": _rx(p["context_regex"], where + ".context_regex") if p.get("context_regex") else None,
            "fake": _rx(p["fake_regex"], where + ".fake_regex") if p.get("fake_regex") else None,
        })

    ACCOUNT_RULE = _hc(cfg, "account_rule")
    if ACCOUNT_RULE not in ("structural", "uppercase_alias"):
        raise HardcodeConfigError("`hardcode.account_rule` 只能是 \"structural\" 或 \"uppercase_alias\"")
    ALIAS_RE = _rx(_hc(cfg, "alias_regex"), "alias_regex")
    actx = _str_list(cfg, "alias_context") if _hc(cfg, "alias_context") is not None else None
    actx = hc.get("account_context") or [] if actx is None else actx
    ALIAS_CTX = re.compile(_alt(actx), re.I) if _alt(actx) else None
    ALIAS_STOP = {s.upper() for s in _str_list(cfg, "alias_stop")}
    ALIAS_MIN_LEN = _hc(cfg, "alias_min_len")
    if isinstance(ALIAS_MIN_LEN, bool) or not isinstance(ALIAS_MIN_LEN, int) or ALIAS_MIN_LEN < 1:
        raise HardcodeConfigError("`hardcode.alias_min_len` 型別應為正整數，實際是 %r" % (ALIAS_MIN_LEN,))
    fake = _alt(cfg.get("fake_identity_prefixes") or [])
    ALIAS_FAKE_PREFIX = re.compile("^(?:%s)" % fake, re.I) if fake else None
    _ACCOUNT_RULES = AccountRules(cfg) if ACCOUNT_RULE == "structural" else None

    for key in ("g_reviewed_strict", "max_plus_one", "h_loose_promote", "helper_scan"):
        if not isinstance(_hc(cfg, key), bool):
            raise HardcodeConfigError("`hardcode.%s` 要寫 true 或 false，實際是 %r" % (key, _hc(cfg, key)))
    G_REVIEWED_STRICT = bool(_hc(cfg, "g_reviewed_strict"))
    look = [p for p in hc.get("identity_lookup_patterns") or [] if p]
    _G_ENV_LOOKUP = re.compile("|".join(look)) if look else None
    RETIRED = set(_str_list(cfg, "retire_categories"))

    seeds = [p for p in hc.get("self_seed_patterns") or [] if p]
    H_SEED_RE = re.compile("|".join(seeds), re.I) if seeds else None
    marker = _hc(cfg, "marker_regex")
    _rx(marker, "marker_regex")
    _H_MARKER_RE = re.compile(r"=\s*N?'([^']*(?:%s)[^']*)'" % marker)
    _HB_MARKER_VALUE_RE = re.compile(marker)
    idc = _alt(_str_list(cfg, "identity_columns"))
    _HB_IDENTITY_COL_RE = re.compile(idc, re.I) if idc else None
    ofn = _alt(_str_list(cfg, "other_identity_funcs"))
    _HB_OTHER_FUNC_RE = re.compile(ofn, re.I) if ofn else None
    gs = _hc(cfg, "global_singletons")
    if not isinstance(gs, list):
        raise HardcodeConfigError("`hardcode.global_singletons` 型別應為 list[{table, keys, evidence}]")
    keys_out = []
    for k, g in enumerate(gs):
        if not (isinstance(g, dict) and isinstance(g.get("table"), str) and isinstance(g.get("keys"), dict)):
            raise HardcodeConfigError("`hardcode.global_singletons[%d]` 須含 table（str）與 keys（物件）" % k)
        if not str(g.get("evidence") or "").strip():
            raise HardcodeConfigError("`hardcode.global_singletons[%d]` 必須附 evidence（產品端證據行）" % k)
        # 鍵欄位是「哪一列算全域那一列」的判準：空的話該表任何帶 WHERE 的取樣都會被當成全域單例放行
        if not g["keys"]:
            raise HardcodeConfigError("`hardcode.global_singletons[%d].keys` 至少要列一個欄位" % k)
        for col, vals in g["keys"].items():
            if vals is not None and not (isinstance(vals, list) and all(
                    isinstance(v, (str, int)) and not isinstance(v, bool) for v in vals)):
                raise HardcodeConfigError("`hardcode.global_singletons[%d].keys.%s` 型別應為 list[str/int] 或 null，"
                                          "實際是 %r" % (k, col, vals))
        keys_out.append((g["table"], {col: (None if vals is None else {str(v) for v in vals})
                                      for col, vals in g["keys"].items()}, str(g["evidence"])))
    GLOBAL_SINGLETON_KEYS = tuple(keys_out)
    cv = _hc(cfg, "cross_identity_helper")
    if cv is not None and not (isinstance(cv, dict) and isinstance(cv.get("name"), str)
                               and isinstance(cv.get("module"), str)):
        raise HardcodeConfigError("`hardcode.cross_identity_helper` 型別應為 {name, module, require_purpose?}")
    CROSS_VENDOR_HELPER = cv["name"] if cv else None
    CROSS_VENDOR_MODULE = cv["module"] if cv else None
    CROSS_VENDOR_REQUIRE_PURPOSE = bool(cv.get("require_purpose", True)) if cv else True
    MAX_PLUS_ONE = bool(_hc(cfg, "max_plus_one"))
    H_LOOSE_PROMOTE = bool(_hc(cfg, "h_loose_promote"))
    HELPER_SCAN = bool(_hc(cfg, "helper_scan"))
    SHARED_DIRS = [d.strip("/\\") + "/" for d in hc.get("shared_helper_dirs") or [] if d]

    fh = _alt(_str_list(cfg, "forbidden_helpers"))
    INVITE_BYPASS_RE = re.compile(r"\b(%s)\s*\(" % fh) if fh else None
    ft = _alt(_str_list(cfg, "forbidden_write_tables"))
    INVITE_SQL_RE = re.compile(r"\b(INSERT\s+INTO|UPDATE)\s+(?:\[?\w+\]?\.)?\[?(%s)\b" % ft, re.I) if ft else None
    INVITE_TABLE_RE = re.compile(r"^(?:%s)$" % ft, re.I) if ft else None
    INVITE_RELEASE_CATEGORY = _hc(cfg, "forbidden_release_category")

    ORDER = tuple(k for k in _ALL_ORDER if k not in RETIRED)
    LABELS = {k: v for k, v in _ALL_LABELS.items() if k not in RETIRED}
    # 類別名寫錯會被靜默忽略（extra_blocking 拼錯＝該類別維持不擋）→ 設定錯誤
    for key in ("extra_blocking", "retire_categories", "reference_only"):
        bad = [k for k in _str_list(cfg, key) if k not in _ALL_LABELS]
        if bad:
            raise HardcodeConfigError("`hardcode.%s` 有不認得的類別 %s（可用：%s；大小寫要相同）"
                                      % (key, bad, "、".join(_ALL_ORDER)))
    extra = [k for k in _str_list(cfg, "extra_blocking") if k in LABELS]
    demote = set(_str_list(cfg, "reference_only"))
    BLOCKING = tuple(k for k in ORDER if (k in _BASE_BLOCKING or k in extra) and k not in demote)
    hint = _hc(cfg, "fix_hint_lines")
    if hint is not None and not (isinstance(hint, list) and all(isinstance(x, str) for x in hint)):
        raise HardcodeConfigError("`hardcode.fix_hint_lines` 型別應為 list[str]")
    FIX_HINT_LINES = hint

    _sql_file_cache.clear()
    _sql_index_cache.clear()
    _evidence_line_cache.clear()
    _CONFIGURED = cfg


def _is_shared(rel):
    return any(rel.startswith(d) for d in SHARED_DIRS)


def _write_in_scope(table):
    """write_scope="listed" 時只看 biz_tables 與骨架表；預設 fail-closed（全部都看）。"""
    if WRITE_SCOPE == "all_tables":
        return True
    t = (table or "").lower()
    return t in _BIZ_LOWER or t in _SKELETON_LOWER


# 業務資料列 Id、字典提示（configure 重設）
BIZ_ID_RE = re.compile(r"^[ \t]*(_?[A-Z][A-Z0-9_]*_ID)[ \t]*=[ \t]*(\d+)", re.M)
DICT_HINT = None
INTENTIONAL_HINT = None
INTENTIONAL_LIST = []

# B 類：依賴外部種子 SQL。只認明講人工介入的語句；純檔名引用交給 E 類（`.sql` 檔引用視同執行）。
SEED_RE = re.compile(
    r"先跑[^\n]{0,20}\.sql|人工[^\n]{0,20}\.sql|手動[^\n]{0,20}\.sql|需要?先執行[^\n]{0,20}\.sql"
    r"|請先[^\n]{0,20}\.sql|run\s+[\w./\\-]*\.sql\s+(?:first|before)"
    r"|manually\s+(?:run|execute|apply)[^\n]{0,30}\.sql"
    r"|(?:requires?|needs?)\s+[^\n]{0,30}\.sql\s+(?:to\s+be\s+)?(?:run|applied|loaded)", re.I)
# C 類（未退役時才用）：靠註解字樣命中，只當「值得看一眼」清單
RESTORE_RE = re.compile(
    r"(?:還原|寫回)[^\n]{0,12}原值|還原[^\n]{0,8}既有資料|restore\s+(?:the\s+)?original\s+value"
    r"|write\s+back\s+(?:the\s+)?original", re.I)
RESTORE_EXCLUDE = re.compile(r"還原後|還原前|還原成功|after\s+restor|before\s+restor", re.I)

# D 類：hardcode.code_patterns（configure 重設）
CODE_PATTERNS = []

# ---- E 類：直接寫入 DB ----
#
# fail-closed（全表都要掃，不是白名單）：白名單只把這次的漏洞補起來，下一個新 schema、新表照樣漏。
# 任何 schema、任何表的 INSERT/UPDATE/MERGE/SELECT INTO 都算；唯一降級的是骨架表（另列 E'）。漏列只會多報。
#
# 關鍵字不分大小寫，誤判改由「語句形狀」擋：
#   UPDATE 要在同一條語句內看得到 SET；MERGE 要帶 INTO、schema 或 USING 其一
# 表名限 ASCII 識別字開頭——中文敘述「UPDATE 查無該版時……」不會被當成表名。
# 限定詞最多兩段（`db.dbo.Foo` 也要取到 Foo）；方括號名稱整段取（`[Foo Bar]`）；
# f-string 佔位當表名（`{_BAK}`）；表名藏在變數裡（`"INSERT INTO " + tbl`）記成 `?`。
# 表變數 `@t`、暫存表 `#t` 不算（連線結束即消失）。
_NAME = r"(?:\[[^\]\n]+\]|\{[^}\n]+\}|[A-Za-z_]\w*)"
_WRITE_SCHEMA = r"((?:" + _NAME + r"\s*\.\s*){1,2})?"
_WRITE_IDENT = r"(" + _NAME + r")"
# `TOP (n)` 是 T-SQL 合法寫法（`UPDATE TOP (1) dbo.X SET ...`），不跳過就會把「TOP」當成表名。
_WRITE_TOP = r"(?:TOP\s*\(?\s*\d+\s*\)?\s*(?:PERCENT\s+)?)?"
INSERT_RE = re.compile(r"\bINSERT\s+" + _WRITE_TOP + r"(INTO\b\s*)?" + _WRITE_SCHEMA + _WRITE_IDENT + "?", re.I)
UPDATE_RE = re.compile(r"\bUPDATE\s+" + _WRITE_TOP + _WRITE_SCHEMA + _WRITE_IDENT + "?", re.I)
MERGE_RE = re.compile(r"\bMERGE\s+" + _WRITE_TOP + r"(INTO\b\s*)?" + _WRITE_SCHEMA + _WRITE_IDENT + "?", re.I)
# SELECT 與 INTO 之間不可隔著 FROM／WHERE 或另一個語句的動詞（那個 INTO 就不屬於這個 SELECT）。
# `#tmp` 暫存表不是識別字、本來就不會命中（連線結束即消失，不算寫入）。
SELECT_INTO_RE = re.compile(
    r"\bSELECT\b(?:(?!\b(?:FROM|WHERE|INSERT|UPDATE|DELETE|MERGE|SELECT)\b)[^;])*?\bINTO\s+"
    + _WRITE_SCHEMA + _WRITE_IDENT, re.I)
_SET_RE = re.compile(r"\bSET\b", re.I)
_USING_RE = re.compile(r"\bUSING\b", re.I)
# SQL Server 的 UPDATE-with-alias：`UPDATE SHPR SET ... FROM dbo.XXX SHPR WHERE ...`。
# UPDATE 後面是別名，真正的表在 FROM／JOIN 子句、且後面要接回同一個別名才算——
# 只找「後面第一個 FROM」會撞到 SET 子查詢裡的 FROM，把無關的表當成被寫入的表。
_ALIAS_SOURCE_TMPL = (r"\b(?:FROM|JOIN)\s+" + _WRITE_SCHEMA + _WRITE_IDENT
                      + r"\s+(?:AS\s+)?__ALIAS__\b")   # 用字串替換而非 .format：限定詞的 {1,2} 會撞到 format 大括號


def _table_in_var(text, pos):
    """動詞後面取不到表名時，表名是不是串接進來的變數（`+ tbl`、`% tbl`）。"""
    return text[pos:].lstrip()[:1] in ("+", "%")


def _tname(s):
    """表名去掉方括號（`[Foo Bar]` → `Foo Bar`）；取不到表名回 `?`。"""
    return s[1:-1] if s and s.startswith("[") and s.endswith("]") else (s or "?")


def _write_window(lines, i, n):
    """第 i 行（0-based）起往下 n 行，去掉引號後併成一句（SQL 常拆成多行字串）。"""
    return re.sub(r"[\"']", " ", " ".join(x.strip() for x in lines[i: i + n]))


def _set_clause_columns(text, pos):
    """pos 之後第一個 SET 子句被賦值的欄位名（去掉別名前綴與方括號）；解析不出任一欄回 None。

    子句到 WHERE／FROM／OUTPUT／`;` 為止，逗號只在最外層切（`ISNULL(a, b)` 不切）。
    """
    m = _SET_RE.search(text, pos)
    if not m:
        return None
    end = re.search(r"\b(?:WHERE|FROM|OUTPUT)\b|;", text[m.end():], re.I)
    body = text[m.end(): m.end() + end.start()] if end else text[m.end():]
    parts, depth, cur = [], 0, []
    for ch in body:
        depth += (ch == "(") - (ch == ")")
        if ch == "," and depth == 0:
            parts.append("".join(cur))
            cur = []
        else:
            cur.append(ch)
    parts.append("".join(cur))
    cols = []
    for p in parts:
        cm = re.match(r"\s*(?:[A-Za-z_]\w*\s*\.\s*)?\[?([A-Za-z_]\w*)\]?\s*=", p)
        if not cm:
            return None
        cols.append(cm.group(1))
    return cols


def _is_url_segment(text, start, end):
    """動詞是 URL／API 路徑的一段（`Contract/update`、`/update/x`）：不是 SQL。"""
    return (start > 0 and text[start - 1] == "/") or text[end: end + 1] == "/"


# INSERT 的資料來源形態：表名之後第一個 VALUES／SELECT／EXEC（OUTPUT 子句會出現在 VALUES 之前，略過不看）。
# `VALUES ((SELECT …))` 先遇到 VALUES，仍算 VALUES。
_INSERT_FORM_RE = re.compile(r"\b(VALUES|SELECT|EXEC(?:UTE)?)\b", re.I)


def _find_writes(ctx, i):
    """第 i 行起點的寫入語句（見 _find_writes_from）。本行有行尾註解時，保留註解（行尾註解寫 SQL 照列）與
    去掉註解（拆開的 SQL 第一段帶說明：`"INSERT INTO "  # 說明` 接下一行的表名）各判一次，結果合併。"""
    found = _find_writes_from(ctx, i, _write_window(ctx.lines, i, 1))
    if ctx.code is not None and ctx.code[i] != ctx.lines[i]:
        for w in _find_writes_from(ctx, i, _write_window(ctx.code, i, 1)):
            if w not in found:
                found.append(w)
    return found


def _find_writes_from(ctx, i, head):
    """第 i 行（0-based）的 DB 寫入語句，回傳 [(動詞, 表名, 第三欄), ...]；UPDATE 別名會解回真正的表。

    第三欄：UPDATE＝SET 欄位（解析不出為 None）；INSERT＝資料來源形態 `VALUES`／`SELECT`／`EXEC`
    （語句內找不到為 None，BADDATA 判定時視同不放行）；其餘動詞為 None。

    命中行（保留行尾註解：行尾註解寫 SQL 照列）接上同一條語句的續行一起比對，
    只收起點落在本行的命中。續行去掉註解——續行中間的 `# … FROM X …` 不可提供表名或 SET。
    語句範圍取語法樹的整條語句，另外至少往下看 4 行：SQL 分幾個語句拼（`sql += "SET …"`）時
    SET 不在同一條語句裡，只看語句會漏。
    """
    code = ctx.code
    _, e = _stmt_range(ctx, i)
    near = head + " " + _write_window(code, i + 1, max(e, i + 4) - i)
    far = head + " " + _write_window(code, i + 1, max(e, i + 30) - i)
    found = []
    for m in INSERT_RE.finditer(near):
        if m.start() >= len(head):
            break
        if _is_url_segment(near, m.start(), m.start() + 6):
            continue
        has_into, table = m.group(1), m.group(3)
        if not table and not (has_into and _table_in_var(near, m.end())):
            continue                     # `INSERT 一筆` 這類中文敘述、`INSERT INTO @ids` 表變數
        form = _INSERT_FORM_RE.search(near, m.end())
        found.append(("INSERT", _tname(table), form.group(1).upper() if form else None))
    for m in MERGE_RE.finditer(near):
        if m.start() >= len(head):
            break
        has_into, schema, table = m.group(1), m.group(2), m.group(3)
        if not (has_into or schema or _USING_RE.search(near, m.end())):
            continue
        if not table and not _table_in_var(near, m.end()):
            continue
        found.append(("MERGE", _tname(table), None))
    for m in SELECT_INTO_RE.finditer(near):
        if m.start() >= len(head):
            break
        found.append(("SELECT INTO", _tname(m.group(2)), None))
    for m in UPDATE_RE.finditer(near):
        if m.start() >= len(head):
            break
        if _is_url_segment(near, m.start(), m.start() + 6):
            continue                     # `wait_for("Contract/update")`：API 路徑不是 SQL
        schema, table = m.group(1), m.group(2)
        if table and table.upper() == "SET":
            table = None
        if not table and not _table_in_var(near, m.end()):
            continue                     # 不是 `UPDATE " + tbl + " SET` 這種表名在變數裡的寫法
        if not _SET_RE.search(near, m.end()):
            continue                     # 同一條語句沒有 SET＝不是 UPDATE 語句
        if table and not schema:
            src = re.search(_ALIAS_SOURCE_TMPL.replace("__ALIAS__", re.escape(_tname(table))),
                            far[m.end():], re.I)
            if src:
                table = src.group(2)     # 別名 → FROM／JOIN 裡的真正表名
        found.append(("UPDATE", _tname(table), _set_clause_columns(near, m.end())))
    return found


# ---- .py 執行的 .sql 檔（2026-09-29 加）----
#
# `subprocess.run(["sqlcmd", …, "-i", "orders_seed.sql"])` 這種寫法，.py 裡沒有任何 INSERT 字樣，
# 真正的 INSERT 在那支 .sql 裡——E 類只掃 .py 字串，整支看不見
# （來源專案實證：一支 seed helper 整支寫入都在 .sql 裡）。
# 判準（寧可錯殺）：.py 程式碼裡（註解、docstring 除外）任何以 `.sql` 結尾的字串常值，
#   - 解得到檔案 → 視同執行該檔：檔內每一筆 INSERT／UPDATE／MERGE／SELECT INTO 以 E／E' 同一套判準
#     歸屬到引用它的那一行；放行只認那一行所屬語句正上方的合格標籤（TIME／DICT 照樣逐筆看限制）。
#     不追究它是 `sqlcmd -i`、讀檔內容後 execute、還是先存成常數再傳——路徑常值出現就算。
#   - 解不到檔案、但同一條語句看得到 sqlcmd／`-i` → 列 `EXEC-SQL <常值>`（動態組路徑、檔案不在
#     e2e 底下時無法確認寫了什麼，照列不放過）。
# 解析順序：相對 .py 所在目錄 → E2E_ROOT → WORKSPACE_ROOT → 全 e2e 同檔名（`os.path.join(E2E_ROOT,
# "seed_sql", "x.sql")` 只有檔名是常值）。
_SQL_FILE_LIT_RE = re.compile(r"""["']([^"'\n]*?\.sql)["']""", re.I)
_SQL_EXEC_HINT_RE = re.compile(r"\bsqlcmd\b|[\"']-i[\"']", re.I)
# 一行開頭是這些關鍵字就是新語句的開始（SET 不算：UPDATE 的 SET 子句常獨立一行）
_SQL_STMT_START_RE = re.compile(
    r"^\s*(?:INSERT|UPDATE|MERGE|DELETE|SELECT|IF|ELSE|DECLARE|WITH|BEGIN|END|GO|EXEC|EXECUTE|PRINT"
    r"|CREATE|DROP|ALTER|TRUNCATE|WHILE|RETURN)\b", re.I)
_sql_file_cache = {}


def _sql_file_writes(path):
    """一支 .sql 檔內的寫入 → [(動詞, 表名, SET 欄位或 None, 行號)]；讀不到回 None。"""
    from types import SimpleNamespace
    if path in _sql_file_cache:
        return _sql_file_cache[path]
    try:
        text = open(path, encoding="utf-8-sig", errors="replace").read()
    except OSError:
        _sql_file_cache[path] = None
        return None
    # 去字串常值內容（N'…update x set…' 不是語句）、區塊註解（保留換行以對得回行號）、行註解
    text = re.sub(r"N?'(?:[^']|'')*'", "''", text)
    text = re.sub(r"/\*.*?\*/", lambda m: "\n" * m.group(0).count("\n"), text, flags=re.S)
    lines = [re.sub(r"--.*", "", ln) for ln in text.splitlines()]
    n = len(lines)
    starts = [k for k, ln in enumerate(lines) if _SQL_STMT_START_RE.match(ln)] + [n]
    spans = [None] * n
    for a, b in zip(starts, starts[1:]):
        for k in range(a, b):
            spans[k] = (a, b - 1, None)
    fake = SimpleNamespace(lines=lines, code=lines, spans=spans)
    found = []
    for k in range(n):
        for verb, table, cols in _find_writes(fake, k):
            found.append((verb, table, cols, k + 1))
    _sql_file_cache[path] = found
    return found


def _resolve_sql_file(ctx, lit):
    """.sql 路徑常值 → 解得到的絕對路徑清單（可能多支同名）。"""
    base = os.path.dirname(getattr(ctx, "path", "") or "")
    for root in (base, E2E_ROOT, WORKSPACE_ROOT):
        if root:
            p = os.path.normpath(os.path.join(root, lit))
            if os.path.isfile(p):
                return [p]
    name = os.path.basename(lit.replace("\\", "/")).lower()
    return list(_sql_file_index().get(name, ()))


_sql_index_cache = {}


def _sql_file_index():
    """E2E_ROOT 底下所有 .sql → {小寫檔名: [絕對路徑…]}；整輪只走一次目錄。"""
    if E2E_ROOT not in _sql_index_cache:
        idx = {}
        for dirpath, dirnames, filenames in os.walk(E2E_ROOT):
            dirnames[:] = [d for d in dirnames if d not in _E2_SKIP_DIRS and d != "node_modules"]
            for fn in filenames:
                if fn.lower().endswith(".sql"):
                    idx.setdefault(fn.lower(), []).append(os.path.join(dirpath, fn))
        _sql_index_cache[E2E_ROOT] = idx
    return _sql_index_cache[E2E_ROOT]


def _find_sql_file_writes(ctx, i):
    """第 i 行（0-based）引用的 .sql 檔所含寫入 → [(動詞, 表名, SET 欄位或 None, 顯示用來源)]。"""
    code = ctx.code[i] if ctx.code is not None and i < len(ctx.code) else ctx.lines[i]
    found = []
    for m in _SQL_FILE_LIT_RE.finditer(code):
        lit = m.group(1)
        paths = _resolve_sql_file(ctx, lit) if "{" not in lit else []
        if not paths:
            s, e = _stmt_range(ctx, i)
            if _SQL_EXEC_HINT_RE.search(" ".join(ctx.lines[s: e + 1])):
                found.append(("EXEC-SQL", lit, None, lit))
            continue
        for p in paths:
            where = os.path.relpath(p, E2E_ROOT).replace("\\", "/")
            for verb, table, cols, ln in _sql_file_writes(p) or ():
                found.append((verb, table, cols, f"{where}:{ln}"))
    return found




# 骨架表（skeleton_tables）：寫入另列 E'；字典表（hardcode.dict_tables）：H 讀取合規、DICT 類標籤只放行寫入它們。
# 兩份清單都由 configure 從參數檔重設；表名比對不分大小寫（SQL Server 的 dbo.users 與 dbo.Users 是同一張）。
SKELETON_TABLES = set()
_SKELETON_LOWER = set()
DICT_TABLES = set()
_DICT_LOWER = set()
WRITE_SCOPE = "all_tables"
_BIZ_LOWER = set()


def _is_skeleton(table):
    return (table or "").lower() in _SKELETON_LOWER


def _is_dict_table(table):
    return (table or "").lower() in _DICT_LOWER


# ---- I 類：禁用 helper 名稱＋禁寫表（不允許例外）----
#
# 產品有入口卻被測試用舊 helper 或直接 SQL 繞過、且使用者明令「不允許」的資料（例：邀請網址），
# 以 hardcode.forbidden_helpers（函式名）與 hardcode.forbidden_write_tables（表名）列出。
# 放行只認 hardcode.forbidden_release_category 指定的類別標籤、且該筆寫入符合那個類別的機械限制
# （例："TIME"＝只改時間欄的 UPDATE）；其他類別的標籤、helper 呼叫、INSERT 一律不放行。
INVITE_BYPASS_RE = None
INVITE_SQL_RE = None
INVITE_TABLE_RE = None
INVITE_RELEASE_CATEGORY = None

# ---- F 類（account_rule="uppercase_alias"）：全大寫代號＋語境詞 ----
ALIAS_RE = re.compile(r"""["']([A-Z]{2,}\d{0,3})["']""")
ALIAS_CTX = None
ALIAS_STOP = set()
ALIAS_MIN_LEN = 4
# 測試自造的假身分前綴（fake_identity_prefixes）＝刻意值，不列
ALIAS_FAKE_PREFIX = None
ACCOUNT_RULE = "structural"
_ACCOUNT_RULES = None
# 斷言期望值（mock 固定值居多）另列一級，不與「當輸入用」混為一談
ASSERT_CTX = re.compile(r"\bassert\b|==\s*[\"']|!=\s*[\"']")

DOC_DELIM_RE = re.compile(r'"""' + r"|'''")


def docstring_flags(lines):
    """標出每一行是否位於 docstring 內（三引號配對，粗略但足夠）。

    A~C 類沒有這層，於是「說明為什麼不可以寫死某個代碼」的註解本身
    會被算成一處違規——指標被自己的說明文字灌水。
    """
    in_doc = False
    delim = None
    flags = []
    for line in lines:
        started_inside = in_doc
        idx = 0
        while True:
            if not in_doc:
                m = DOC_DELIM_RE.search(line[idx:])
                if not m:
                    break
                delim = m.group(0)
                in_doc = True
                idx += m.end()
                started_inside = True
            else:
                pos = line.find(delim, idx)
                if pos < 0:
                    break
                in_doc = False
                idx = pos + 3
        flags.append(started_inside or in_doc)
    return flags


def prose_flags(src, lines):
    """標出每一行是否屬於「說明文字」：docstring，或單獨成句、沒被任何程式用到的字串。

    2026-09-29 加。docstring_flags 把**所有**三引號字串都當成 docstring，
    於是 `execute(f\"\"\"UPDATE dbo.Orders SET ...\"\"\")` 這種真的在跑的 SQL 整段被跳過
    （來源專案實測 6 行）。
    改用語法樹判定：只有「單獨一個字串的陳述句」才是說明文字，
    傳給函式、指派給變數的三引號字串都是程式的一部分，照常掃。
    檔案解析失敗（語法錯誤）時退回 docstring_flags，寧可沿用舊判準也不整檔跳過。
    """
    import ast
    try:
        tree = ast.parse(src)
    except SyntaxError:
        return docstring_flags(lines)
    flags = [False] * len(lines)
    for node in ast.walk(tree):
        if (isinstance(node, ast.Expr) and isinstance(node.value, ast.Constant)
                and isinstance(node.value.value, str)):
            for ln in range(node.lineno - 1, min(node.end_lineno, len(lines))):
                flags[ln] = True
    return flags


# ---- 放行標籤（固定格式，取代整檔豁免與自由文字 SCAN-REVIEWED）----
#
# 原則：寧可錯殺不可放過。工具認不出的寫法一律列違規；要放行只能靠
# 「就地、格式固定、附產品端證據」的標籤。工具只驗格式與證據檔，不猜理由語意（語意由 code review 把關）。
#
#     # SCAN-REVIEWED: safe[<類別>] — <為什麼產品入口造不出來> — 證據 <產品端檔>:<行>
#
#   - [ ] 只能是 hardcode.review_categories 列出的代碼（`--list-categories` 印出）
#   - 證據＝產品端檔案的 `檔:行`，相對 hardcode.evidence_root；副檔名限 hardcode.evidence_exts；
#     工具驗「檔存在、行號不超過檔長」
#   - 單行；只管緊接其下的那一條語句（跨行 SQL 語句算一條）。隔一行、標在語句中間、理由寫成多行都不生效
#   - D／E／E'／F／H 與 E'' 的函式判定共用這一套；G 類的 G-REVIEWED 另計
#
# 廢除的舊判準：整檔豁免（自清＋理由段提到外部系統關鍵字就整檔放行）、往上找同函式較早的標籤、
# 函式 docstring 裡的標籤、理由關鍵字比對、D／F 有標籤就放行不看類別。
REVIEW_CATEGORY_SPECS = ()
REVIEW_CATEGORIES = ()
_WRITE_ONLY_CATEGORIES = ()
_CAT_RELEASE = {}


def list_categories(as_json=False):
    """印出例外類別正本（--list-categories）；派工閘與文件執行時讀這份，不另抄。"""
    src = "tests/e2e/qa-webwright.json hardcode.review_categories" if _CONFIGURED is not None \
        and (_CONFIGURED.get("hardcode") or {}).get("review_categories") is not None \
        else "qa-webwright plugin 預設（tools/hardcode_check.py DEFAULT_REVIEW_CATEGORIES）"
    if as_json:
        import json
        data = {"source": src,
                "dict_tables": sorted(DICT_TABLES),
                "categories": [dict(c, aliases=list(c["aliases"])) for c in REVIEW_CATEGORY_SPECS]}
        print(json.dumps(data, ensure_ascii=False, indent=2))
        return 0
    print("例外類別正本（%s；增減只能由使用者裁定）" % src)
    print("標籤格式：# SCAN-REVIEWED: safe[<代碼>] — <理由> — 證據 <產品端檔:行>（單行，只管緊接其下那條語句）")
    for c in REVIEW_CATEGORY_SPECS:
        scope = "只放行寫入" if c["write_only"] else "寫入與 D／F／H 命中皆放行"
        print("\n  %-8s%s（%s；%s）" % (c["code"], c["name"], c["decided"], scope))
        print("          限制：%s" % c["limit"])
        print("          別名：%s" % "、".join(c["aliases"]))
    print("\n  字典表（DICT 類只放行寫入這些表）：%s" % ("、".join(sorted(DICT_TABLES)) or "（未設定）"))
    return 0


_TAG_HEAD_RE = re.compile(r"#\s*SCAN-REVIEWED\b")
_TAG_RE = re.compile(
    r"^#\s*SCAN-REVIEWED:\s*safe\[([^\]]*)\]\s+—\s+(.*?)\s+—\s+證據\s+(\S+):(\d+)\s*$")
_EVIDENCE_EXT = (".cs", ".ts", ".vue", ".js")
# 證據要指向產品端：測試、制度層、第三方套件裡的檔案不算
_EVIDENCE_NOT_PRODUCT = ("tests", ".claude", "node_modules")
_evidence_line_cache = {}


def _evidence_line_count(rel_path):
    """證據檔（相對 evidence_root）的行數；不存在回 None。"""
    path = os.path.join(WORKSPACE_ROOT, *rel_path.split("/"))
    if path not in _evidence_line_cache:
        try:
            with open(path, "rb") as fh:
                _evidence_line_cache[path] = len(fh.read().splitlines())
        except OSError:
            _evidence_line_cache[path] = None
    return _evidence_line_cache[path]


def _evidence_forbidden(parts):
    """路徑段落是否落在測試／制度層／第三方套件：大小寫不分（Windows、macOS 預設檔案系統上 Tests 就是 tests）。"""
    low = [p.lower() for p in parts]
    return bool(low) and (low[0] in {d.lower() for d in _EVIDENCE_NOT_PRODUCT} or "node_modules" in low)


def _evidence_real_problem(rel_path):
    """證據檔的實際位置（跟著 symlink／junction 走到底）也要在專案根內、且不在測試／制度層／第三方套件：
    只看字面路徑時，專案裡一個連到外面或連到 tests 的連結就能當成產品端證據。合格回 None，否則回原因。"""
    root = os.path.realpath(WORKSPACE_ROOT)
    real = os.path.realpath(os.path.join(WORKSPACE_ROOT, *rel_path.split("/")))
    try:
        inside = os.path.commonpath([os.path.normcase(root), os.path.normcase(real)]) == os.path.normcase(root)
    except ValueError:          # 不同磁碟
        inside = False
    if not inside:
        return "證據檔實際位置在專案根之外（經由連結）：%s" % rel_path
    parts = os.path.relpath(real, root).replace("\\", "/").split("/")
    if _evidence_forbidden(parts):
        return "證據檔實際位置不是產品端（經由連結指向 %s）：%s" % ("/".join(parts), rel_path)
    if not real.lower().endswith(_EVIDENCE_EXT):
        return "證據檔實際不是產品端 %s（經由連結）：%s" % ("/".join(_EVIDENCE_EXT), rel_path)
    return None


def parse_review_tag(text):
    """解析一行放行標籤，回傳 (類別, None) 或 (None, 不合格原因)。"""
    t = text.strip()
    if not t.startswith("#"):
        return None, "標籤須獨立成行（不可寫在程式碼行尾）"
    head = re.match(r"#\s*SCAN-REVIEWED:\s*safe\[([^\]]*)\]", t)
    if not head:
        return None, "非固定格式（舊式自由文字標籤不再放行）"
    if head.group(1) not in REVIEW_CATEGORIES:
        return None, "類別 [%s] 不在 %s 之內" % (head.group(1), "/".join(REVIEW_CATEGORIES) or "（未設定任何類別）")
    m = _TAG_RE.match(t)
    if not m:
        if "證據" not in t:
            return None, "缺證據段（— 證據 <產品端檔:行>）"
        return None, "格式不符（safe[類別] — 理由 — 證據 檔:行，須單行寫完）"
    cat, why, ev, ln = m.groups()
    if not why.strip():
        return None, "缺理由"
    ev = ev.replace("\\", "/")
    parts = ev.split("/")
    if ev.startswith("/") or re.match(r"^[A-Za-z]:", ev) or ".." in parts:
        return None, "證據路徑須相對專案根（evidence_root）：%s" % ev
    if not ev.lower().endswith(_EVIDENCE_EXT):
        return None, "證據須為產品端 %s：%s" % ("/".join(_EVIDENCE_EXT), ev)
    if _evidence_forbidden(parts):
        return None, "證據須為產品端檔案（不可指向 %s）：%s" % ("／".join(_EVIDENCE_NOT_PRODUCT), ev)
    n = _evidence_line_count(ev)
    if n is None:
        return None, "證據檔不存在：%s" % ev
    if not 1 <= int(ln) <= n:
        return None, "證據行號 %s 超出檔長（%d 行）：%s" % (ln, n, ev)
    problem = _evidence_real_problem(ev)
    if problem:
        return None, problem
    return cat, None


def _strip_comments(src, lines):
    """回傳 (每行去掉 `#` 註解後的內容, 含註解的行號集合)。

    以 tokenize 判斷，字串裡的 `#` 不受影響。解析失敗回 (原行, None)——None 表示無從判斷哪些行是真註解。
    """
    import io
    import tokenize
    code = list(lines)
    comments = set()
    try:
        for tok in tokenize.generate_tokens(io.StringIO(src).readline):
            if tok.type == tokenize.COMMENT:
                r, c = tok.start
                if r - 1 < len(code):
                    code[r - 1] = code[r - 1][:c]
                    comments.add(r - 1)
    except (tokenize.TokenError, SyntaxError):
        return list(lines), None
    return code, comments


def _stmt_spans(tree, n):
    """每行（0-based）→ 所屬最內層語句的 (起始行, 結束行, 節點)；複合語句只算標頭。解析失敗（tree=None）回 None。"""
    import ast
    if tree is None:
        return None
    nodes = []
    for node in ast.walk(tree):
        if isinstance(node, ast.stmt):
            s, e = node.lineno - 1, node.end_lineno - 1
            body = getattr(node, "body", None)
            if isinstance(body, list) and body and isinstance(body[0], ast.stmt):
                e = max(s, body[0].lineno - 2)
            nodes.append((s, e, node))
    spans = [None] * n
    # 外層先填、內層後蓋：同一行取最內層的語句
    for s, e, node in sorted(nodes, key=lambda x: (x[0], -x[1])):
        for ln in range(s, min(e, n - 1) + 1):
            spans[ln] = (s, e, node)
    return spans


def _py_lines(src):
    """原始碼切成行，只在 \\r\\n、\\r、\\n 斷行（與語法樹、tokenize 的行號一致）。

    str.splitlines() 另會在換頁、NEL、U+2028 等字元斷行，檔內有這些字元時，
    行號會跟語法樹對不上，說明文字旗標、語句範圍、呼叫位置全部錯位。
    """
    lines = re.split(r"\r\n|\r|\n", src)
    if lines and lines[-1] == "":
        lines.pop()
    return lines


def _file_ctx(src):
    """一個檔案的掃描脈絡：原始行、去註解行、註解行、語句範圍、說明文字旗標。"""
    import ast
    from types import SimpleNamespace
    lines = _py_lines(src)
    code, comments = _strip_comments(src, lines)
    try:
        tree = ast.parse(src)
    except SyntaxError:
        tree = None
    defs = [d for d in ast.walk(tree) if isinstance(d, (ast.FunctionDef, ast.AsyncFunctionDef))]         if tree is not None else []
    return SimpleNamespace(src=src, lines=lines, code=code, comment_lines=comments, tree=tree, defs=defs,
                           spans=_stmt_spans(tree, len(lines)), flags=prose_flags(src, lines),
                           seed_literals=None, local_seed_funcs=None)


def _stmt_range(ctx, i):
    """第 i 行（0-based）所屬語句的 (起始行, 結束行)；語法樹沒涵蓋（解析失敗、裝飾器行）時只算本行。"""
    sp = ctx.spans[i] if ctx.spans and i < len(ctx.spans) else None
    return (sp[0], sp[1]) if sp else (i, i)


def _review_tag(ctx, i):
    """第 i 行所屬語句正上方那一行的合格標籤類別；沒有、不合格、不是註解、或涵蓋多張表都回 None。"""
    s, _ = _stmt_range(ctx, i)
    k = s - 1
    if k < 0 or not _TAG_HEAD_RE.search(ctx.lines[k]):
        return None
    if ctx.comment_lines is not None and k not in ctx.comment_lines:
        return None                       # 字串裡的字樣，不是註解
    if _tag_scope_too_wide(ctx, s):
        return None                       # 一個標籤罩多張表／多個寫入動詞：不放行（見 _tag_scope_too_wide）
    return parse_review_tag(ctx.lines[k])[0]


# ---- 標籤涵蓋範圍（2026-10-01 加；impl-perm 第二判準稽核抓到的漏網）----
#
# 一個標籤掛在一條 `execute(...)` 上，那條語句同時 INSERT Orders＋OrderItems＋
# Shipments 三張表，理由只論證了其中一張，整條照樣放行。標籤的理由是逐表論證的，
# 一條語句寫多張表時，工具分不出理由涵蓋了哪幾張。
# 判準：被標註的語句寫入 ≥2 張不同的表（INSERT／UPDATE／MERGE／SELECT INTO／DELETE 都算寫入），
# 該標籤不放行任何命中、列 R 類。同一張表上的多個動詞（upsert、先刪再種、同表插兩列）不列：
# 要擋的是「理由只論證 A 表，卻把 B 表一起放行」，同一張表理由一樣成立。
# 修法：拆成一表一條語句、一表一個標籤。
# 計入：語句內各行的寫入（含引用的 .sql 檔，見 _find_sql_file_writes）與 DELETE；表變數、#暫存表、URL 路徑段不算。
_DELETE_RE = re.compile(r"\bDELETE\s+" + _WRITE_TOP + r"(?:FROM\s+)?" + _WRITE_SCHEMA + _WRITE_IDENT, re.I)


def _statement_writes(ctx, s):
    """從第 s 行起的那條語句：[(動詞, 表名)]，含 DELETE 與引用的 .sql 檔。"""
    _, e = _stmt_range(ctx, s)
    found = []
    for k in range(s, min(e, len(ctx.lines) - 1) + 1):
        found += [(v, t) for v, t, _ in _find_writes(ctx, k)]
        found += [(v, t) for v, t, _, _ in _find_sql_file_writes(ctx, k)]
    text = _write_window(ctx.code if ctx.code is not None else ctx.lines, s, e - s + 1)
    for m in _DELETE_RE.finditer(text):
        if not _is_url_segment(text, m.start(), m.start() + 6):
            found.append(("DELETE", _tname(m.group(2))))
    return found


def _tag_scope_too_wide(ctx, s):
    """被標註語句（起點 s）寫入 ≥2 張不同的表時，回傳說明字串；否則 None。"""
    cache = getattr(ctx, "_scope_cache", None)
    if cache is None:
        cache = ctx._scope_cache = {}
    if s not in cache:
        writes = _statement_writes(ctx, s)
        tables = sorted({t.lower() for _, t in writes})
        cache[s] = None
        if len(tables) >= 2:
            shown = "、".join(f"{v} {t}" for v, t in writes)
            cache[s] = f"標籤涵蓋範圍大於一張表（{len(tables)} 張表：{shown}）；拆成一表一條語句、一表一個標籤"
    return cache[s]


def _tag_releases_write(cat, verb, table, cols):
    """標籤類別 cat 放不放行這一筆寫入（機械限制見 hardcode.review_categories[].release）。"""
    if not cat:
        return False
    spec = _CAT_RELEASE.get(cat)
    if not spec:
        return True
    t = (table or "").lower()
    if t in spec["forbidden_tables"]:
        return False
    if spec["verbs"] and verb not in spec["verbs"]:
        return False
    if verb in spec["exclude_verbs"]:
        return False
    if spec["tables"] and t not in spec["tables"]:
        return False
    if spec["tables_from"] == "dict_tables" and not _is_dict_table(table):
        return False
    if spec["columns_regex"] is not None:
        if not (isinstance(cols, list) and cols and all(spec["columns_regex"].search(c) for c in cols)):
            return False
    if spec["insert_select_only"] and verb == "INSERT" and cols != "SELECT":
        return False
    return True


def _tag_releases_other(cat):
    """D／F／H 這類非寫入命中：write_only 類別只管寫入，不放行。"""
    return bool(cat) and cat not in _WRITE_ONLY_CATEGORIES


def _scan_review_tags(rel, ctx, hits):
    """列出不合格或不生效的標籤（參考類）：命中照列之外，告訴寫的人這個標籤為什麼沒放行。"""
    for k, line in enumerate(ctx.lines):
        if not _TAG_HEAD_RE.search(line):
            continue
        if ctx.comment_lines is not None and k not in ctx.comment_lines:
            continue
        cat, reason = parse_review_tag(line)
        if cat and ctx.spans is not None:
            nxt = k + 1
            if nxt >= len(ctx.lines) or not ctx.spans[nxt] or ctx.spans[nxt][0] != nxt:
                reason = "下一行不是語句開頭（隔行、多行標籤、標在語句中間都不生效）"
            else:
                reason = _tag_scope_too_wide(ctx, nxt)
        if reason:
            hits["REVIEW_TAG_INVALID"].append((rel, k + 1, reason, line.strip()[:120]))


# ---- G 類：helper 自動補齊產品欄位（遮蔽缺陷）----
#
# helper 在參數省略時自動補一個「產品在那條路徑上不會填的欄位」，等於改了產品的輸入：
# 打了產品端點但自己補參數，只是借用端點，會遮蔽「產品不填該欄位」的缺陷。
# 三條全中才命中：
#   ① `if <name> is None:` 後接 `<name> = ...`（自動補齊形態）
#   ② 補的值來自環境反查（hardcode.identity_lookup_patterns），不是字面值
#   ③ 該識別字在同檔出現於 DB 欄位／API payload 語境
# G 是參考清單不是判決：真違規要看「產品端有沒有哪條路徑不填它」。
# 覆核過的在 `if x is None:` 前一行留註記（正本是程式碼註解，--review-db 只產衍生總表）：
#     # G-REVIEWED: safe — [JsonIgnore] 被丟棄，Controller 從 token 灌入（2026-09-09）
# 格式：`G-REVIEWED: <safe|real> — <產品端證據>（<日期>）`；hardcode.g_reviewed_strict=true 時缺理由或日期
# 列「覆核註記格式錯誤」且不放行，預設只要有 `G-REVIEWED: safe|real` 字樣即算已覆核。
_G_AUTOFILL_RE = re.compile(
    r"^([ \t]*)if (\w+) is None:[^\n]*\n((?:\1[ \t]+[^\n]*\n)+)", re.M)
_G_ENV_LOOKUP = None
G_REVIEWED_STRICT = False


def _g_field_context(src, name):
    """③ 該識別字是否出現在 DB 欄位／API payload 語境（SQL 欄位清單、SQL 參數插值、dict key）。"""
    pats = [
        re.compile(r"INSERT[^;]{0,400}" + re.escape(name), re.I | re.S),
        re.compile(r"UPDATE[^;]{0,400}" + re.escape(name), re.I | re.S),
        re.compile(r"[\"\']" + re.escape(name) + r"[\"\']\s*:"),      # {"owner": ...}
        re.compile(r"\b" + re.escape(name) + r"\s*=\s*[\"\']?\{"),   # f-string 插值進 SQL
    ]
    return any(p.search(src) for p in pats)


_G_REVIEWED_RE = re.compile(r"#\s*G-REVIEWED:\s*(safe|real)\b[^\n]*", re.I)
_G_REVIEWED_STRICT_RE = re.compile(
    r"#\s*G-REVIEWED:\s*(safe|real)\s*[—–-]+\s*(\S.{3,}?)\s*[（(]\s*(\d{4}-\d{2}-\d{2})\s*[）)]", re.I)
_G_ANY_RE = re.compile(r"#\s*G-REVIEWED\b", re.I)


def _g_reviewed_above(lines, idx):
    """該行往上找覆核註記（跳過空行、連續註解），回傳 (合格註記文字或 None, 格式錯的註記或 None)。"""
    bad = None
    for k in range(idx - 1, -1, -1):
        t = lines[k].strip()
        if not t:
            continue
        if not t.startswith("#"):
            break                  # 撞到程式碼＝上面沒有屬於這處的註記
        m = _G_REVIEWED_RE.search(t)
        if m and (not G_REVIEWED_STRICT or _G_REVIEWED_STRICT_RE.search(t)):
            return m.group(0), None
        if G_REVIEWED_STRICT and _G_ANY_RE.search(t) and bad is None:
            bad = t
    return None, bad


def scan_autofill(rel, src, hits):
    """G 類掃描：整檔（非逐行），因為要看 if 區塊的多行結構。"""
    if _G_ENV_LOOKUP is None:
        return
    lines = _py_lines(src)
    flags = None
    for m in _G_AUTOFILL_RE.finditer(src if src.endswith("\n") else src + "\n"):
        name, body = m.group(2), m.group(3)
        if not _G_ENV_LOOKUP.search(body):
            continue                       # ② 純字面值＝測試輸入，不算
        if not _g_field_context(src, name):
            continue                       # ③ 沒進 DB／payload，不算
        line = src[: m.start()].count("\n") + 1
        if flags is None:
            flags = prose_flags(src, lines)
        if line - 1 < len(flags) and flags[line - 1]:
            continue                       # 說明文字裡的範例
        note, bad = _g_reviewed_above(lines, line - 1)
        if note:
            hits["AUTOFILL_REVIEWED"].append((rel, line, name, note[:120]))
            continue
        if bad:
            hits["REVIEW_MALFORMED"].append((rel, line, "AUTOFILL:%s" % name, bad[:120]))
        hits["AUTOFILL"].append((rel, line, name, body.strip().splitlines()[-1][:100]))


# ---- H 類：borrow pattern（「借一筆現成的」——滿庫有效、空庫直接死）----
#
# 2026-09-11 新增。病灶：這種寫法**滿足既有所有判準的字面**——不寫死 Id、
# 換 token 換 companyid 真的會過——卻在空庫死，而且四種失敗樣態都不指向根因：
#   int('') -> ValueError（訊息指向型別轉換）／要求 DB 本來就有 >=8 筆／
#   子查詢回 NULL 靜默寫入（之後某個必填檢查才炸）／pytest.skip（測試安靜消失）
# 實測坐實掃描器對它完全盲：注入探針後阻擋類總數一字不動、exit 0。
#
# 三階段（正解是階段 3）：
#   1 寫死 Id = 88                      滿庫可能失效、空庫死
#   2 SELECT TOP 1 ... WHERE <情境條件>  滿庫過、**空庫死**（最容易被誤認已修好）
#   3 挑不到就走產品入口自種              都過
#
# 2026-09-29 擴大為「任何未綁定自造列的 SELECT 取樣」（原本只認 TOP 1，借一批看不到）：
#   TOP n（任何 n，含 `TOP (@n)`、`TOP {n}`）／select 清單含 MAX(…)、MIN(…)／OFFSET … ROWS、FETCH FIRST|NEXT
#   ／查詢結果取 `[0]`（語法樹判定，見 _scan_borrow_index0）
H_TOP_RE = re.compile(r"\bTOP\s*(?:\(\s*[^()\n]{1,40}\)|\d+|\{[^}\n]{1,40}\})", re.I)
_H_MAXMIN_RE = re.compile(r"\b(?:MAX|MIN)\s*\(", re.I)
# LIMIT n（SQLite／MySQL／PostgreSQL 的取樣寫法）與 OFFSET-FETCH 同一層判斷
_H_OFFSET_RE = re.compile(r"\bOFFSET\s+\S+\s+ROWS?\b|\bFETCH\s+(?:FIRST|NEXT)\b"
                          r"|\bLIMIT\s+(?:\d+|\?|%s|:\w+|\{[^}\n]{1,40}\})", re.I)
# 取 [0] 時不算取樣的聚合：COUNT／SUM／AVG 恆回一列，問的是「有幾筆／總和」不是「借哪一筆」
_H_AGG_ONLY_RE = re.compile(r"^\s*(?:DISTINCT\s+)?(?:COUNT|COUNT_BIG|SUM|AVG)\s*\(", re.I)
_SELECT_RE = re.compile(r"\bSELECT\b", re.I)
# 2026-09-29 改 fail-closed（與 E 類同一次，全表都要掃）：
# 原本 schema 必填且只認少數幾個、表名只認業務表名單，於是 `FROM [OrderApprovals]`
# 這種沒寫 schema 的借用連名單內的表都看不到（實測 6 處）。現在任何表都算，
# 只排除骨架表與 DICT_TABLES（讀字典合規，判準 c）。group(2)＝表名。
H_FROM_RE = re.compile(r"\bFROM\s+" + _WRITE_SCHEMA + _WRITE_IDENT, re.I)
# 系統目錄（sys.indexes、INFORMATION_SCHEMA.COLUMNS）：查的是 schema 不是業務資料，不算借用
_H_CATALOG_SCHEMAS = {"sys", "information_schema"}


def _h_exempt_table(m, table):
    """FROM 命中的表是字典／骨架表或系統目錄：查了合規。"""
    schema = (m.group(1) or "").split(".")[-2:-1]
    schema = schema[0].strip(" []").lower() if schema else ""
    return _is_skeleton(table) or _is_dict_table(table) or schema in _H_CATALOG_SCHEMAS
_H_DEFINED_RE = re.compile(r"\b(?:FROM|JOIN|APPLY)\s+" + _WRITE_SCHEMA + _WRITE_IDENT
                           + r"(?:\s+(?:AS\s+)?([A-Za-z_]\w*))?", re.I)
_H_QUALIFIED_RE = re.compile(r"\b([A-Za-z_]\w*)\s*\.\s*[\[A-Za-z_]")
# 子查詢開括號前面可以是什麼：SQL 關鍵字或運算子（空字串＝括號在字串開頭，無從判斷，當 SQL）。
# 關鍵字限大寫（2026-09-29）：不分大小寫時 Python 的 `set(`、`in (` 會被當成 SQL 括號而判成綁定外層列；
# 小寫 SQL 由寫作規則禁止，工具照列。
_H_SQL_BEFORE_PAREN_RE = re.compile(
    r"^(?:|APPLY|EXISTS|IN|JOIN|FROM|AS|ON|AND|OR|NOT|SELECT|WHERE|WHEN|THEN|ELSE|SET|,|=|<|>|<=|>=|<>|\(|\+|-)$")
_H_STMT_MAX = 20


def _multiline_string_ends(lines):
    """跨行字串（三引號）每一行 → 該字串結束的行（0-based）。解析失敗回空表（退回逐行判斷）。"""
    import ast
    try:
        tree = ast.parse("\n".join(lines))
    except SyntaxError:
        return {}
    ends = {}
    for node in ast.walk(tree):
        if isinstance(node, (ast.Constant, ast.JoinedStr)) and node.end_lineno > node.lineno \
                and (isinstance(node, ast.JoinedStr) or isinstance(node.value, str)):
            for ln in range(node.lineno - 1, node.end_lineno):
                ends.setdefault(ln, node.end_lineno - 1)
    return ends


# SQL 字串之後的下一個 Python 語句（SQL 續行不會以這些開頭）
_H_PY_STMT_RE = re.compile(
    r"^\s*(?:for|if|elif|else|return|raise|assert|with|def|class|try|except|finally|while|yield"
    r"|print)\b|^\s*[A-Za-z_][\w.]*(?:\s*,\s*[A-Za-z_]\w*)*\s*=\s*[^=\s]"
    r"|^\s*\)\s*(?:\.\w+\(.*)?$|^\s*$")


def _h_resolve_cte(name, text, hops=3):
    """表名若是同一段 SQL 裡的 CTE（`WITH u AS (...)`），追回它實際讀的表。

    只看 CTE 名稱會把「借一筆聯絡人 email」誤記成借了一張叫 u 的表。追不到就回原名。
    """
    for _ in range(hops):
        m = re.search(r"(?:\bWITH|,)\s*\[?" + re.escape(name) + r"\]?\s+AS\s*\(", text, re.I)
        if not m:
            return name
        # 取 CTE 本體**最外層**的 FROM——本體裡 `EXISTS (SELECT 1 FROM X ...)` 的 FROM 不是它讀的主表
        depth, top = 1, None
        for f in H_FROM_RE.finditer(text, m.end()):
            seg = text[m.end(): f.start()]
            depth = 1 + seg.count("(") - seg.count(")")
            if depth <= 0:
                break                     # 已走出 CTE 本體
            if depth == 1:
                top = f
                break
        if not top:
            return name
        name = _tname(top.group(2))
    return name


def _h_correlated_subquery(before, after):
    """TOP 1 若在 `( SELECT TOP 1 ...)` 子查詢裡、且子查詢引用了外層的別名，就是綁定外層那一列。

    例：`OUTER APPLY (SELECT TOP 1 H2.Status FROM Approvals H2 WHERE H2.OrderId = PR.OrderId …)`
    ——PR 是外層查詢的別名，這是「取外層每一列對應的那筆」，不是從庫裡隨便借一筆，
    與 H_BOUND_RE 的「讀回自造列」同性質。沒引用外層別名的子查詢照樣算借用。
    """
    # 只取括號前**緊鄰**的單字或單一符號：`o.Id, (`、`Id=(`、`ISNULL((` 取到的是 `,`、`=`、`(`，
    # 取整串非空白會變成 `o.Id,`、`ISNULL(` 而認不出是 SQL
    sub = re.search(r"([A-Za-z_]+|[=<>,+\-(]|)\s*\(\s*SELECT\s+(?:DISTINCT\s+)?$", before.rstrip() + " ", re.I)
    if not sub:
        return False
    # 括號前要是 SQL 的東西（APPLY／EXISTS／IN／= …）才是子查詢。
    # `sql.query_scalar_list(\n "SELECT TOP 1 …"` 去掉引號後也長成 `( SELECT`，
    # 但那是 Python 呼叫的括號——不擋的話外層任何別名都會被誤判成「綁定外層列」而放行。
    if not _H_SQL_BEFORE_PAREN_RE.match(sub.group(1)):
        return False
    depth, body = 1, []
    for ch in after:
        depth += (ch == "(") - (ch == ")")
        if depth == 0:
            break
        body.append(ch)
    body = "".join(body)
    defined, schemas = set(), set()
    for m in _H_DEFINED_RE.finditer(body):
        defined.add(_tname(m.group(2)).lower())
        if m.group(3):
            defined.add(m.group(3).lower())
        if m.group(1):
            schemas.update(p.strip(" []").lower() for p in m.group(1).split(".") if p.strip(" []"))
    # 衍生表／APPLY 的別名：`CROSS APPLY (SELECT …) cnt`、`JOIN (SELECT …) d` 的 cnt、d 也是子查詢自己定義的
    defined.update(a.lower() for a in re.findall(r"\)\s*(?:AS\s+)?([A-Za-z_]\w*)", body, re.I))
    for m in _H_QUALIFIED_RE.finditer(body):
        p = m.group(1).lower()
        if p not in defined and p not in schemas:
            return True
    return False
# 綁定變數＝讀回「自己剛造的那一列」，合規。
#
# 三種形式都要認（2026-09-11 抽驗 15 處抓到 3 處假陽性後補齊）：
#   1. f-string 的 {var}          —— ⚠ **變數名可能全大寫**（模組層常數如 {ORDER_CODE}）。
#      原本寫 [a-z_] 只認小寫，害兩支寫法正確的測試被誤報。
#   2. 字串串接 " + var + "       —— `"… WHERE CaseRef=" + "'" + case_no + "'"` 有綁定但沒有 {}，
#      原本完全看不到（來源專案一支測試因此被誤報）。
#   3. 參數化的 %s / .format()
#
# 2026-09-29 收緊（寧可錯殺不可放過）：
#   - 串接一律限小寫變數：`" + ORDER_CLAUSE + "` 接的是常數，不是綁定
#   - 逐行比對，不跨行拼接：SQL 字串結束後下一行才 `+ 變數` 的寫法不算綁定（寫作規則禁止，工具照列）
#   - 比對的是去掉註解的程式碼：續行中間的 `# … {x} …` 註解不可冒充綁定
#   - 標記字面值（WHERE Remark='…QA…'）另由 _h_marker_bound 判：同檔的自種動作要真的用到它
_H_BOUND_INLINE = (
    r"\{[A-Za-z_][A-Za-z0-9_]*[^}]*\}"      # f-string，大小寫都認
    r"|%s|%\([A-Za-z_]\w*\)s"               # 參數化
    r"|(?<![\w?])\?(?![\w?])|(?<![:\w]):[A-Za-z_]\w*|\$\d+"   # DB-API 佔位（? ／ :name ／ $1）
    r"|\.format\s*\("                       # .format()
)
H_BOUND_RE = re.compile(
    _H_BOUND_INLINE
    + r"|\+\s*(?:[a-z]|_[a-z])\w*\s*\+"    # 字串串接： " + var + "
    r"|\+\s*str\s*\(\s*(?:[a-z]|_[a-z])"  # " + str(x)
    # 比較式後接變數： = N'" + order_code.replace(...) + "'。要求接在 = 後、且是小寫變數——
    # `" + ORDER_CLAUSE`、`= " + CONST_TAIL` 這種接常數的不是綁定
    r"|=\s*N?'?\s*[\"']\s*\+\s*(?:[a-z]|_[a-z])"
)
_H_BOUND_INLINE_RE = re.compile(_H_BOUND_INLINE)


def _h_bound(stmt_lines):
    """逐行判綁定。以 `+` 開頭的續行＝SQL 字串已結束、下一行才串接：串接形式不算，只認該行字串自己的佔位。"""
    return any((_H_BOUND_INLINE_RE if x.startswith("+") else H_BOUND_RE).search(x) for x in stmt_lines)


# 測試自造列的標記字面值：WHERE CaseRef='QAMARK-CASE-REJ'（與 ALIAS_FAKE_PREFIX 同一套命名慣例）。
# 原本字面含 QA／E2E 就算綁定，於是 `WHERE Remark='QA'` 這種別人也會寫的值照樣過關。
_H_MARKER_RE = re.compile(r"=\s*N?'([^']*(?:QA|E2E)[^']*)'")
# 自種訊號＝查無就走產品入口造一筆（階段 3）。
H_SEED_RE = None   # hardcode.self_seed_patterns（configure 重設）


def _is_seed_call(node, local=()):
    """ast.Call 是不是走產品入口的自種動作：名稱比對 H_SEED_RE，或呼叫同檔裡會自種的函式（local）。"""
    import ast
    if isinstance(node.func, ast.Name) and node.func.id in local:
        return True
    try:
        name = ast.unparse(node.func)
    except (AttributeError, ValueError, TypeError):
        return False
    return bool(H_SEED_RE is not None and H_SEED_RE.search(name + "("))


def _has_seed_call(nodes, local=()):
    import ast
    return any(isinstance(n, ast.Call) and _is_seed_call(n, local)
               for root in nodes for n in ast.walk(root))


def _h_local_seed_funcs(ctx):
    """同檔頂層函式中（直接或經同檔其他函式）會走產品入口自種的：`return _seed_minimal_order()` 這種包一層的。"""
    import ast
    if ctx.local_seed_funcs is not None:
        return ctx.local_seed_funcs
    found = set()
    tops = [d for d in (ctx.tree.body if ctx.tree is not None else [])
            if isinstance(d, (ast.FunctionDef, ast.AsyncFunctionDef))]
    changed = True
    while changed:
        changed = False
        for d in tops:
            if d.name not in found and _has_seed_call(d.body, found):
                found.add(d.name)
                changed = True
    ctx.local_seed_funcs = found
    return found


def _h_seed_literals(ctx):
    """同檔自種動作用到的字串字面值（直接寫在呼叫裡，或以同檔常數名稱傳入）。"""
    import ast
    if ctx.seed_literals is not None:
        return ctx.seed_literals
    lits = set()
    if ctx.tree is not None:
        consts = {}
        for node in ast.walk(ctx.tree):
            if isinstance(node, ast.Assign) and isinstance(node.value, ast.Constant) \
                    and isinstance(node.value.value, str):
                for t in node.targets:
                    if isinstance(t, ast.Name):
                        consts.setdefault(t.id, set()).add(node.value.value)
        for node in ast.walk(ctx.tree):
            if isinstance(node, ast.Call) and _is_seed_call(node):
                for sub in ast.walk(node):
                    if isinstance(sub, ast.Constant) and isinstance(sub.value, str):
                        lits.add(sub.value)
                    elif isinstance(sub, ast.Name) and sub.id in consts:
                        lits |= consts[sub.id]
    ctx.seed_literals = lits
    return lits


def _h_marker_bound(stmt_lines, ctx):
    """標記字面值綁定：WHERE 裡的 '…QA…' 值，要在同檔的自種動作（產品入口建立呼叫）裡出現過才算。"""
    for x in stmt_lines:
        for m in _H_MARKER_RE.finditer(x):
            if m.group(1) in _h_seed_literals(ctx):
                return True
    return False


def _def_nodes_containing(ctx, node):
    """由外而內，包含 node 的所有 def（含 class 方法）。"""
    out = [d for d in ctx.defs
           if d.lineno <= node.lineno and node.end_lineno <= d.end_lineno and d is not node]
    return sorted(out, key=lambda d: (d.lineno, -d.end_lineno))


def _h_refs(expr, names, funcs):
    """expr 是否引用追蹤中的名稱，或呼叫了回傳查詢結果的內層函式。"""
    import ast
    for n in ast.walk(expr):
        if isinstance(n, ast.Name) and n.id in names:
            return True
        if isinstance(n, ast.Call) and isinstance(n.func, ast.Name) and n.func.id in funcs:
            return True
    return False


def _h_is_miss_test(t, names, funcs):
    """`not x`／`x is None`／`x == 0`／`x == []`／`len(x) == 0`，或這些的 or 組合。"""
    import ast
    if isinstance(t, ast.UnaryOp) and isinstance(t.op, ast.Not):
        return _h_refs(t.operand, names, funcs)
    if isinstance(t, ast.BoolOp) and isinstance(t.op, ast.Or):
        return any(_h_is_miss_test(v, names, funcs) for v in t.values)
    if isinstance(t, ast.Compare) and len(t.ops) == 1:
        op, right = t.ops[0], t.comparators[0]
        empty = (isinstance(right, ast.Constant) and right.value in (None, 0, "")) \
            or (isinstance(right, (ast.List, ast.Tuple)) and not right.elts)
        if isinstance(op, (ast.Is, ast.Eq)) and empty:
            return _h_refs(t.left, names, funcs)
    return False


def _h_inline_fallback(expr, names, funcs, local, own=False):
    """`a if x else seed()`、`x or seed()`：查無分支（else／or 後段）有自種。own＝這就是查詢本身那條語句。"""
    import ast
    for n in ast.walk(expr):
        if isinstance(n, ast.IfExp) and (own or _h_refs(n.test, names, funcs)):
            branch = n.body if _h_is_miss_test(n.test, names, funcs) else n.orelse
            if _has_seed_call([branch], local):
                return True
        if isinstance(n, ast.BoolOp) and isinstance(n.op, ast.Or) \
                and (own or _h_refs(n.values[0], names, funcs)) and _has_seed_call(n.values[1:], local):
            return True
    return False


def _h_seeded_on_miss(ctx, i):
    """第 i 行的取樣查不到時，是否在「查無」分支走產品入口自種（階段 3）。

    2026-09-29 收緊：原本同一函式裡**任何地方**出現 `_chain`／`ensure_` 字樣就放行，
    不管跟這次查詢有沒有關係（實測 51 處靠這條放行）。現在只認查無分支：
      x = rows[0] if rows else xxx_chain.create()     IfExp 的查無分支
      x = query(...) or xxx_chain.create()             or 的後段
      if not x: / if x is None: / if len(x) == 0:     分支內自種
      if x: return x（或 else 分支）                  命中就回傳，之後的自種＝查無分支
      for line in out.splitlines(): … return …       同上：迴圈裡命中就回傳，迴圈之後的自種＝查無分支
    追蹤的名稱＝承接查詢結果的變數，含再指派出去的（`rows = out.splitlines()`）；
    查詢寫在內層函式裡時，外層呼叫該函式的結果也算（`existing = _lookup()`）。
    """
    import ast
    if ctx.tree is None or not ctx.spans or not ctx.spans[i]:
        return False
    node = ctx.spans[i][2]
    defs = _def_nodes_containing(ctx, node)
    scope = defs[0] if defs else ctx.tree
    names, funcs = set(), set()
    for t in getattr(node, "targets", None) or [getattr(node, "target", None)]:
        if t is not None:
            names.update(n.id for n in ast.walk(t) if isinstance(n, ast.Name))
    if len(defs) > 1:
        funcs.add(defs[-1].name)
    local = _h_local_seed_funcs(ctx)
    if _h_inline_fallback(node, names, funcs, local, own=True):
        return True
    parents = {}
    for p in ast.walk(scope):
        for field in ("body", "orelse", "finalbody"):
            seq = getattr(p, field, None)
            if isinstance(seq, list):
                for k, c in enumerate(seq):
                    parents[id(c)] = (seq, k)
    later = sorted((s for s in ast.walk(scope)
                    if isinstance(s, ast.stmt) and s.lineno > node.end_lineno
                    and not isinstance(s, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef))),
                   key=lambda s: (s.lineno, s.col_offset))
    for s in later:
        if isinstance(s, (ast.Assign, ast.AnnAssign, ast.AugAssign)) and s.value is not None \
                and _h_refs(s.value, names, funcs):
            if _h_inline_fallback(s.value, names, funcs, local):
                return True
            for t in getattr(s, "targets", None) or [s.target]:
                names.update(n.id for n in ast.walk(t) if isinstance(n, ast.Name))
        elif isinstance(s, (ast.Return, ast.Expr)) and s.value is not None \
                and _h_inline_fallback(s.value, names, funcs, local):
            return True
        elif isinstance(s, (ast.If, ast.While)) and _h_refs(s.test, names, funcs):
            if _h_is_miss_test(s.test, names, funcs):
                if _has_seed_call(s.body, local):
                    return True
            elif _has_seed_call(s.orelse, local):
                return True
            elif _h_returns(s.body) and _has_seed_call(_h_siblings_after(s, parents), local):
                return True
        elif isinstance(s, (ast.For, ast.AsyncFor)) and _h_refs(s.iter, names, funcs) \
                and _h_returns(s.body) and _has_seed_call(_h_siblings_after(s, parents), local):
            return True
    return False


def _h_returns(body):
    """區塊裡（不含內層 def）有沒有 return：命中就回傳的形狀。"""
    import ast
    todo = list(body)
    while todo:
        n = todo.pop()
        if isinstance(n, ast.Return):
            return True
        if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef, ast.Lambda)):
            continue
        todo.extend(ast.iter_child_nodes(n))
    return False


def _h_siblings_after(stmt, parents):
    """同一區塊中排在 stmt 之後的語句。"""
    seq, k = parents.get(id(stmt), ([], -1))
    return seq[k + 1:] if k >= 0 else []


def _h_outer_scope(lines, i):
    """含第 i 行（0-based）的**最外層** def 範圍 [start, end)。

    ⚠ 必須是最外層，不能是最近的 def：巢狀 helper 會誤判。
    實例：TOP 1 在內層 `_lookup()`，
    而自種在外層函式——只看最近的 def 會把它誤報成違規。
    """
    start = base = None
    for j in range(i, -1, -1):
        m = re.match(r"^(\s*)def\s", lines[j])
        if m and (base is None or len(m.group(1)) < base):
            base, start = len(m.group(1)), j
            if base == 0:
                break
    if start is None:
        return max(0, i - 2), min(len(lines), i + 40)
    for j in range(start + 1, len(lines)):
        m = re.match(r"^(\s*)(def|class)\s", lines[j])
        if m and len(m.group(1)) <= base and j > i:
            return start, j
    return start, len(lines)


# 三引號 SQL：`execute("""SELECT ...""")` 會被 docstring_flags 當成 docstring
# 而整段跳過——但那是**真的在跑的 SQL**，不是說明文字。
# 來源專案實測全庫 1 處，
# 若不救回就是假陰性。判準＝往上幾行找得到 query/execute 後面接三引號。
H_SQL_HEREDOC_RE = re.compile(
    r'(query_scalar_list|query_scalar|execute|query|sql\.)\s*\(\s*"""')


def _h_sample(line, cont):
    """本行起頭的取樣查詢：回傳 (錨點位置, 錨點之後的語句文字, FROM 命中或 None)；不是取樣回 None。

    錨點：TOP n 的位置；MAX／MIN、OFFSET-FETCH 以該層 SELECT 為錨點（correlated 判斷要看 `( SELECT`）。
    """
    tm = H_TOP_RE.search(line)
    if tm:
        after = _write_window([line[tm.start():]], 0, 1) + " " + cont
        m = H_FROM_RE.search(after)
        if m:
            return tm.start(), after, m
        if re.search(r"\bSELECT\s+(?:DISTINCT\s+)?$",
                     _write_window([line[:tm.start()]], 0, 1).rstrip() + " ", re.I) \
                or re.search(r"[\"']\s*$", line[:tm.start()]):
            # 後者：字串以 TOP 開頭（`_one("TOP 1 …", frm)` 這種 helper 包裝，SELECT 由 helper 補上）
            # 確定是 `SELECT TOP n` 卻找不到 FROM（FROM 藏在變數、或語句超長）：
            # 表名未知就記成 ?，照常走綁定／自種判斷——不再靜默放行（fail-closed）。
            return tm.start(), after, None
    for sm in _SELECT_RE.finditer(line):
        after = _write_window([line[sm.end():]], 0, 1) + " " + cont
        m = H_FROM_RE.search(after)
        if not m:
            continue
        rest = after[m.start():]
        nxt = _SELECT_RE.search(rest)          # OFFSET／FETCH 只看本層：到下一個 SELECT 為止
        if _H_MAXMIN_RE.search(after[:m.start()]) \
                or _H_OFFSET_RE.search(rest[: nxt.start() if nxt else len(rest)]):
            return sm.end(), after, m
    return None


# ---- 綁定分級（2026-10-01 加；W／P 兩個 fail-open）----
#
# 實例（來源專案的共用 helper，已改成自種）
#     exclude_clause = ""
#     if exclude_ids:
#         ids_csv = ",".join(...)
#         exclude_clause = f"AND h.ParentRef NOT IN ({ids_csv})"
#     out = execute("SELECT TOP 1 h.Id FROM dbo.Orders h ... " f"{exclude_clause} " "ORDER BY h.Id DESC")
# 借一筆送審中的單、沒有 fallback、呼叫端還會寫回——應列 H'，卻被 _h_bound 判成已綁定。兩個成因各自就足以放行：
#   W 範圍太寬：綁定看「SQL 起點往上兩行」，上方那條 `exclude_clause = f"…{ids_csv}…"` 指派也被算進來。
#     修法：只看這條 Python 語句本身。
#   P 位置不分：任何 f-string／%s／串接變數都算綁定。`{exclude_clause}` 是整段子句注入、內容是排除條件。
#     修法：把 SQL 的字串片段接起來（隱式串接、`" + "'" + x`、跨行）再看每個佔位前面是什麼：
#       綁定：`=`／`IN (`／`LIKE`／範圍比較（< > <= >=）之後，含包在函式裡的值（CONVERT(…, 0x{x})）
#       不算綁定：排除（NOT IN／NOT LIKE／<>／!=）、TOP {n}、子句注入（佔位前面沒有比較運算子）
#     子句注入追來源：同函式區域變數取「無條件」指派的內容（if 裡才補上的綁定不算——條件不成立那條路沒綁）；
#     模組常數看內容；函式參數看同檔所有呼叫端傳進來的值，全部有綁定才算；查無呼叫端列參考。
#     模組常數（全大寫）出現在 `=` 後面時，要是自種鍵（同檔寫入語句用到它、或名稱含 MARKER）才算綁定——
#     `DocType='{DOC_TYPE}'` 這種文件類別常數不是綁定。
# 新抓到的（舊判準放行、新判準不放行）分兩類參考，不計入 exit code：
#   HBORROW_OTHER：刻意取別的身分的資料（身分欄位 <>／NOT IN、hardcode.other_identity_funcs 類函式）。
#     權限隔離／範圍測試需要；不開例外類別，改走 hardcode.cross_identity_helper，
#     經由它的取樣直接放行（見 CROSS_VENDOR_HELPER），這裡只剩繞過它的。
#   HBORROW_LOOSE：其餘真漏網。H_LOOSE_PROMOTE 改 True 後回到原類別（H／H'／H-FB）。
H_LOOSE_PROMOTE = True              # 2026-10-01 H-LOOSE 清零後打開
_HB_CMP_RE = re.compile(r"(?:\bNOT\s+IN\s*\(|\bNOT\s+LIKE\b|\bIN\s*\(|\bLIKE\b|<>|!=|<=|>=|=|<|>)", re.I)
_HB_EXCL_RE = re.compile(r"^(?:NOT\s+IN\s*\(|NOT\s+LIKE|<>|!=)", re.I)
_HB_CLAUSE_SPLIT_RE = re.compile(r"\b(?:AND|OR|WHERE|ON|HAVING|SET|WHEN)\b|;", re.I)
_HB_PCT_RE = re.compile(r"%s|%\([A-Za-z_]\w*\)s|(?<![\w?])\?(?![\w?])|(?<![:\w]):[A-Za-z_]\w*|\$\d+")
# 動詞要是完整的一段：`submit_removal`、`add_members` 算；`submitted_form_ref`（讀回單號）不算
_HB_ENTRY_CALL_RE = re.compile(r"payload|(?:^|[._])(?:post|add|create|submit|publish|save|upsert)(?:_\w*)?$", re.I)
# 自種鍵常數的值要像測試自造的唯一值（與 _H_MARKER_RE 同一套命名慣例）；
# 文件類別、語系這種全庫共用的常數（DOC_CODE='DEPT_GRANT'）送進入口也不算自種鍵
_HB_MARKER_VALUE_RE = re.compile(r"QA|E2E")

_HB_CONTAINER_CTORS = {"set", "list", "dict", "defaultdict", "OrderedDict", "Counter", "deque"}


def _hb_entry_call(ctx, call):
    """呼叫是不是產品入口（組 payload／post／add／create／submit…）。
    Python 容器方法不算：`draft[k].add(x)`、`live.setdefault(k, set()).add(x)`、`seen.add(x)`（seen = set()）。"""
    try:
        fname = ast.unparse(call.func)
    except (AttributeError, ValueError, TypeError):
        return False
    if not _HB_ENTRY_CALL_RE.search(fname):
        return False
    f = call.func
    if isinstance(f, ast.Attribute):
        recv = f.value
        if isinstance(recv, (ast.Subscript, ast.Call)):
            return False
        if isinstance(recv, ast.Name) and ctx.tree is not None:
            for st in ast.walk(ctx.tree):
                if isinstance(st, ast.Assign) and any(isinstance(t, ast.Name) and t.id == recv.id for t in st.targets):
                    v = st.value
                    if isinstance(v, (ast.Set, ast.List, ast.Dict, ast.SetComp, ast.ListComp, ast.DictComp)) or (
                            isinstance(v, ast.Call) and isinstance(v.func, ast.Name) and v.func.id in _HB_CONTAINER_CTORS):
                        return False
    return True

_HB_IDENTITY_COL_RE = None   # hardcode.identity_columns（configure 重設）
_HB_OTHER_FUNC_RE = None     # hardcode.other_identity_funcs（configure 重設）
_HB_PH = "\x01"


def _hb_render(node, out):
    """SQL 字串運算式攤成片段：('t', 文字) 或 ('p', 運算式節點／None＝%s 參數)。認得出的才攤，其餘整個當一個佔位。"""
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        pos = 0
        for m in _HB_PCT_RE.finditer(node.value):
            out.append(("t", node.value[pos: m.start()]))
            out.append(("p", None))
            pos = m.end()
        out.append(("t", node.value[pos:]))
    elif isinstance(node, ast.JoinedStr):
        for v in node.values:
            if isinstance(v, ast.FormattedValue):
                out.append(("p", v.value))
            else:
                _hb_render(v, out)
    elif isinstance(node, ast.BinOp) and isinstance(node.op, ast.Add):
        _hb_render(node.left, out)
        _hb_render(node.right, out)
    elif isinstance(node, ast.BinOp) and isinstance(node.op, ast.Mod):
        _hb_render(node.left, out)
    else:
        out.append(("p", node))
    return out


def _hb_is_str_expr(node):
    if isinstance(node, (ast.JoinedStr,)) or (isinstance(node, ast.Constant) and isinstance(node.value, str)):
        return True
    if isinstance(node, ast.BinOp) and isinstance(node.op, (ast.Add, ast.Mod)):
        return _hb_is_str_expr(node.left) or _hb_is_str_expr(node.right)
    return False


def _hb_sql_node(stmt, line_no):
    """語句節點裡涵蓋 line_no（1-based）、最大的那段字串運算式（SQL 本體）。"""
    best = None
    for n in ast.walk(stmt):
        if _hb_is_str_expr(n) and n.lineno <= line_no <= n.end_lineno:
            if best is None or (n.end_lineno - n.lineno, n.end_col_offset - n.col_offset) > \
                    (best.end_lineno - best.lineno, best.end_col_offset - best.col_offset):
                best = n
    return best


def _hb_scopes(ctx, node):
    """由內而外：包含 node 的 def，最後是模組。"""
    return list(reversed(_def_nodes_containing(ctx, node))) + [ctx.tree]


def _hb_own_assigns(scope, name):
    """scope 本層（不含內層 def）對 name 的指派：[(值節點, 是否無條件)]。"""
    out = []

    def walk(body, cond):
        for st in body:
            if isinstance(st, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
                continue
            if isinstance(st, ast.Assign) and any(isinstance(t, ast.Name) and t.id == name for t in st.targets):
                out.append((st.value, not cond))
            elif isinstance(st, ast.AnnAssign) and isinstance(st.target, ast.Name) and st.target.id == name \
                    and st.value is not None:
                out.append((st.value, not cond))
            elif isinstance(st, ast.AugAssign) and isinstance(st.target, ast.Name) and st.target.id == name:
                out.append((st.value, not cond))
            for field in ("body", "orelse", "finalbody", "handlers"):
                sub = getattr(st, field, None)
                if isinstance(sub, list) and sub and isinstance(sub[0], (ast.stmt, ast.excepthandler)):
                    walk([x for x in sub if isinstance(x, ast.stmt)] if field != "handlers"
                         else [y for h in sub for y in h.body], True)
    walk(getattr(scope, "body", []), False)
    return out


def _hb_seed_consts(ctx):
    """自種鍵常數（全大寫名稱）：
    同檔寫入語句（INSERT／UPDATE／MERGE）用到的；值是測試自造標記（含 QA／E2E）且送進產品入口
    或出現在自種呼叫字面值裡的；以及由上述常數推導出來的（`_NEXT = _DOC_VER + 1`）。"""
    if getattr(ctx, "_hb_seed_consts", None) is None:
        cap = re.compile(r"\b(_?[A-Z][A-Z0-9_]+)\b")
        names = set()
        for k, line in enumerate(ctx.code):
            if INSERT_RE.search(line) or UPDATE_RE.search(line) or MERGE_RE.search(line):
                a, b = _stmt_range(ctx, k)
                names |= set(cap.findall(" ".join(ctx.code[a: b + 1])))
        if ctx.tree is not None:
            local = _h_local_seed_funcs(ctx)
            entry = set()
            for n in ast.walk(ctx.tree):
                if not isinstance(n, ast.Call):
                    continue
                # 走產品入口：自種呼叫，或組 payload／打寫入端點（rp.build_add_payload(_EXEC_CODE, …)）
                if _is_seed_call(n, local) or _hb_entry_call(ctx, n):
                    entry |= {x.id for x in ast.walk(n) if isinstance(x, ast.Name) and cap.fullmatch(x.id)}
            lits = _h_seed_literals(ctx)
            consts = {}
            for st in ctx.tree.body:
                if isinstance(st, ast.Assign):
                    for t in st.targets:
                        if isinstance(t, ast.Name) and cap.fullmatch(t.id):
                            consts[t.id] = st.value
            for k, v in consts.items():
                if isinstance(v, ast.Constant) and isinstance(v.value, str)                         and _HB_MARKER_VALUE_RE.search(v.value) and (k in entry or v.value in lits):
                    names.add(k)
            changed = True
            while changed:
                changed = False
                for k, v in consts.items():
                    if k not in names and any(isinstance(x, ast.Name) and x.id in names for x in ast.walk(v)):
                        names.add(k)
                        changed = True
        ctx._hb_seed_consts = names
    return ctx._hb_seed_consts


def _hb_literal_values(ctx, node, depth=0):
    """運算式若是字串常數（或 IfExp 兩支皆常數、或可追到的名稱）回所有可能值；否則 None。"""
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        return {node.value}
    if isinstance(node, ast.IfExp):
        a, b = _hb_literal_values(ctx, node.body, depth), _hb_literal_values(ctx, node.orelse, depth)
        return (a | b) if a is not None and b is not None else None
    if isinstance(node, ast.Name) and depth < 3:
        for scope in _hb_scopes(ctx, node):
            assigns = _hb_own_assigns(scope, node.id)
            if assigns:
                vals = set()
                for v, _ in assigns:
                    lv = _hb_literal_values(ctx, v, depth + 1)
                    if lv is None:
                        return None
                    vals |= lv
                return vals
    return None


def _hb_clause_tail(before):
    """佔位前面、屬於同一個條件的那一段：以 AND／OR／WHERE…／; 切開，但字串字面值裡的不算（LIKE N'%;{x};%'）。"""
    masked, inq = [], False
    for ch in before:
        if ch == "'":
            inq = not inq
            masked.append(ch)
        else:
            masked.append("x" if inq else ch)
    cuts = list(_HB_CLAUSE_SPLIT_RE.finditer("".join(masked)))
    return before[cuts[-1].end():] if cuts else before


def _hb_value_slot(op, tail):
    """佔位是否正好落在運算子的值位置：運算子之後只剩引號／N 前綴／% 萬用字元，
    或包在尚未關閉的函式呼叫裡（CONVERT(NVARCHAR(MAX), 0x{x})），或 IN 清單中間（IN (1, {x})）。"""
    rem = tail[op.end():]
    if re.fullmatch(r"\s*N?'?%?", rem) or re.fullmatch(r"\s*N?'[^']*", rem):
        return True                       # 緊接運算子，或在運算元字串字面值裡面（LIKE N'%;{x}'）
    if op.group(0).upper().startswith(("IN", "NOT")) and re.fullmatch(r"[^()]*,\s*N?'?", rem):
        return True
    return rem.count("(") > rem.count(")") and rem.count("'") % 2 == 0 \
        and bool(re.search(r"(?:0x|N?'|,|\()\s*$", rem))


def _hb_grade_parts(ctx, parts, ref, depth):
    """片段清單 → (有綁定?, 有身分排除?, [理由])。ref＝用來找作用域的節點。"""
    text, phs = "", []
    for kind, v in parts:
        if kind == "t":
            text += v
        else:
            text += f"{_HB_PH}{len(phs)}{_HB_PH}"
            phs.append(v)
    bound, other, why = False, False, []
    for idx, ph in enumerate(phs):
        pos = text.index(f"{_HB_PH}{idx}{_HB_PH}")
        tail = _hb_clause_tail(text[:pos])
        try:
            src = ast.unparse(ph) if ph is not None else "%s"
        except (AttributeError, ValueError, TypeError):
            src = "?"
        if re.search(r"\bTOP\s*\(?\s*$", text[:pos], re.I):
            why.append(f"TOP {{{src}}}")
            continue
        # 運算子本身是佔位（`col {op} '{me}'`）：取它的可能值
        opm = re.search(_HB_PH + r"(\d+)" + _HB_PH + r"\s*N?'?\s*$", tail)
        ops = None
        if opm and phs[int(opm.group(1))] is not None:
            ops = _hb_literal_values(ctx, phs[int(opm.group(1))])
        cmps = list(_HB_CMP_RE.finditer(tail))
        if ops is not None:
            excl = any(_HB_EXCL_RE.match(o.strip()) for o in ops)
            col = tail[: opm.start()]
        elif cmps and _hb_value_slot(cmps[-1], tail):
            last = cmps[-1]
            excl = bool(_HB_EXCL_RE.match(last.group(0)))
            col = tail[: last.start()]
        else:
            excl, col = None, ""      # 運算子後面已有完整的值（`x='') {clause}`）：這個佔位是子句注入
        if excl is True:
            colname = (re.findall(r"[\w\.\[\]]+", col) or ["?"])[-1]
            if _HB_IDENTITY_COL_RE is not None and _HB_IDENTITY_COL_RE.search(colname):
                other = True
                why.append(f"身分排除 {colname} <>／NOT IN {{{src}}}")
            else:
                why.append(f"只有排除條件 {colname} NOT IN／<> {{{src}}}")
            continue
        if excl is False:
            if isinstance(ph, ast.Constant):
                why.append(f"參數是字面值 {src}")   # db.query("… status = ?", ("paid",))：綁的是寫死的值
                continue
            # 比較值位置：全大寫模組常數要是自種鍵才算
            if isinstance(ph, ast.Name) and re.fullmatch(r"_?[A-Z][A-Z0-9_]*", ph.id) \
                    and "MARKER" not in ph.id and ph.id not in _hb_seed_consts(ctx) \
                    and _gs_const(ctx, ph) is not None:
                why.append(f"常數 {ph.id} 不是自種鍵")
                continue
            bound = True
            continue
        if opm is not None and ops is not None:
            continue                      # 佔位本身就是運算子
        if ph is None:
            why.append("子句 %s 參數無法追來源")
            continue
        # 子句注入：追來源
        b2, o2, w2 = _hb_resolve_clause(ctx, ph, ref, depth)
        bound |= b2
        other |= o2
        why += w2
    return bound, other, why


def _hb_resolve_clause(ctx, ph, ref, depth):
    try:
        src = ast.unparse(ph)
    except (AttributeError, ValueError, TypeError):
        src = "?"
    if depth >= 6:
        return False, False, [f"子句 {{{src}}} 追不到來源"]
    if isinstance(ph, ast.Attribute):
        if "MARKER" in ph.attr:
            return True, False, []
        return False, False, [f"子句 {{{src}}} 來自他模組（無綁定）"]
    if isinstance(ph, ast.Call) and isinstance(ph.func, ast.Attribute) and ph.func.attr in ("replace", "strip"):
        return _hb_resolve_clause(ctx, ph.func.value, ref, depth + 1)
    if _hb_is_str_expr(ph):
        b, o, w = _hb_grade_parts(ctx, _hb_render(ph, []), ref, depth + 1)
        return b, o, (w or ([] if b else [f"子句 {src[:60]} 無綁定"]))
    if not isinstance(ph, ast.Name):
        return False, False, [f"子句 {{{src}}} 無綁定"]
    name = ph.id
    for scope in _hb_scopes(ctx, ref):
        if isinstance(scope, (ast.FunctionDef, ast.AsyncFunctionDef)):
            params = [a.arg for a in scope.args.args + scope.args.kwonlyargs]
            if name in params:
                return _hb_resolve_param(ctx, scope, name, depth)
        assigns = _hb_own_assigns(scope, name)
        if assigns:
            if "MARKER" in name:
                return True, False, []
            bound = other = False
            why = []
            for v, uncond in assigns:
                b, o, w = _hb_grade_parts(ctx, _hb_render(v, []), v, depth + 1)
                other |= o
                if uncond:
                    bound |= b
                    why += w
                elif not b:
                    why += w
            if not bound:
                why.append(f"子句 {name} 的綁定只在條件分支裡補上或根本沒有" if any(not u for _, u in assigns)
                           else f"子句 {name} 無綁定")
            return bound, other, why
    return False, False, [f"子句 {name} 追不到來源"]


def _hb_resolve_param(ctx, fdef, name, depth):
    """子句由函式參數帶入：看同檔所有呼叫端傳的值，全部有綁定才算綁定。"""
    args = [a.arg for a in fdef.args.args]
    idx = args.index(name) if name in args else None
    calls = [n for n in ast.walk(ctx.tree) if isinstance(n, ast.Call)
             and ((isinstance(n.func, ast.Name) and n.func.id == fdef.name)
                  or (isinstance(n.func, ast.Attribute) and n.func.attr == fdef.name))]
    vals = []
    for c in calls:
        v = next((k.value for k in c.keywords if k.arg == name), None)
        if v is None and idx is not None and idx < len(c.args):
            v = c.args[idx]
        if v is not None:
            vals.append(v)
    if not vals:
        return False, False, [f"子句由參數 {name} 帶入、同檔查無呼叫端"]
    bound_all, other, why = True, False, []
    for v in vals:
        b, o, w = _hb_resolve_clause(ctx, v, v, depth + 1)
        bound_all &= b
        other |= o
        why += w
    return bound_all, other, why


def _hb_bind_literal_params(call, sql_node, parts):
    """DB-API 參數化（? ／ %s ／ :name）：參數序列緊接在 SQL 之後、且全是字面值時，把佔位換成那些字面值，
    讓「綁的是寫死的狀態值」不被當成綁定自造列。參數是變數或認不出形狀時維持原樣（佔位視同綁定）。"""
    k = next((n for n, a in enumerate(call.args) if a is sql_node), None)
    params = call.args[k + 1] if k is not None and k + 1 < len(call.args) else next(
        (kw.value for kw in call.keywords if kw.arg in ("params", "parameters", "args")), None)
    if not isinstance(params, (ast.Tuple, ast.List)) or not params.elts \
            or not all(isinstance(e, ast.Constant) for e in params.elts):
        return parts
    vals = iter(params.elts)
    out = []
    for kind, v in parts:
        if kind == "p" and v is None:
            v = next(vals, None)
        out.append((kind, v))
    return out


def _hb_grade(ctx, i, sql_node=None):
    """第 i 行取樣查詢的綁定分級：('BOUND'|'OTHER'|'UNBOUND', 理由)；認不出 SQL 節點回 None（沿用舊判準）。"""
    if ctx.tree is None:
        return None
    sp = ctx.spans[i] if ctx.spans and i < len(ctx.spans) else None
    if sql_node is None:
        if not sp or sp[2] is None:
            return None
        sql_node = _hb_sql_node(sp[2], i + 1)
        if sql_node is None:
            return None
    parts = _hb_render(sql_node, [])
    if sp and sp[2] is not None:
        # SQL 是某個呼叫的參數時，同一呼叫的其他字串參數（helper 拼成一條 SQL 的 where 段）一起看
        for c in ast.walk(sp[2]):
            if isinstance(c, ast.Call) and any(a is sql_node for a in c.args):
                for a in c.args:
                    if a is not sql_node and _hb_is_str_expr(a):
                        parts += [("t", " ")] + _hb_render(a, [])
                parts = _hb_bind_literal_params(c, sql_node, parts)
                break
    bound, other, why = _hb_grade_parts(ctx, parts, sql_node, 0)
    if bound:
        return "BOUND", ""
    defs = _def_nodes_containing(ctx, sql_node)
    if other or (defs and _HB_OTHER_FUNC_RE is not None and _HB_OTHER_FUNC_RE.search(defs[-1].name)):
        return "OTHER", "；".join(why) or f"函式 {defs[-1].name} 刻意取別的身分"
    return "UNBOUND", "；".join(why) or "無綁定"


def _hb_route(rel, ctx, hits, i, table, text, old_key, reason, grade):
    """舊判準放行、新判準不放行的命中：分流到參考類（見上方說明）。"""
    tag = f"[{reason}] " if reason else ""
    if grade == "OTHER":
        hits["HBORROW_OTHER"].append((rel, i + 1, table, (tag + text)[:200]))
    elif H_LOOSE_PROMOTE:
        hits[old_key].append((rel, i + 1, table, text))
    else:
        hits["HBORROW_LOOSE"].append((rel, i + 1, table, (tag + text)[:200]))



# ---- 全域單例鍵（2026-10-01 加；取樣判準的細化，性質同 DICT_TABLES）----
#
# 有些表裡的某組鍵在產品上就是「全系統只有一條」：例如角色權限版本鏈，產品一律以
# (ChainKind, RecordRef=0) 讀同一條鏈，沒有「自己那一列」可綁。對它取最新版不是借別人的列。
# 放行要兩條同時成立：
#   (1) 取樣查詢的 WHERE 全是字面值／常數的等值條件（AND 串接、無 OR、無 JOIN、無子查詢），
#       且涵蓋下表某一筆的全部鍵、值在允許集合內
#   (2) 承接結果的變數在同一函式裡不流入寫入：不出現在 INSERT／UPDATE／DELETE／MERGE 字串裡，
#       也不出現在產品入口呼叫（自種／payload／post／add／create／submit 類）的參數裡；
#       當讀取查詢的鍵、拿來 assert 比較都允許。結果直接 return 出去的追不到用途，不放行。
# 新增一筆必須附產品端證據行（產品以這組鍵當全域單一一條在讀）。
GLOBAL_SINGLETON_KEYS = ()   # hardcode.global_singletons（configure 重設）：(表名, {欄位: 允許值集合｜None}, 證據)
_GS_COND_RE = re.compile(r"^\s*(?:\w+\.)?\[?(\w+)\]?\s*=\s*(N?'?" + _HB_PH + r"(\d+)" + _HB_PH
                         + r"'?|N?'[^']*'|-?\d+)\s*$")
_GS_WRITE_RE = re.compile(r"\b(?:INSERT|UPDATE|DELETE|MERGE)\b", re.I)


def _gs_const(ctx, node):
    """常數佔位的字面值（模組常數或字面值，int／str）；不是常數回 None。"""
    if isinstance(node, ast.Constant) and isinstance(node.value, (int, str)) and not isinstance(node.value, bool):
        return str(node.value)
    if isinstance(node, ast.Name) and ctx.tree is not None:
        vals = [st.value for st in ctx.tree.body if isinstance(st, ast.Assign)
                and any(isinstance(t, ast.Name) and t.id == node.id for t in st.targets)]
        if len(vals) == 1:
            return _gs_const(ctx, vals[0])
    return None


def _gs_where_matches(ctx, sql_node, table):
    parts = _hb_render(sql_node, [])
    text, phs = "", []
    for kind, v in parts:
        if kind == "t":
            text += v
        else:
            text += f"{_HB_PH}{len(phs)}{_HB_PH}"
            phs.append(v)
    if re.search(r"\bJOIN\b|\bOR\b", text, re.I) or text.upper().count("SELECT") != 1:
        return False
    m = re.search(r"\bWHERE\b(.*?)(?:\bORDER\s+BY\b|\bGROUP\s+BY\b|\bHAVING\b|$)", text, re.I | re.S)
    if not m or "(" in m.group(1):
        return False
    conds = {}
    for c in re.split(r"\bAND\b", m.group(1), flags=re.I):
        cm = _GS_COND_RE.match(c)
        if not cm:
            return False
        if cm.group(3) is not None:
            ph = phs[int(cm.group(3))]
            v = _gs_const(ctx, ph) if ph is not None else None
            if v is None:
                return False
        else:
            v = cm.group(2)
            v = v[2:-1] if v.startswith("N'") else (v[1:-1] if v.startswith("'") else v)
        conds[cm.group(1).lower()] = v
    for t, keys, _ev in GLOBAL_SINGLETON_KEYS:
        if t.lower() == table.lower() and all(
                k.lower() in conds and (allowed is None or conds[k.lower()] in allowed)
                for k, allowed in keys.items()):
            return True
    return False


def _gs_result_flows_to_write(ctx, stmt, depth=0):
    """承接結果的變數（含再指派出去的）在同一函式裡有沒有流入寫入。
    結果被 return 出去時改追同檔呼叫端（_gs_returned_flows）；追不到就當作有。"""
    names = set()
    if isinstance(stmt, ast.Assign):
        for t in stmt.targets:
            names |= {n.id for n in ast.walk(t) if isinstance(n, ast.Name)}
    elif isinstance(stmt, ast.AnnAssign) and isinstance(stmt.target, ast.Name):
        names.add(stmt.target.id)
    elif isinstance(stmt, (ast.For, ast.AsyncFor)):
        names |= {n.id for n in ast.walk(stmt.target) if isinstance(n, ast.Name)}
    elif isinstance(stmt, ast.Return):
        return _gs_returned_flows(ctx, stmt, depth)
    if not names:
        return True
    defs = _def_nodes_containing(ctx, stmt)
    scope = defs[-1] if defs else ctx.tree
    start = stmt.lineno if isinstance(stmt, (ast.For, ast.AsyncFor)) else stmt.end_lineno
    later = sorted((x for x in ast.walk(scope) if isinstance(x, (ast.stmt, ast.comprehension))
                    and getattr(x, "lineno", getattr(getattr(x, "iter", None), "lineno", 0)) >= start),
                   key=lambda x: (getattr(x, "lineno", 0) or x.iter.lineno, getattr(x, "col_offset", 0)))

    def _refs_names(node):
        return any(isinstance(n, ast.Name) and n.id in names for n in ast.walk(node))
    changed = True
    while changed:                        # 再指派：rows = ver.split()、for line in out.splitlines() 之類
        changed = False
        for x in later:
            src, tgts = None, []
            if isinstance(x, ast.Assign):
                src, tgts = x.value, x.targets
            elif isinstance(x, (ast.For, ast.AsyncFor, ast.comprehension)):
                src, tgts = x.iter, [x.target]
            if src is not None and _refs_names(src):
                new = {n.id for t in tgts for n in ast.walk(t) if isinstance(n, ast.Name)} - names
                if new:
                    names |= new
                    changed = True

    def refs(node):
        return any(isinstance(n, ast.Name) and n.id in names for n in ast.walk(node))

    def refs_as_value(node):
        """引用到結果、而且不是只出現在 f-string 訊息文字裡（`return False, f"...{ver}..."` 不算交出去）。"""
        if isinstance(node, ast.JoinedStr):
            return False
        if isinstance(node, ast.Name):
            return node.id in names
        return any(refs_as_value(c) for c in ast.iter_child_nodes(node))
    local = _h_local_seed_funcs(ctx)
    for n in ast.walk(scope):
        if isinstance(n, ast.Return) and n.value is not None and refs_as_value(n.value):
            if _gs_returned_flows(ctx, n, depth):
                return True
        if _hb_is_str_expr(n) and refs(n):
            txt = "".join(v for k, v in _hb_render(n, []) if k == "t")
            if _GS_WRITE_RE.search(txt):
                return True
        if isinstance(n, ast.Call) and any(refs(a) for a in list(n.args) + [k.value for k in n.keywords]):
            if _is_seed_call(n, local) or _hb_entry_call(ctx, n):
                return True
    return False


def _gs_returned_flows(ctx, ret, depth):
    """函式把結果 return 出去：同檔每個呼叫點都只讀（assert／比較／訊息）才算沒流入寫入。
    非底線開頭的函式可能被他檔呼叫，追不到，當作有流入；同檔無呼叫點的私有函式沒有消費者，當作沒有。"""
    if depth >= 3:
        return True
    defs = _def_nodes_containing(ctx, ret)
    if not defs:
        return True
    fdef = defs[-1]
    calls = [c for c in ast.walk(ctx.tree) if isinstance(c, ast.Call)
             and isinstance(c.func, ast.Name) and c.func.id == fdef.name]
    if not fdef.name.startswith("_"):
        return True
    for c in calls:
        st = ctx.spans[c.lineno - 1][2] if ctx.spans and ctx.spans[c.lineno - 1] else None
        if st is None:
            return True
        if isinstance(st, (ast.Assign, ast.AnnAssign, ast.Return)) or (
                isinstance(st, (ast.For, ast.AsyncFor)) and any(c is n for n in ast.walk(st.iter))):
            if _gs_result_flows_to_write(ctx, st, depth + 1):
                return True
        elif isinstance(st, (ast.Assert, ast.If, ast.While, ast.Expr)):
            # assert／條件判斷只讀；當成運算式語句呼叫則看它是不是被送進入口或寫入字串
            local = _h_local_seed_funcs(ctx)
            for n in ast.walk(st):
                if isinstance(n, ast.Call) and n is not c and any(c in ast.walk(a) for a in n.args):
                    if _is_seed_call(n, local) or _hb_entry_call(ctx, n):
                        return True
        else:
            return True
    return False


# ---- MAX＋k 產新號（2026-10-01 加；取樣判準的細化）----
#
# `SELECT MAX(主版號) …` 只為了算一個不撞號的新版號（v{max+1}.0），不是借別人的列：
# 比讀取當下所有值都大的號碼，不可能指到任何既有的列——它只能是一筆新建資料的鍵。
# 放行條件（全部機械判定）：
#   (1) 取樣查詢的 SELECT 清單是 MAX(…)（不含 MIN、不是 TOP）
#   (2) 承接結果的名稱（含迴圈變數、int()／strip() 這類轉型後的名稱）在同一函式裡只有三種用法：
#       條件判斷（if／assert／比較）、轉型後再指派、或出現在 `名稱 + 正整數常數` 裡；
#       原值本身（沒有 +k）不得 return、不得進任何呼叫參數或字串（寫入或查詢鍵都不行）
#   (3) 至少有一處 `名稱 + k`——讀了沒拿來產新號的 MAX 不算這一型，照原規則列
# 剩下的風險是並行時兩邊算出同一個號而撞號——那是建立失敗，不是借到別人的列。
_MP_CONVERT_FUNCS = {"int", "str", "float"}
_MP_CONVERT_METHODS = {"strip", "lstrip", "rstrip", "split", "splitlines", "isdigit", "lower", "upper"}


def _mp_parents(scope):
    par = {}
    for p in ast.walk(scope):
        for c in ast.iter_child_nodes(p):
            par[c] = p
    return par


def _mp_plus_const(node, par):
    """node 是 `node + 正整數常數`（或 `正整數常數 + node`）的運算元。"""
    p = par.get(node)
    if isinstance(p, ast.BinOp) and isinstance(p.op, ast.Add):
        other = p.right if p.left is node else p.left
        return isinstance(other, ast.Constant) and isinstance(other.value, int) \
            and not isinstance(other.value, bool) and other.value >= 1
    return False


def _h_max_plus_one(ctx, i, sql_node=None):
    """第 i 行的取樣是 MAX，而且結果只以 MAX＋k 的形式離開函式（見上方說明）。"""
    if not MAX_PLUS_ONE or ctx.tree is None:
        return False
    sp = ctx.spans[i] if ctx.spans and i < len(ctx.spans) else None
    if not sp or sp[2] is None:
        return False
    stmt = sp[2]
    if sql_node is None:
        sql_node = _hb_sql_node(stmt, i + 1)
        if sql_node is None:
            return False
    text = "".join(v for k, v in _hb_render(sql_node, []) if k == "t")
    sel = re.search(r"\bSELECT\b(.*?)\bFROM\b", text, re.I | re.S)
    if not sel or not re.search(r"\bMAX\s*\(", sel.group(1), re.I) \
            or re.search(r"\bMIN\s*\(|\bTOP\b", sel.group(1), re.I) or text.upper().count("SELECT") != 1:
        return False
    if not isinstance(stmt, ast.Assign):
        return False
    names = {n.id for t in stmt.targets for n in ast.walk(t) if isinstance(n, ast.Name)}
    defs = _def_nodes_containing(ctx, stmt)
    scope = defs[-1] if defs else ctx.tree
    par = _mp_parents(scope)

    def stmt_of(node):
        while node is not None and not isinstance(node, ast.stmt):
            node = par.get(node)
        return node

    def in_test(node):
        while node is not None and not isinstance(node, ast.stmt):
            p = par.get(node)
            if isinstance(p, (ast.Compare, ast.BoolOp)) or (isinstance(p, ast.UnaryOp) and isinstance(p.op, ast.Not)):
                return True
            if isinstance(p, (ast.If, ast.While, ast.Assert, ast.IfExp)) and node is getattr(p, "test", None):
                return True
            node = p
        return False

    def convert_chain_target(node):
        """node 經轉型（int(x)、x.strip()、x.splitlines()…）後成為指派／for 的來源：回傳新名稱；否則 None。"""
        cur = node
        while True:
            p = par.get(cur)
            if isinstance(p, ast.Call) and isinstance(p.func, ast.Name) and p.func.id in _MP_CONVERT_FUNCS \
                    and cur in p.args:
                cur = p
            elif isinstance(p, ast.Attribute) and p.value is cur and p.attr in _MP_CONVERT_METHODS:
                cur = par.get(p) if isinstance(par.get(p), ast.Call) else p
            elif isinstance(p, ast.Subscript) and p.value is cur:
                cur = p
            else:
                break
        p = par.get(cur)
        if isinstance(p, ast.Assign) and p.value is cur:
            return {n.id for t in p.targets for n in ast.walk(t) if isinstance(n, ast.Name)}
        if isinstance(p, (ast.For, ast.AsyncFor, ast.comprehension)) and p.iter is cur:
            return {n.id for n in ast.walk(p.target) if isinstance(n, ast.Name)}
        return None

    plus = False
    changed = True
    while changed:
        changed = False
        for n in ast.walk(scope):
            if not (isinstance(n, ast.Name) and isinstance(n.ctx, ast.Load) and n.id in names):
                continue
            if stmt_of(n) is stmt:
                continue
            if _mp_plus_const(n, par):
                plus = True
                continue
            if in_test(n):
                continue
            new = convert_chain_target(n)
            if new is None:
                return False              # 原值被交出去（return／呼叫參數／字串／查詢鍵）
            if new - names:
                names |= new
                changed = True
    return plus                           # 讀了卻沒用來產新號（含完全沒用）不算這一型



# ---- 刻意取別的身分的資料：專用入口（不新增例外類別，統一走 helper）----
#
# 權限隔離／跨身分範圍測試本來就要拿「不是登入身分」的那一方的資料，這種取樣不是借列、是測試目的。
# 不開 safe[...] 類別，改成全部經由 hardcode.cross_identity_helper 指定的函式送出查詢；
# 本掃描器只放行「SQL 本體直接是該函式第一個參數、且帶非空字串常數 purpose=」的取樣
# （require_purpose=false 時不驗 purpose）。同一條 SQL 繞過它照原規則列 H-OTHER／H。
CROSS_VENDOR_HELPER = None
CROSS_VENDOR_MODULE = None
CROSS_VENDOR_REQUIRE_PURPOSE = True
MAX_PLUS_ONE = True


def _cv_helper_call(rel, ctx, call):
    """call 是不是 cross_identity_helper（含 from-import 的裸名、該模組自己呼叫）。"""
    if not CROSS_VENDOR_HELPER:
        return False
    mod_last = CROSS_VENDOR_MODULE.rsplit(".", 1)[-1]
    f = call.func
    if isinstance(f, ast.Attribute):
        return f.attr == CROSS_VENDOR_HELPER and isinstance(f.value, ast.Name) and f.value.id == mod_last
    if not (isinstance(f, ast.Name) and f.id == CROSS_VENDOR_HELPER):
        return False
    if rel == CROSS_VENDOR_MODULE.replace(".", "/") + ".py":
        return True
    for n in ast.walk(ctx.tree):
        if isinstance(n, ast.ImportFrom) and (n.module or "").lstrip(".") in (CROSS_VENDOR_MODULE, mod_last) \
                and any(a.name == CROSS_VENDOR_HELPER and (a.asname or a.name) == CROSS_VENDOR_HELPER for a in n.names):
            return True
    return False


def _h_cross_vendor_helper(rel, ctx, i, sql_node=None):
    """第 i 行的取樣 SQL 直接交給 cross_identity_helper(sql, purpose="…")。"""
    if ctx.tree is None or not CROSS_VENDOR_HELPER:
        return False
    sp = ctx.spans[i] if ctx.spans and i < len(ctx.spans) else None
    if not sp or sp[2] is None:
        return False
    if sql_node is None:
        sql_node = _hb_sql_node(sp[2], i + 1)
        if sql_node is None:
            return False
    for c in ast.walk(sp[2]):
        if isinstance(c, ast.Call) and c.args and c.args[0] is sql_node and _cv_helper_call(rel, ctx, c):
            if not CROSS_VENDOR_REQUIRE_PURPOSE:
                return True
            purpose = next((k.value for k in c.keywords if k.arg == "purpose"), None)
            return isinstance(purpose, ast.Constant) and isinstance(purpose.value, str) and bool(purpose.value.strip())
    return False



def _h_global_singleton(ctx, i, table, sql_node=None):
    """第 i 行的取樣是讀全域單例鍵、且結果不流入寫入（見 GLOBAL_SINGLETON_KEYS）。"""
    if ctx.tree is None or table == "?":
        return False
    sp = ctx.spans[i] if ctx.spans and i < len(ctx.spans) else None
    if not sp or sp[2] is None:
        return False
    if sql_node is None:
        sql_node = _hb_sql_node(sp[2], i + 1)
        if sql_node is None:
            return False
    return _gs_where_matches(ctx, sql_node, table) and not _gs_result_flows_to_write(ctx, sp[2])



# ---- HBORROW_UNBOUND：無綁定取單列，有查無自種 fallback（2026-10-01 加）----
#
# 病灶：常見的共用 helper 寫法如 `_newest_upload_id()` 是 `SELECT TOP 1 Id FROM dbo.Files ORDER BY Id DESC`，
# 查無才上傳一次。空庫會自種所以 H／H' 不報；但有列時借到的是全表最新一列，可能是別人的 Files。
# 「查無才自種」只解決空庫，解決不了「借到的不是自己的」。
# 判準：取樣查詢（TOP n／MAX・MIN／OFFSET-FETCH／結果取 [0]）的 WHERE 沒有綁到任何變數
# （自種鍵、身分鍵都經由變數帶入），也不是讀回同檔自種標記、也不是綁外層列的子查詢，
# 只是靠查無自種過關的——另列此類。綁定判準與 H 類相同（_h_bound／_h_marker_bound／_h_correlated_subquery）。
# 合格 SCAN-REVIEWED 標籤（非 TIME／DICT）照樣放行，與 H 類一致。
def _scan_borrow(rel, ctx, hits):
    """H 類逐行掃描（TOP n／MAX・MIN／OFFSET-FETCH），再以語法樹補「查詢結果取 [0]」。"""
    lines, code, flags = ctx.lines, ctx.code, ctx.flags
    is_shared = _is_shared(rel)
    str_end = _multiline_string_ends(lines)
    seen = set()
    for i, line in enumerate(lines):
        stripped = line.strip()
        if stripped.startswith("#"):
            continue
        if flags[i]:
            # docstring 內原則上跳過，但三引號 SQL 要救回（見上方註解）
            if not H_SQL_HEREDOC_RE.search(" ".join(lines[max(0, i - 6): i])):
                continue
        if _tag_releases_other(_review_tag(ctx, i)):
            continue
        # 併句：SQL 常跨行，WHERE 多半在下一行，只看單行會大量誤判。
        # 表名取錨點之後的第一個 FROM——往前找會撞到上方 CTE 定義裡的 FROM。
        # 往下只收**同一條 SQL** 的續行：碰到下一個 Python 語句就停。
        # 否則會吃到後面 `raise RuntimeError(f"… {order_code} …")` 的 {order_code}，
        # 被當成綁定而放行（來源專案實測）。
        #   三引號 SQL：用語法樹拿到字串實際結束的行，裡面的 `h.Status = 2`、單獨的 `)`、
        #   空行都是 SQL，不能當成 Python 語句而停下。
        #   其餘：碰到 _H_PY_STMT_RE 就停，上限 _H_STMT_MAX 行（長 CONCAT 欄位清單會把 FROM 推到很後面）。
        # 續行一律用去掉註解的版本：續行中間的 `# … FROM X … {x}` 不可提供表名或綁定。
        # 命中行本身保留行尾註解——行尾註解寫 SQL（`x = 1  # SELECT TOP 1 …`）由寫作規則禁止，工具照列。
        if i in str_end:
            n = min(str_end[i] - i + 1, _H_STMT_MAX)
        else:
            n = 1
            while n <= _H_STMT_MAX and i + n < len(lines) and not _H_PY_STMT_RE.match(lines[i + n]):
                if (i + n) in str_end:     # 續行接上三引號字串：整段收進來
                    n = min(str_end[i + n] - i + 1, _H_STMT_MAX)
                    break
                n += 1
        found = _h_sample(line, _write_window(code, i + 1, n - 1))
        if not found:
            continue                      # 不是取樣（如 assert 訊息裡的「TOP 1」字樣）
        pos, after, m = found
        s, e = _h_outer_scope(lines, i)
        if m:
            table = _h_resolve_cte(_tname(m.group(2)), _write_window(code, s, e - s))
            if _h_exempt_table(m, table):
                continue                  # 字典/骨架表、系統目錄查了是合規的
            if _h_global_singleton(ctx, i, table):
                continue                  # 讀全域單例鍵、結果不流入寫入（見 GLOBAL_SINGLETON_KEYS）
            if _h_max_plus_one(ctx, i):
                continue                  # MAX＋k 產新號，不指向任何既有列（見 _h_max_plus_one）
            if _h_cross_vendor_helper(rel, ctx, i):
                continue                  # 經 tenant_identity.query_other_tenant 刻意取別家（見 CROSS_VENDOR_HELPER）
        else:
            table = "?"
        # 綁定只看這條 SQL（前兩行＋到語句結束），逐行比對、保留原始引號（串接形式要靠引號判斷）。
        old_lines = [x.strip() for x in code[max(0, i - 2): i + n]]
        s0 = min(_stmt_range(ctx, i)[0], i)
        stmt_lines = [x.strip() for x in code[s0: i + n]]
        if _h_marker_bound(stmt_lines, ctx):
            continue                      # 讀回自造列，合規
        loose = None
        if _h_bound(old_lines):
            g = _hb_grade(ctx, i)
            if g is None:
                if _h_bound(stmt_lines):
                    continue              # 認不出 SQL 本體：沿用舊判準（只收窄範圍）
                g = ("UNBOUND", "綁定只出現在 SQL 上方別的語句")
            if g[0] == "BOUND":
                continue                  # 讀回自造列，合規
            loose = g
        before = _write_window(code, max(0, i - 2), i - max(0, i - 2)) + " " \
            + _write_window([line[:pos]], 0, 1)
        if _h_correlated_subquery(before, after):
            continue                      # 綁定外層列的子查詢，合規
        seen.add(i)
        if loose is not None:
            key = "HBORROW_UNBOUND" if _h_seeded_on_miss(ctx, i) \
                else ("HBORROW_SHARED" if is_shared else "HBORROW")
            _hb_route(rel, ctx, hits, i, table, stripped[:120], key, loose[1], loose[0])
            continue
        if _h_seeded_on_miss(ctx, i):
            # 查無會自種，空庫不死；但有列時借到的是「最新／最大的那一列」，可能是別家的（見 HBORROW_UNBOUND）
            hits["HBORROW_UNBOUND"].append((rel, i + 1, table, stripped[:120]))
            continue
        key = "HBORROW_SHARED" if is_shared else "HBORROW"
        hits[key].append((rel, i + 1, table, stripped[:120]))
    _scan_borrow_index0(rel, ctx, hits, seen)


def _scan_borrow_index0(rel, ctx, hits, seen):
    """H 類：查詢結果取 `[0]`——SQL 裡沒有 TOP／MAX 字樣，取第一列一樣是借一筆。

    認兩種形狀：`query("SELECT …")[0]`（含 `.splitlines()[0]` 這類中間再轉一手的），
    以及 `rows = query("SELECT …")` 之後同一函式裡 `rows[0]`。COUNT／SUM／AVG 恆回一列，不算取樣。
    seen＝逐行掃描已列的行，不重複列。
    """
    import ast
    if ctx.tree is None:
        return
    is_shared = _is_shared(rel)

    def sql_nodes(expr):
        out = []
        for n in ast.walk(expr):
            if isinstance(n, ast.JoinedStr) or (isinstance(n, ast.Constant) and isinstance(n.value, str)):
                txt = _write_window(ctx.code, n.lineno - 1, n.end_lineno - n.lineno + 1)
                if _SELECT_RE.search(txt) and H_FROM_RE.search(txt):
                    out.append(n)
        return out

    def scope_of(n):
        defs = _def_nodes_containing(ctx, n)
        return id(defs[-1]) if defs else 0

    assigned = {}
    for node in ast.walk(ctx.tree):
        if isinstance(node, ast.Assign):
            found = sql_nodes(node.value)
            if found:
                for t in node.targets:
                    if isinstance(t, ast.Name):
                        assigned[(scope_of(node), t.id)] = found[0]
    for node in ast.walk(ctx.tree):
        if not (isinstance(node, ast.Subscript) and isinstance(node.slice, ast.Constant)
                and node.slice.value == 0):
            continue
        found = sql_nodes(node.value)
        target = found[0] if found else None
        if target is None and isinstance(node.value, ast.Name):
            target = assigned.get((scope_of(node), node.value.id))
        if target is None:
            continue
        rng = range(target.lineno - 1, target.end_lineno)
        i = next((k for k in rng if _SELECT_RE.search(ctx.code[k])), target.lineno - 1)
        if any(k in seen for k in rng):
            continue
        seen.update(rng)
        text = _write_window(ctx.code, i, target.end_lineno - i)
        sm = _SELECT_RE.search(text)
        m = H_FROM_RE.search(text, sm.end()) if sm else None
        if not m or _H_AGG_ONLY_RE.match(text[sm.end(): m.start()]) \
                or H_TOP_RE.search(text[sm.end(): m.start()]):
            continue                      # 聚合恆回一列；有 TOP 的已由逐行掃描判過
        table = _tname(m.group(2))
        if _h_exempt_table(m, table):
            continue
        if _h_global_singleton(ctx, i, table, sql_node=target) or _h_max_plus_one(ctx, i, sql_node=target) \
                or _h_cross_vendor_helper(rel, ctx, i, sql_node=target):
            continue
        stmt_lines = [ctx.code[k].strip() for k in rng]
        if _h_marker_bound(stmt_lines, ctx):
            continue
        loose = None
        if _h_bound(stmt_lines):
            g = _hb_grade(ctx, i, sql_node=target)
            if g is None or g[0] == "BOUND":
                continue
            loose = g
        if _tag_releases_other(_review_tag(ctx, i)):
            continue
        if loose is not None:
            key = "HBORROW_UNBOUND" if _h_seeded_on_miss(ctx, i) \
                else ("HBORROW_SHARED" if is_shared else "HBORROW")
            _hb_route(rel, ctx, hits, i, table, ctx.lines[i].strip()[:120], key, loose[1], loose[0])
            continue
        if _h_seeded_on_miss(ctx, i):
            hits["HBORROW_UNBOUND"].append((rel, i + 1, table, ctx.lines[i].strip()[:120]))
            continue
        key = "HBORROW_SHARED" if is_shared else "HBORROW"
        hits[key].append((rel, i + 1, table, ctx.lines[i].strip()[:120]))




def _forbidden_call_lines(ctx):
    """禁用 helper 真正被呼叫的行（0-based）→ 名稱；語法樹解析失敗回 None。

    只認語法樹上的呼叫，行尾註解、一般字串裡提到名稱都不算；
    `obj.name(...)` 跨行時記在名稱所在那一行。
    """
    import ast
    if ctx.tree is None:
        return None
    found = {}
    for node in ast.walk(ctx.tree):
        if not isinstance(node, ast.Call):
            continue
        f = node.func
        name = f.id if isinstance(f, ast.Name) else f.attr if isinstance(f, ast.Attribute) else None
        if name and INVITE_BYPASS_RE.match(name + "("):
            found.setdefault(f.end_lineno - 1, name)
    return found


def _scan_invite_bypass(rel, ctx, hits):
    """I 類：禁用 helper 呼叫＋以 SQL 寫禁寫表。只有 forbidden_release_category 的合格標籤＋其機械限制放行。"""
    if INVITE_BYPASS_RE is None and INVITE_SQL_RE is None:
        return
    lines, flags = ctx.lines, ctx.flags
    calls = _forbidden_call_lines(ctx) if INVITE_BYPASS_RE is not None else None
    for i, line in enumerate(lines):
        stripped = line.strip()
        if stripped.startswith("#"):
            continue
        if flags[i] and not H_SQL_HEREDOC_RE.search(" ".join(lines[max(0, i - 6): i + 1])):
            continue
        if INVITE_BYPASS_RE is not None:
            if calls is not None:
                name = calls.get(i)
            else:
                m = INVITE_BYPASS_RE.search(ctx.code[i])
                name = m.group(1) if m and not stripped.startswith("def ") else None
            if name:
                hits["INVITE_BYPASS"].append((rel, i + 1, name, stripped[:120]))
        if INVITE_SQL_RE is None:
            continue
        rc = INVITE_RELEASE_CATEGORY
        for verb, table, released in _invite_writes(ctx, i, line, rc):
            if not released:
                hits["INVITE_BYPASS"].append((rel, i + 1, "%s %s" % (verb, table), stripped[:120]))


def _invite_writes(ctx, i, line, rc):
    """第 i 行起點的禁寫表寫入 [(動詞, 表, 是否被 rc 類別標籤放行)]。
    整條語句看（_find_writes：跨行 SQL、MERGE、SELECT INTO 都算），本行文字的比對只當補充；同動詞同表只列一次。"""
    tag_ok = bool(rc) and _review_tag(ctx, i) == rc
    out, seen = [], set()
    for v, t, c in _find_writes(ctx, i):
        if INVITE_TABLE_RE.match(t) and (v, t.lower()) not in seen:
            seen.add((v, t.lower()))
            out.append((v, t, tag_ok and _tag_releases_write(rc, v, t, c)))
    # 本行引用的 .sql 檔裡的寫入也算（E 類同樣看它）：否則把 SQL 搬進 .sql 檔、以別類標籤放行 E，就繞過禁寫表
    for v, t, c, _where in _find_sql_file_writes(ctx, i):
        if v != "EXEC-SQL" and INVITE_TABLE_RE.match(t) and (v, t.lower()) not in seen:
            seen.add((v, t.lower()))
            out.append((v, t, tag_ok and _tag_releases_write(rc, v, t, c)))
    m = INVITE_SQL_RE.search(line)
    if m and (m.group(1).split()[0].upper(), m.group(2).lower()) not in seen:
        out.append((m.group(1).split()[0].upper(), m.group(2), False))
    return out


def _scan_def(rel, ctx, hits):
    """D/E/F 三類的逐行掃描（跳過註解與說明文字，見 prose_flags）。

    放行只認語句正上方的合格標籤（parse_review_tag）；D/E/E'/F 同一把尺。
    """
    lines = ctx.lines
    for i, line in enumerate(lines, 1):
        stripped = line.strip()
        if stripped.startswith("#") or ctx.flags[i - 1]:
            continue
        cat = _review_tag(ctx, i - 1)

        # E：直接寫入 DB（DELETE 不列——teardown 自清合規）。write_only 類別逐筆看限制。
        for verb, table, cols in _find_writes(ctx, i - 1):
            if not _write_in_scope(table) or _tag_releases_write(cat, verb, table, cols):
                continue
            key = "DBWRITE_SKELETON" if _is_skeleton(table) else "DBWRITE"
            hits[key].append((rel, i, "%s %s" % (verb, table), stripped[:120]))
        # 本行引用的 .sql 檔：檔內寫入歸屬到本行，標籤判準同上（見 _find_sql_file_writes）
        for verb, table, cols, where in _find_sql_file_writes(ctx, i - 1):
            if (verb != "EXEC-SQL" and not _write_in_scope(table)) or _tag_releases_write(cat, verb, table, cols):
                continue
            key = "DBWRITE_SKELETON" if _is_skeleton(table) else "DBWRITE"
            label = ("%s %s" % (verb, table) if verb == "EXEC-SQL"
                     else "%s %s（%s）" % (verb, table, os.path.basename(where.rsplit(":", 1)[0])))
            hits[key].append((rel, i, label, ("%s ← %s" % (where, stripped))[:120]))
        if _tag_releases_other(cat):
            continue

        # D：業務代碼格式（hardcode.code_patterns）
        for p in CODE_PATTERNS:
            for m in p["regex"].finditer(line):
                code = m.group(1) if m.groups() else m.group(0)
                if p["fake"] is not None and (p["fake"].search(line) or p["fake"].match(code)):
                    continue
                hits["VENDOR"].append((rel, i, code, stripped[:120]))
            if p["numeric"] is not None:
                for m in p["numeric"].finditer(line):
                    if p["context"] is not None and not p["context"].search(line):
                        continue
                    if p["fake"] is not None and p["fake"].search(line):
                        continue
                    hits["VENDOR"].append((rel, i, m.group(1) if m.groups() else m.group(0), stripped[:120]))

        # F（account_rule="uppercase_alias"）：全大寫代號＋語境詞；structural 另由 _scan_alias_structural 處理
        if ACCOUNT_RULE == "uppercase_alias" and ALIAS_CTX is not None and ALIAS_CTX.search(line):
            bucket = "ALIAS_ASSERT" if ASSERT_CTX.search(line) else "ALIAS"
            for m in ALIAS_RE.finditer(line):
                a = m.group(1) if m.groups() else m.group(0)
                if ALIAS_FAKE_PREFIX is not None and ALIAS_FAKE_PREFIX.match(a):
                    continue  # 測試自造的假身分＝刻意值，不列
                if len(a) >= ALIAS_MIN_LEN and a.upper() not in ALIAS_STOP:
                    hits[bucket].append((rel, i, a, stripped[:120]))


# ---- F 類結構判準（account_rule="structural"）用的辨識函式 ----
# 指派左側的名稱（`INVALID_USERNAME = "…"`、`user: str = "…"`）：名稱本身是刻意值時整行的帳號字面值不列
ASSIGN_NAME_RE = re.compile(r"^\s*([A-Za-z_][\w.]*)\s*(?::[^=]*)?=(?!=)")
# 帳號欄位直接給字面值（`username="alice"`、`"login": "BOB"`）：欄位名是帳號欄位（見 Rules.is_account_key），大小寫與長度不限
KEY_VALUE_RE = re.compile(r"""(?:\b(?P<k1>[A-Za-z_]\w*)\s*(?::\s*[A-Za-z_][\w\[\]., ]*)?=(?!=)\s*"""
                          r"""|["'](?P<k2>[A-Za-z_][\w-]*)["']\s*(?::|\]\s*=(?!=))\s*)[fru]*["'](?P<v>[^"'\s{}$%]{1,64})["']""")
# 比較運算：`x.owner == "JDOE"` 或 `"JDOE" == x.owner`（斷言裡的帳號期望值）
CMP_RE = re.compile(r"""\b([A-Za-z_][\w.]*)\s*(?:==|!=)\s*[fru]*(["'])([^"'\s]{1,64})\2"""
                    r"""|[fru]*["']([^"'\s]{1,64})["']\s*(?:==|!=)\s*([A-Za-z_][\w.]*)""")
# 名稱裡出現這些字＝UI 元件／畫面文字的常數（btn_login、username_input、login_button_text、account_title），
# 值是選擇器或顯示文字，不是帳號
UI_WORDS = {"btn", "button", "input", "txt", "text", "title", "label", "link", "field", "selector", "locator", "css",
            "xpath", "placeholder", "heading", "header", "tab", "menu", "icon", "msg", "message", "error", "hint",
            "page", "url", "path", "form", "modal", "dialog", "panel", "box", "el", "elem", "element", "sel", "loc",
            "caption", "tooltip", "banner", "toast", "alert", "prompt", "img", "image", "row", "col", "cell"}
# 接在帳號字樣後面、整個名稱仍代表帳號值的尾字（login_name、account_id、owner_email、login_user）
ACCOUNT_SUFFIX = {"id", "name", "no", "email", "mail", "user"}
# 單獨出現時語意有歧義的帳號字樣，與要求搭配的人員修飾字
AMBIGUOUS_ACCOUNT_HEADS = {"account"}
PERSON_QUALIFIERS = {"user", "login", "employee", "staff", "member", "admin", "test", "operator"}
# 登入帳號的長相：英文字母開頭、英數與 ._- 組成、不含空白、至少一個小寫字母、沒有連續 6 位以上數字
# （帳號號碼 1000000000001／US123456789、全大寫代號 ACC-X、含空白或中文的戶名都不符）
LOGIN_ID_LIKE = re.compile(r"^(?=.*[a-z])(?!.*\d{6})[A-Za-z][A-Za-z0-9._-]{1,63}$")
# 本身就代表帳號的字（不必在參數檔 account_context 裡）：user = "alice"、TEST_USER、current_user
BUILTIN_ACCOUNT_HEADS = {"user"}
# 名稱以這些字結尾＝信箱欄位（信箱本身就是身分）
EMAIL_WORDS = {"email", "mail"}
# 帳號字樣前面若是這些字，指的是機制或非人員的帳戶（bank_account、sso_login、auto_login），不是某個人的帳號
NON_PERSON_QUALIFIERS = {"bank", "billing", "payment", "savings", "checking", "credit", "debit", "service", "storage",
                         "cloud", "ledger", "expense", "revenue", "tax", "social", "sso", "auto", "oauth", "saml", "ldap",
                         "openid", "remember", "guest", "anonymous", "system", "default_type",
                         # 資料庫／服務連線帳號（DB_USER、smtp_user）：是連線設定，不是被測系統的使用者帳號
                         "db", "database", "sql", "mysql", "postgres", "pg", "redis", "mongo", "smtp", "ftp", "sftp",
                         "ssh", "proxy", "ldap", "mq", "kafka", "rabbit", "broker", "cache"}
# 系統寄件／客服信箱（support_email、sender_email）：不是某個人的帳號
SYSTEM_MAIL_WORDS = {"support", "noreply", "reply", "sender", "from", "notify", "notification", "system", "service",
                     "helpdesk", "webmaster", "postmaster", "bounce", "mailer", "daemon"}
# 連線呼叫的 user=／username= 是資料庫帳號（pymysql.connect(user="root")）：只看呼叫名**本身**的動詞
CONNECT_VERBS = {"connect"}   # 只認 connect 動詞；engine／pool／from_url 等只認下方明列的連線用戶端（search_engine、get_connection 不算）
# 直接指派字典的設定名稱（DB_CONFIG = {…}、DATABASES = {…}）
CONNECT_TARGET_WORDS = {"db", "database", "databases", "conn", "connection", "dsn", "datasource", "redis", "mongo", "pg",
                        "postgres", "mysql", "sql"}
# 服務連線物件（smtp.login、ftp.login）：它們的 login 是服務帳號，不是被測系統的使用者
CONN_OWNERS = {"smtp", "ftp", "sftp", "ssh", "imap", "pop", "ldap", "mq", "kafka", "redis", "mongo", "smb"}
# 登入動詞前的「機制」字（oauth_login、social_login、saml_login）：參數是身分提供者，不是帳號
LOGIN_MECHANISMS = {"oauth", "social", "saml", "sso", "openid", "ldap", "oidc"}
# 欄位名含這些字＝服務連線帳號（sasl_plain_username、connection_user、smtp_user），不是被測系統的使用者帳號
SERVICE_TOKENS = {"sasl", "connection", "conn", "dsn", "smtp", "ftp", "sftp", "ssh", "imap", "kafka", "redis", "mongo",
                  "ldap", "db", "database"}


def _code_mask(ln):
    """一行裡字串內容換成空白（引號保留、反斜線跳脫的引號不結束字串）：括號配對不被字串裡的 ( ) { } 干擾。"""
    out, q, esc = [], None, False
    for c in ln:
        if q:
            if esc:
                out.append(" ")
                esc = False
                continue
            if c == "\\":
                out.append(" ")
                esc = True
                continue
            out.append(c if c == q else " ")
            if c == q:
                q = None
        else:
            out.append(c)
            if c in "\"'":
                q = c
    return "".join(out)


# 連線類呼叫：呼叫名本身（最後一段）含 connect／engine…，或是常見的連線用戶端類別
CONNECT_CALL_RE = re.compile(r"(?:^|\.)(?:MongoClient|Redis|StrictRedis|create_engine|create_async_engine|URL\.create|create_pool"
                             r"|(?:aio)?redis\.from_url|Redis\.from_url|FTP|FTP_TLS|SMTP|SMTP_SSL|IMAP4|IMAP4_SSL|KafkaProducer"
                             r"|KafkaConsumer|SSHClient)$")


def connection_context(lines, i, pos):
    """第 i 行 pos 所在的值是不是資料庫／服務連線設定。從它往外逐層找未閉合的 ( [ {（可跨行，最多 40 行；字串裡的
    括號不算），任一層符合就是：
      ① 連線類呼叫的參數：呼叫名**最後一個字**是 connect／engine／pool／dsn，或是 MongoClient／Redis／URL.create／
         FTP／SMTP／Kafka 用戶端（db.get_user(…)、url_for(…)、get_connection_user(…) 不算）
      ② 直接指派給連線設定名稱的字典：DB_CONFIG = {…}、db_config = dict(…)、DATABASES = {…}、{"db": {…}}
         （db_user = api.get(…) 是呼叫結果，不算）
    不看區塊裡有沒有 host／port／driver 之類的鍵：login(driver=…, username=…)、headers={"Host": …} 這類
    同呼叫的兄弟參數很常見，拿來豁免會漏掉寫死的帳號。"""
    j, depth = i, 0
    while j >= 0 and i - j < 40:
        code = _code_mask(lines[j])
        k = (pos if j == i else len(code)) - 1
        while k >= 0:
            c = code[k]
            if c in ")]}":
                depth += 1
            elif c in "([{":
                if depth > 0:
                    depth -= 1
                else:
                    head = code[:k]
                    call = re.search(r"([A-Za-z_][\w.]*)\s*$", head) if c == "(" else None
                    if call:
                        name = call.group(1)
                        last_toks = name_tokens(name.rsplit(".", 1)[-1])
                        if CONNECT_CALL_RE.search(name) or (last_toks and last_toks[-1] in CONNECT_VERBS):
                            return True
                    # 字典鍵要看原文（code 已把字串內容遮成空白）：{"db": {…}}
                    target = re.search(r"""(?:([A-Za-z_]\w*)\s*=\s*(?:dict\s*)?|["']([A-Za-z_]\w*)["']\s*:\s*)$""",
                                       lines[j][:k])
                    if target and (c == "{" or head.rstrip().endswith("dict")) \
                            and any(t in CONNECT_TARGET_WORDS for t in name_tokens(target.group(1) or target.group(2))):
                        return True
            k -= 1
        j -= 1
    return False


# 登入類呼叫：名稱（去掉 as／with／user／by 尾字後）以這些動詞結尾，且前面不是檢查／模擬／畫面動作字
# （verify_login、wait_for_login、mock_login、click_login 的第一個字串不是帳號）
LOGIN_VERBS = {"login", "logon", "signin", "impersonate", "authenticate"}
LOGIN_VERB_SEQS = (["sign", "in"], ["log", "in"], ["switch", "user"])
# 動詞前面出現這些字＝檢查／等待／模擬登入的 helper，第一個字串不是帳號（verify_login、wait_for_login、mock_login）；
# 角色前綴（admin_login、user_login、do_login）仍是登入
NOT_LOGIN_PREFIXES = {"verify", "wait", "assert", "mock", "with", "check", "expect", "ensure", "is", "has", "should",
                      "fake", "stub", "get", "set", "handle", "on", "after", "before", "skip", "require", "requires",
                      "test", "patch", "spy", "validate", "confirm", "await", "until", "for",
                      # 畫面動作（click_login、goto_login）：參數是按鈕文字或語系，不是帳號
                      "click", "submit", "goto", "go", "open", "navigate", "visit", "show", "press", "tap", "fill"}
# 帳號前面的參數：名稱裡有這些字＝它本身就在傳帳號（login(page, USER, …)、login(page, cfg.user, …)），帳號位置不是後面的字串
ACCOUNT_ARG_WORDS = {"user", "username", "account", "login", "name", "email", "mail", "owner", "alias", "id", "cred",
                     "creds", "credential", "credentials", "identity", "who", "role"}


def name_tokens(name):
    """識別字斷詞（snake_case 與 camelCase）：btnLogin → [btn, login]、LOGIN_BUTTON_TEXT → [login, button, text]。"""
    out = []
    for part in re.split(r"[_\W]+", name or ""):
        out += [t.lower() for t in re.findall(r"[A-Z]+(?![a-z])|[A-Z]?[a-z]+|\d+", part)]
    return out


def ui_named(name):
    return any(t in UI_WORDS for t in name_tokens(name))
# 顯示用：密碼／token 類欄位的值遮掉（違規清單會印原始碼、寫進 markdown）
SECRET_VALUE_RE = re.compile(
    r"""((?:passw(?:or)?d|passwd|pwd|pass|pw|secret|token|api[_-]?key|apikey|credential)\w*["']?\s*[=:]\s*[fru]*)(["'])(?:\\.|(?!\2)[^\\])*\2""", re.I)
# H 類的敘述界線：下一個（上一個）SQL 敘述的開頭——綁定參數要在「同一句」查詢裡才算
SQL_START_RE = re.compile(r"(?<![.\w])(?:SELECT|INSERT|UPDATE|DELETE|MERGE)\s", re.I)


def is_login_call(name):
    """呼叫名稱是不是「登入」：login、login_as、sign_in、signInAs、impersonate、switch_user。
    get_login_url、login_form.fill（最後的呼叫是 fill）不算。"""
    owner = name_tokens((name or "").rsplit(".", 1)[0]) if "." in (name or "") else []
    if any(t in CONN_OWNERS for t in owner):
        return False                             # smtp.login、ftp.login：服務連線帳號，不是被測系統的使用者
    toks = name_tokens((name or "").rsplit(".", 1)[-1])
    if toks == ["switch", "user"]:
        return True
    while len(toks) > 1 and toks[-1] in ("as", "with", "user", "by"):
        toks.pop()
    if not toks:
        return False
    if toks[-1] in LOGIN_VERBS:
        head = toks[:-1]
    elif toks[-2:] in LOGIN_VERB_SEQS:
        head = toks[:-2]
    else:
        return False
    return not any(t in NOT_LOGIN_PREFIXES or t in LOGIN_MECHANISMS for t in head)


# 控制代碼：名稱斷詞後含這些字（page、admin_page、self.driver、browser_context、page_obj），或就是單字母 p／b
HANDLE_WORDS = {"page", "pages", "driver", "browser", "context", "ctx", "client", "session", "self", "api", "app", "db",
                "request", "req", "http", "frame", "tab", "window", "pw", "playwright"}


def _handle_arg(text):
    """登入呼叫第 0 個參數是不是「控制代碼」（page、admin_page、self.driver、browser_context、p）。
    只看第 0 個：帳號位置因此只可能是第 0 或第 1 個參數，不會一路往後把密碼當帳號。"""
    t = text.strip()
    if not re.match(r"^[a-z_][\w]*(?:\.[a-z_]\w*)*$", t):
        return False
    if t in ("p", "b"):
        return True
    toks = name_tokens(t.replace(".", "_"))
    if any(w in ACCOUNT_ARG_WORDS for w in toks):
        return False                             # login(self.username, "pw")：帳號在變數上，後面的字串是密碼
    return any(w in HANDLE_WORDS for w in toks)


def _py_str_spans(text, i=0):
    """text[i:] 裡的 Python 字串字面值 [(起, 迄, 引號)]（含三引號；跳脫字元跳過；# 之後是註解）。
    假設 i 處不在字串裡。沒收尾的字串延伸到結尾。"""
    spans = []
    n = len(text)
    while i < n:
        c = text[i]
        if c == "#":
            nl = text.find("\n", i)
            if nl < 0:
                break
            i = nl + 1
            continue
        if c in "\"'":
            d = text[i:i + 3] if text[i:i + 3] in ('"""', "'''") else c
            j = i + len(d)
            while j < n and not text.startswith(d, j):
                j += 2 if text[j] == "\\" else 1
            end = min(n, j + len(d))
            spans.append((i, end, d))
            i = end
            continue
        i += 1
    return spans


def _call_end(text, start):
    """start（左括號之後）起、同一層的右括號位置（字串裡的括號不算）；沒有收尾回 len(text)。"""
    depth = 0
    spans = {a: b for a, b, _d in _py_str_spans(text, start)}
    j = start
    while j < len(text):
        if j in spans:
            j = spans[j]
            continue
        c = text[j]
        if c == "#":
            nl = text.find("\n", j)
            j = len(text) if nl < 0 else nl + 1
            continue
        if c in "([{":
            depth += 1
        elif c in ")]}":
            if depth == 0:
                return j
            depth -= 1
        j += 1
    return len(text)


# 依角色登入（login_as(page, "admin")）：角色名對到的帳密由環境變數／設定提供，不是寫死的帳號。
# 只有「角色字、且這次呼叫後面沒有任何字串字面值（密碼）」才算角色；login_as(page, "admin", "admin123") 照擋
ROLE_WORDS = {"admin", "administrator", "viewer", "manager", "editor", "guest", "operator", "approver", "reviewer",
              "staff", "member", "owner", "superuser", "supervisor", "user", "customer", "buyer", "seller", "vendor",
              "auditor", "readonly", "read_only", "author", "moderator", "agent", "tester", "anonymous", "anon",
              "sysadmin", "support", "finance", "accountant", "approver1", "approver2"}


def _role_only(line, pos_args, idx, args):
    """登入呼叫在帳號位置之後，沒有任何字串字面值、沒有位置參數、也沒有密碼類關鍵字參數（password=、pw=、secret=…）。
    login(page, "user", PW) 的 PW 是密碼 → "user" 是帳號，不是角色。"""
    if len(pos_args) > idx + 1:
        return False
    after = [(a0, a1) for a0, a1 in args if a0 >= pos_args[idx][1]]
    for a0, a1 in after:
        t = line[a0:a1]
        if _py_str_spans(t):
            return False
        km = re.match(r"^\s*([A-Za-z_]\w*)\s*=(?!=)", t)
        if km and re.search(r"pass|pwd|pw$|secret|token|cred", km.group(1), re.I):
            return False
    return True


def login_call_literals(line):
    """登入類呼叫的第一個字串位置參數 [(值, 引號位置)]（關鍵字參數交給欄位名判準）。"""
    out = []
    for m in re.finditer(r"([A-Za-z_][\w.]*)\s*\(", line):
        if not is_login_call(m.group(1)):
            continue
        j, depth, start = m.end(), 0, m.end()
        args = []
        while j < len(line):
            c = line[j]
            if c in "\"'":
                q = j + 1
                while q < len(line) and line[q] != c:
                    q += 2 if line[q] == "\\" else 1
                j = min(len(line), q + 1)
                continue
            if c in "([{":
                depth += 1
            elif c in ")]}":
                if depth == 0:
                    args.append((start, j))
                    break
                depth -= 1
            elif c == "," and depth == 0:
                args.append((start, j))
                start = j + 1
            j += 1
        pos_args = [(a0, a1) for a0, a1 in args if not re.match(r"^\s*[A-Za-z_]\w*\s*=(?!=)", line[a0:a1])]
        # 帳號位置：第 0 個位置參數；第 0 個是控制代碼（page、self.driver）時是第 1 個。再往後一律不看——
        # login(page, customer, "S3cret") 的帳號在變數 customer 上，後面的字串是密碼，不得當成帳號
        idx = 1 if pos_args and _handle_arg(line[pos_args[0][0]:pos_args[0][1]]) else 0
        if idx < len(pos_args):
            a0, a1 = pos_args[idx]
            text = line[a0:a1]
            lm = re.match(r"^\s*([fru]*)([\"'])([^\"']*)\2\s*$", text, re.I)
            if lm and "f" not in lm.group(1).lower():   # f-string（f"{user}"）是變數組出來的，不是寫死
                if lm.group(3).lower() in ROLE_WORDS and _role_only(line, pos_args, idx, args):
                    continue                     # 角色名、後面沒有密碼（字面值、位置參數、密碼類關鍵字參數都沒有）
                out.append((lm.group(3), a0 + text.index(lm.group(2))))
    return out


def login_call_secret_spans(line):
    """登入呼叫裡、帳號之後的字串位置參數（多半是密碼）的 (起, 迄)：顯示時要遮。"""
    spans = []
    for m in re.finditer(r"([A-Za-z_][\w.]*)\s*\(", line):
        if not is_login_call(m.group(1)):
            continue
        seen_account = False
        end = _call_end(line, m.end())           # 只看這個呼叫自己的括號裡（不得一路遮到後面幾行的呼叫）
        for a, b, _d in _py_str_spans(line[:end], m.end()):
            while a > 0 and line[a - 1] in "fruFRUbB":
                a -= 1                           # 字串前綴（f"…"、r'…'）一起算
            if seen_account:
                spans.append((a, b))
            seen_account = True
    return spans


def _enclosing_call(line, pos):
    """pos 所在、尚未閉合的最內層呼叫名稱（沒有就回空字串）。"""
    depth = 0
    for j in range(pos - 1, -1, -1):
        c = line[j]
        if c == ")":
            depth += 1
        elif c == "(":
            if depth:
                depth -= 1
                continue
            m = re.search(r"([A-Za-z_][\w.]*)\s*$", line[:j])
            return m.group(1) if m else ""
    return ""


def _snip(text):
    """違規清單顯示用的原始碼片段：密碼／token 類欄位的值、登入呼叫裡帳號之後的字串參數（多半是密碼）一律遮罩。

    報告與違規清單可能轉交他人，Authorization 標頭的 Bearer／Basic 值、網址內嵌的帳號密碼也一併遮掉。
    只遮「長得像憑證」的值，避免把一般英文（"Basic info"、"Bearer tokens"）也遮掉：
      同一行有 auth／credential 字樣（含 basic_auth、AUTH_HEADER 這類命名）時，Bearer／Basic 後面 6 字元以上的值一律遮；
      沒有這類字樣時只遮 Bearer 後面「至少 6 字元、且含數字或 . _ - = + / ~」的值，Basic 不遮。"""
    text = text or ""
    if re.search(r"(?i)auth|credential", text):
        text = re.sub(r"(?i)\b(Bearer)(\s+)[A-Za-z0-9._~+/=-]{6,}", r"\1\2***", text)
        text = re.sub(r"(?i)\b(Basic)(\s+)[A-Za-z0-9+/]{6,}={0,2}", r"\1\2***", text)
    else:
        text = re.sub(r"(?i)\b(Bearer)(\s+)(?=[A-Za-z0-9._~+/=-]*[\d._~+/=-])[A-Za-z0-9._~+/=-]{6,}", r"\1\2***", text)
    text = re.sub(r"(//[^/\s:@\"'`]+):[^@\s\"'`/]+@", r"\1:***@", text)
    for a, b in reversed(login_call_secret_spans(text)):
        q = text[a:b]
        quote = q.lstrip("fruFRU")[0]
        text = text[:a] + quote + "***" + quote + text[b:]
    # SQL 的 VALUES ( 之後的值一律遮（可能是密碼；VALUES (NOW(), 'pw') 這類含函式呼叫的也涵蓋）。
    # 先認出 VALUES 所在的 Python 字串在哪裡收尾：SQL 裡的字面值與收尾之後的參數 tuple（("bob", "Hunter2!")）都要遮，
    # 不能從 SQL 字串中間開始配對引號（會把 `", ("` 當成一個字串，真正的值反而露出）
    vm = re.search(r"\bVALUES\s*\(", text, re.I)
    if vm:
        close = None
        host = [s for s in _py_str_spans(text) if s[0] < vm.start() < s[1]]
        if host:
            close, hq = host[0][1] - len(host[0][2]), host[0][2]
        else:
            # 三引號 SQL 的續行（開頭引號在前幾行）：這行裡第一個三引號就是收尾
            tm = re.search(r'"""|\'\'\'', text[vm.end():])
            if tm and not _py_str_spans(text[:vm.start()]):
                close, hq = vm.end() + tm.start(), tm.group(0)
        mask = lambda q: q.group(1) + "***" + q.group(1)   # noqa: E731
        if close is not None:
            sql_q = "'" if hq[0] == '"' else '"'
            inner = re.sub(r"(%s)(?:\\.|(?!\1).)*\1" % sql_q, mask, text[vm.end():close])
            after = text[close + len(hq):]
            for a, b, d in reversed(_py_str_spans(after)):
                after = after[:a] + d + "***" + d + after[b:]
            text = text[:vm.end()] + inner + text[close:close + len(hq)] + after
        else:
            text = text[:vm.end()] + re.sub(r"""(["'])(?:\\.|(?!\1).)*\1""", mask, text[vm.end():])
    return SECRET_VALUE_RE.sub(lambda m: m.group(1) + m.group(2) + "***" + m.group(2), text)
EMAIL_RE = re.compile(r"""["']([\w.+-]+@([\w-]+(?:\.[\w-]+)+))["']""")
ACCOUNT_STOP = {"TRUE", "FALSE", "NULL", "NONE", "ASC", "DESC", "POST", "GET", "PUT", "PATCH", "DELETE",
              "JSON", "HTTP", "HTTPS", "HTML", "UTF", "SQL", "API", "URL", "AND", "NOT",
              "ROLE", "TEXT", "NAME", "CODE", "DATE", "TIME", "YES", "OK",
              # 按鈕／畫面上的動作字（BTN_LOGIN = "LOGIN"、login_button = "SUBMIT"）
              "LOGIN", "LOGOUT", "SIGNIN", "SIGNUP", "SUBMIT", "CANCEL", "SAVE", "CONFIRM", "BUTTON", "ENTER",
              "NEXT", "BACK", "CLOSE", "SEARCH", "RESET", "EDIT", "ADD", "REMOVE", "APPLY", "SEND", "LOAD", "OPEN"}


class AccountRules(object):
    """F 類結構判準（account_rule="structural"）用的參數：帳號欄位字樣、假身分、刻意值。"""

    def __init__(self, cfg):
        hc = cfg.get("hardcode") or {}
        self.intentional = qa_config.intentional_regex(cfg)
        fake = [re.escape(p) for p in cfg.get("fake_identity_prefixes") or [] if p]
        self.fake_prefix = re.compile("^(?:%s)" % "|".join(fake), re.I) if fake else None
        self.fake_domains = [d.lower() for d in cfg.get("fake_email_domains") or []]
        ctx = [re.escape(s) for s in hc.get("account_context") or [] if s]
        self.account_ctx = re.compile("|".join(ctx), re.I) if ctx else None
        # 帳號字樣斷詞：單字的（username、login、owner…）當「帳號字」，多字的（user_id、created_by）當結尾序列
        seqs = [name_tokens(w) for w in hc.get("account_context") or [] if w and not re.search(r"[^\x00-\x7f]", w)]
        self.account_heads = {q[0] for q in seqs if len(q) == 1} | BUILTIN_ACCOUNT_HEADS
        self.account_seqs = [q for q in seqs if len(q) > 1]

    def is_account_key(self, key, val=None):
        """欄位／參數名是否代表帳號值（結構判準，看名稱「最後」是什麼，不看「含不含」）：
          - 最後一個字是帳號字樣：username、default_login、owner、"login"
          - 帳號字樣＋帳號尾字：login_name、account_name、owner_email；多字的帳號字樣（user_id、created_by）以結尾比對
          - 含 UI 元件字樣（btn_login、username_input、account_title）不算
        所以 login_provider、LOGIN_ENDPOINT、account_plan、account_type 這類設定常數不會被當成帳號。"""
        if not key or ui_named(key):
            return False
        if any(t in SERVICE_TOKENS for t in name_tokens(key)):
            return False                         # sasl_plain_username、connection_user：服務連線帳號
        if name_tokens(key)[-1:] and name_tokens(key)[-1] in EMAIL_WORDS:
            # email、user_email、owner_mail：信箱欄位本身就是身分；support_email、sender_email 是系統信箱
            return not any(t in SYSTEM_MAIL_WORDS for t in name_tokens(key))
        if re.search(r"[^\x00-\x7f]", key):
            return bool(self.account_ctx and self.account_ctx.search(key))   # 中文欄位名：含帳號字樣即算
        toks = name_tokens(key)
        if not toks:
            return False
        if any(len(seq) > 1 and toks[-len(seq):] == seq for seq in self.account_seqs):
            return True                          # user_id、userId、created_by、createdBy
        core = list(toks)
        while len(core) > 1 and core[-1] in ACCOUNT_SUFFIX and core[-1] not in self.account_heads:
            core.pop()                           # login_user_name → login、account_id → account
        if core[-1] not in self.account_heads:
            return False
        # 帳號字樣前面是「機制／非人員」修飾（bank_account、sso_login、auto_login）＝不是某個人的帳號
        if len(core) >= 2 and core[-2] in NON_PERSON_QUALIFIERS:
            return False
        # account 單獨出現有歧義：前面有人員字樣直接算；否則看值像不像登入帳號
        if core[-1] in AMBIGUOUS_ACCOUNT_HEADS and not (len(core) >= 2 and core[-2] in PERSON_QUALIFIERS):
            return bool(val is not None and LOGIN_ID_LIKE.match(val))
        return True

    def account_value(self, val):
        """字面值能不能是帳號：選擇器、網址／路徑／檔名、樣板、按鈕動作字、假身分前綴、刻意值、假網域信箱都不算。"""
        if not val or re.match(r"^[#.\[/:>*]", val) or re.search(r"[=\[\]>{}\s]", val):
            return False
        if re.search(r"://|[/\\]|\.(?:json|ya?ml|txt|html?|csv|xml|png|jpe?g)$", val, re.I):
            return False
        if val.upper() in ACCOUNT_STOP or (self.fake_prefix and self.fake_prefix.match(val)) or self.is_intentional(val):
            return False
        if "@" in val:
            local, _sep, dom = val.partition("@")
            dom = dom.lower()
            if any(dom == d or dom.endswith("." + d) for d in self.fake_domains):
                return False
            if (self.fake_prefix and self.fake_prefix.match(local)) or self.is_intentional(local):
                return False
        return True

    def is_intentional(self, name):
        return bool(self.intentional and self.intentional.search(name))


def _scan_alias_structural(rel, ctx, hits):
    """F／F'（account_rule="structural"）：寫死帳號與信箱——只認四種「位置」（字面值本身分不出是帳號還是狀態值）：
      ① 帳號欄位的值：username="alice"、"login": "BOB"、owner_id = "u1"（欄位名結構見 AccountRules.is_account_key）
      ② 登入類呼叫的第一個字串位置參數：login("ALICE")、login_as(page, "alice")
      ③ 帳號語境裡的信箱
      ④ 與帳號欄位比較的字面值：order.owner == "JDOE"（F' 參考類）
    放行只認語句正上方的合格標籤（write_only 類別不放行）。"""
    import bisect
    rules = _ACCOUNT_RULES
    if rules is None:
        return
    lines = list(ctx.code if ctx.code is not None else ctx.lines)
    lines += [""] * (len(ctx.lines) - len(lines))
    prose = {k for k, f in enumerate(ctx.flags) if f} | {k for k, ln in enumerate(ctx.lines)
                                                         if ln.strip().startswith("#")}
    code_only = "\n".join((" " * len(ln)) if k in prose else ln for k, ln in enumerate(lines))
    starts = [0]
    for ln in lines:
        starts.append(starts[-1] + len(ln) + 1)
    login_hits = {}
    for val, pos in login_call_literals(code_only):
        li = bisect.bisect_right(starts, pos) - 1
        login_hits.setdefault(li, []).append((val, pos - starts[li]))
    masked = list("\n".join(lines))
    for a, b in login_call_secret_spans(code_only):
        for k in range(a + 1, b - 1):
            if masked[k] != "\n":
                masked[k] = "*"
    disp_lines = "".join(masked).split("\n")
    for i, line in enumerate(lines):
        if i in prose:
            continue
        am = ASSIGN_NAME_RE.match(line)
        if am and rules.is_intentional(am.group(1).rsplit(".", 1)[-1]):
            continue
        cands = []   # (字面值, 起點)
        for m in KEY_VALUE_RE.finditer(line):
            key, val, pos = m.group("k1") or m.group("k2"), m.group("v"), m.start("v") - 1
            if not rules.is_account_key(key, val) or rules.is_intentional(key) or not rules.account_value(val):
                continue
            ktoks = name_tokens(key)
            if ktoks[-1:] and ktoks[-1] in EMAIL_WORDS and "@" not in val:
                continue                         # email = "abc"：格式驗證用的無效輸入，不是某個人的信箱
            if ktoks and ktoks[-1] in ("user", "username") and connection_context(lines, i, pos):
                continue                         # DB 連線設定字典或 connect() 的帳號參數：連線帳號，不是某個人的帳號
            cands.append((val, pos))
        for val, pos in login_hits.get(i, ()):
            if rules.account_value(val):
                cands.append((val, pos))
        for m in CMP_RE.finditer(line):
            key = (m.group(1) or m.group(5) or "").rsplit(".", 1)[-1]
            val = m.group(3) if m.group(1) else m.group(4)
            pos = (m.start(3) if m.group(1) else m.start(4)) - 1
            if rules.is_account_key(key, val) and rules.account_value(val):
                cands.append((val, pos))
        if rules.account_ctx:
            for m in EMAIL_RE.finditer(line):
                addr, dom = m.group(1), m.group(2).lower()
                local = addr.split("@", 1)[0]
                if any(dom == d or dom.endswith("." + d) for d in rules.fake_domains):
                    continue
                if (rules.fake_prefix and rules.fake_prefix.match(local)) or rules.is_intentional(local):
                    continue
                seg = re.split(r"[,{\[;]", line[:m.start()])[-1]
                enc = _enclosing_call(line, m.start())
                if "." in enc and any(t in CONN_OWNERS for t in name_tokens(enc.rsplit(".", 1)[0])):
                    continue                     # smtp.login("noreply@…")：服務連線帳號
                if rules.account_ctx.search(seg) or rules.account_ctx.search(enc):
                    cands.append((addr, m.start()))
        if not cands or _tag_releases_other(_review_tag(ctx, i)):
            continue
        stripped = _snip(disp_lines[i].strip())
        done = set()
        for val, pos in sorted(cands, key=lambda c: c[1]):
            if pos in done:
                continue
            done.add(pos)
            # 參考類（斷言）只看這個字面值本身是不是比較運算的一側；同一行別處有 == 不能連帶降級
            prev = line[:pos].rstrip()
            after = line[pos + len(val) + 2:].lstrip()
            bucket = "ALIAS_ASSERT" if (re.search(r"(?:==|!=|\bin)$", prev) or after.startswith(("==", "!="))
                                        or line.lstrip().startswith("assert") or "expect(" in line) else "ALIAS"
            hits[bucket].append((rel, i + 1, val, stripped[:120]))


# ---- E'' 類：呼叫會直接寫 DB 的共用函式（2026-09-29 加）----
#
# 測試檔寫 `sql.seed_order_payment_fields(...)`，檔內沒有任何 INSERT 字樣，E 類看不到；
# 那段 INSERT 在共用 helper 裡，又貼了 SCAN-REVIEWED——兩頭各自過關，中間的洞沒人看。
# 實測 helpers/ 內 15 個會寫業務表的函式，被測試呼叫 44 次。
#
# 同日補齊（寧可錯殺不可放過）：
#   - 呼叫「未達例外清單」函式（函式內有業務表寫入沒標合格標籤）的呼叫端改列 E''-B 阻擋；
#     函式本身補好標籤或改走產品入口後自動解除。全數標好的仍列 E''（參考）
#   - 多層追蹤：A 呼叫 B、B 才寫 DB，A 也算會寫 DB；A 的判定取 A 與所有下游的最差者
#   - import 形式：`import helpers.sql` 後 `helpers.sql.fn()`、`from x import *`、
#     本資料夾的裸名 import（pytest 把測試所在目錄放進 sys.path，`import page` 指的是同資料夾的 page.py）
#   - class 方法：`Cls.meth()`、`Cls(...).meth()`、`v = Cls(...)` 後 `v.meth()`、類別內 `self.meth()`
#   - 函式當引用傳遞（`request.addfinalizer(sql.reset_x)`）視同呼叫
# ⚠ 仍看不到的：物件經 fixture 或參數傳進來再呼叫方法（型別要執行期才知道）、getattr 動態取名。
_E2_SKIP_DIRS = ("__pycache__", ".runs", "outputs", "tools", "reports", "_reports", "node_modules")
_INDEX_ERRORS = []


def _module_name(rel):
    """`helpers/sql.py` → `helpers.sql`；`orders/__init__.py` → `orders`。"""
    mod = rel[:-3].replace("/", ".")
    return mod[: -len(".__init__")] if mod.endswith(".__init__") else mod


def _iter_py(root, errors=None):
    """root 底下所有 .py → (絕對路徑, 相對 E2E_ROOT 的路徑)；讀不到的目錄記進 errors。"""
    def onerror(e):
        if errors is not None:
            errors.append("%s（%s）" % (os.path.relpath(getattr(e, "filename", "") or root, E2E_ROOT)
                                       .replace("\\", "/"), type(e).__name__))
    for dirpath, dirnames, filenames in os.walk(root, onerror=onerror):
        dirnames[:] = sorted(d for d in dirnames if d not in _E2_SKIP_DIRS and not d.startswith("."))
        for fn in sorted(filenames):
            if fn.endswith(".py"):
                path = os.path.join(dirpath, fn)
                yield path, os.path.relpath(path, E2E_ROOT).replace("\\", "/")



def _import_bindings(tree, rel, modules, objects):
    """本檔 import 進來的名稱 → (名稱→模組, 名稱→(模組, 物件名))。

    modules＝全庫模組名集合；objects＝{模組: 該模組頂層函式與類別名集合}（`import *` 展開用）。
    """
    import ast
    here = _module_name(rel)
    pkg = rel.rsplit("/", 1)[0].replace("/", ".") if "/" in rel else ""

    def as_module(name):
        if name in modules:
            return name
        sib = f"{pkg}.{name}" if pkg else name
        return sib if sib in modules else None

    mod_alias, obj_alias = {}, {}
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for a in node.names:
                if a.asname:
                    m = as_module(a.name)
                    if m:
                        mod_alias[a.asname] = m
                else:
                    top = a.name.split(".")[0]      # `import helpers.sql` 綁定的是 helpers
                    m = as_module(top)
                    mod_alias[top] = m or top
        elif isinstance(node, ast.ImportFrom):
            base = node.module or ""
            if node.level:                  # 相對 import：`from .page import X`
                parts = here.split(".")[:-1]
                parts = parts[: len(parts) - (node.level - 1)] if node.level > 1 else parts
                base = ".".join(p for p in parts + ([base] if base else []) if p)
            else:
                base = as_module(base) or base
            for a in node.names:
                if a.name == "*":
                    for o in objects.get(base, ()):
                        obj_alias[o] = (base, o)
                    continue
                full = f"{base}.{a.name}" if base else a.name
                if full in modules:          # `from helpers import sql`
                    mod_alias[a.asname or a.name] = full
                else:                        # `from helpers.sql import seed_x`
                    obj_alias[a.asname or a.name] = (base, a.name)
    return mod_alias, obj_alias


def _dotted(expr):
    """`a.b.c` → ["a", "b", "c"]；不是純名稱鏈回 None。"""
    import ast
    parts = []
    while isinstance(expr, ast.Attribute):
        parts.append(expr.attr)
        expr = expr.value
    if not isinstance(expr, ast.Name):
        return None
    parts.append(expr.id)
    return parts[::-1]


def _file_refs(tree, rel, modules, objects, local_names):
    """本檔每個呼叫／函式引用 → [(ast 節點, (模組, 限定名))]。限定名：函式 `fn`、方法 `Cls.meth`。"""
    import ast
    here = _module_name(rel)
    mod_alias, obj_alias = _import_bindings(tree, rel, modules, objects)

    def resolve_name(name):
        if name in obj_alias:
            return obj_alias[name]
        if name in local_names:
            return (here, name)
        return None

    # `v = Cls(...)`：之後 v.meth() 解成 Cls.meth（依名稱，不分 scope——寧可多列）
    var_class = {}

    def resolve_ref(expr, cls_name):
        if isinstance(expr, ast.Attribute) and isinstance(expr.value, ast.Call):   # Cls(...).meth
            c = resolve_ref(expr.value.func, cls_name)
            return (c[0], f"{c[1]}.{expr.attr}") if c else None
        parts = _dotted(expr)
        if not parts:
            return None
        head, rest = parts[0], parts[1:]
        if not rest:
            return resolve_name(head)
        if head in ("self", "cls") and cls_name and len(rest) == 1:
            return (here, f"{cls_name}.{rest[0]}")
        if head in mod_alias:
            mod = mod_alias[head]
            while len(rest) > 1 and f"{mod}.{rest[0]}" in modules:
                mod, rest = f"{mod}.{rest[0]}", rest[1:]
            return (mod, ".".join(rest))
        if head in var_class and len(rest) == 1:
            c = var_class[head]
            return (c[0], f"{c[1]}.{rest[0]}")
        c = resolve_name(head)
        return (c[0], ".".join([c[1]] + rest)) if c else None

    for node in ast.walk(tree):
        if isinstance(node, ast.Assign) and isinstance(node.value, ast.Call):
            c = resolve_ref(node.value.func, None)
            if c:
                for t in node.targets:
                    if isinstance(t, ast.Name):
                        var_class[t.id] = c
    # 每個節點所屬的 class（self.meth() 用）
    owner = {}
    for node in ast.walk(tree):
        if isinstance(node, ast.ClassDef):
            for sub in ast.walk(node):
                owner.setdefault(id(sub), node.name)
    out, as_func = [], set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Call):
            as_func.add(id(node.func))
    for node in ast.walk(tree):
        if isinstance(node, ast.Call):
            t = resolve_ref(node.func, owner.get(id(node)))
            if t:
                out.append((node, t))
        elif isinstance(node, (ast.Name, ast.Attribute)) and id(node) not in as_func \
                and isinstance(getattr(node, "ctx", None), ast.Load):
            t = resolve_ref(node, owner.get(id(node)))
            if t:
                out.append((node, t))       # 函式當引用傳遞（之後才被呼叫）
    return out


def _unused_nested_ranges(fn):
    """fn 內沒被用到的巢狀函式的行範圍：名稱在 fn 裡（扣掉它自己的本體）沒有被讀取過、也沒有裝飾器。
    被呼叫、被當值傳出（callback）或被裝飾器註冊（@request.addfinalizer）就算用到，
    它的寫入照樣算 fn 的，不會變成漏擋。巢狀 class 不往下找：方法以 W().go()、with W():、W() 執行，
    名稱不會被讀取，一律算用到。"""
    import ast
    nested, stack = [], list(ast.iter_child_nodes(fn))
    while stack:
        x = stack.pop()
        if isinstance(x, ast.ClassDef):
            continue
        if isinstance(x, (ast.FunctionDef, ast.AsyncFunctionDef)):
            nested.append(x)
        stack.extend(ast.iter_child_nodes(x))
    out = []
    for n in nested:
        if n.decorator_list:
            continue
        used = any(isinstance(x, ast.Name) and x.id == n.name and isinstance(x.ctx, ast.Load)
                   and not (n.lineno <= x.lineno <= n.end_lineno) for x in ast.walk(fn))
        if not used:
            out.append((n.lineno, n.end_lineno))
    return out


def _helper_write_index():
    """全庫非測試檔（test_*.py 以外）中會寫 DB 的函式與方法，含經由呼叫其他函式間接寫入的。

    回傳 {模組名: {限定名: (寫入是否全數有合格標籤, 是否間接)}}，另以 "__modules__" 鍵帶
    (全庫模組名集合, {模組: 頂層名稱集合}) 供呼叫端解析 import。
    不論這次掃哪個資料夾都建全庫索引——測試呼叫的 helper 多半不在同資料夾。
    """
    import ast
    files = {}
    for path, rel in _iter_py(E2E_ROOT, _INDEX_ERRORS):
        if os.path.basename(rel).startswith("test_"):
            continue
        try:
            with open(path, encoding="utf-8-sig", errors="replace") as fh:
                src = fh.read()
        except OSError as exc:
            _INDEX_ERRORS.append("%s（%s）" % (rel, type(exc).__name__))
            continue
        ctx = _file_ctx(src)
        ctx.path = path
        if ctx.tree is not None:
            files[_module_name(rel)] = (rel, ctx)
    modules = set(files)
    objects, funcs = {}, {}         # 模組 → 頂層名稱；(模組, 限定名) → 函式節點
    for mod, (rel, ctx) in files.items():
        names = set()
        for node in ctx.tree.body:
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                names.add(node.name)
                funcs[(mod, node.name)] = node
            elif isinstance(node, ast.ClassDef):
                names.add(node.name)
                for sub in node.body:
                    if isinstance(sub, (ast.FunctionDef, ast.AsyncFunctionDef)):
                        funcs[(mod, f"{node.name}.{sub.name}")] = sub
        objects[mod] = names
    # 直接寫入：函式本體內每一條寫入語句；有一處寫入沒合格標籤就算未達例外清單
    direct, callees = {}, {}
    for mod, (rel, ctx) in files.items():
        local = objects[mod]
        refs = _file_refs(ctx.tree, rel, modules, objects, local)
        for key, node in ((k, n) for k, n in funcs.items() if k[0] == mod):
            has_write, justified = False, True
            # 外層沒用到的巢狀函式（沒呼叫、也沒當值傳出）不會因為呼叫外層而執行：它的寫入與呼叫不算外層的
            skip = _unused_nested_ranges(node)
            for i in range(node.lineno - 1, min(node.end_lineno, len(ctx.lines))):
                if ctx.lines[i].strip().startswith("#") or ctx.flags[i] or any(a <= i + 1 <= b for a, b in skip):
                    continue
                # 範圍與 E 類直接寫入同一套（write_scope="listed" 只看 biz／骨架表；.sql 檔整支執行照算）
                writes = ([w for w in _find_writes(ctx, i) if _write_in_scope(w[1])]
                          + [w[:3] for w in _find_sql_file_writes(ctx, i)
                             if w[0] == "EXEC-SQL" or _write_in_scope(w[1])])
                if not writes:
                    continue
                has_write = True
                # 「未達例外清單」要跟阻擋清單一致：E' 自 09-29 起也阻擋，骨架表寫入沒標籤同樣算未達
                cat = _review_tag(ctx, i)
                if any(not _tag_releases_write(cat, v, t, c) for v, t, c in writes):
                    justified = False
            if has_write:
                direct[key] = justified
            callees[key] = {t for n, t in refs
                            if node.lineno <= n.lineno <= node.end_lineno and t in funcs and t != key
                            and not any(a <= n.lineno <= b for a, b in skip)}
    # 多層：反覆傳遞到不再變動（呼叫圖可能有環，用不動點而非遞迴）
    # 判定只會由「合格」變「未達」、不會反向，所以必定收斂。
    writes = dict(direct)
    changed = True
    while changed:
        changed = False
        for key, cs in callees.items():
            sub = [writes[c] for c in cs if c in writes]
            if not sub:
                continue
            ok = direct.get(key, True) and all(sub)
            if key not in writes or (writes[key] and not ok):
                writes[key] = ok
                changed = True
    index = {}
    for (mod, name), ok in writes.items():
        index.setdefault(mod, {})[name] = (ok, (mod, name) not in direct)
    index["__modules__"] = (modules, objects)
    return index


def _scan_helper_calls(rel, ctx, index, hits):
    """本檔對 _helper_write_index 內函式的呼叫與引用（用語法樹解析 import 與呼叫，不靠字面比對）。"""
    if ctx.tree is None:
        return
    modules, objects = index["__modules__"]
    here = _module_name(rel)
    local = objects.get(here, set())
    seen = set()
    for node, (mod, name) in _file_refs(ctx.tree, rel, modules, objects, local):
        if mod == here or name not in index.get(mod, {}):
            continue
        if (node.lineno, mod, name) in seen:
            continue
        seen.add((node.lineno, mod, name))
        ok, indirect = index[mod][name]
        how = "間接寫入" if indirect else "直接寫入"
        if ok:
            hits["HELPER_WRITE"].append((rel, node.lineno, f"{mod}.{name}", f"寫入皆有合格標籤（{how}）"))
        else:
            hits["HELPER_WRITE_BLOCK"].append((rel, node.lineno, f"{mod}.{name}", f"未達例外清單（{how}）"))



def _scan_restore(rel, ctx, hits):
    """C 類（未退役時）：只在註解與說明文字行看還原字樣。"""
    for i, ln in enumerate(ctx.lines):
        if not (ln.strip().startswith("#") or ctx.flags[i] or (ctx.comment_lines and i in ctx.comment_lines)):
            continue
        m = RESTORE_RE.search(ln)
        if m and not RESTORE_EXCLUDE.search(ln):
            hits["RESTORE"].append((rel, i + 1, m.group(0).strip()[:60], ""))


def _scan_one(rel, path, src, hits, helper_index):
    ctx = _file_ctx(src)
    ctx.path = path
    # A：業務資料列 Id 常數（註解與說明文字除外）
    for m in BIZ_ID_RE.finditer(src):
        name, val = m.group(1), m.group(2)
        if (DICT_HINT is not None and DICT_HINT.search(name)) or (INTENTIONAL_HINT is not None
                                                                   and INTENTIONAL_HINT.search(name)):
            continue
        line = src[: m.start()].count("\n") + 1
        if line <= len(ctx.flags) and ctx.flags[line - 1]:
            continue
        hits["HARD"].append((rel, line, name, val))
    # B：外部種子 SQL（註解與 docstring 內的說明文字不算——記錄「已經修好了」的說明不該讓指標變紅）
    for m in SEED_RE.finditer(src):
        line = src[: m.start()].count("\n") + 1
        if line <= len(ctx.lines):
            t = ctx.lines[line - 1].strip()
            if t.startswith("#") or ctx.flags[line - 1] or (ctx.comment_lines and (line - 1) in ctx.comment_lines
                                                            and m.start() - src.rfind("\n", 0, m.start()) - 1
                                                            >= len(ctx.code[line - 1])):
                continue
        hits["SEED"].append((rel, line, m.group(0).strip()[:60], ""))
    if "RESTORE" not in RETIRED:
        _scan_restore(rel, ctx, hits)
    _scan_def(rel, ctx, hits)
    if ACCOUNT_RULE == "structural":
        _scan_alias_structural(rel, ctx, hits)
    _scan_borrow(rel, ctx, hits)
    _scan_invite_bypass(rel, ctx, hits)
    scan_autofill(rel, src, hits)
    if helper_index is not None:
        _scan_helper_calls(rel, ctx, helper_index, hits)
    _scan_review_tags(rel, ctx, hits)


def scan_file(rel, path, src, hits, helper_index=None):
    """掃一支檔；顯示欄（第 4 欄：原始碼片段）一律遮罩密碼類值。指紋只用第 3 欄，不受影響。"""
    before = {k: len(v) for k, v in hits.items()}
    _scan_one(rel, path, src, hits, helper_index)
    for k, v in hits.items():
        if k in ("AUTOFILL_REVIEWED", "REVIEW_MALFORMED", "REVIEW_TAG_INVALID", "HELPER_WRITE",
                 "HELPER_WRITE_BLOCK"):
            continue
        for n in range(before.get(k, 0), len(v)):
            r = v[n]
            if len(r) == 4 and isinstance(r[3], str):
                v[n] = (r[0], r[1], r[2], _snip(r[3]))


def scan(cfg, target="all", errors=None):
    """掃描 tests/e2e（target＝"all"｜資料夾｜""＝根目錄的檔）。回傳 hits；資料夾不存在回 None。

    errors（list）：讀不到的檔加進去——呼叫端據此判定「掃描不完整」，不得當成乾淨。"""
    configure(cfg)
    hits = {k: [] for k in _ALL_ORDER}
    root = E2E_ROOT
    if target in ("", "."):
        walk = [(path, rel) for path, rel in ((os.path.join(root, f), f) for f in sorted(os.listdir(root)))
                if rel.endswith(".py") and os.path.isfile(path)]
    else:
        base = root if target == "all" else os.path.join(root, target)
        if not os.path.isdir(base):
            return None
        walk = list(_iter_py(base, errors))
    del _INDEX_ERRORS[:]
    helper_index = _helper_write_index() if HELPER_SCAN else None
    if errors is not None:
        errors.extend(_INDEX_ERRORS)
    for path, rel in walk:
        try:
            with open(path, encoding="utf-8-sig", errors="replace") as fh:
                src = fh.read()
        except OSError as exc:
            if errors is not None:
                errors.append("%s（%s）" % (rel, type(exc).__name__))
            continue
        scan_file(rel, path, src, hits, helper_index)
    return {k: v for k, v in hits.items() if k in ORDER}


# 顯示順序與標題；ORDER 中「非阻擋」的幾類只列不計入 exit code
_ALL_ORDER = ("HARD", "SEED", "RESTORE", "VENDOR", "DBWRITE", "DBWRITE_SKELETON",
              "ALIAS", "ALIAS_ASSERT", "AUTOFILL", "AUTOFILL_REVIEWED",
              "HBORROW", "HBORROW_SHARED", "HBORROW_UNBOUND", "HBORROW_OTHER", "HBORROW_LOOSE", "INVITE_BYPASS",
              "HELPER_WRITE_BLOCK", "HELPER_WRITE", "REVIEW_TAG_INVALID", "REVIEW_MALFORMED")
_ALL_LABELS = {
    "HARD": "A 業務資料列 Id 寫死（DB 重建即失效）",
    "SEED": "B 外部種子 SQL 依賴（要人工先跑）",
    "RESTORE": "C teardown 還原他人資料（參考：只能刪自己造的）",
    "VENDOR": "D 業務代碼寫死（換庫／換身分即失效）",
    "DBWRITE": "E 直接寫入資料表（繞過產品入口；任何表都算，放行只認就地合格標籤）",
    "DBWRITE_SKELETON": "E' 直接寫入骨架表（放行規則同 E）",
    "ALIAS": "F 寫死帳號／信箱（換一顆 token 就全垮）",
    "ALIAS_ASSERT": "F' 帳號出現在斷言（參考：多為 mock 固定值，逐案判）",
    "AUTOFILL": "G helper 替產品補欄位（參考：測試資料比產品產出完美，遮蔽缺陷）",
    "AUTOFILL_REVIEWED": "G' 已覆核（帶 G-REVIEWED 註記，僅供清點；正本＝程式碼註解）",
    "HBORROW": "H 借一筆現成的（滿庫有效、空庫直接死；查無沒有自種後路）",
    "HBORROW_SHARED": "H' 同上但在共用層（hardcode.shared_helper_dirs）",
    "HBORROW_UNBOUND": "H-FB 無綁定取單列（查無會自種，但有列時借到的可能是別人的；參考）",
    "HBORROW_OTHER": "H-OTHER 刻意取別的身分卻沒走跨身分專用入口（身分欄位 <>／NOT IN、取別人類函式；參考）",
    "HBORROW_LOOSE": "H-LOOSE 綁定只是排除條件／子句注入／上方別的語句（參考；修完後升回 H／H'／H-FB）",
    "INVITE_BYPASS": "I 繞過產品入口（禁用 helper／禁寫表，不允許例外）",
    "HELPER_WRITE_BLOCK": "E''-B 呼叫「未達例外清單」的寫 DB 共用函式（函式本身補好合格標籤或改走產品入口後自動解除）",
    "HELPER_WRITE": "E'' 呼叫會寫 DB 的共用函式（參考；函式內寫入皆已標合格標籤）",
    "REVIEW_TAG_INVALID": "R SCAN-REVIEWED 標籤不合格或不生效（參考；該標籤不放行任何命中）",
    "REVIEW_MALFORMED": "覆核註記格式錯誤（G-REVIEWED 缺理由／缺日期／結論不是 safe|real，未放行）",
}
_BASE_BLOCKING = ("HARD", "SEED", "VENDOR", "DBWRITE", "DBWRITE_SKELETON", "ALIAS",
                  "HBORROW", "HBORROW_SHARED", "INVITE_BYPASS", "HELPER_WRITE_BLOCK")
ORDER = tuple(k for k in _ALL_ORDER if k != "RESTORE")
LABELS = {k: v for k, v in _ALL_LABELS.items() if k != "RESTORE"}
BLOCKING = _BASE_BLOCKING
FIX_HINT_LINES = None
RETIRED = {"RESTORE"}
HELPER_SCAN = True
SHARED_DIRS = ["helpers/"]


def fingerprint(key, rel, line, a, b):
    """違規指紋：**刻意不含行號**（行號會隨無關編輯漂移）。「類別|檔案|違規內容」；
    baseline 另記每個指紋的處數：同一檔對同一張表再多寫一處，超過登記處數的部分算新增。"""
    return "%s|%s|%s" % (key, rel, a)


def fingerprint_counts(hits):
    """當前阻擋類違規 → {指紋: 處數}。"""
    counts = {}
    for k in BLOCKING:
        for row in hits.get(k, ()):
            fp = fingerprint(k, *row)
            counts[fp] = counts.get(fp, 0) + 1
    return counts


def split_by_baseline(hits, baseline):
    """回傳 (新增違規, 存量違規)；baseline＝{指紋: 登記處數}，為 None 時全部算新增。

    同一指紋依掃描順序（檔內由上而下）取前 N 處當存量、其餘算新增——
    不看行號，所以行號漂移不影響；多寫一處就多一處新增。
    """
    new_hits, old_hits = {}, {}
    for key in ORDER:
        new_hits[key], old_hits[key] = [], []
        used = {}
        for row in hits.get(key, ()):
            fp = fingerprint(key, *row)
            if key in BLOCKING and baseline is not None and used.get(fp, 0) < baseline.get(fp, 0):
                used[fp] = used.get(fp, 0) + 1
                old_hits[key].append(row)
            else:
                new_hits[key].append(row)
    return new_hits, old_hits


_MD_WEIGHT = {"VENDOR": 3, "DBWRITE": 2, "HARD": 3, "SEED": 3, "RESTORE": 0,
              "ALIAS": 1, "DBWRITE_SKELETON": 1, "ALIAS_ASSERT": 0,
              "INVITE_BYPASS": 3, "HBORROW": 2, "HBORROW_SHARED": 1, "HBORROW_UNBOUND": 1, "HBORROW_OTHER": 0,
              "HBORROW_LOOSE": 1, "AUTOFILL": 1, "AUTOFILL_REVIEWED": 0, "HELPER_WRITE": 0,
              "HELPER_WRITE_BLOCK": 2, "REVIEW_TAG_INVALID": 0, "REVIEW_MALFORMED": 0}


def write_markdown(hits, path):
    """輸出逐檔違規清單（供派工用）。"""
    missing = set(ORDER) - set(_MD_WEIGHT)
    assert not missing, "write_markdown 的 weight 缺類別：%s" % sorted(missing)
    per_file = {}
    for key in ORDER:
        for rel, line, a, b in hits.get(key, ()):
            per_file.setdefault(rel, {}).setdefault(key, []).append((line, a, b))
    ranked = sorted(per_file.items(),
                    key=lambda kv: (-sum(_MD_WEIGHT[k] * len(v) for k, v in kv[1].items()), kv[0]))
    out = ["# 測試資產硬編違規逐檔清單", "",
           "> 由 `tools/hardcode_check.py all --md <路徑>` 產生；判準正本即該工具的 docstring。",
           "> 註解與 docstring 內的命中不計。`DELETE FROM` 不列（teardown 自清合規）。",
           "", "## 總計", "", "| 類別 | 處數 | 檔案數 | 計入 exit code |", "|---|---|---|---|"]
    for key in ORDER:
        rows = hits.get(key, ())
        out.append("| %s | %d | %d | %s |" % (LABELS[key], len(rows), len({r[0] for r in rows}),
                                              "是" if key in BLOCKING else "否"))
    out += ["", "違規檔案共 %d 個。" % len(ranked), "", "---", "", "## 逐檔明細", ""]
    for rel, groups in ranked:
        tag = " / ".join("%s×%d" % (k, len(v)) for k, v in groups.items() if _MD_WEIGHT[k] > 0)
        out += ["### `%s`%s" % (rel, ("　　" + tag) if tag else ""), ""]
        for key in ORDER:
            if key not in groups:
                continue
            out += ["**%s**" % LABELS[key], ""]
            for line, a, b in groups[key]:
                out.append("- `:%s` `%s` — `%s`" % (line, a, str(b).replace("|", "\\|")))
            out.append("")
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    with open(path, "w", encoding="utf-8", newline="\n") as fh:
        fh.write("\n".join(out) + "\n")
    return len(ranked)


def write_review_db(hits, db_path):
    """G 類覆核狀態寫進 sqlite——衍生總表（整表重建），正本是程式碼裡的註記。"""
    import sqlite3
    from datetime import datetime
    os.makedirs(os.path.dirname(db_path), exist_ok=True)
    con = sqlite3.connect(db_path)
    try:
        con.execute("CREATE TABLE IF NOT EXISTS hygiene_g_reviews (rel TEXT NOT NULL, line INTEGER,"
                    " field TEXT, status TEXT NOT NULL, note TEXT, scanned_at TEXT NOT NULL)")
        con.execute("DELETE FROM hygiene_g_reviews")
        now = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        rows = []
        for rel, line, field, note in hits.get("AUTOFILL_REVIEWED", ()):
            m = _G_REVIEWED_RE.search(note or "")
            status = "real" if m and m.group(1).lower() == "real" else "reviewed"
            rows.append((rel, line, field, status, note, now))
        for rel, line, field, _last in hits.get("AUTOFILL", ()):
            rows.append((rel, line, field, "pending", None, now))
        con.executemany("INSERT INTO hygiene_g_reviews (rel,line,field,status,note,scanned_at)"
                        " VALUES (?,?,?,?,?,?)", rows)
        con.commit()
        return len(rows)
    finally:
        con.close()


_PER_ROW_KEYS = ("HARD", "SEED", "INVITE_BYPASS", "REVIEW_TAG_INVALID", "REVIEW_MALFORMED")


def _print_group(key, rows):
    print("\n=== %s：%d 處 / %d 檔 ===" % (LABELS[key], len(rows), len({r[0] for r in rows})))
    for rel, line, a, b in sorted(rows)[:40]:
        print("  %s:%s  %s%s" % (rel, line, a, (" = %s" % b) if b and key == "HARD" else
                                 ("  %s" % b if b else "")))
    if len(rows) > 40:
        print("  …另有 %d 處（完整清單用 --md）" % (len(rows) - 40))


def fix_hint():
    if FIX_HINT_LINES is not None:
        return list(FIX_HINT_LINES)
    pre = " / ".join("%s_*" % p for p in INTENTIONAL_LIST) or "（未設定）"
    return [
        "修法（【測試資料來源】三選一）：",
        "  a 走真實業務流程長出來（常態，不論成本）",
        "  b 封閉例外：只限例外類別（正本：python tools/hardcode_check.py --list-categories），"
        "就地掛 SCAN-REVIEWED 標籤＋產品端證據，自種自清",
        "  c 依賴既有資料：僅限字典／設定類，且期望值查來源推導",
        "身分類（帳號／信箱／業務代碼）一律從當前生效的設定反查，不寫死也不宣告成常數。",
        "H 借一筆現成的 → 查無就走產品入口自種：rows = query(...); return rows[0] if rows else create_x()",
        "刻意值命名慣例（qa-webwright.json intentional_prefixes，工具自動不列）：%s" % pre,
        "標籤格式：# SCAN-REVIEWED: safe[<類別>] — <理由> — 證據 <產品端檔>:<行>"
        "（G 類用 `# G-REVIEWED: safe — <產品端證據>（YYYY-MM-DD）`）",
    ]


def _load_cfg_or_exit():
    cfg = qa_config.load_or_exit()
    try:
        configure(cfg)
    except HardcodeConfigError as exc:
        print("[qa-webwright] 參數檔錯誤：tests/e2e/%s 的 %s" % (qa_config.CONFIG_NAME, exc), file=sys.stderr)
        sys.exit(2)
    return cfg


def main(argv=None):
    qa_config.force_utf8_stdio()
    raw = sys.argv[1:] if argv is None else argv
    if "--probe" in raw:
        print("[拒絕] --probe 不提供（需連特定 DB 實查 Id 是否存在）。"
              "要實查請透過 qa-webwright.json 的 db.connector 自行查詢。")
        return 2
    cfg = _load_cfg_or_exit()
    if "--list-categories" in raw:
        return list_categories(as_json="--json" in raw)
    ap = argparse.ArgumentParser(description="測試資產硬編檢查")
    ap.add_argument("target", nargs="?", default="all")
    ap.add_argument("--md", default=None, metavar="PATH")
    ap.add_argument("--review-db", nargs="?", const=os.path.join(cfg.root, ".runs", "results.sqlite"),
                    default=None, metavar="PATH")
    bl.add_args(ap, bl.default_path(cfg.root, TOOL))
    args = ap.parse_args(raw)
    target = args.target.strip("/\\")
    target = "" if target == "." else target
    note = qa_config.missing_note(cfg)
    if note:
        print(note)

    errors = []
    hits = scan(cfg, target, errors)
    if hits is None:
        print("找不到資料夾：%s" % os.path.join(cfg.root, target))
        return 2
    if errors:
        # 掃描不完整：不得回報「沒有違規」，也不得據此重寫 baseline／review-db
        print("[ERROR] 讀不到 %d 個檔，掃描不完整（不當成乾淨、不寫 baseline）：%s" % (len(errors), "、".join(errors[:10])))
        print("QA-TOOL-RESULT: scan-error")
        return 2

    if args.review_db:
        n = write_review_db(hits, args.review_db)
        r_n, p_n = len(hits.get("AUTOFILL_REVIEWED", ())), len(hits.get("AUTOFILL", ()))
        print("[review-db] 已寫入 %s：%d 筆（已覆核 %d / 待覆核 %d；正本＝程式碼註記；本表整表重建，僅供清點）"
              % (args.review_db, n, r_n, p_n))

    if args.write_baseline:
        rc, msgs = bl.write_counts(args.write_baseline, fingerprint_counts(hits), args.why, args.allow_raise,
                                   full_scan=(args.target == "all"), tool="hardcode_check", unit="處違規")
        print("\n".join(msgs))
        return rc

    shown = hits
    base = None
    if args.baseline:
        base, legacy = bl.load_counts_for_gate(args.baseline)
        if base is None:
            print("[警告] 找不到 baseline：%s（本次以全量計）" % args.baseline)
        elif legacy:
            print("[警告] %s 是舊格式（只有指紋、沒有處數）：每個指紋以 1 處計，同檔同表的第 2 處起列為新增。"
                  % args.baseline)
            print("       跑 `--write-baseline --why …` 轉成新格式（轉換時以當下實際處數登記）。")
        if base is not None:
            shown, _old = split_by_baseline(hits, base)

    blocking_total = sum(len(shown[k]) for k in BLOCKING)
    for key in ORDER:
        if shown[key]:
            _print_group(key, shown[key])
    letters = "/".join(LABELS[k].split(" ")[0] for k in BLOCKING)
    if base is not None:
        exempt = sum(len(hits[k]) - len(shown[k]) for k in BLOCKING)
        print("\n[baseline] 存量豁免 %d 處（%s）" % (exempt, args.baseline))
        print("[baseline] 本次**新增**阻擋類違規：%d 處（%s）" % (blocking_total, letters))
    else:
        print("\n阻擋類（%s）合計 %d 處。" % (letters, blocking_total))

    if args.md:
        n = write_markdown(hits, args.md)
        print("逐檔清單（%d 檔，全量）已寫入：%s" % (n, args.md))

    if blocking_total or shown.get("REVIEW_TAG_INVALID") or shown.get("REVIEW_MALFORMED"):
        print("")
        print("\n".join(fix_hint()))
    if blocking_total:
        print("QA-TOOL-RESULT: violations")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
