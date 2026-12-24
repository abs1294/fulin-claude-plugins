"""專案參數檔載入：`tests/e2e/qa-webwright.json`。

所有 qa-webwright 工具（drift_check / gen_catalog / skip_audit / hardcode_check /
i18n_locator_check / sweep_residue / env_gates / pytest plugin）一律從這裡取專案專屬值，
**不在工具裡寫死**業務表名、刻意值前綴、port、測試資料前綴。

找檔順序：
  1. 環境變數 QA_E2E_ROOT（指向 tests/e2e 目錄）
  2. 本檔所在 tools/ 的上一層（scaffold 會把工具複製到 <專案>/tests/e2e/tools/）

缺檔 → 全部走 DEFAULTS（`found=False`），工具照常可跑；
檔案存在但 JSON 壞掉或型別不對 → 丟 ConfigError（明確錯誤，不猜）。
"""
import copy
import json
import os
import sys

CONFIG_NAME = "qa-webwright.json"

# 刻意值命名慣例（提示文字與工具實作必須同一來源）。
# 測 not-found、守門佔位、刻意缺席的值用這些字樣命名，稽核工具就不列入違規；
# hook 的修法提示也從工具輸出取這份清單，不自己另寫一份。
DEFAULT_INTENTIONAL_PREFIXES = [
    "NONEXISTENT", "PLACEHOLDER", "MISSING", "NOT_FOUND",
    "INVALID", "FAKE", "DUMMY", "BAD",
]

DEFAULTS = {
    "schema_version": 1,
    # 測試造的業務資料名稱類欄位一律帶這個前綴（殘留清掃依此定位）
    "test_data_prefix": "E2E-",
    "intentional_prefixes": list(DEFAULT_INTENTIONAL_PREFIXES),
    # 測試自己捏的假身分（帳號 / 部門代碼）前綴：本來就不必真實存在，等同刻意值
    "fake_identity_prefixes": ["QA", "E2E", "ZZ", "MOCK", "DUMMY", "FAKE", "TEST"],
    "fake_email_domains": ["example.com", "example.org", "example.net", "test", "invalid", "localhost"],
    # 業務主體表：測試直接 INSERT/UPDATE ＝繞過產品入口（E 類，阻擋）
    "biz_tables": [],
    # 骨架/字典表：直接寫入風險較低（E' 類，參考）
    "skeleton_tables": [],
    # port 歸屬閘：[{ "label": "前端", "port": 5173 } | { "label": "後端", "url_env": "QA_API_URL" }]
    "ports": [],
    "residue": {
        # 每項：{table, marker_column, pk_column, created_column?, children:[{table, fk_column}]}
        "targets": [],
    },
    "db": {
        # 可插拔 DB 連線："module:factory"（factory() 回傳帶 query(sql, params)/execute(sql, params) 的物件）
        # 或 "sqlite:<相對 tests/e2e 的路徑>"。null ＝未設定（殘留清掃會明確報錯）。
        "connector": None,
    },
    "coverage": {
        "file": "COVERAGE.md",
        "header": ["使用情境（白話）", "測試函式", "覆蓋"],
        "placeholder": "待補",
        "locked_section": "🔒 鎖定",
        "xfail_section": "xfail",
        # 情境數口徑：all_rows＝COVERAGE.md 所有表格資料列（只略過情境表頭與 xfail 表頭），
        #   ✅／❌／⚠️ 看整列（與既有專案 CATALOG 數字一致）；scenario_table＝只數情境表、只看「覆蓋」欄
        "count_mode": "all_rows",
        # xfail 彙集：until_next_h2＝含 xfail 的 `## ` 標題底下直到下一個 `## `（含 ### 子表）；
        #   titled_tables＝只收標題含 xfail 的那層表
        "xfail_collect": "until_next_h2",
        # 情境表「測試函式」欄只寫引用、本資料夾沒有、別的資料夾有 → true＝當跨資料夾指路不算幽靈；false＝算幽靈
        "cell_ref_cross_folder_exempt": True,
        # 稽核略過的第一層資料夾名（不分大小寫；. 與 __ 開頭一律略過）
        "skip_dirs": ["tools", "reports", "_reports", "outputs", "node_modules", "helpers"],
        # 直接放在 tests/e2e 根的測試檔是否當「根資料夾」稽核
        "include_root": True,
    },
    "catalog": {
        "file": "CATALOG.md",
        # 資料夾索引欄位（依序）：folder title scen funcs ok partial missing last_date batch
        #   orphans passed failed other drift
        "columns": ["folder", "title", "scen", "funcs", "ok", "partial", "missing", "last_date", "batch",
                    "orphans"],
        # xfail／鎖定 bug 兩張彙集表最前面要不要加「資料夾」欄
        "folder_column": False,
        # 專案自訂的靜態段落：[{title, file（相對 tests/e2e）| text, position: before_locked|after_locked}]
        "static_sections": [],
        # 鎖定 bug 節來源：coverage＝各 COVERAGE.md「鎖定」節匯集；file:<相對 tests/e2e 的 md>＝原樣嵌入該檔
        "locked_source": "coverage",
    },
    # 執行紀錄（.runs/results.sqlite）
    "runs": {
        # 「最後執行」不採計的批次名（SQL LIKE 樣式）：預設排除帶 @<站台> 的目標站台輪
        "exclude_batch_like": ["%@%"],
        # 批次名後綴：這個環境變數有值、且不在 skip 清單時，批次名記成 <批次>@<值>；null＝不加後綴
        "batch_suffix_env": None,
        "batch_suffix_skip_values": ["", "localhost"],
    },
    # pytest 啟動衛生閘：開跑前跑一次全庫檢查（預設 hardcode_check all --baseline），有新增違規整輪中止
    "hygiene_gate": {
        "enabled": False,
        "command": ["tools/hardcode_check.py", "all", "--baseline"],
        "timeout_s": 600,
        "skip_env": ["QA_SKIP_HYGIENE_GATE", "E2E_SKIP_HYGIENE_GATE"],
        "exit_code": 4,
    },
    # skip 分類判準開關
    "skip_audit": {
        # true＝沿用寬鬆結構判準（任何 0、任何 <>= 字元都算 A）；false＝只認數量語境
        "legacy_structural": False,
        # true＝理由含「已存在」不判 D（D 排除）；false＝「資料已存在（前次殘留）」判 D
        "existing_excludes_d": True,
    },
    # 批次 runner（run_batch.py）
    "batch": {
        # 每個目錄開跑前的探針指令（相對 tests/e2e 執行；exit 0＝通過）；空＝不探
        "probe_command": [],
        "probe_wait_s": 60,
        "probe_max_wait_s": 21600,
        # 輸出含這些 regex 任一＝被環境閘中止：停止後續目錄
        "gate_markers": ["環境不完備", "port 歸屬檢查失敗", "hygiene-gate[\\s\\S]*整輪中止"],
        "dir_timeout_s": 7200,
        "par_xdist": 3,
        # 每次 pytest 都帶的額外參數
        "pytest_args": [],
    },
    # E 類整檔豁免的第三條：理由段必須落在這幾類「產品端沒有入口」的外部系統邊界之一
    "external_system_keywords": {
        "workflow_callback": ["簽核系統", "送審鏈", "approval workflow", "workflow callback", "callback_"],
        "upstream_push": ["webhook", "上游推送", "upstream push"],
        "external_master_data": ["外部主檔", "external master data", "mock master"],
        "directory_service": ["ldap", "目錄服務", "directory service"],
    },
    # 【測試資料來源】理由段標記（整檔豁免 E 類的必要條件之一）
    "data_source_tags": ["【測試資料來源】", "[test-data-source]"],
    # skip 四分類的專案擴充關鍵字（regex 片段；與內建中英文預設合併）
    "skip_classify": {"A": [], "B": [], "C": [], "D": [], "D_exclude": []},
    # A/D 類執行期 skip 讓整輪 exit 非 0
    "skip_gate": True,
    # fixture → 必要環境變數（依 collect 結果的 fixture 圖判定，不 grep）
    "env_requirements": [],
    "i18n": {
        "enabled": True,
        # 寫 PostToolUse hook 時要不要把 i18n 定位器檢查當阻擋閘
        "hook_gate": False,
        # 「顯示文字」字元類（regex 字元類內容）；預設 CJK 統一表意文字
        "script_class": "一-鿿",
        "locale_switch_hints": ["switch_locale", "en-US", "en_US", "setLocale", "locale\\s*=", "語系"],
        # baseline 指紋：line＝檔|寫法|該行文字；call＝檔|寫法|整個呼叫（跨行也收）
        "fingerprint": "line",
        # i18n_key_check／i18n_migrate：測試碼取譯文的函式名（只認字面 key）
        "t_function_names": ["i18n_t"],
        # [{path_regex（對相對 tests/e2e 的檔路徑）, dirs:[譯文目錄（相對 tests/e2e 或絕對）]}]，第一條命中者生效
        "key_dirs": [],
        "key_locale": "zh-TW",
        # i18n_migrate：站別 → {lang_dir, src_dir}；site_rules 依序比對（path_regex／content_regex）
        "sites": {},
        "site_rules": [],
        "default_site": None,
        # 資料夾名（或前綴）→ key 須含的模組關鍵字；generic_prefixes＝全站共用 key 前綴
        "module_hints": {},
        "generic_prefixes": [],
        # 改寫後要確保存在的 import 行
        "helper_import": None,
    },
    "hardcode": {
        # A 類：常數名以這些結尾且值為整數 → 業務資料列 Id 寫死
        "id_name_suffixes": ["_ID", "_IDS", "HEADER_ID", "_PK"],
        # A 類排除：字典/設定類（期望值該查來源推導，是另一種病）
        "dict_hints": ["CATEGORY", "TYPE", "ROLE", "STATUS", "KIND", "LEVEL", "LOCALE",
                       "LANG", "TIMEOUT", "PORT", "RETRY", "PAGE", "LIMIT"],
        # 參考類升為阻擋類（照升級規則：連續 N 次 --baseline 新增 0 ＋ 抽驗零誤判後才加）
        "extra_blocking": [],
        # F 類：出現這些語境的字串字面值才檢查寫死帳號
        "account_context": ["alias", "owner", "employee", "account", "username", "user_id",
                            "login", "assignee", "created_by", "帳號", "員工", "負責人", "承辦"],
        # G 類：值來自環境反查（而非字面值）的樣式
        "identity_lookup_patterns": ["identity\\.", "current_\\w+\\(", "resolve_\\w+\\(",
                                     "lookup_\\w+\\("],
        # H 類：「查無就自種」的訊號
        "self_seed_patterns": ["_chain\\b", "\\bensure_\\w+\\(", "\\bcreate_\\w+\\(",
                               "\\bseed_\\w+\\(", "\\b_seed\\w*\\(", "factory"],
        # H' 類：共用層目錄（改動波及全庫，另軌）
        "shared_helper_dirs": ["helpers"],
    },
    "hook": {"enabled": True},
    # ---- PreToolUse 機械閘（hooks/guard-*.js 直接讀參數檔；這裡的預設＝「沒設＝該閘靜默」）----
    # 派 qa-engineer 的派工單表態閘；None ＝未設（靜默）
    "dispatch_gate": None,
    # commit 前 QA 表態閘：預設關閉
    "commit_gate": {"enabled": False},
    # 跑測試前的環境對齊＋副作用防護；兩個清單都空＝靜默
    "pretest": {"test_command_regex": [], "alignment": [], "side_effect_guards": []},
    # 參數化指令守門；空清單＝靜默
    "command_guards": [],
    # 交付資料夾紀律；roots 空＝靜默
    "report_hygiene": {"roots": [], "work_dir": "_work"},
    # 不准為了測試在產品碼新增 data-testid 這類屬性；沒設也啟動，enabled=false 才關閉
    "product_test_attr": {"enabled": True, "exclude_globs": []},
    # 瀏覽器導向守門；兩者都沒設＝靜默
    "browser_guard": {"deny_hosts_regex": None, "rate_limits": []},
    # 測試情境總覽報告（coverage_overview.py／qa-flow.sh overview）
    #   groups：{資料夾名或前綴: 分組名}（精確名優先、再最長前綴；對不到歸「其他」）
    #   sites：{資料夾名: 站別}（COVERAGE.md 沒寫站別行時的退路）
    #   out：輸出檔（相對 tests/e2e）；artifact_url：發佈後的頁面網址（同網址更新）
    #   site_rules：[{label, regex}] 站別判定（比對 COVERAGE.md 的「站別」行）；site_both_label：命中多條時的標籤
    "overview": {"title": None, "groups": {}, "sites": {}, "site_rules": [], "site_both_label": None,
                 "out": None, "artifact_url": None},
}

DISPATCH_CHECK_IDS = ("triage", "target_env", "data_source", "out_of_scope", "no_relay",
                      "alignment", "scope_expansion", "field_verification")

# 型別檢查：頂層 key → 期望型別（缺的 key 用預設；多出的 key 忽略）
_TYPES = {
    "test_data_prefix": str,
    "intentional_prefixes": list,
    "fake_identity_prefixes": list,
    "fake_email_domains": list,
    "biz_tables": list,
    "skeleton_tables": list,
    "ports": list,
    "residue": dict,
    "db": dict,
    "coverage": dict,
    "catalog": dict,
    "external_system_keywords": dict,
    "data_source_tags": list,
    "skip_classify": dict,
    "skip_gate": bool,
    "env_requirements": list,
    "i18n": dict,
    "hardcode": dict,
    "hook": dict,
    "dispatch_gate": dict,
    "commit_gate": dict,
    "pretest": dict,
    "command_guards": list,
    "report_hygiene": dict,
    "browser_guard": dict,
    "product_test_attr": dict,
    "overview": dict,
    "env_prefix": str,
    "targets_dir": str,
    "api": dict,
    "landing_gate": dict,
    "early_nudge": dict,
    "knowledge_gate": dict,
    "report_gate": dict,
    "service_registry": dict,
    "runs": dict,
    "hygiene_gate": dict,
    "skip_audit": dict,
    "batch": dict,
}

# 列舉值欄位：(段, 欄位) → 允許值
CATALOG_COLUMNS = ("folder", "title", "scen", "funcs", "ok", "partial", "missing", "last_date", "batch",
                   "orphans", "passed", "failed", "other", "drift")
_ENUMS = {
    ("coverage", "count_mode"): ("all_rows", "scenario_table"),
    ("coverage", "xfail_collect"): ("until_next_h2", "titled_tables"),
    ("i18n", "fingerprint"): ("line", "call"),
}

# 閘規則段的第二層型別：段名 → {欄位: 型別}；("list", T) ＝元素型別為 T 的清單。
# 以底線開頭的欄位是註解，不檢查。hook 端讀到壞型別會 fail-open 靜默，所以壞型別要在這裡（工具端）明講。
_STR_LIST = ("list", str)
_DICT_LIST = ("list", dict)
_SECTION_FIELDS = {
    "dispatch_gate": {
        "enabled": bool, "agent_regex": str, "checks": _STR_LIST, "required_reading": _STR_LIST,
        "required_reading_existing_only": bool, "custom_checks": _DICT_LIST, "params": dict,
    },
    "commit_gate": {
        "enabled": bool, "behavior_globs": _STR_LIST, "exclude_globs": _STR_LIST, "repos": _STR_LIST,
        "skill_name_regex": str, "qa_answer_regex": str, "sediment_regex": str, "require_sediment": bool,
        "extra_commands": _DICT_LIST,
    },
    "pretest": {
        "enabled": bool, "test_command_regex": _STR_LIST, "alignment": _DICT_LIST, "side_effect_guards": _DICT_LIST,
    },
    "report_hygiene": {"enabled": bool, "roots": _STR_LIST, "process_ext_regex": str, "work_dir": str},
    "product_test_attr": {"enabled": bool, "exclude_globs": _STR_LIST},
    "browser_guard": {"enabled": bool, "deny_hosts_regex": str, "rate_limits": _DICT_LIST},
}
# 清單內物件的欄位型別：(段名, 欄位) → {欄位: 型別}；required 為必填欄位
_ITEM_FIELDS = {
    ("command_guards", None): ({"name": str, "enabled": bool, "when_regex": str, "deny_regex": _STR_LIST,
                                "require_regex": _STR_LIST, "require_env": _STR_LIST, "message": str},
                               ("when_regex",)),
    ("pretest", "alignment"): ({"env": str, "required": bool, "equals_file": str, "regex": str,
                                "must_be_under": str, "matches": str, "when_regex": str, "message": str,
                                "port": int, "port_env": str, "equals_process_file": str,
                                "under_process_root": str, "search_up": int},
                               ("env",)),
    ("pretest", "side_effect_guards"): ({"name": str, "enabled": bool, "file": str, "require_regex": _STR_LIST,
                                         "forbid_regex": _STR_LIST, "block_regex": str, "message": str},
                                        ("file",)),
    ("browser_guard", "rate_limits"): ({"host_regex": str, "max": int, "window_s": (int, float)},
                                       ("host_regex", "max", "window_s")),
    ("commit_gate", "extra_commands"): ({"name": str, "regex": str, "repo_group": int}, ("regex",)),
    ("dispatch_gate", "custom_checks"): ({"id": str, "label": str, "regex": str, "message": str}, ("regex",)),
}


def _type_name(t):
    if isinstance(t, tuple) and t and t[0] == "list":
        return "list[%s]" % t[1].__name__
    if isinstance(t, tuple):
        return "/".join(x.__name__ for x in t)
    return t.__name__


def _type_ok(value, t):
    if value is None:
        return True
    if isinstance(t, tuple) and t and t[0] == "list":
        return isinstance(value, list) and all(isinstance(x, t[1]) for x in value)
    # bool 是 int 的子類：型別沒明列 bool 時，true／false 不得冒充數字（port: true 會被當成 1）
    if isinstance(value, bool) and not (t is bool or (isinstance(t, tuple) and bool in t)):
        return False
    return isinstance(value, t)


def _check_items(path, where, items, fields, required):
    for i, item in enumerate(items):
        if not isinstance(item, dict):
            raise ConfigError("%s 的 `%s[%d]` 型別應為物件，實際是 %s" % (path, where, i, type(item).__name__))
        for k in required:
            if item.get(k) in (None, ""):
                raise ConfigError("%s 的 `%s[%d]` 缺必填欄位 `%s`" % (path, where, i, k))
        for k, t in fields.items():
            if k in item and not _type_ok(item[k], t):
                raise ConfigError("%s 的 `%s[%d].%s` 型別應為 %s，實際是 %s"
                                  % (path, where, i, k, _type_name(t), type(item[k]).__name__))
            _check_range(path, "%s[%d].%s" % (where, i, k), k, item.get(k))


def _check_range(path, where, key, value):
    """數值欄位一律不得為負（秒數、次數、worker 數、port、層數都沒有負值的意義）：負的間隔／逾時會讓等待迴圈
    永遠到不了上限或一開跑就判逾時，負的 worker 數會被工具靜默改成序列執行。"""
    if isinstance(value, (int, float)) and not isinstance(value, bool) and value < 0:
        what = "秒數" if key.endswith("_s") else "數值"
        raise ConfigError("%s 的 `%s` 是%s，不得為負（實際是 %s）" % (path, where, what, value))


# 工具設定段的第二層型別（B15：值型別錯時工具不得丟未捕捉例外或默默照跑，要 exit 2 明講）
_TOOL_FIELDS = {
    "coverage": {"file": str, "header": _STR_LIST, "placeholder": str, "locked_section": str, "xfail_section": str,
                 "count_mode": str, "xfail_collect": str, "cell_ref_cross_folder_exempt": bool,
                 "skip_dirs": _STR_LIST, "include_root": bool},
    "catalog": {"file": str, "columns": _STR_LIST, "folder_column": bool, "static_sections": _DICT_LIST,
                "locked_source": str},
    "runs": {"exclude_batch_like": _STR_LIST, "batch_suffix_env": str, "batch_suffix_skip_values": _STR_LIST},
    "hygiene_gate": {"enabled": bool, "command": _STR_LIST, "timeout_s": (int, float), "skip_env": _STR_LIST,
                     "exit_code": int},
    "skip_audit": {"legacy_structural": bool, "existing_excludes_d": bool},
    "batch": {"probe_command": _STR_LIST, "probe_wait_s": (int, float), "probe_max_wait_s": (int, float),
              "gate_markers": _STR_LIST, "dir_timeout_s": (int, float), "par_xdist": int, "pytest_args": _STR_LIST},
    "hardcode": {k: _STR_LIST for k in ("id_name_suffixes", "dict_hints", "extra_blocking", "account_context",
                                        "identity_lookup_patterns", "self_seed_patterns", "shared_helper_dirs")},
    "i18n": {"enabled": bool, "hook_gate": bool, "script_class": str, "locale_switch_hints": _STR_LIST,
             "fingerprint": str, "t_function_names": _STR_LIST, "key_dirs": _DICT_LIST, "key_locale": str,
             "sites": dict, "site_rules": _DICT_LIST, "default_site": str, "module_hints": dict,
             "generic_prefixes": _STR_LIST, "helper_import": str},
    "residue": {"targets": _DICT_LIST},
    "db": {"connector": str, "trust_server_certificate": bool, "extra_args": _STR_LIST},
    "hook": {"enabled": bool, "quiet_failopen": bool},
    "api": {"code_field": str, "message_field": str},
    "landing_gate": {"enabled": bool},
    "early_nudge": {"enabled": bool},
    "knowledge_gate": {"enabled": bool, "file": str},
    "report_gate": {"enabled": bool, "agent_regex": str},
    "service_registry": {"enabled": bool, "ports": list, "start_regex": str, "max_age_min": (int, float),
                         "kill_names_regex": str, "test_url_envs": _STR_LIST},
    "overview": {"title": str, "groups": dict, "sites": dict, "site_rules": _DICT_LIST, "site_both_label": str,
                 "out": str, "artifact_url": str},
}
# 值一律是字串清單的對照表段
_STR_LIST_MAPS = ("skip_classify", "external_system_keywords")
# 頂層清單的元素型別
_STR_LIST_TOP = ("intentional_prefixes", "fake_identity_prefixes", "fake_email_domains", "biz_tables",
                 "skeleton_tables", "data_source_tags")
_TOOL_ITEMS = {
    ("residue", "targets"): ({"table": str, "marker_column": str, "pk_column": str, "created_column": str,
                              "children": _DICT_LIST}, ("table", "marker_column", "pk_column")),
    ("env_requirements", None): ({"fixtures": _STR_LIST, "env": _STR_LIST, "desc": str, "nodeid_globs": _STR_LIST,
                                  "require_equal": _STR_LIST, "probe": dict}, ()),
    ("ports", None): ({"label": str, "port": (int, str), "url_env": str}, ()),
    ("catalog", "static_sections"): ({"title": str, "file": str, "text": str, "position": str}, ("title",)),
    ("i18n", "key_dirs"): ({"path_regex": str, "dirs": _STR_LIST}, ("path_regex", "dirs")),
    ("i18n", "site_rules"): ({"path_regex": str, "content_regex": str, "site": str}, ("site",)),
}
_ENV_PROBE_FIELDS = {"kind": str, "url_env": str, "url": str, "path": str, "expect_regex": str,
                     "expect_status": int, "timeout_s": (int, float)}


# 會被工具拿去編 regex 的欄位：編不起來要在載入時就明講（否則工具跑到一半丟 re.error）
_REGEX_FIELDS = (("hardcode", "identity_lookup_patterns"), ("hardcode", "self_seed_patterns"),
                 ("i18n", "locale_switch_hints"), ("batch", "gate_markers"))


def _check_regex(path, where, pattern, as_class=False):
    import re
    try:
        re.compile("[%s]" % pattern if as_class else pattern)
    except re.error as exc:
        raise ConfigError("%s 的 `%s` 不是合法的 regex%s：%r（%s）"
                          % (path, where, "字元類內容" if as_class else "", pattern, exc))


def check_tool_sections(path, data):
    """工具設定段的巢狀型別檢查；不合法丟 ConfigError（工具 exit 2）。"""
    for key, typ in _TYPES.items():
        # null 只有「預設就是 null」的段可以用（例：dispatch_gate）；其他段寫 null 等於把預設值整段抹掉
        if key in data and data[key] is None and DEFAULTS.get(key) is not None:
            raise ConfigError("%s 的 `%s` 型別應為 %s，實際是 null（不設定請整個拿掉這個 key）"
                              % (path, key, typ.__name__))
    for sec, fields in _TOOL_FIELDS.items():
        body = data.get(sec)
        if not isinstance(body, dict):
            continue
        for k, t in fields.items():
            if k in body and body[k] is None and (DEFAULTS.get(sec) or {}).get(k) is not None:
                raise ConfigError("%s 的 `%s.%s` 型別應為 %s，實際是 null" % (path, sec, k, _type_name(t)))
            if k in body and not _type_ok(body[k], t):
                raise ConfigError("%s 的 `%s.%s` 型別應為 %s，實際是 %s"
                                  % (path, sec, k, _type_name(t), type(body[k]).__name__))
            _check_range(path, "%s.%s" % (sec, k), k, body.get(k))
    ov = data.get("overview")
    if isinstance(ov, dict):
        for k in ("groups", "sites"):
            for name, val in (ov.get(k) or {}).items() if isinstance(ov.get(k), dict) else ():
                if not name.startswith("_") and not isinstance(val, str):
                    raise ConfigError("%s 的 `overview.%s.%s` 型別應為 str，實際是 %s"
                                      % (path, k, name, type(val).__name__))
    for sec in ("coverage", "catalog"):
        f = (data.get(sec) or {}).get("file") if isinstance(data.get(sec), dict) else None
        if isinstance(f, str) and (f.strip() in ("", ".", "..") or f.endswith(("/", "\\"))):
            raise ConfigError("%s 的 `%s.file` 要是檔名（例：%s），實際是 %r"
                              % (path, sec, DEFAULTS[sec]["file"], f))
    cov = data.get("coverage")
    if isinstance(cov, dict) and isinstance(cov.get("header"), list) and len(cov["header"]) < 3:
        raise ConfigError("%s 的 `coverage.header` 型別應為 list[str] 且至少 3 格（情境／測試函式／覆蓋），實際 %d 格"
                          % (path, len(cov["header"])))
    for sec in _STR_LIST_MAPS:
        body = data.get(sec)
        if isinstance(body, dict):
            for k, v in body.items():
                if not k.startswith("_") and not _type_ok(v, _STR_LIST):
                    raise ConfigError("%s 的 `%s.%s` 型別應為 list[str]，實際是 %s" % (path, sec, k, type(v).__name__))
    for key in _STR_LIST_TOP:
        if isinstance(data.get(key), list) and not _type_ok(data[key], _STR_LIST):
            raise ConfigError("%s 的 `%s` 型別應為 list[str]" % (path, key))
    for (sec, k), (ifields, req) in _TOOL_ITEMS.items():
        items = data.get(sec) if k is None else (data.get(sec) or {}).get(k) if isinstance(data.get(sec), dict) else None
        if not isinstance(items, list):
            continue
        where = sec if k is None else "%s.%s" % (sec, k)
        _check_items(path, where, items, ifields, req)
        if (sec, k) == ("residue", "targets"):
            for i, t in enumerate(items):
                _check_items(path, "%s[%d].children" % (where, i), t.get("children") or [],
                             {"table": str, "fk_column": str, "where_equals": dict}, ("table", "fk_column"))
                for j, c in enumerate(t.get("children") or []):
                    for col, val in (c.get("where_equals") or {}).items():
                        if isinstance(val, bool) or not isinstance(val, (str, int)):
                            raise ConfigError("%s 的 `%s[%d].children[%d].where_equals.%s` 型別應為 str/int，實際是 %s"
                                              % (path, where, i, j, col, type(val).__name__))
        if (sec, k) == ("env_requirements", None):
            for i, req in enumerate(items):
                if isinstance(req.get("probe"), dict):
                    _check_items(path, "env_requirements[%d].probe" % i, [req["probe"]], _ENV_PROBE_FIELDS, ())
                    if req["probe"].get("expect_regex"):
                        _check_regex(path, "env_requirements[%d].probe.expect_regex" % i, req["probe"]["expect_regex"])
                eq = req.get("require_equal")
                if isinstance(eq, list) and eq and len(eq) < 2:
                    raise ConfigError("%s 的 `env_requirements[%d].require_equal` 至少要兩項（要互相比對的值來源）"
                                      % (path, i))
        if (sec, k) == ("catalog", "static_sections"):
            for i, s in enumerate(items):
                if bool(s.get("file")) == bool(s.get("text")):
                    raise ConfigError("%s 的 `catalog.static_sections[%d]` 要恰好給 file 或 text 其中一個" % (path, i))
                if s.get("position") not in (None, "before_locked", "after_locked"):
                    raise ConfigError("%s 的 `catalog.static_sections[%d].position` 只能是 before_locked／after_locked"
                                      % (path, i))
        if (sec, k) in (("i18n", "key_dirs"), ("i18n", "site_rules")):
            for i, s in enumerate(items):
                for rk in ("path_regex", "content_regex"):
                    if s.get(rk):
                        _check_regex(path, "%s[%d].%s" % (where, i, rk), s[rk])
        if (sec, k) == ("ports", None):
            for i, p in enumerate(items):
                port = p.get("port")
                if isinstance(port, str) and not port.isdigit():
                    raise ConfigError("%s 的 `ports[%d].port` 應為整數，實際是 %r" % (path, i, port))
    for (sec, k), allowed in _ENUMS.items():
        body = data.get(sec)
        if isinstance(body, dict) and k in body and body[k] not in allowed:
            raise ConfigError("%s 的 `%s.%s` 只能是 %s，實際是 %r" % (path, sec, k, "／".join(allowed), body[k]))
    cat = data.get("catalog")
    if isinstance(cat, dict):
        bad = [c for c in cat.get("columns") or [] if c not in CATALOG_COLUMNS]
        if bad:
            raise ConfigError("%s 的 `catalog.columns` 有不認得的欄位 %s（可用：%s）" % (path, bad, "、".join(CATALOG_COLUMNS)))
        if isinstance(cat.get("columns"), list) and not cat["columns"]:
            raise ConfigError("%s 的 `catalog.columns` 不可為空清單" % path)
        src = cat.get("locked_source")
        if isinstance(src, str) and src != "coverage" and not (src.startswith("file:") and src[5:].strip()):
            raise ConfigError("%s 的 `catalog.locked_source` 只能是 coverage 或 file:<相對 tests/e2e 的路徑>，實際是 %r"
                              % (path, src))
    i18n_body = data.get("i18n")
    if isinstance(i18n_body, dict):
        for name, site in (i18n_body.get("sites") or {}).items() if isinstance(i18n_body.get("sites"), dict) else ():
            if name.startswith("_"):
                continue
            if not isinstance(site, dict) or not isinstance(site.get("lang_dir"), str):
                raise ConfigError("%s 的 `i18n.sites.%s` 應為物件且帶字串 lang_dir（src_dir 選填）" % (path, name))
            if site.get("src_dir") is not None and not isinstance(site.get("src_dir"), str):
                raise ConfigError("%s 的 `i18n.sites.%s.src_dir` 型別應為 str" % (path, name))
        hints = i18n_body.get("module_hints")
        for name, val in hints.items() if isinstance(hints, dict) else ():
            if not name.startswith("_") and not _type_ok(val, _STR_LIST):
                raise ConfigError("%s 的 `i18n.module_hints.%s` 型別應為 list[str]" % (path, name))
    for sec, k in _REGEX_FIELDS:
        body = data.get(sec)
        if isinstance(body, dict) and isinstance(body.get(k), list):
            pats = [p for p in body[k] if isinstance(p, str) and p]
            for i, pat in enumerate(pats):
                _check_regex(path, "%s.%s[%d]" % (sec, k, i), pat)
            if pats:   # 工具以 | 串接後編譯：(?i) 這類全域旗標放在中間會失敗，要用實際組合的形式驗
                _check_regex(path, "%s.%s（串接後）" % (sec, k), "|".join(pats))
    i18n = data.get("i18n")
    if isinstance(i18n, dict) and isinstance(i18n.get("script_class"), str):
        _check_regex(path, "i18n.script_class", i18n["script_class"], as_class=True)
    sc = data.get("skip_classify")
    if isinstance(sc, dict):
        for k, v in sc.items():
            if not k.startswith("_") and isinstance(v, list):
                pats = [p for p in v if isinstance(p, str) and p]
                for i, pat in enumerate(pats):
                    # skip_audit 以 (?:…) 包起來再串接：驗包起來的形式（(?i) 放在群組裡會失敗）
                    _check_regex(path, "skip_classify.%s[%d]" % (k, i), "(?:%s)" % pat)
                if pats:   # 串接後才會出現的錯（兩項用了同名具名群組）也要在載入時擋下
                    _check_regex(path, "skip_classify.%s（串接後）" % k, "|".join("(?:%s)" % p for p in pats))


def check_gate_sections(path, data):
    """閘規則段的第二層型別檢查；不合法丟 ConfigError（工具端 exit 2，hook 端靜默）。"""
    for sec, fields in _SECTION_FIELDS.items():
        body = data.get(sec)
        if not isinstance(body, dict):
            continue
        for k, t in fields.items():
            if k.startswith("_") or k not in body:
                continue
            if not _type_ok(body[k], t):
                raise ConfigError("%s 的 `%s.%s` 型別應為 %s，實際是 %s"
                                  % (path, sec, k, _type_name(t), type(body[k]).__name__))
        for (s, k), (ifields, req) in _ITEM_FIELDS.items():
            if s == sec and k and isinstance(body.get(k), list):
                _check_items(path, "%s.%s" % (sec, k), body[k], ifields, req)
    if isinstance(data.get("command_guards"), list):
        ifields, req = _ITEM_FIELDS[("command_guards", None)]
        _check_items(path, "command_guards", data["command_guards"], ifields, req)
    dg = data.get("dispatch_gate")
    if isinstance(dg, dict) and isinstance(dg.get("checks"), list):
        bad = [c for c in dg["checks"] if c not in DISPATCH_CHECK_IDS]
        if bad:
            raise ConfigError("%s 的 `dispatch_gate.checks` 有不認得的檢查項 %s（可用：%s）"
                              % (path, bad, "、".join(DISPATCH_CHECK_IDS)))


class ConfigError(Exception):
    """參數檔存在但內容不合法。"""


def tools_dir():
    return os.path.dirname(os.path.abspath(__file__))


def e2e_root():
    env = os.environ.get("QA_E2E_ROOT", "").strip()
    if env:
        return os.path.abspath(env)
    return os.path.dirname(tools_dir())


def config_path(root=None):
    """參數檔路徑。QA_WEBWRIGHT_CONFIG（絕對路徑）可指定另一份參數檔：用於「同一份測試資料、換一套參數比對」，
    不必改動專案裡的正本（PreToolUse hook 只讀 tests/e2e 那份，不吃這個變數）。"""
    override = os.environ.get("QA_WEBWRIGHT_CONFIG", "").strip()
    if override:
        return os.path.abspath(override)
    return os.path.join(root or e2e_root(), CONFIG_NAME)


def _merge(base, over):
    out = copy.deepcopy(base)
    for k, v in over.items():
        if isinstance(v, dict) and isinstance(out.get(k), dict):
            out[k] = _merge(out[k], v)
        else:
            out[k] = v
    return out


class Config(dict):
    """dict 子類別，多帶 found / path 兩個屬性。"""
    found = False
    path = ""
    root = ""


_CACHE = {}


def load(root=None, use_cache=True):
    root = os.path.abspath(root or e2e_root())
    key = (root, os.environ.get("QA_WEBWRIGHT_CONFIG", "").strip())
    if use_cache and key in _CACHE:
        return _CACHE[key]
    path = config_path(root)
    # 訊息只顯示相對專案的路徑：完整本機路徑會跟著輸出進日誌
    shown = "tests/e2e/" + CONFIG_NAME
    data = {}
    found = False
    if os.path.isfile(path):
        found = True
        try:
            # utf-8-sig：Windows PowerShell 5.1 寫檔預設帶 BOM；hook 端也會去掉 BOM，兩端讀法一致
            with open(path, encoding="utf-8-sig") as fh:
                data = json.load(fh)
        except ValueError as exc:
            raise ConfigError("%s 不是合法 JSON：%s" % (shown, exc))
        except OSError as exc:
            raise ConfigError("%s 讀取失敗：%s" % (shown, getattr(exc, "strerror", None) or type(exc).__name__))
        if not isinstance(data, dict):
            raise ConfigError("%s 頂層必須是 JSON 物件" % shown)
        for key, typ in _TYPES.items():
            if key in data and data[key] is not None and not isinstance(data[key], typ):
                raise ConfigError("%s 的 `%s` 型別應為 %s，實際是 %s"
                                  % (shown, key, typ.__name__, type(data[key]).__name__))
        check_gate_sections(shown, data)
        check_tool_sections(shown, data)
    cfg = Config(_merge(DEFAULTS, {k: v for k, v in data.items() if not k.startswith("_")}))
    cfg.found = found
    cfg.path = path
    cfg.root = root
    _CACHE[key] = cfg
    return cfg


def load_or_exit(root=None):
    """CLI 工具用：參數檔壞掉就明確報錯 exit 2；缺檔走預設並提示一行。"""
    try:
        cfg = load(root)
    except ConfigError as exc:
        print("[qa-webwright] 參數檔錯誤：%s" % exc, file=sys.stderr)
        sys.exit(2)
    return cfg


def missing_note(cfg):
    if cfg.found:
        return ""
    return ("[qa-webwright] 找不到 %s，使用內建預設值（未設定 hardcode 段時以 plugin 通用預設判定；例外類別、代碼格式等專案值需自行設定）。"
            "qa-flow.sh scaffold 會產生此檔。" % ("tests/e2e/" + CONFIG_NAME))


def force_utf8_stdio():
    """Windows 終端預設 cp950/cp1252，印中文或 ⚠ 會在跑完後才 UnicodeEncodeError。"""
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            try:
                stream.reconfigure(encoding="utf-8")
            except (ValueError, OSError):
                pass


def intentional_regex(cfg):
    import re
    words = [re.escape(w) for w in cfg.get("intentional_prefixes") or [] if w]
    if not words:
        return None
    return re.compile("|".join(words), re.I)


def flag_true(raw):
    """探測覆寫約定：1/true/yes/on（不分大小寫）＝真；其他非空值＝假；None/空字串＝未設。"""
    if raw is None:
        return None
    s = str(raw).strip()
    if s == "":
        return None
    return s.lower() in ("1", "true", "yes", "on")
