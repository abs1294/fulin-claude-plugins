"""hardcode_check 判準自測：在暫存目錄造假專案，驗「該抓的抓得到、合格標籤放得行」。

案例移植自來源專案的 hardcode_check_selftest（判準正本），以一份與來源專案等效、但詞彙中性化的
qa-webwright.json（下方 TEST_CONFIG）實跑 plugin 版工具：類別代碼、表名、身分欄位、代碼格式都由設定提供，
plugin 本身不寫死任何一個。fixture 先 configure 一次，案例之後再覆寫模組變數（例：H_LOOSE_PROMOTE）仍有效。
"""
import contextlib
import importlib.util
import io
import json
import os
import sys
import textwrap

import pytest

from conftest import SKILL

TOOLS = SKILL / "tools"
if str(TOOLS) not in sys.path:
    sys.path.insert(0, str(TOOLS))
import qa_config  # noqa: E402

EVIDENCE = "App.Service/src/App/FooHandler.cs"
TEST_CONFIG = json.loads(r'''
{
 "intentional_prefixes": [
  "NONEXISTENT",
  "PLACEHOLDER",
  "MISSING",
  "NOT_FOUND",
  "INVALID",
  "FAKE"
 ],
 "fake_identity_prefixes": [
  "QA",
  "E2E",
  "ZZ",
  "MOCK",
  "DUMMY",
  "FAKE",
  "TEST"
 ],
 "skeleton_tables": [
  "Users",
  "UserRoles",
  "RolePermissions",
  "Permissions",
  "Roles",
  "GrantGroups",
  "OwnerCodes",
  "Banks"
 ],
 "hardcode": {
  "id_name_suffixes": [
   "HEADER_ID",
   "PARTNER_ID",
   "SUP_ID",
   "VENDOR_HEADER_ID",
   "SHIPMENT_ID",
   "CE_ID",
   "NOTICE_ID",
   "DISTRIBUTION_ID",
   "ITEM_ID",
   "FILE_ID",
   "SEED_ID",
   "DISCUSSION_ID",
   "HID"
  ],
  "dict_hints": [
   "CATEGORY",
   "TYPE_ID",
   "ROLE_ID",
   "SUBJECT_TYPE",
   "MATERIAL_TYPE",
   "STATUS",
   "BUYER"
  ],
  "dict_tables": [
   "ItemCategory",
   "SharedMailDomain",
   "TicketTypeConfigs",
   "Permissions",
   "DocumentTypes"
  ],
  "write_scope": "all_tables",
  "evidence_root": "../..",
  "evidence_exts": [
   ".cs",
   ".ts",
   ".vue",
   ".js"
  ],
  "evidence_forbidden_dirs": [
   "tests",
   ".claude",
   "node_modules"
  ],
  "review_categories": [
   {
    "code": "FLOW",
    "name": "簽核流程中間狀態",
    "limit": "簽核鏈中間態（流程狀態、送審單快照、回呼到達順序）",
    "aliases": [
     "FLOW",
     "送審鏈",
     "核決",
     "FLOW callback"
    ],
    "write_only": false,
    "decided": "2026-09-09"
   },
   {
    "code": "PUSH",
    "name": "上游推送建案",
    "limit": "案件只由上游推送產生",
    "aliases": [
     "PUSH",
     "webhook"
    ],
    "write_only": false,
    "decided": "2026-09-09"
   },
   {
    "code": "EXT",
    "name": "外部系統 mock",
    "limit": "外部系統回應的 mock，含產品自己的故障注入點",
    "aliases": [
     "EXT",
     "故障注入"
    ],
    "write_only": false,
    "decided": "2026-09-09"
   },
   {
    "code": "DIR",
    "name": "目錄服務組織與人員",
    "limit": "人員表唯一寫入點是目錄服務排程同步，本系統唯讀",
    "aliases": [
     "LDAP",
     "HRS",
     "組織與人員"
    ],
    "write_only": false,
    "decided": "2026-09-09"
   },
   {
    "code": "TIME",
    "name": "時間戳釘選",
    "limit": "自種資料、UPDATE 的 SET 子句只改時間欄（欄名以 At／Date／Time／Timestamp 結尾）；夾帶非時間欄或用 INSERT 造整列不算",
    "aliases": [
     "時間戳釘選",
     "時間戳"
    ],
    "write_only": true,
    "decided": "2026-09-29 K1",
    "release": {
     "verbs": [
      "UPDATE"
     ],
     "columns_regex": "(?:At|Date|Time|Timestamp)$"
    }
   },
   {
    "code": "BADDATA",
    "name": "異常資料注入",
    "limit": "只改測試自己走產品入口造出的列，或對自造列複製一筆；理由寫明驗的是哪個讀取端容錯。機械限制：INSERT 只放行 INSERT … SELECT（複製）形態，INSERT … VALUES 憑空造列不放行；歷史表（Revisions、ApprovalLog）任何寫入都不放行——歷史只能由後端產生",
    "aliases": [
     "異常資料注入",
     "異常資料"
    ],
    "write_only": false,
    "decided": "2026-09-29 K2；2026-10-13 收緊",
    "release": {
     "insert_select_only": true,
     "exclude_verbs": [
      "EXEC-SQL"
     ],
     "forbidden_tables": [
      "Revisions",
      "ApprovalLog"
     ]
    }
   },
   {
    "code": "DICT",
    "name": "字典種子",
    "limit": "只寫字典表（DICT_TABLES）；限缺才補（NOT EXISTS）或測試專用編號區間（9900+），不得修改／刪除既有項目",
    "aliases": [
     "字典種子"
    ],
    "write_only": true,
    "decided": "2026-09-29 K5",
    "release": {
     "tables_from": "dict_tables"
    }
   },
   {
    "code": "CONFIG",
    "name": "系統設定暫改",
    "limit": "只放行 UPDATE dbo.AppConfig 且 SET 只改 ConfigValue（設定表沒有產品端寫入入口，由管理者改庫維護）；不得 INSERT／DELETE 設定列，呼叫端須在 finally 還原原值",
    "aliases": [
     "系統設定暫改",
     "系統設定"
    ],
    "write_only": true,
    "decided": "2026-11-09",
    "release": {
     "verbs": [
      "UPDATE"
     ],
     "tables": [
      "AppConfig"
     ],
     "columns_regex": "(?i)^ConfigValue$"
    }
   }
  ],
  "code_patterns": [
   {
    "name": "vendor_code",
    "regex": "[\"'](0[A-Z]{2}\\d{6}|1000\\d{6})[\"']",
    "numeric_regex": "[\"'](\\d{6})[\"']",
    "context_regex": "(?i)vendor|company_id|companyid|supply|partner|廠商|廠商|CompanyId",
    "fake_regex": "(?i)0ZZ\\d{6}|NONEXIST|NOT_EXIST|PLACEHOLDER|DUMMY|FAKE|不存在|查無"
   }
  ],
  "account_rule": "uppercase_alias",
  "alias_regex": "[\"']([A-Z]{2,}\\d{0,3})[\"']",
  "alias_context": [
   "alias",
   "owner",
   "employee",
   "承辦",
   "負責人",
   "員工",
   "OwnerLabel",
   "CreatedBy"
  ],
  "alias_stop": [
   "TRUE",
   "FALSE",
   "NULL",
   "ASC",
   "DESC",
   "POST",
   "GET",
   "PUT",
   "JSON",
   "HTTP",
   "HTTPS",
   "HTML",
   "UTF",
   "SQL",
   "API",
   "URL",
   "OK",
   "AND",
   "OR",
   "NOT",
   "IN",
   "IS",
   "AS",
   "ON",
   "BY",
   "TO"
  ],
  "alias_min_len": 4,
  "g_reviewed_strict": false,
  "identity_lookup_patterns": [
   "identity\\.",
   "tenant_identity\\.",
   "current_\\w+\\(",
   "resolve_\\w+\\(",
   "_resolve_\\w+\\(",
   "\\.current_tenant_id\\(",
   "\\.current_user_code\\(",
   "\\.current_team_code\\("
  ],
  "self_seed_patterns": [
   "_chain\\b",
   "chain\\.create",
   "\\bensure_\\w+\\(",
   "promote_to_member",
   "hook_create",
   "push\\.item_transfer",
   "push\\.grant_add",
   "asset_chain",
   "partner_chain",
   "hold_chain"
  ],
  "marker_regex": "QA|E2E",
  "identity_columns": [
   "VendorCode",
   "CompanyId",
   "Alias"
  ],
  "other_identity_funcs": [
   "live_tenant",
   "other_vendor"
  ],
  "global_singletons": [
   {
    "table": "Revisions",
    "keys": {
     "RecordRef": [
      "0"
     ],
     "ChainKind": [
      "5",
      "6",
      "7"
     ]
    },
    "evidence": "App.Service/src/Queries/RevisionsReadService.cs:12（測試用證據行）"
   },
   {
    "table": "Forms",
    "keys": {
     "KindCode": [
      "DEPT_GRANT"
     ],
     "StageCode": [
      "1"
     ]
    },
    "evidence": "App.Service/src/Queries/FormsReadService.cs:12（測試用證據行）"
   },
   {
    "table": "Forms",
    "keys": {
     "KindCode": [
      "ROLE_GRANT"
     ],
     "StageCode": [
      "1"
     ]
    },
    "evidence": "App.Service/src/Queries/FormsReadService.cs:12（測試用證據行）"
   },
   {
    "table": "TemplateVersions",
    "keys": {
     "DocTypeId": null,
     "Language": null,
     "IsLatest": [
      "1"
     ]
    },
    "evidence": "App.Service/src/Queries/TemplateVersionsReadService.cs:12（測試用證據行）"
   }
  ],
  "cross_identity_helper": {
   "name": "query_other_tenant",
   "module": "helpers.tenant_identity",
   "require_purpose": true
  },
  "max_plus_one": true,
  "h_loose_promote": true,
  "helper_scan": true,
  "shared_helper_dirs": [
   "helpers"
  ],
  "forbidden_helpers": [
   "seed_signup_token",
   "get_valid_signup_token",
   "get_valid_signup_token_with_form",
   "create_join_link_with_invite",
   "create_join_link_token"
  ],
  "forbidden_write_tables": [
   "AuthTokens",
   "Invites"
  ],
  "forbidden_release_category": "TIME",
  "retire_categories": [
   "RESTORE"
  ],
  "extra_blocking": [],
  "reference_only": []
 }
}
''')


@pytest.fixture
def hc(tmp_path, monkeypatch):
    """每個案例一份乾淨的工具模組；tests/e2e 與 evidence_root 指到暫存目錄。"""
    spec = importlib.util.spec_from_file_location("hc_under_test", str(TOOLS / "hardcode_check.py"))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    ws = tmp_path / "ws"
    e2e = ws / "tests" / "e2e"
    e2e.mkdir(parents=True)
    ev = ws / EVIDENCE
    ev.parent.mkdir(parents=True)
    ev.write_text("\n".join("// line %d" % k for k in range(1, 11)) + "\n", encoding="utf-8")
    (e2e / "qa-webwright.json").write_text(json.dumps(TEST_CONFIG, ensure_ascii=False), encoding="utf-8")
    monkeypatch.setenv("QA_E2E_ROOT", str(e2e))
    cfg = qa_config.load(str(e2e))
    mod.configure(cfg)
    mod._TEST_CFG = cfg
    return mod


def write(hc, rel, body):
    path = os.path.join(hc.E2E_ROOT, *rel.split("/"))
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8", newline="") as fh:
        fh.write(textwrap.dedent(body).lstrip("\n"))


def scan(hc):
    with contextlib.redirect_stdout(io.StringIO()):
        return hc.scan(hc._TEST_CFG, "all")


def rows(hits, key, rel=None):
    return [r for r in hits.get(key, []) if rel is None or r[0] == rel]


def test_tag_evidence_forbidden_dir_case_insensitive(hc, monkeypatch):
    """大小寫不分的檔案系統上 Tests/ 就是 tests/：字面路徑的禁區比對不分大小寫（不依賴實際位置那道檢查）。"""
    monkeypatch.setattr(hc, "_evidence_real_problem", lambda rel: None)
    for ev in ("Tests/e2e/x.cs:1", "TESTS/x.cs:1", ".Claude/x.cs:1", "src/Node_Modules/x.cs:1"):
        cat, why = hc.parse_review_tag(tag(ev=ev))
        assert cat is None and "不可指向" in (why or ""), (ev, why)


def tag(cat="FLOW", why="產品入口造不出送審中間態", ev=EVIDENCE + ":3"):
    return f"# SCAN-REVIEWED: safe[{cat}] — {why} — 證據 {ev}"


def run_main(hc, *argv):
    out = io.StringIO()
    old = sys.argv
    sys.argv = ["hardcode_check.py", *argv]
    try:
        with contextlib.redirect_stdout(out):
            code = hc.main()
    finally:
        sys.argv = old
    return code, out.getvalue()


# ---------------------------------------------------------------- 3.3 標籤格式

def test_tag_valid_releases_multiline_statement(hc):
    """合格標籤放行緊接其下的整條語句（跨行 SQL 算一條，命中在第三行也放行）。"""
    write(hc, "m/test_a.py", f'''
        def f(sql):
            {tag()}
            sql.execute(
                "SET NOCOUNT ON; "
                "UPDATE dbo.Forms SET StageCode=1 WHERE Id=1")
    ''')
    assert rows(scan(hc), "DBWRITE") == []


@pytest.mark.parametrize("label, reason", [
    (f"# SCAN-REVIEWED: safe[FLOW] — 送審中間態", "缺證據"),
    (tag(ev="App.Service/src/App/Missing.cs:3"), "證據檔不存在"),
    (tag(ev=EVIDENCE + ":11"), "超出檔長"),
    (tag(cat="XYZ"), "類別"),
    (tag(ev="tests/e2e/helpers/sql.py:3"), "產品端"),
    (tag(ev=EVIDENCE.replace(".cs", ".py") + ":3"), "產品端"),
    ("# SCAN-REVIEWED: safe — FLOW 送審中間態（四類例外①）（2026-09-11）", "非固定格式"),
])
def test_tag_invalid_does_not_release(hc, label, reason):
    write(hc, "m/test_a.py", f'''
        def f(sql):
            {label}
            sql.execute("UPDATE dbo.Forms SET StageCode=1 WHERE Id=1")
    ''')
    hits = scan(hc)
    assert [r[2] for r in rows(hits, "DBWRITE")] == ["UPDATE Forms"]
    assert any(reason in r[2] for r in rows(hits, "REVIEW_TAG_INVALID")), rows(hits, "REVIEW_TAG_INVALID")


def test_tag_multiline_not_released(hc):
    """標籤寫成多行（證據在第二行）：標籤不完整，也不緊接語句。"""
    write(hc, "m/test_a.py", f'''
        def f(sql):
            # SCAN-REVIEWED: safe[FLOW] — 送審中間態
            #   — 證據 {EVIDENCE}:3
            sql.execute("UPDATE dbo.Forms SET StageCode=1 WHERE Id=1")
    ''')
    assert len(rows(scan(hc), "DBWRITE")) == 1


def test_tag_blank_line_gap_not_released(hc):
    write(hc, "m/test_a.py", f'''
        def f(sql):
            {tag()}

            sql.execute("UPDATE dbo.Forms SET StageCode=1 WHERE Id=1")
    ''')
    hits = scan(hc)
    assert len(rows(hits, "DBWRITE")) == 1
    assert any("下一行不是語句開頭" in r[2] for r in rows(hits, "REVIEW_TAG_INVALID"))


def test_tag_inside_statement_not_released(hc):
    write(hc, "m/test_a.py", f'''
        def f(sql):
            sql.execute(
                {tag()}
                "UPDATE dbo.Forms SET StageCode=1 WHERE Id=1")
    ''')
    assert len(rows(scan(hc), "DBWRITE")) == 1


def test_tag_only_governs_next_statement(hc):
    write(hc, "m/test_a.py", f'''
        def f(sql):
            {tag()}
            sql.execute("UPDATE dbo.Forms SET StageCode=1 WHERE Id=1")
            sql.execute("UPDATE dbo.Cases SET Status=1 WHERE Id=1")
    ''')
    assert [r[2] for r in rows(scan(hc), "DBWRITE")] == ["UPDATE Cases"]


def test_tag_trailing_comment_not_released(hc):
    write(hc, "m/test_a.py", f'''
        def f(sql):
            sql.execute("UPDATE dbo.Forms SET StageCode=1 WHERE Id=1")  {tag()}
    ''')
    hits = scan(hc)
    assert len(rows(hits, "DBWRITE")) == 1
    assert any("獨立成行" in r[2] for r in rows(hits, "REVIEW_TAG_INVALID"))


def test_tag_evidence_under_worktree_path(hc):
    """證據可指向 wt/<worktree>/…（DOC 後端只在 wt/dapwt）。"""
    wt = os.path.join(hc.WORKSPACE_ROOT, "wt", "dapwt", "Svc", "X.cs")
    os.makedirs(os.path.dirname(wt))
    with open(wt, "w", encoding="utf-8") as fh:
        fh.write("a\nb\nc\n")
    write(hc, "m/test_a.py", f'''
        def f(sql):
            {tag(cat="PUSH", ev="wt/dapwt/Svc/X.cs:3")}
            sql.execute("UPDATE doc.Cases SET Status=1 WHERE Id=1")
    ''')
    assert rows(scan(hc), "DBWRITE") == []


# ---------------------------------------------------------------- T1 處數

def _two_announcement_inserts(hc):
    write(hc, "notice_board/conftest.py", '''
        def a(sql):
            sql.execute("INSERT INTO dbo.Announcements (Title) VALUES (N'x')")


        def b(sql):
            sql.execute("INSERT INTO dbo.Announcements (Title) VALUES (N'y')")
    ''')
    return "DBWRITE|notice_board/conftest.py|INSERT Announcements"


def test_t1_extra_occurrence_of_same_fingerprint_is_new(hc):
    fp = _two_announcement_inserts(hc)
    path = os.path.join(hc.E2E_ROOT, "b.json")
    with open(path, "w", encoding="utf-8") as fh:
        json.dump({"fingerprints": {fp: 1}}, fh)
    code, out = run_main(hc, "all", "--baseline", path)
    assert "本次**新增**阻擋類違規：1 處" in out, out
    assert code == 1


def test_t1_legacy_baseline_counts_one_per_fingerprint(hc):
    fp = _two_announcement_inserts(hc)
    path = os.path.join(hc.E2E_ROOT, "b.json")
    with open(path, "w", encoding="utf-8") as fh:
        json.dump({"fingerprints": [fp]}, fh)
    code, out = run_main(hc, "all", "--baseline", path)
    assert "舊格式" in out and "本次**新增**阻擋類違規：1 處" in out, out
    assert code == 1


def test_t1_write_baseline_converts_legacy_with_current_counts(hc):
    """舊格式轉換：以當下實際處數登記，不把摺疊存量當新增而拒寫（寫到暫存目錄，不碰正式 baseline）。"""
    fp = _two_announcement_inserts(hc)
    path = os.path.join(hc.E2E_ROOT, "b.json")
    with open(path, "w", encoding="utf-8") as fh:
        json.dump({"fingerprints": [fp]}, fh)
    code, out = run_main(hc, "all", "--write-baseline", path, "--why", "selftest")
    assert code == 0, out
    assert "[轉換]" in out
    data = json.load(open(path, encoding="utf-8"))
    assert data["fingerprints"] == {fp: 2}
    code, out = run_main(hc, "all", "--baseline", path)
    assert code == 0 and "本次**新增**阻擋類違規：0 處" in out, out


# ---------------------------------------------------------------- T2 整檔豁免

def test_t2_whole_file_exemption_removed(hc):
    write(hc, "m/test_a.py", '''
        """【測試資料來源】FLOW 送審鏈中間態，產品入口造不出，SQL 自種＋teardown 自刪。"""


        def seed(sql):
            sql.execute("INSERT INTO dbo.Orders (A) VALUES (1); SELECT SCOPE_IDENTITY();")


        def cleanup_orders(sql):
            sql.execute("DELETE FROM dbo.Orders WHERE Id = 1")
    ''')
    assert [r[2] for r in rows(scan(hc), "DBWRITE")] == ["INSERT Orders"]


# ---------------------------------------------------------------- T3 標籤管太遠

def test_t3_function_level_tag_does_not_cover_later_writes(hc):
    write(hc, "m/test_a.py", '''
        def f(sql):
            # SCAN-REVIEWED: safe — FLOW 送審中間態（四類例外①）
            x = 1
            sql.execute("UPDATE dbo.Forms SET StageCode=1 WHERE Id=1")
    ''')
    assert len(rows(scan(hc), "DBWRITE")) == 1


def test_t3_docstring_tag_no_longer_counts(hc):
    write(hc, "m/test_a.py", '''
        def f(sql):
            """SCAN-REVIEWED: safe — FLOW 送審中間態，由 callback 回寫。"""
            # SCAN-REVIEWED: safe — FLOW StageCode 由 FLOW 回寫
            sql.execute("UPDATE dbo.Forms SET StageCode=1 WHERE Id=1")
            sql.execute("UPDATE dbo.Cases SET Status=1 WHERE Id=1")
    ''')
    assert len(rows(scan(hc), "DBWRITE")) == 2


# ---------------------------------------------------------------- T4 理由靠關鍵字

def test_t4_keyword_in_reason_no_longer_releases(hc):
    write(hc, "m/test_a.py", '''
        def f(sql):
            # SCAN-REVIEWED: safe — 跑完整送審鏈成本過高，直接改欄位
            sql.execute("UPDATE dbo.Accounts SET LocalName=N'x' WHERE Id=1")
    ''')
    assert len(rows(scan(hc), "DBWRITE")) == 1


# ---------------------------------------------------------------- T5 D/F 標籤

def test_t5_vendor_code_old_tag_no_longer_releases(hc):
    write(hc, "m/test_a.py", '''
        # SCAN-REVIEWED: safe — 這就是被測資料本身
        VENDOR = "0AD000002"
    ''')
    assert [r[2] for r in rows(scan(hc), "VENDOR")] == ["0AD000002"]


def test_t5_alias_old_tag_no_longer_releases(hc):
    write(hc, "m/test_a.py", '''
        # SCAN-REVIEWED: safe — 固定承辦
        owner_label = "ABCD12"
    ''')
    assert [r[2] for r in rows(scan(hc), "ALIAS")] == ["ABCD12"]


def test_t5_vendor_code_new_tag_releases(hc):
    write(hc, "m/test_a.py", f'''
        {tag(cat="EXT", why="EXT mock 固定回傳的代碼")}
        VENDOR = "0AD000002"
    ''')
    assert rows(scan(hc), "VENDOR") == []


# ---------------------------------------------------------------- T6 寫入語法

@pytest.mark.parametrize("stmt, expect", [
    ('sql.execute("SELECT * INTO dbo.BakForms FROM dbo.Forms")', "SELECT INTO BakForms"),
    ('sql.execute(f"SELECT Id INTO dbo.{bak} FROM dbo.Roles WHERE Id=1")', "SELECT INTO {bak}"),
    ('sql.execute("MERGE dbo.Orders AS t USING (SELECT 1 AS Id) s ON t.Id = s.Id '
     'WHEN MATCHED THEN UPDATE SET t.A = 1;")', "MERGE Orders"),
    ('sql.execute("INSERT Orders (A) VALUES (1)")', "INSERT Orders"),
    ('sql.execute("INSERT INTO " + tbl + " (A) VALUES (1)")', "INSERT ?"),
])
def test_t6_write_syntax(hc, stmt, expect):
    write(hc, "m/test_a.py", f'''
        def f(sql, tbl, bak):
            {stmt}
    ''')
    assert expect in [r[2] for r in rows(scan(hc), "DBWRITE")]


def test_t6_update_set_far_down_same_statement(hc):
    write(hc, "m/test_a.py", '''
        def f(sql):
            sql.execute(
                "UPDATE dbo.Orders "
                # 欄位一
                # 欄位二
                # 欄位三
                # 欄位四
                "SET A = 1 WHERE Id = 1")
    ''')
    assert [r[2] for r in rows(scan(hc), "DBWRITE")] == ["UPDATE Orders"]


def test_t6_table_variable_not_a_write(hc):
    write(hc, "m/test_a.py", '''
        def f(sql):
            sql.execute("DECLARE @ids TABLE(Id INT); INSERT INTO @ids SELECT Id FROM dbo.Orders WHERE A=1; "
                        "DELETE FROM dbo.Orders WHERE Id IN (SELECT Id FROM @ids)")
    ''')
    assert rows(scan(hc), "DBWRITE") == []


def test_w6_bracketed_name_with_space(hc):
    write(hc, "m/test_a.py", '''
        def f(sql):
            sql.execute("UPDATE dbo.[Foo Bar] SET A = 1 WHERE Id = 1")
    ''')
    assert [r[2] for r in rows(scan(hc), "DBWRITE")] == ["UPDATE Foo Bar"]


# ---------------------------------------------------------------- T7 借一批

@pytest.mark.parametrize("stmt", [
    'ids = sql.query("SELECT TOP 30 Id FROM dbo.Orders WHERE A = 1")',
    'rid = sql.query("SELECT MAX(Id) FROM dbo.Orders WHERE A = 1")',
    'rid = sql.query("SELECT Id FROM dbo.Orders WHERE A = 1 ORDER BY Id OFFSET 0 ROWS FETCH NEXT 1 ROWS ONLY")',
    'rid = sql.query("SELECT Id FROM dbo.Orders WHERE A = 1")[0]',
])
def test_t7_sampling_forms(hc, stmt):
    write(hc, "m/test_a.py", f'''
        def f(sql):
            {stmt}
    ''')
    assert [r[2] for r in rows(scan(hc), "HBORROW")] == ["Orders"]


def test_t7_index0_via_variable(hc):
    write(hc, "m/test_a.py", '''
        def f(sql):
            rows = sql.query("SELECT Id FROM dbo.Orders WHERE A = 1")
            return rows[0]
    ''')
    assert [r[2] for r in rows(scan(hc), "HBORROW")] == ["Orders"]


def test_t7_count_index0_is_not_sampling(hc):
    write(hc, "m/test_a.py", '''
        def f(sql):
            return sql.query("SELECT COUNT(*) FROM dbo.Orders WHERE A = 1")[0]
    ''')
    assert rows(scan(hc), "HBORROW") == []


# ---------------------------------------------------------------- T8 自種要在查無分支

def test_t8_unrelated_seed_in_function_no_longer_releases(hc):
    write(hc, "m/test_a.py", '''
        def f(sql, partner_chain):
            row = sql.query("SELECT TOP 1 Id FROM dbo.Orders WHERE A = 1")
            assert row, "查無"
            partner_chain.create()
            return row
    ''')
    assert len(rows(scan(hc), "HBORROW")) == 1


@pytest.mark.parametrize("body", [
    """
    rows = sql.query("SELECT TOP 1 Id FROM dbo.Orders WHERE A = 1")
    if not rows:
        rows = [partner_chain.create()]
    return rows""",
    """
    rows = sql.query("SELECT TOP 1 Id FROM dbo.Orders WHERE A = 1")
    return rows[0] if rows else partner_chain.create()""",
    """
    out = sql.execute("SELECT TOP 1 Id FROM dbo.Orders WHERE A = 1")
    for line in out.splitlines():
        if line.strip().isdigit():
            return int(line)
    return partner_chain.create()""",
    """
    out = sql.execute("SELECT TOP 1 Id FROM dbo.Orders WHERE A = 1")
    if out:
        return out
    return _seed_one()""",
])
def test_t8_seed_on_miss_branch_releases(hc, body):
    head = textwrap.dedent('''
        def _seed_one():
            from helpers import partner_chain
            return partner_chain.create()


        def f(sql, partner_chain):
    ''')
    write(hc, "m/test_a.py", head + textwrap.indent(textwrap.dedent(body).strip("\n"), "    ") + "\n")
    assert rows(scan(hc), "HBORROW") == []


# ---------------------------------------------------------------- T9 綁定

def test_t9_uppercase_concat_is_not_binding(hc):
    write(hc, "m/test_a.py", '''
        def f(sql):
            return sql.query("SELECT TOP 1 Id FROM dbo.Orders WHERE " + WHERE_CLAUSE + " ORDER BY Id")
    ''')
    assert len(rows(scan(hc), "HBORROW")) == 1


def test_t9_marker_literal_needs_self_seed(hc):
    write(hc, "m/test_a.py", '''
        def f(sql):
            return sql.query("SELECT TOP 1 Id FROM dbo.Orders WHERE Remark='QA'")
    ''')
    assert len(rows(scan(hc), "HBORROW")) == 1


def test_t9_marker_literal_used_by_seed_releases(hc):
    write(hc, "m/test_a.py", '''
        MARK = "QAMARK-CASE-REJ"


        def seed(case_chain):
            case_chain.create(case_no=MARK)


        def f(sql):
            return sql.query("SELECT TOP 1 Id FROM doc.Cases WHERE CaseRef='QAMARK-CASE-REJ'")
    ''')
    assert rows(scan(hc), "HBORROW") == []


def test_w3_concat_on_next_line_is_not_binding(hc):
    write(hc, "m/test_a.py", '''
        def f(sql, code):
            return sql.query(
                "SELECT TOP 1 Id FROM dbo.Orders WHERE Code='"
                + code + "'")
    ''')
    assert len(rows(scan(hc), "HBORROW")) == 1


# ---------------------------------------------------------------- T10 續行夾註解

def test_t10_comment_in_continuation_is_not_binding(hc):
    write(hc, "m/test_a.py", '''
        def f(sql):
            return sql.query(
                "SELECT TOP 1 Id FROM dbo.Orders "
                # 之後會用 {vendor_code} 篩
                "WHERE A = 1")
    ''')
    assert len(rows(scan(hc), "HBORROW")) == 1


# ---------------------------------------------------------------- T11 共用函式

def _writer_helper(hc):
    write(hc, "helpers/__init__.py", "")
    write(hc, "helpers/writer.py", '''
        def seed_x(sql):
            sql.execute("INSERT INTO dbo.Orders (A) VALUES (1)")


        def outer(sql):
            return seed_x(sql)


        class W:
            def seed(self, sql):
                sql.execute("UPDATE dbo.Orders SET A = 2 WHERE Id = 1")
    ''')


@pytest.mark.parametrize("body, target", [
    ('import helpers.writer\n\ndef test_x(sql):\n    helpers.writer.seed_x(sql)\n', "helpers.writer.seed_x"),
    ('from helpers.writer import *\n\ndef test_x(sql):\n    seed_x(sql)\n', "helpers.writer.seed_x"),
    ('from helpers import writer\n\ndef test_x(sql):\n    writer.outer(sql)\n', "helpers.writer.outer"),
    ('from helpers import writer\n\ndef test_x(request):\n    request.addfinalizer(writer.seed_x)\n',
     "helpers.writer.seed_x"),
    ('from helpers.writer import W\n\ndef test_x(sql):\n    W().seed(sql)\n', "helpers.writer.W.seed"),
    ('from helpers.writer import W\n\ndef test_x(sql):\n    w = W()\n    w.seed(sql)\n', "helpers.writer.W.seed"),
])
def test_t11_helper_write_calls_block(hc, body, target):
    _writer_helper(hc)
    write(hc, "m/test_a.py", body)
    assert target in [r[2] for r in rows(scan(hc), "HELPER_WRITE_BLOCK", "m/test_a.py")]


def test_t11_labelled_helper_is_reference_only(hc):
    write(hc, "helpers/__init__.py", "")
    write(hc, "helpers/writer.py", f'''
        def seed_x(sql):
            {tag()}
            sql.execute("INSERT INTO dbo.Forms (A) VALUES (1)")
    ''')
    write(hc, "m/test_a.py", 'from helpers import writer\n\ndef test_x(sql):\n    writer.seed_x(sql)\n')
    hits = scan(hc)
    assert rows(hits, "HELPER_WRITE_BLOCK") == []
    assert [r[2] for r in rows(hits, "HELPER_WRITE", "m/test_a.py")] == ["helpers.writer.seed_x"]


def test_t11_blocking(hc):
    assert "HELPER_WRITE_BLOCK" in hc.BLOCKING


def test_t11_unused_nested_function_write_not_counted(hc):
    """外層沒用到的巢狀函式不會因為呼叫外層而執行：它的寫入與呼叫不算外層的；有呼叫或當 callback 傳出就照算。"""
    write(hc, "helpers/__init__.py", "")
    write(hc, "helpers/writer.py", '''
        def seed_x(sql):
            sql.execute("INSERT INTO dbo.Orders (A) VALUES (1)")


        def outer_unused(sql):
            def _cleanup():
                sql.execute("UPDATE dbo.Orders SET A = 2 WHERE Id = 1")
                seed_x(sql)
            return sql.query("SELECT 1")


        def outer_called(sql):
            def _cleanup():
                sql.execute("UPDATE dbo.Orders SET A = 2 WHERE Id = 1")
            _cleanup()


        def outer_callback(sql, request):
            def _cleanup():
                sql.execute("UPDATE dbo.Orders SET A = 2 WHERE Id = 1")
            request.addfinalizer(_cleanup)


        def outer_decorated(sql, request):
            @request.addfinalizer
            def _cleanup():
                sql.execute("UPDATE dbo.Orders SET A = 2 WHERE Id = 1")


        def outer_class_method(sql):
            class W:
                def go(self):
                    sql.execute("UPDATE dbo.Orders SET A = 2 WHERE Id = 1")
            W().go()


        def outer_context(sql):
            class W:
                def __enter__(self):
                    return self

                def __exit__(self, *a):
                    sql.execute("UPDATE dbo.Orders SET A = 2 WHERE Id = 1")
            with W():
                pass
    ''')
    write(hc, "m/test_a.py", "from helpers import writer\n\n\ndef test_x(sql, request):\n"
                             "    writer.outer_unused(sql)\n    writer.outer_called(sql)\n"
                             "    writer.outer_callback(sql, request)\n    writer.outer_decorated(sql, request)\n"
                             "    writer.outer_class_method(sql)\n    writer.outer_context(sql)\n")
    blocked = [r[2] for r in rows(scan(hc), "HELPER_WRITE_BLOCK", "m/test_a.py")]
    assert "helpers.writer.outer_unused" not in blocked, blocked
    assert "helpers.writer.outer_called" in blocked and "helpers.writer.outer_callback" in blocked, blocked
    assert "helpers.writer.outer_decorated" in blocked, blocked   # 裝飾器註冊：不讀名稱也會執行
    # 巢狀 class 的方法以 W().go()、with W(): 執行，名稱不會被讀取：一律照算
    assert "helpers.writer.outer_class_method" in blocked and "helpers.writer.outer_context" in blocked, blocked


# ---------------------------------------------------------------- T12 correlated

def test_t12_lowercase_python_call_is_not_sql_paren(hc):
    write(hc, "m/test_a.py", '''
        def f(sql):
            return sql.q(set("SELECT TOP 1 f.Id FROM dbo.Orders f WHERE f.A = o.B"))
    ''')
    assert len(rows(scan(hc), "HBORROW")) == 1


def test_t12_uppercase_correlated_subquery_still_releases(hc):
    write(hc, "m/test_a.py", '''
        def f(sql):
            return sql.query(
                "SELECT o.Id, (SELECT TOP 1 h.StageCode FROM dbo.Forms h WHERE h.ParentRef = o.Id) "
                "FROM dbo.Orders o WHERE o.A = 1")
    ''')
    assert rows(scan(hc), "HBORROW") == []


# ---------------------------------------------------------------- 追加類別（K1／K2／K5）

@pytest.mark.parametrize("stmt, listed", [
    ('sql.execute("UPDATE dbo.Announcements SET PublishedAt = @t, a.UpdatedAt = GETUTCDATE() WHERE Id = 1")', []),
    ('sql.execute(f"UPDATE doc.Cases SET FirstOpenedAt = N\'{ts}\', EndDate = NULL WHERE Id = 1")', []),
    ('sql.execute("UPDATE dbo.Announcements SET PublishedAt = @t, Title = N\'x\' WHERE Id = 1")',
     ["UPDATE Announcements"]),
    ('sql.execute("INSERT INTO dbo.Announcements (CreatedAt) VALUES (GETUTCDATE())")', ["INSERT Announcements"]),
])
def test_k1_time_only_releases_time_column_updates(hc, stmt, listed):
    write(hc, "m/test_a.py", f'''
        def f(sql, ts):
            {tag(cat="TIME", why="產品只寫當下時間")}
            {stmt}
    ''')
    assert [r[2] for r in rows(scan(hc), "DBWRITE")] == listed


def test_k1_time_does_not_release_vendor_code(hc):
    write(hc, "m/test_a.py", f'''
        {tag(cat="TIME", why="產品只寫當下時間")}
        VENDOR = "0AD000002"
    ''')
    assert [r[2] for r in rows(scan(hc), "VENDOR")] == ["0AD000002"]


@pytest.mark.parametrize("stmt", [
    'sql.execute("INSERT INTO dbo.ShipmentLegs (ShipmentId, Location) SELECT ShipmentId, 0 FROM dbo.ShipmentLegs WHERE Id = 1")',
    'sql.execute("UPDATE dbo.AccountApprovals SET AccountStatus = NULL WHERE Id = 1")',
])
def test_k2_baddata_releases_insert_and_update(hc, stmt):
    write(hc, "m/test_a.py", f'''
        def f(sql):
            {tag(cat="BADDATA", why="產品造不出的資料形狀")}
            {stmt}
    ''')
    hits = scan(hc)
    assert rows(hits, "DBWRITE") == [] and rows(hits, "REVIEW_TAG_INVALID") == []


# 2026-10-13 收緊：INSERT 只認複製（INSERT … SELECT），歷史表一律不放行
@pytest.mark.parametrize("stmt, listed", [
    ('sql.execute("INSERT INTO dbo.ShipmentLegs (ShipmentId, Location) VALUES (1, 0)")',
     ["INSERT ShipmentLegs"]),
    ('sql.execute("INSERT INTO dbo.ShipmentLegs (ShipmentId) OUTPUT inserted.Id VALUES (1)")',
     ["INSERT ShipmentLegs"]),
    ('sql.execute("INSERT INTO dbo.ShipmentLegs (ShipmentId) VALUES ((SELECT TOP 1 Id FROM dbo.Shipments))")',
     ["INSERT ShipmentLegs"]),
    ('sql.execute("INSERT INTO dbo.ShipmentLegs (ShipmentId) SELECT ShipmentId FROM dbo.ShipmentLegs WHERE Id = 1")',
     []),
    ('sql.execute("UPDATE dbo.ShipmentLegs SET Location = 0 WHERE Id = 1")', []),
    ('sql.execute("INSERT INTO dbo.Revisions (RecordRef, PayloadJson) SELECT RecordRef, PayloadJson FROM dbo.Revisions WHERE Id = 1")',
     ["INSERT Revisions"]),
    ('sql.execute("INSERT INTO dbo.Revisions (RecordRef, PayloadJson) VALUES (1, NULL)")', ["INSERT Revisions"]),
    ('sql.execute("UPDATE dbo.Revisions SET PayloadJson = NULL WHERE Id = 1")', ["UPDATE Revisions"]),
    ('sql.execute("UPDATE dbo.ApprovalLog SET Comment = NULL WHERE Id = 1")', ["UPDATE ApprovalLog"]),
])
def test_k2_baddata_insert_only_copy_and_never_history(hc, stmt, listed):
    write(hc, "m/test_a.py", f'''
        def f(sql):
            {tag(cat="BADDATA", why="驗讀取端對異常資料的容錯")}
            {stmt}
    ''')
    hits = scan(hc)
    assert [r[2] for r in rows(hits, "DBWRITE")] == listed and rows(hits, "REVIEW_TAG_INVALID") == []


def test_k2_baddata_sql_file_insert_values_not_released(hc):
    write(hc, "m/seed_bad.sql", "INSERT INTO dbo.ShipmentLegs (ShipmentId) VALUES (1);\n")
    write(hc, "m/test_a.py", f'''
        def f(run):
            {tag(cat="BADDATA", why="驗讀取端對異常資料的容錯")}
            run(["sqlcmd", "-i", "seed_bad.sql"])
    ''')
    assert [r[2].split("（")[0] for r in rows(scan(hc), "DBWRITE")] == ["INSERT ShipmentLegs"]


@pytest.mark.parametrize("stmt, listed", [
    ('sql.execute("INSERT INTO dbo.DocumentTypes (Name, Category) VALUES (N\'x\', 3)")', []),
    ('sql.execute("INSERT INTO dbo.Permissions (Code) VALUES (N\'score.view\')")', []),
    ('sql.execute("INSERT INTO dbo.Permissions (Code) VALUES (N\'x\'); UPDATE dbo.Forms SET StageCode = 1 WHERE Id = 1")',
     ["UPDATE Forms", "INSERT Permissions"]),   # 一條寫兩張表：標籤整條不放行（多表標籤規則）
    ('sql.execute("UPDATE dbo.Forms SET StageCode = 1 WHERE Id = 1")', ["UPDATE Forms"]),
])
def test_k5_dict_only_releases_dictionary_tables(hc, stmt, listed):
    write(hc, "m/test_a.py", f'''
        def f(sql):
            {tag(cat="DICT", why="字典無維護入口")}
            {stmt}
    ''')
    hits = scan(hc)
    assert [r[2] for r in rows(hits, "DBWRITE") + rows(hits, "DBWRITE_SKELETON")] == listed


@pytest.mark.parametrize("stmt, listed", [
    # 只改 ConfigValue → 放行
    ('sql.execute(f"UPDATE dbo.AppConfig SET ConfigValue = N\'{v}\' WHERE ConfigKey = N\'{k}\'")', []),
    # 夾帶其他欄 → 不放行
    ('sql.execute("UPDATE dbo.AppConfig SET ConfigValue = N\'x\', ConfigKey = N\'y\' WHERE Id = 1")',
     ["UPDATE AppConfig"]),
    # 新增設定列 → 不放行
    ('sql.execute("INSERT INTO dbo.AppConfig (ConfigKey, ConfigValue) VALUES (N\'k\', N\'v\')")',
     ["INSERT AppConfig"]),
    # 別張表 → 不放行
    ('sql.execute("UPDATE dbo.Forms SET ConfigValue = 1 WHERE Id = 1")', ["UPDATE Forms"]),
])
def test_config_only_releases_system_setting_value(hc, stmt, listed):
    write(hc, "m/test_a.py", f'''
        def f(sql, k, v):
            {tag(cat="CONFIG", why="設定表無產品端寫入入口")}
            {stmt}
    ''')
    hits = scan(hc)
    assert [r[2] for r in rows(hits, "DBWRITE") + rows(hits, "DBWRITE_SKELETON")] == listed


def test_k5_h_dictionary_table_borrow_not_listed(hc):
    write(hc, "m/test_a.py", '''
        def f(sql):
            return sql.execute(
                "SET NOCOUNT ON; SELECT TOP 1 CONCAT(Id,'|',Name) FROM dbo.DocumentTypes "
                "WHERE Category=3 ORDER BY Id")
    ''')
    assert rows(scan(hc), "HBORROW") == []


@pytest.mark.parametrize("stmt, listed", [
    ('sql.execute("DECLARE @dids TABLE(Id INT); INSERT INTO @dids SELECT Id FROM doc.Docs WHERE A = 1")', []),
    ('sql.execute("CREATE TABLE #t (Id INT); INSERT INTO #t SELECT Id FROM dbo.Orders; '
     'SELECT * INTO #t2 FROM dbo.Orders; UPDATE #t SET Id = 2")', []),
    ('sql.execute("DECLARE @ids TABLE(Id INT); INSERT INTO @ids SELECT Id FROM dbo.Orders; '
     'UPDATE dbo.Orders SET A = 1 WHERE Id IN (SELECT Id FROM @ids)")', ["UPDATE Orders"]),
    ('sql.execute("INSERT INTO #t SELECT 1; INSERT INTO dbo.Orders (A) VALUES (1)")', ["INSERT Orders"]),
])
def test_table_variable_and_temp_table_not_listed(hc, stmt, listed):
    write(hc, "m/test_a.py", f'''
        def f(sql):
            {stmt}
    ''')
    assert [r[2] for r in rows(scan(hc), "DBWRITE")] == listed


@pytest.mark.parametrize("stmt, listed", [
    ('call = backend_api.wait_for(page, "Contract/update")', []),
    ('r = post("/api/insert/batch", body)', []),
    ('sql.execute("UPDATE dbo.Orders SET A = 1 WHERE Id = 1")  # 呼叫 Orders/update 之前', ["UPDATE Orders"]),
])
def test_api_path_is_not_sql_verb(hc, stmt, listed):
    write(hc, "m/test_a.py", f'''
        def f(sql, backend_api, page, post, body):
            {stmt}
            sql.execute("SELECT 1; SET NOCOUNT ON")
    ''')
    assert [r[2] for r in rows(scan(hc), "DBWRITE")] == listed


# ---------------------------------------------------------------- K12 升阻擋／C 退役／I 類就地標籤

def test_k12_skeleton_and_shared_borrow_are_blocking(hc):
    assert "DBWRITE_SKELETON" in hc.BLOCKING and "HBORROW_SHARED" in hc.BLOCKING


def test_k12_skeleton_write_blocks_exit_code(hc):
    write(hc, "m/test_a.py", '''
        def f(sql):
            sql.execute("INSERT INTO dbo.Roles (Name) VALUES (N'x')")
    ''')
    code, _ = run_main(hc, "all")
    assert code == 1


def test_k12_helper_calling_untagged_skeleton_writer_blocks(hc):
    write(hc, "helpers/__init__.py", "")
    write(hc, "helpers/writer.py", '''
        def seed_role(sql):
            sql.execute("INSERT INTO dbo.Roles (Name) VALUES (N'x')")
    ''')
    write(hc, "m/test_a.py", 'from helpers import writer\n\ndef test_x(sql):\n    writer.seed_role(sql)\n')
    assert [r[2] for r in rows(scan(hc), "HELPER_WRITE_BLOCK", "m/test_a.py")] == ["helpers.writer.seed_role"]


def test_k12_restore_category_retired(hc):
    write(hc, "m/test_a.py", '''
        def teardown(sql):
            # 還原原值
            pass
    ''')
    hits = scan(hc)
    assert "RESTORE" not in hits and "RESTORE" not in hc.ORDER and "RESTORE" not in hc.LABELS


@pytest.mark.parametrize("cat, stmt, listed", [
    # safe[TIME]＋只改時間欄 → 放行
    ("TIME", 'execute(f"UPDATE dbo.AuthTokens SET ExpiredAt = DATEADD(day,-1,GETUTCDATE()) WHERE Id = {tid}")', []),
    # 跨行語句，UPDATE 不在標籤正下方那一行也要認
    ("TIME", 'execute(\n                "UPDATE dbo.AuthTokens "\n                "SET ExpiredAt = GETUTCDATE() WHERE Id = 1")', []),
    # 夾帶非時間欄 → 不放行
    ("TIME", 'execute("UPDATE dbo.AuthTokens SET ExpiredAt = GETUTCDATE(), Enabled = 0 WHERE Id = 1")',
     ["UPDATE AuthTokens"]),
    # INSERT 一律不放行
    ("TIME", 'execute("INSERT INTO dbo.AuthTokens (ExpiredAt) VALUES (GETUTCDATE())")', ["INSERT AuthTokens"]),
    # 其他類別標籤不放行 I 類
    ("BADDATA", 'execute("UPDATE dbo.AuthTokens SET ExpiredAt = GETUTCDATE() WHERE Id = 1")',
     ["UPDATE AuthTokens"]),
    ("FLOW", 'execute("UPDATE dbo.Invites SET CreatedAt = GETUTCDATE() WHERE Id = 1")',
     ["UPDATE Invites"]),
])
def test_k12_invite_sql_released_only_by_time_tag(hc, cat, stmt, listed):
    write(hc, "m/test_a.py", f'''
        def f(execute, tid):
            {tag(cat=cat, why="邀請到期日產品無入口可指定")}
            {stmt}
    ''')
    got = [" ".join(r[2].split()) for r in rows(scan(hc), "INVITE_BYPASS")]
    assert got == listed


def test_k12_invite_untagged_time_update_still_listed(hc):
    write(hc, "m/test_a.py", '''
        def f(execute):
            execute("UPDATE dbo.AuthTokens SET ExpiredAt = GETUTCDATE() WHERE Id = 1")
    ''')
    assert len(rows(scan(hc), "INVITE_BYPASS")) == 1


def test_k12_invite_exempt_table_removed(hc):
    assert not hasattr(hc, "INVITE_SQL_EXEMPT")


@pytest.mark.parametrize("sep", ["\x0c", "\x85", "\u2028"])
def test_k12_invite_helper_line_numbers_with_extra_line_breaks(hc, sep):
    # 換頁、NEL、U+2028 不算換行（與 Python 相同）：真呼叫照抓，行號照 Python 的行號
    write(hc, "m/test_a.py", '''
        X = "a%sb"
        def test_x(page):
            # 說明
            seed_signup_token(page)
    ''' % sep)
    got = [(r[1], r[2]) for r in rows(scan(hc), "INVITE_BYPASS", "m/test_a.py")]
    assert got == [(4, "seed_signup_token")], got


@pytest.mark.parametrize("sep", ["\x0c", "\x85", "\u2028"])
def test_k12_extra_line_breaks_keep_prose_flags_aligned(hc, sep):
    # 換頁、NEL、U+2028 出現在前面時，說明文字旗標與語句範圍不能錯位：
    # 呼叫後面緊接 docstring 照抓；只在 docstring 裡提到名稱不算；E 類寫入照抓
    write(hc, "m/test_a.py", '''
        # spec%snote
        def test_a(page):
            x = 1
            seed_signup_token(page)
            """note
            more
            """
    ''' % sep)
    write(hc, "m/test_b.py", '''
        # spec%snote
        """verifies the seed_signup_token( path stays closed"""
    ''' % sep)
    write(hc, "m/test_c.py", '''
        # spec%snote
        def f(sql):
            sql.execute("UPDATE dbo.Forms SET StageCode=1 WHERE Id=1")
    ''' % sep)
    hits = scan(hc)
    assert [(r[1], r[2]) for r in rows(hits, "INVITE_BYPASS", "m/test_a.py")] == [(4, "seed_signup_token")]
    assert rows(hits, "INVITE_BYPASS", "m/test_b.py") == []
    assert len(rows(hits, "DBWRITE", "m/test_c.py")) == 1


def test_k12_invite_helper_named_in_comment_or_string_not_listed(hc):
    write(hc, "m/test_a.py", '''
        def test_x(page, helpers):
            x = 1  # 舊寫法 seed_signup_token( 已不用
            msg = "請改用產品入口，不要呼叫 create_join_link_token(）"
            seed_signup_token(page)
            helpers.create_join_link_token(
                page)
            y = (helpers
                 .seed_signup_token(page))
            z = f"{seed_signup_token(page)}"
    ''')
    got = sorted((r[1], r[2]) for r in rows(scan(hc), "INVITE_BYPASS", "m/test_a.py"))
    assert got == [(4, "seed_signup_token"), (5, "create_join_link_token"), (8, "seed_signup_token"), (9, "seed_signup_token")]


def test_k12_invite_helper_unparsable_file_falls_back_to_line_match(hc):
    write(hc, "m/test_a.py", '''
        def test_x(page:
            seed_signup_token(page)
    ''')
    got = [(r[1], r[2]) for r in rows(scan(hc), "INVITE_BYPASS", "m/test_a.py")]
    assert got == [(2, "seed_signup_token")]


# ---------------------------------------------------------------- .py 執行的 .sql 檔

_SEED_SQL = """\
SET NOCOUNT ON;
-- INSERT INTO dbo.Ghost (A) VALUES (1)   ← 註解不算
/* UPDATE dbo.Ghost2 SET A = 1 */
IF NOT EXISTS (SELECT 1 FROM dbo.Orders WHERE A = 1)
    INSERT INTO dbo.Orders (A, Note) VALUES (1, N'UPDATE dbo.Fake SET x = 1')
CREATE TABLE #t (Id INT);
INSERT INTO #t SELECT Id FROM dbo.Orders;
UPDATE o
   SET o.A = 2
  FROM dbo.Orders o WHERE o.Id = 1;
"""


def _sql_rows(hc, key="DBWRITE", rel="m/test_a.py"):
    return sorted(r[2] for r in rows(scan(hc), key, rel))


def test_sqlfile_sqlcmd_i_writes_listed(hc):
    write(hc, "m/seed.sql", _SEED_SQL)
    write(hc, "m/test_a.py", '''
        import subprocess

        def f():
            subprocess.run(["sqlcmd", "-S", "x", "-i", "seed.sql"], cwd=".")
    ''')
    assert _sql_rows(hc) == ["INSERT Orders（seed.sql）", "UPDATE Orders（seed.sql）"]


def test_sqlfile_read_then_execute_listed(hc):
    write(hc, "m/seed.sql", "INSERT INTO doc.Cases (A) VALUES (1);\n")
    write(hc, "m/test_a.py", '''
        import os

        def f(sql):
            sql.execute(open(os.path.join(os.path.dirname(__file__), "seed.sql"), encoding="utf-8").read())
    ''')
    assert _sql_rows(hc) == ["INSERT Cases（seed.sql）"]


def test_sqlfile_basename_under_other_folder_listed(hc):
    write(hc, "seed_sql/base.sql", "INSERT INTO dbo.Forms (A) VALUES (1);\n")
    write(hc, "m/test_a.py", '''
        import os
        SEED = os.path.join(E2E_ROOT, "seed_sql", "base.sql")
    ''')
    assert _sql_rows(hc) == ["INSERT Forms（base.sql）"]


def test_sqlfile_skeleton_table_goes_to_e_prime(hc):
    write(hc, "m/seed.sql", "INSERT INTO dbo.Roles (Name) VALUES (N'x');\n")
    write(hc, "m/test_a.py", 'import subprocess\nsubprocess.run(["sqlcmd", "-i", "seed.sql"])\n')
    assert _sql_rows(hc, "DBWRITE_SKELETON") == ["INSERT Roles（seed.sql）"]


def test_sqlfile_unresolved_dynamic_path_listed(hc):
    write(hc, "m/test_a.py", '''
        import subprocess

        def f(name):
            subprocess.run(["sqlcmd", "-i", f"{name}.sql"])
    ''')
    assert _sql_rows(hc) == ["EXEC-SQL {name}.sql"]


def test_sqlfile_helper_makes_callers_block(hc):
    write(hc, "helpers/__init__.py", "")
    write(hc, "helpers/seed.sql", "INSERT INTO dbo.Orders (A) VALUES (1);\n")
    write(hc, "helpers/runner.py", '''
        import subprocess

        def run_seed():
            subprocess.run(["sqlcmd", "-i", "seed.sql"])
    ''')
    write(hc, "m/test_a.py", 'from helpers import runner\n\ndef test_x():\n    runner.run_seed()\n')
    assert [r[2] for r in rows(scan(hc), "HELPER_WRITE_BLOCK", "m/test_a.py")] == ["helpers.runner.run_seed"]


def test_sqlfile_time_tag_does_not_release_non_time_update(hc):
    write(hc, "m/seed.sql", "UPDATE dbo.Orders SET CreatedAt = GETUTCDATE(), A = 1 WHERE Id = 1;\n")
    write(hc, "m/test_a.py", f'''
        import subprocess

        def f():
            {tag(cat="TIME", why="產品只寫當下時間")}
            subprocess.run(["sqlcmd", "-i", "seed.sql"])
    ''')
    assert _sql_rows(hc) == ["UPDATE Orders（seed.sql）"]


# 以下兩支新舊版都該成立（不變式）：合格標籤照樣放行、說明文字裡提到 .sql 不算執行
def test_sqlfile_valid_tag_releases(hc):
    write(hc, "m/seed.sql", _SEED_SQL)
    write(hc, "m/test_a.py", f'''
        import subprocess

        def f():
            {tag()}
            subprocess.run(["sqlcmd", "-i", "seed.sql"])
    ''')
    hits = scan(hc)
    assert rows(hits, "DBWRITE") == [] and rows(hits, "DBWRITE_SKELETON") == []


def test_sqlfile_mentioned_in_docstring_or_comment_not_listed(hc):
    write(hc, "m/seed.sql", _SEED_SQL)
    write(hc, "m/test_a.py", '''
        """原本要人工先跑 "seed.sql"，現已改走產品入口。"""
        # 舊寫法：subprocess.run(["sqlcmd", "-i", "seed.sql"])

        def f():
            return 1
    ''')
    assert _sql_rows(hc) == []


# ---------------------------------------------------------------- 例外類別正本（--list-categories）

def test_list_categories_json_matches_judgement_sets(hc):
    code, out = run_main(hc, "--list-categories", "--json")
    assert code == 0
    data = json.loads(out)
    cats = data["categories"]
    assert tuple(c["code"] for c in cats) == hc.REVIEW_CATEGORIES
    assert tuple(c["code"] for c in cats if c["write_only"]) == hc._WRITE_ONLY_CATEGORIES
    assert set(data["dict_tables"]) == set(hc.DICT_TABLES)
    for c in cats:
        assert c["name"] and c["limit"] and c["aliases"], c["code"]
        # 正本列出的每個代碼，判定端都認得
        assert hc.parse_review_tag(tag(cat=c["code"])) == (c["code"], None)
    # 正本沒列的代碼，判定端一律不認
    assert hc.parse_review_tag(tag(cat="NOPE"))[0] is None


def test_list_categories_text_lists_every_code(hc):
    code, out = run_main(hc, "--list-categories")
    assert code == 0
    for c in hc.REVIEW_CATEGORIES:
        assert f"  {c}" in out


# ---------------------------------------------------------------- 標籤涵蓋範圍（多表／多動詞）

def _scope_rows(hits):
    return [r for r in rows(hits, "REVIEW_TAG_INVALID") if "標籤涵蓋範圍大於一張表" in r[2]]


@pytest.mark.parametrize("stmt", [
    # impl-perm 抓到的形狀：一條 execute 跨行寫三張表
    'sql.execute(\n'
    '                "INSERT INTO dbo.Accounts (A) VALUES (1); "\n'
    '                "INSERT INTO crs.Shipments (A) VALUES (1); "\n'
    '                "INSERT INTO dbo.Contacts (A) VALUES (1)")',
    # DELETE 也算寫入：刪 A 表、種 B 表
    'sql.execute("DELETE FROM dbo.Forms WHERE Id = 1; INSERT INTO dbo.Orders (A) VALUES (1)")',
    # 骨架表＋業務表
    'sql.execute("INSERT INTO dbo.Roles (Name) VALUES (N\'x\'); INSERT INTO dbo.Orders (A) VALUES (1)")',
])
def test_tag_scope_multi_table_not_released(hc, stmt):
    write(hc, "m/test_a.py", f'''
        def f(sql):
            {tag()}
            {stmt}
    ''')
    hits = scan(hc)
    assert len(_scope_rows(hits)) == 1
    assert rows(hits, "DBWRITE") + rows(hits, "DBWRITE_SKELETON")      # 標籤不放行：寫入照列


def test_tag_scope_multi_table_via_sql_file_not_released(hc):
    write(hc, "m/seed.sql", "INSERT INTO dbo.Orders (A) VALUES (1);\nINSERT INTO dbo.Forms (A) VALUES (1);\n")
    write(hc, "m/test_a.py", f'''
        import subprocess

        def f():
            {tag()}
            subprocess.run(["sqlcmd", "-i", "seed.sql"])
    ''')
    hits = scan(hc)
    assert len(_scope_rows(hits)) == 1
    assert sorted(r[2] for r in rows(hits, "DBWRITE")) == ["INSERT Forms（seed.sql）", "INSERT Orders（seed.sql）"]


def test_tag_scope_multi_table_blocks_helper_callers(hc):
    write(hc, "helpers/__init__.py", "")
    write(hc, "helpers/writer.py", f'''
        def seed_two(sql):
            {tag()}
            sql.execute("INSERT INTO dbo.Orders (A) VALUES (1); INSERT INTO dbo.Forms (A) VALUES (1)")
    ''')
    write(hc, "m/test_a.py", 'from helpers import writer\n\ndef test_x(sql):\n    writer.seed_two(sql)\n')
    assert [r[2] for r in rows(scan(hc), "HELPER_WRITE_BLOCK", "m/test_a.py")] == ["helpers.writer.seed_two"]


@pytest.mark.parametrize("stmt", [
    'sql.execute("INSERT INTO dbo.Orders (A) VALUES (1)")',
    # 暫存表與表變數不算第二張表
    'sql.execute("CREATE TABLE #t (Id INT); INSERT INTO #t SELECT Id FROM dbo.Forms; INSERT INTO dbo.Orders (A) VALUES (1)")',
    'sql.execute("DECLARE @ids TABLE(Id INT); INSERT INTO @ids SELECT 1; UPDATE dbo.Orders SET A = 1 WHERE Id IN (SELECT Id FROM @ids)")',
    # 只讀別的表不算（子查詢、JOIN）
    'sql.execute("UPDATE o SET o.A = 1 FROM dbo.Orders o JOIN dbo.Forms h ON h.Id = o.HId WHERE h.Id = 1")',
    # API 路徑的 delete 不是 SQL
    'sql.execute("INSERT INTO dbo.Orders (A) VALUES (1)"); call("Orders/delete")',
    # 同一張表多個動詞不列（理由對同一張表一樣成立）
    'sql.execute("UPDATE dbo.Orders SET A = 1 WHERE Id = 1; UPDATE dbo.Orders SET B = 2 WHERE Id = 2")',
    'sql.execute("DELETE FROM dbo.Orders WHERE Id = 1; INSERT INTO dbo.Orders (A) VALUES (1)")',
    'sql.execute("IF EXISTS (SELECT 1 FROM dbo.Orders WHERE Id = 1) UPDATE dbo.Orders SET A = 1 WHERE Id = 1; '
    'ELSE INSERT INTO dbo.Orders (Id, A) VALUES (1, 1)")',
    'sql.execute("INSERT INTO dbo.Orders (A) VALUES (1); INSERT INTO dbo.Orders (A) VALUES (2)")',
])
def test_tag_scope_single_table_still_released(hc, stmt):
    write(hc, "m/test_a.py", f'''
        def f(sql, call):
            {tag()}
            {stmt}
    ''')
    hits = scan(hc)
    assert _scope_rows(hits) == [] and rows(hits, "DBWRITE") == []


def test_tag_scope_one_tag_per_statement_released(hc):
    write(hc, "m/test_a.py", f'''
        def f(sql):
            {tag()}
            sql.execute("INSERT INTO dbo.Orders (A) VALUES (1)")
            {tag()}
            sql.execute("INSERT INTO dbo.Forms (A) VALUES (1)")
    ''')
    hits = scan(hc)
    assert _scope_rows(hits) == [] and rows(hits, "DBWRITE") == []


# ---------------------------------------------------------------- HBORROW_UNBOUND（無綁定取單列＋查無自種）

def _unbound(hits):
    return [r[2] for r in rows(hits, "HBORROW_UNBOUND")]


@pytest.mark.parametrize("body", [
    # 共用 helper 常見的 _newest_upload_id() 形狀：全表最新一列，查無才上傳
    """
    def f(sql, asset_chain):
        rows = sql.query_scalar_list("SELECT TOP 1 Id FROM dbo.Files ORDER BY Id DESC")
        if rows:
            return rows[0]
        return asset_chain.create("x.pdf")
    """,
    # WHERE 只有常數條件（情境篩選不是綁定）
    """
    def f(sql, partner_chain):
        rows = sql.query_scalar_list("SELECT TOP 1 Id FROM dbo.Files WHERE CreatedBy IS NOT NULL ORDER BY Id DESC")
        return rows[0] if rows else partner_chain.create()
    """,
    # MAX 取單列
    """
    def f(sql, asset_chain):
        fid = sql.query("SELECT MAX(Id) FROM dbo.Files WHERE IsActive = 1")
        if not fid:
            fid = asset_chain.create("x.pdf")
        return fid
    """,
    # 結果取 [0]，查無 or 自種
    """
    def f(sql, asset_chain):
        rows = sql.query("SELECT Id FROM dbo.Files WHERE IsActive = 1")
        return rows[0] if rows else asset_chain.create("x.pdf")
    """,
])
def test_unbound_sample_with_fallback_listed(hc, body):
    write(hc, "helpers/__init__.py", "")
    write(hc, "helpers/pick.py", body)
    hits = scan(hc)
    assert _unbound(hits) == ["Files"]
    assert rows(hits, "HBORROW_SHARED") == [] and rows(hits, "HBORROW") == []   # 不重複列


def test_unbound_also_listed_outside_helpers(hc):
    write(hc, "m/test_a.py", """
        def f(sql, asset_chain):
            rows = sql.query_scalar_list("SELECT TOP 1 Id FROM dbo.Files ORDER BY Id DESC")
            return rows[0] if rows else asset_chain.create("x.pdf")
    """)
    assert _unbound(scan(hc)) == ["Files"]


@pytest.mark.parametrize("body", [
    # 綁身分鍵
    """
    def f(sql, asset_chain, tenant_identity):
        cid = tenant_identity.current_tenant_id()
        rows = sql.query_scalar_list(f"SELECT TOP 1 Id FROM dbo.Files WHERE CompanyId = {cid} ORDER BY Id DESC")
        return rows[0] if rows else asset_chain.create("x.pdf")
    """,
    # 綁自種鍵（參數化）
    """
    def f(sql, asset_chain, sid):
        rows = sql.query_scalar_list("SELECT TOP 1 Id FROM dbo.Files WHERE OwnerId = %s ORDER BY Id DESC", sid)
        return rows[0] if rows else asset_chain.create("x.pdf")
    """,
    # 讀回同檔自種標記
    """
    def f(sql, asset_chain):
        rows = sql.query_scalar_list("SELECT TOP 1 Id FROM dbo.Files WHERE Name = N'QA_PICK_PROBE' ORDER BY Id DESC")
        return rows[0] if rows else asset_chain.create("QA_PICK_PROBE")
    """,
    # 綁外層列的子查詢
    """
    def f(sql, asset_chain):
        rows = sql.query(
            "SELECT o.Id, (SELECT TOP 1 h.StageCode FROM dbo.Forms h WHERE h.ParentRef = o.Id) "
            "FROM dbo.Orders o WHERE o.Id = %s", 1)
        return rows if rows else asset_chain.create("x.pdf")
    """,
    # 字典表：讀字典合規
    """
    def f(sql, asset_chain):
        rows = sql.query_scalar_list("SELECT TOP 1 Id FROM dbo.Permissions ORDER BY Id DESC")
        return rows[0] if rows else asset_chain.create("x.pdf")
    """,
])
def test_unbound_bound_or_exempt_not_listed(hc, body):
    write(hc, "m/test_a.py", body)
    hits = scan(hc)
    assert _unbound(hits) == [] and rows(hits, "HBORROW") == []


def test_unbound_without_fallback_stays_h(hc):
    write(hc, "m/test_a.py", """
        def f(sql):
            rows = sql.query_scalar_list("SELECT TOP 1 Id FROM dbo.Files ORDER BY Id DESC")
            return rows[0]
    """)
    hits = scan(hc)
    assert _unbound(hits) == [] and [r[2] for r in rows(hits, "HBORROW")] == ["Files"]


def test_unbound_valid_tag_releases(hc):
    write(hc, "m/test_a.py", f"""
        def f(sql, asset_chain):
            {tag(cat="BADDATA", why="要的是任一既有檔，與擁有者無關")}
            rows = sql.query_scalar_list("SELECT TOP 1 Id FROM dbo.Files ORDER BY Id DESC")
            return rows[0] if rows else asset_chain.create("x.pdf")
    """)
    assert _unbound(scan(hc)) == []


def test_unbound_is_reference_not_blocking(hc):
    # 阻擋與否待裁定；目前只列參考，不計入 exit code、不進 baseline 指紋
    assert "HBORROW_UNBOUND" in hc.ORDER and "HBORROW_UNBOUND" not in hc.BLOCKING


# ---------------------------------------------------------------- 綁定分級（W 範圍／P 位置；2026-10-01）

_H_ALL = ("HBORROW", "HBORROW_SHARED", "HBORROW_UNBOUND", "HBORROW_OTHER", "HBORROW_LOOSE")


def _h_keys(hits, rel):
    return sorted(k for k in _H_ALL for r in rows(hits, k, rel))


# 原始漏網：helpers/sql.py get_pending_pr_partner_never_approved()（2026-10-01 前的版本）
_PENDING_NEVER_APPROVED = """
from helpers.sql import execute


def get_pending_pr_partner_never_approved(exclude_ids=()):
    exclude_clause = ""
    if exclude_ids:
        ids_csv = ",".join(str(int(i)) for i in exclude_ids)
        exclude_clause = f"AND h.ParentRef NOT IN ({ids_csv})"
    out = execute(
        "SET NOCOUNT ON; SELECT TOP 1 h.ParentRef "
        "FROM dbo.Forms h "
        "JOIN dbo.AccountApprovals pr ON pr.MemberId=h.ParentRef "
        "WHERE h.KindCode='FMAccountReq' AND h.StageCode=1 "
        "AND (pr.PrimaryAccountCode IS NULL OR pr.PrimaryAccountCode='') "
        f"{exclude_clause} "
        "ORDER BY h.Id DESC"
    )
    for line in out.splitlines():
        t = line.strip()
        if t.isdigit():
            return int(t)
    return None
"""

# 正例：(檔名, 內容, 期望類別)
_BG_POS = [
    ("helpers/pend.py", _PENDING_NEVER_APPROVED, "HBORROW_LOOSE"),
    # 1 hold_chain.latest_of 舊版：綁定只在條件分支裡補上
    ("helpers/blk.py", """
from helpers import sql
DOC_CODE = "FMAccountBlock"


def latest_of(*, blocks_id=None):
    where = f"WHERE h.KindCode='{DOC_CODE}'"
    if blocks_id is not None:
        where += f" AND h.ParentRef={int(blocks_id)}"
    out = sql.execute(
        "SET NOCOUNT ON; SELECT TOP 1 CONCAT(h.ParentRef,'|',h.RefNo) "
        f"FROM dbo.Forms h {where} ORDER BY h.Id DESC"
    )
    return out
""", "HBORROW_LOOSE"),
    # 2 TOP {n} 借現成檔、無 fallback
    ("m/test_files.py", """
def _existing_file_ids(sql, n=8):
    out = sql.execute(f"SET NOCOUNT ON; SELECT TOP {n} Id FROM dbo.Files ORDER BY Id DESC").strip()
    return out
""", "HBORROW_LOOSE"),
    # 3 TOP {limit}、WHERE 全是常數
    ("m/test_cands.py", "\n".join([
        "def _candidate_sids(sql, limit=8):",
        '    return sql.query_scalar_list(f' + '"' * 3,
        "SELECT TOP {limit} h.Id FROM dbo.Accounts h",
        "WHERE ISNULL(h.[Lock], 0) = 0",
        "ORDER BY h.Id DESC" + '"' * 3 + ")",
        "",
    ]), "HBORROW_LOOSE"),
    # 4 只有排除條件（非身分欄位）＋查無自種
    ("m/test_notice.py", """
_BLOCKED = (3, 4)


def _pick_notice(sql, review_chain):
    blocked = ",".join(str(x) for x in _BLOCKED)
    out = sql.execute(
        "SET NOCOUNT ON; SELECT TOP 1 CONCAT(Id,'|',AliasAccountCode) "
        "FROM dbo.Tickets WHERE AliasAccountCode IS NOT NULL "
        f"AND Status NOT IN ({blocked}) ORDER BY Id DESC"
    )
    if out.strip():
        return out
    return review_chain.seed_chain()
""", "HBORROW_LOOSE"),
    # 5 內層函式 one(expr)，where 是外層常數字串
    ("m/test_apl.py", """
def _partner(sql, partner_chain):
    where = (
        "FROM dbo.Accounts h "
        "WHERE h.LocalName IS NOT NULL"
    )

    def one(expr):
        out = sql.execute(f"SET NOCOUNT ON; SELECT TOP 1 {expr} {where} ORDER BY h.Id")
        return out.strip()

    hid = one("h.Id")
    if not hid.isdigit():
        partner_chain.create()
        hid = one("h.Id")
    return hid
""", "HBORROW_LOOSE"),
    # 6 W：上一行自種呼叫的 f-string 不可冒充這條查詢的綁定
    ("m/test_view.py", """
def _one(sql, expr, where):
    return sql.execute(f"SET NOCOUNT ON; SELECT {expr} {where}")


def _existing_notice(sql, review_chain, _T1):
    where = "FROM dbo.Tickets WHERE IsActive=1 ORDER BY Id DESC"
    review_chain.seed_ticket(summary=f"[{_T1}] sample")
    nid = _one(sql, "TOP 1 CONCAT(Id,'')", where)
    return nid
""", "HBORROW_LOOSE"),
    # 7 刻意取真實廠商（pick_live_tenant 類）
    ("helpers/ident.py", """
from helpers import sql as sqlhelper
_LIVE_TENANT_PREDICATE = "IsActive=1 AND CreatedBy='import'"


def pick_live_tenant_code():
    out = sqlhelper.execute(
        "SET NOCOUNT ON; SELECT TOP 1 pr.PrimaryAccountCode FROM dbo.AccountApprovals pr "
        f"WHERE {_LIVE_TENANT_PREDICATE} ORDER BY pr.PrimaryAccountCode"
    )
    return out
""", "HBORROW_OTHER"),
    # 8 別家的檔：身分欄位 <>＋TOP {limit}
    ("helpers/otherfiles.py", """
from helpers.sql import execute


def other_vendor_files(vendor_code, limit=3):
    safe = vendor_code.replace("'", "''")
    out = execute(
        "SET NOCOUNT ON; "
        f"SELECT TOP {int(limit)} CONCAT(CAST(sd.FileId AS varchar),'|',MIN(shp.PrimaryAccountCode)) "
        "FROM dbo.Documents sd "
        "INNER JOIN dbo.AccountApprovals shp ON shp.MemberId = sd.MemberId "
        f"WHERE shp.PrimaryAccountCode <> N'{safe}' AND sd.FileId IS NOT NULL "
        "GROUP BY sd.FileId ORDER BY sd.FileId DESC"
    )
    return out
""", "HBORROW_OTHER"),
    # 9 <> '{exclude}'
    ("m/conftest.py", """
def _pick_other_vendor(sql, exclude):
    out = sql.execute(
        "SET NOCOUNT ON; SELECT TOP 1 PrimaryAccountCode FROM dbo.AccountApprovals "
        f"WHERE IsActive=1 AND PrimaryAccountCode <> '{exclude}' ORDER BY PrimaryAccountCode"
    )
    return out
""", "HBORROW_OTHER"),
    # 10 <> '{me}'
    ("m/test_journey.py", """
def _other_ref_no(sql, current_tenant_id):
    me = current_tenant_id()
    out = sql.execute(
        "SET NOCOUNT ON; SELECT TOP 1 h.RefNo FROM dbo.Forms h "
        "INNER JOIN dbo.Tickets n ON n.Id = h.ParentRef "
        f"WHERE h.KindCode='FMTicket' AND n.AliasAccountCode <> '{me}' "
        "ORDER BY h.RefNo"
    )
    return out
""", "HBORROW_OTHER"),
    # 11 運算子本身是佔位：{op} '{me}'，op 可能是 <>
    ("m/test_scope.py", """
def _pick(sql, current_tenant_id, owner_matches_identity):
    me = current_tenant_id()
    op = "=" if owner_matches_identity else "<>"
    out = sql.execute(
        "SET NOCOUNT ON; SELECT TOP 1 h.RefNo FROM dbo.Forms h "
        "INNER JOIN dbo.Tickets n ON n.Id = h.ParentRef "
        f"WHERE h.KindCode = 'FMTicket' AND n.AliasAccountCode {op} '{me}' "
        "ORDER BY h.RefNo"
    )
    return out
""", "HBORROW_OTHER"),
]


@pytest.mark.parametrize("rel,body,expect", _BG_POS, ids=[f"pos{k}" for k in range(len(_BG_POS))])
def test_bindgrade_new_catches_listed_as_reference(hc, rel, body, expect):
    hc.H_LOOSE_PROMOTE = False                   # 驗未升格時的分流（2026-10-01 起預設已升格）
    if rel.startswith("helpers/"):
        write(hc, "helpers/__init__.py", "")
    write(hc, rel, body)
    hits = scan(hc)
    assert _h_keys(hits, rel) == [expect]
    assert expect not in hc.BLOCKING             # 參考類：不擋閘


@pytest.mark.parametrize("rel,body,promoted", [
    (_BG_POS[0][0], _BG_POS[0][1], "HBORROW_SHARED"),     # 無 fallback、在 helpers/
    (_BG_POS[2][0], _BG_POS[2][1], "HBORROW"),            # 無 fallback、測試檔
    (_BG_POS[4][0], _BG_POS[4][1], "HBORROW_UNBOUND"),    # 查無自種
])
def test_bindgrade_promote_flag_returns_original_category(hc, rel, body, promoted):
    if rel.startswith("helpers/"):
        write(hc, "helpers/__init__.py", "")
    write(hc, rel, body)
    hc.H_LOOSE_PROMOTE = True
    try:
        assert _h_keys(scan(hc), rel) == [promoted]
    finally:
        hc.H_LOOSE_PROMOTE = False


# 反例：真綁定，嚴格判準容易誤判（2026-10-01 全庫 19 處誤判的形狀）
_BG_NEG = [
    # 跨行：ParentRef=" 換行接 f"{x}"
    """
def f(sql, join_link_ids):
    return sql.query_scalar_list(
        "SELECT Id FROM dbo.Forms WHERE KindCode='FMReviewTeam' AND ParentRef="
        f"{join_link_ids[0]} ORDER BY Id DESC"
    )[0]
""",
    # 串接：ci.CaseRef=" + "'" + case_no + "'
    """
def f(sql, case_no):
    return sql.execute(
        "SET NOCOUNT ON; SELECT TOP 1 m.CreatedBy "
        "FROM dbo.Comments m JOIN doc.Cases ci ON CAST(ci.Id AS NVARCHAR(100))=m.SourceRecordId "
        "WHERE m.SourceKey='Note' AND ci.CaseRef=" + "'" + case_no + "' ORDER BY m.Id DESC"
    ).strip()
""",
    # 值包在函式裡：= CONVERT(NVARCHAR(MAX), 0x{hexed})
    """
def f(sql, name):
    hexed = name.encode("utf-16-le").hex()
    return sql.execute(
        "SELECT TOP 1 h.Id FROM dbo.Accounts h "
        f"WHERE LTRIM(RTRIM(h.LocalName)) = CONVERT(NVARCHAR(MAX), 0x{hexed})")
""",
    # 子句由參數帶入，呼叫端傳的是有綁定的條件
    """
def _hex_val(sql, column, where):
    return sql.execute(
        f"SET NOCOUNT ON; SELECT TOP 1 CONVERT(varchar(max), CAST({column} AS varbinary(max)), 2) "
        f"FROM dbo.BankAccounts WHERE {where}"
    ).strip()


def test_x(sql, sid):
    fx_where = f"MemberId={sid} AND Currency<>1 ORDER BY Id"
    return _hex_val(sql, "OfficeName", fx_where.replace(" ORDER BY Id", "") + " ")
""",
    # 他模組的自種標記子句
    """
def f(sql, mapping):
    return sql.execute(
        "SET NOCOUNT ON; SELECT TOP 1 AliasAccountCode FROM dbo.PartMappings "
        f"WHERE {mapping.MARKER_WHERE} ORDER BY Id"
    )
""",
    # 同檔的自種標記常數
    """
MARKER = "QA-MAP"
MARKER_WHERE = f"MakerName LIKE N'{MARKER}%'"


def f(sql):
    return sql.execute(f"SET NOCOUNT ON; SELECT TOP 1 Id FROM dbo.PartMappings WHERE {MARKER_WHERE}")
""",
    # 範圍比較錨定自己的鍵
    """
def f(sql, header_id):
    return sql.execute(
        "SET NOCOUNT ON; SELECT ISNULL(MAX(RevNo),0) FROM dbo.Forms "
        "WHERE KindCode='DEPT_GRANT' AND StageCode=2 "
        f"AND Id < {int(header_id)}"
    ).strip()
""",
    # 自種鍵常數（同檔 INSERT 用到）＋範圍比較
    """
_DOC_VER = 9000001


def _seed(execute):
    execute(f"INSERT INTO dbo.Revisions(ChainKind,[Version]) VALUES(5,{_DOC_VER})")


def f(query_scalar_list):
    return query_scalar_list(
        f"SELECT ISNULL(MAX([Version]),0) FROM dbo.Revisions WHERE ChainKind=5 AND [Version] < {_DOC_VER}"
    )
""",
    # 由自種鍵常數推導的常數
    """
_DOC_VER = 9000001
_NEXT = _DOC_VER + 1


def _seed(execute):
    execute(f"INSERT INTO dbo.Revisions(ChainKind,[Version]) VALUES(5,{_DOC_VER})")


def f(query_scalar_list):
    return query_scalar_list(f"SELECT MAX(Id) FROM dbo.Revisions WHERE ChainKind=5 AND [Version]={_NEXT}")
""",
    # 常數經產品入口送出（payload）＝自種鍵
    """
_EXEC_CODE = "E2ECONFUI01"


def f(sql, rp, post):
    post(rp.build_add_payload(_EXEC_CODE, "x"))
    return sql.query_scalar_list(f"SELECT Id FROM dbo.ReviewAssignments WHERE RunCode=N'{_EXEC_CODE}'")[0]
""",
    # %s 參數化
    """
def f(sql, sid):
    return sql.query("SELECT TOP 1 Id FROM dbo.Orders WHERE OwnerId = %s ORDER BY Id DESC", sid)
""",
    # helper 拼 SQL：同一呼叫的另一個字串參數帶綁定
    """
def _one(sql, expr, where):
    return sql.execute(f"SET NOCOUNT ON; SELECT {expr} {where}")


def f(sql, nid):
    return _one(sql, "TOP 1 ISNULL(AliasAccountCode,'<NULL>')",
                f"FROM dbo.Tickets WHERE Id={int(nid)}")
""",
    # 子句變數無條件指派就有綁定（hold_chain.latest_of 新版）
    """
DOC_CODE = "FMAccountBlock"


def latest_of(sql, *, blocks_id):
    where = f"WHERE h.KindCode='{DOC_CODE}' AND h.ParentRef={int(blocks_id)}"
    return sql.execute(
        "SET NOCOUNT ON; SELECT TOP 1 CONCAT(h.ParentRef,'|',h.RefNo) "
        f"FROM dbo.Forms h {where} ORDER BY h.Id DESC"
    )
""",
]


@pytest.mark.parametrize("body", _BG_NEG, ids=[f"neg{k}" for k in range(len(_BG_NEG))])
def test_bindgrade_true_bindings_not_listed(hc, body):
    write(hc, "m/test_a.py", body)
    assert _h_keys(scan(hc), "m/test_a.py") == []


def test_bindgrade_constant_doc_type_is_not_a_binding(hc):
    # 文件類別常數（沒經自種、沒進寫入）不是綁定：取的是全庫最新一張
    write(hc, "m/test_a.py", """
DOC_CODE = "DEPT_GRANT"


def pending_ref_no(sql):
    return sql.execute(
        "SET NOCOUNT ON; SELECT TOP 1 RefNo FROM dbo.Forms "
        f"WHERE KindCode = N'{DOC_CODE}' AND StageCode = 1 ORDER BY Id DESC"
    ).strip()
""")
    assert _h_keys(scan(hc), "m/test_a.py") == ["HBORROW"]       # H_LOOSE_PROMOTE 已打開：回原類別


# ---------------------------------------------------------------- 全域單例鍵（GLOBAL_SINGLETON_KEYS）

_SG_HEAD = (
    "_DT_GROUP_ACCESS = 5\n\n\n"
    "def f(sql, _scalar):\n"
    "    ver = _scalar(\n"
    "        \"SELECT TOP 1 Version FROM dbo.Revisions \"\n"
    "        f\"WHERE ChainKind = {_DT_GROUP_ACCESS} AND RecordRef = 0 ORDER BY Version DESC\"\n"
    "    )\n"
)


@pytest.mark.parametrize("tail", [
    # 只當讀取查詢的鍵
    "    n = _scalar(f\"SELECT COUNT(*) FROM dbo.Forms WHERE KindCode = N'FMRoleGrant' AND RevNo = {ver}\")\n"
    "    assert not n\n",
    # 只出現在回傳的訊息文字裡
    "    return False, f\"最新版 Version={ver} 已送審\"\n",
    # 字面值版本（不經常數）
    "    assert ver is not None\n",
])
def test_singleton_read_only_not_listed(hc, tail):
    write(hc, "m/test_a.py", _SG_HEAD + tail)
    assert _h_keys(scan(hc), "m/test_a.py") == []


def test_singleton_literal_keys_not_listed(hc):
    write(hc, "m/test_a.py", "def f(_scalar):\n"
          "    ver = _scalar(\"SELECT TOP 1 Version FROM dbo.Revisions WHERE ChainKind = 7 AND RecordRef = 0 ORDER BY Version DESC\")\n"
          "    assert ver\n")
    assert _h_keys(scan(hc), "m/test_a.py") == []


@pytest.mark.parametrize("tail", [
    # 結果流入寫入語句
    "    sql.execute(f\"UPDATE dbo.Revisions SET UpdatedAt = GETUTCDATE() WHERE ChainKind = 5 AND Version = {ver}\")\n",
    # 結果流入產品入口呼叫
    "    sql.post_payload({\"version\": ver})\n",
    # 結果直接交出去（追不到用途）
    "    return ver\n",
])
def test_singleton_result_flowing_out_still_listed(hc, tail):
    write(hc, "m/test_a.py", _SG_HEAD + tail)
    assert _h_keys(scan(hc), "m/test_a.py") != []


@pytest.mark.parametrize("where", [
    "ChainKind = 5 AND RecordRef = 1",          # 不是全域那條（RecordRef 非 0）
    "ChainKind = 3 AND RecordRef = 0",          # ChainKind 不在清單
    "ChainKind = 5",                         # 少了 RecordRef 鍵
    "ChainKind = 5 AND RecordRef = 0 OR 1 = 1",  # 有 OR
])
def test_singleton_not_in_list_still_listed(hc, where):
    write(hc, "m/test_a.py", "def f(_scalar):\n"
          f"    ver = _scalar(\"SELECT TOP 1 Version FROM dbo.Revisions WHERE {where} ORDER BY Version DESC\")\n"
          "    assert ver\n")
    assert _h_keys(scan(hc), "m/test_a.py") != []


def test_singleton_other_table_still_listed(hc):
    write(hc, "m/test_a.py", "def f(_scalar):\n"
          "    v = _scalar(\"SELECT TOP 1 Id FROM dbo.Forms WHERE ChainKind = 5 AND RecordRef = 0 ORDER BY Id DESC\")\n"
          "    assert v\n")
    assert _h_keys(scan(hc), "m/test_a.py") != []


def test_singleton_keys_carry_product_evidence(hc):
    for table, keys, evidence in hc.GLOBAL_SINGLETON_KEYS:
        assert keys and ".cs:" in evidence, f"{table} 缺產品端證據行"


# ---------------------------------------------------------------- 自種鍵常數的判定（2026-10-01 修：pending_ref_no 誤放行）

_PENDING_DOC_NO = (
    "from helpers import sql\n"
    "DOC_CODE = \"DEPT_GRANT\"\n\n\n"
    "def pending_ref_no():\n"
    "    out = sql.execute(\n"
    "        \"SET NOCOUNT ON; SELECT TOP 1 RefNo FROM dbo.Forms \"\n"
    "        f\"WHERE KindCode = N'{DOC_CODE}' AND StageCode = 1 ORDER BY Id DESC\"\n"
    "    ).strip()\n"
    "    return out or None\n\n\n"
)


@pytest.mark.parametrize("tail", [
    # 讀回單號的 helper：名稱以 submitted 開頭，不是送審入口
    "def _submitted(before_ids):\n    return sql.submitted_form_ref(DOC_CODE, before_ids)\n",
    # 文件類別常數真的送進入口（submit_removal）也不算自種鍵：值不是測試自造標記
    "def submit_removal(code):\n    return sql.post_payload({\"doc\": DOC_CODE, \"code\": code})\n",
])
def test_entryfix_doc_type_constant_is_not_seed_key(hc, tail):
    write(hc, "helpers/__init__.py", "")
    write(hc, "helpers/chain.py", _PENDING_DOC_NO + tail)
    assert _h_keys(scan(hc), "helpers/chain.py") == ["HBORROW_SHARED"]   # H_LOOSE_PROMOTE 已打開：回原類別


@pytest.mark.parametrize("fname", ["submitted_form_ref", "addresses", "posting_date", "created_at_of"])
def test_entryfix_entry_call_regex_needs_whole_verb(hc, fname):
    assert not hc._HB_ENTRY_CALL_RE.search("sql." + fname)


@pytest.mark.parametrize("fname", ["submit_removal", "add_members", "_post", "rp.build_add_payload", "post", "create"])
def test_entryfix_entry_call_regex_still_matches_entries(hc, fname):
    assert hc._HB_ENTRY_CALL_RE.search(fname)


def test_entryfix_identity_derived_caps_name_is_binding(hc):
    # 全大寫但值來自身分反查（不是字面值常數），放在 LIKE 字串字面值裡
    write(hc, "m/test_a.py", (
        "from helpers import identity\n"
        "_QA_ME = identity.current_user_code()\n"
        "_TEST_USER_ALIAS = _QA_ME\n\n\n"
        "def f(sql):\n"
        "    return sql.execute(\n"
        "        \"SET NOCOUNT ON; SELECT TOP 1 Id FROM dbo.Tickets WHERE IsActive=1 \"\n"
        "        f\"AND (OwnerGroupAliases = N'{_TEST_USER_ALIAS}' \"\n"
        "        f\"     OR OwnerGroupAliases LIKE N'%;{_TEST_USER_ALIAS};%') ORDER BY Id\"\n"
        "    )\n"
    ))
    assert _h_keys(scan(hc), "m/test_a.py") == []


def test_entryfix_like_pattern_with_variable_is_binding(hc):
    write(hc, "m/test_a.py", (
        "def f(sql, alias):\n"
        "    return sql.execute(\n"
        "        \"SET NOCOUNT ON; SELECT TOP 1 Id FROM dbo.Tickets \"\n"
        "        f\"WHERE OwnerGroupAliases LIKE N'%;{alias};%' ORDER BY Id\"\n"
        "    )\n"
    ))
    assert _h_keys(scan(hc), "m/test_a.py") == []


# ---------------------------------------------------------------- 全域單例：送審單軌、現行版；結果 return 出去的追法

_SG3_TEMPLATE = (
    "from helpers import sql\n"
    "DOC_TYPE_ID = 1\n"
    "LANGUAGE = \"zh-TW\"\n\n\n"
    "def _current_version():\n"
    "    out = sql.execute(\n"
    "        f\"SELECT TOP 1 [Version] FROM dbo.TemplateVersions \"\n"
    "        f\"WHERE DocTypeId={DOC_TYPE_ID} AND [Language]=N'{LANGUAGE}' AND IsLatest=1\"\n"
    "    )\n"
    "    for line in out.splitlines():\n"
    "        s = line.strip()\n"
    "        if s.startswith(\"v\"):\n"
    "            return s\n"
    "    raise AssertionError(out)\n\n\n"
)


def test_singleton3_current_version_read_only_through_private_callers(hc):
    # 結果經迴圈變數 return 出去 → 同檔私有呼叫端 → for 迴圈拿來比對畫面：只讀，不列
    write(hc, "m/test_a.py", _SG3_TEMPLATE + (
        "def _cases():\n"
        "    current = _current_version()\n"
        "    return [(\"duplicate\", current)]\n\n\n"
        "def test_x(page):\n"
        "    for label, bad in _cases():\n"
        "        assert page.text() != bad, label\n"
    ))
    assert _h_keys(scan(hc), "m/test_a.py") == []


def test_singleton3_current_version_flowing_into_publish_still_listed(hc):
    # 同一條讀取，但呼叫端把結果送進發布入口：照列
    write(hc, "m/test_a.py", _SG3_TEMPLATE + (
        "def test_x(api):\n"
        "    cur = _current_version()\n"
        "    api.post(\"Contract/publish\", {\"version\": cur})\n"
    ))
    assert _h_keys(scan(hc), "m/test_a.py") != []


def test_singleton3_loop_variable_is_tracked(hc):
    # `for line in out.splitlines(): s = line.strip(); return s` 交出去，私有函式的呼叫端把它寫進 UPDATE
    write(hc, "m/test_a.py", _SG3_TEMPLATE + (
        "def test_x():\n"
        "    cur = _current_version()\n"
        "    sql.execute(f\"UPDATE dbo.TemplateVersions SET Remark=N'x' WHERE [Version]=N'{cur}'\")\n"
    ))
    assert _h_keys(scan(hc), "m/test_a.py") != []


_SG3_PENDING = (
    "from helpers import sql\n"
    "DOC_CODE = \"{doc}\"\n\n\n"
    "def {fn}():\n"
    "    out = sql.execute(\n"
    "        \"SET NOCOUNT ON; SELECT TOP 1 RefNo FROM dbo.Forms \"\n"
    "        f\"WHERE KindCode = N'{{DOC_CODE}}' AND StageCode = 1 ORDER BY Id DESC\"\n"
    "    ).strip()\n"
    "    return out or None\n\n\n"
)


@pytest.mark.parametrize("doc", ["DEPT_GRANT", "ROLE_GRANT"])
def test_singleton3_pending_submit_private_read_only_not_listed(hc, doc):
    write(hc, "m/test_a.py", _SG3_PENDING.format(doc=doc, fn="_pending") + (
        "def test_x():\n"
        "    assert _pending() is None\n"
    ))
    assert _h_keys(scan(hc), "m/test_a.py") == []


def test_singleton3_pending_submit_flowing_into_callback_still_listed(hc):
    # approvals.release_stuck() 的形狀：拿全庫卡單打 callback Rejected
    write(hc, "m/test_a.py", _SG3_PENDING.format(doc="ROLE_GRANT", fn="_pending") + (
        "def unlock(_post_form):\n"
        "    ref_no = _pending()\n"
        "    _post_form(\"Service/Flow/callback_role_grant\", {\"RefNo\": ref_no, \"Status\": \"Rejected\"})\n"
    ))
    assert _h_keys(scan(hc), "m/test_a.py") != []


def test_singleton3_public_function_result_cannot_be_traced(hc):
    # 公開函式可能被他檔拿去用，追不到：照列（team_chain.pending_ref_no 的現況）
    write(hc, "m/test_a.py", _SG3_PENDING.format(doc="DEPT_GRANT", fn="pending_ref_no"))
    assert _h_keys(scan(hc), "m/test_a.py") != []


def test_singleton3_other_doc_type_still_listed(hc):
    write(hc, "m/test_a.py", _SG3_PENDING.format(doc="FMAccountBlock", fn="_pending") + (
        "def test_x():\n"
        "    assert _pending() is None\n"
    ))
    assert _h_keys(scan(hc), "m/test_a.py") != []


@pytest.mark.parametrize("call", ["draft[k].add(x)", "live.setdefault(k, set()).add(x)", "seen.add(x)"])
def test_singleton3_container_methods_are_not_entry_calls(hc, call):
    import ast
    tree = ast.parse("seen = set()\n" + call)
    ctx = hc._file_ctx("seen = set()\n" + call)
    node = next(n for n in ast.walk(ctx.tree) if isinstance(n, ast.Call) and getattr(n.func, "attr", "") == "add")
    assert not hc._hb_entry_call(ctx, node)


@pytest.mark.parametrize("call", ["rp.build_add_payload(x)", "page.request.post(u, x)", "submit_removal(x)", "_post(u, x)"])
def test_singleton3_real_entry_calls_still_match(hc, call):
    import ast
    ctx = hc._file_ctx(call)
    node = next(n for n in ast.walk(ctx.tree) if isinstance(n, ast.Call))
    assert hc._hb_entry_call(ctx, node)


def test_singleton3_each_key_has_evidence(hc):
    tables = [t for t, _k, _e in hc.GLOBAL_SINGLETON_KEYS]
    assert tables.count("Forms") == 2 and "TemplateVersions" in tables
    for t, keys, ev in hc.GLOBAL_SINGLETON_KEYS:
        assert ".cs:" in ev, t


# ---- MAX＋k 產新號（2026-10-01）----
def _mp_src(select, tail):
    return (
        "from helpers import sql\n"
        "DOC_TYPE_ID = 1\n"
        "LANGUAGE = \"zh-TW\"\n\n\n"
        "def _next():\n"
        "    out = sql.execute(\n"
        f"        \"SELECT {select} \"\n"
        "        f\"FROM dbo.TemplateVersions WHERE DocTypeId={DOC_TYPE_ID} \"\n"
        "        f\"AND [Language]=N'{LANGUAGE}'\"\n"
        "    )\n"
        "    max_major = 0\n"
        "    for line in out.splitlines():\n"
        "        s = line.strip()\n"
        "        if s.isdigit():\n"
        "            max_major = int(s)\n"
        "            break\n"
        + tail
    )


_MP_MAX = "ISNULL(MAX(CAST(SUBSTRING([Version],2,CHARINDEX('.',[Version])-2) AS INT)),0)"
_MP_USE = (
    "\n\ndef test_x(api):\n"
    "    v = _next()\n"
    "    api.post(\"Contract/save\", {\"version\": v})\n"
)


@pytest.mark.parametrize("tail", [
    "    return f\"v{max_major + 1}.0\"\n",          # 常見的版號遞增寫法
    "    return max_major + 1\n",
    "    nxt = 1 + max_major\n    return nxt\n",
])
def test_maxplus_new_number_not_listed(hc, tail):
    write(hc, "m/test_a.py", _mp_src(_MP_MAX, tail + _MP_USE))
    assert _h_keys(scan(hc), "m/test_a.py") == []


@pytest.mark.parametrize("select,tail", [
    (_MP_MAX, "    return f\"v{max_major}.0\"\n"),                     # 原值交出去＝指向既有最大那列
    (_MP_MAX, "    return max_major\n"),
    (_MP_MAX, "    return max_major - 1\n"),                           # 減法可指回既有列
    (_MP_MAX, "    return max_major + 0\n"),
    (_MP_MAX, "    sql.execute(f\"DELETE FROM dbo.TemplateVersions WHERE [Version]=N'v{max_major}.0'\")\n"
              "    return f\"v{max_major + 1}.0\"\n"),               # +1 之外原值另進寫入
    ("MIN(Id)", "    return max_major + 1\n"),                         # 不是 MAX
    ("TOP 1 Id", "    return max_major + 1\n"),                        # 取樣不是聚合
    ("MAX(Id) - (SELECT MIN(Id) FROM dbo.Forms)", "    return max_major + 1\n"),  # 子查詢
])
def test_maxplus_other_shapes_still_listed(hc, select, tail):
    write(hc, "m/test_a.py", _mp_src(select, tail + _MP_USE))
    assert _h_keys(scan(hc), "m/test_a.py") != []


# ---- 刻意取別家走 tenant_identity.query_other_tenant----
_CV_SQL = (
    "        \"SET NOCOUNT ON; SELECT TOP 1 PrimaryAccountCode FROM dbo.AccountApprovals \"\n"
    "        f\"WHERE IsActive=1 AND PrimaryAccountCode <> '{me}' ORDER BY PrimaryAccountCode\"")


def _cv_src(imports, call, extra=""):
    return (
        imports
        + "\n\ndef _pick_other(me):\n"
        f"    out = {call}(\n{_CV_SQL}{extra}\n    )\n"
        "    return out.strip()\n"
    )


@pytest.mark.parametrize("imports,call", [
    ("from helpers import tenant_identity", "tenant_identity.query_other_tenant"),
    ("from helpers.tenant_identity import query_other_tenant", "query_other_tenant"),
])
def test_crossvendor_helper_released(hc, imports, call):
    write(hc, "m/test_a.py", _cv_src(imports, call, ",\n        purpose=\"IDOR：別家\""))
    assert _h_keys(scan(hc), "m/test_a.py") == []


def test_crossvendor_helper_inside_tenant_identity_released(hc):
    # tenant_identity.py 自己用裸名呼叫（pick_live_tenant_code 那種）
    write(hc, "helpers/tenant_identity.py", (
        "from helpers import sql as sqlhelper\n\n\n"
        "def query_other_tenant(sql_text, *, purpose):\n"
        "    return sqlhelper.execute(sql_text)\n"
    ) + _cv_src("", "query_other_tenant", ",\n        purpose=\"真實廠商\""))
    assert _h_keys(scan(hc), "helpers/tenant_identity.py") == []


@pytest.mark.parametrize("imports,call,extra", [
    ("from helpers import sql", "sql.execute", ""),                                         # 繞過 helper
    ("from helpers import tenant_identity", "tenant_identity.query_other_tenant", ""),   # 沒寫 purpose
    ("from helpers import tenant_identity", "tenant_identity.query_other_tenant", ",\n        purpose=\" \""),  # 空白 purpose
    ("from helpers import tenant_identity", "tenant_identity.query_other_tenant", ",\n        purpose=why"),    # 非常數 purpose
    ("from mylib import query_other_tenant", "query_other_tenant", ",\n        purpose=\"IDOR\""),  # 同名但不是那支
    ("from helpers import other_mod", "other_mod.query_other_tenant", ",\n        purpose=\"IDOR\""),  # 別的模組
])
def test_crossvendor_bypass_still_listed(hc, imports, call, extra):
    write(hc, "m/test_a.py", _cv_src(imports, call, extra))
    assert _h_keys(scan(hc), "m/test_a.py") != []


def test_crossvendor_helper_does_not_release_other_sql_in_same_statement(hc):
    # helper 的第一個參數不是那條取樣 SQL（SQL 包在別的呼叫裡再當參數）：照列
    write(hc, "m/test_a.py", (
        "from helpers import tenant_identity, sql\n\n\n"
        "def _pick_other(me):\n"
        "    out = tenant_identity.query_other_tenant(sql.execute(\n" + _CV_SQL + "\n    ), purpose=\"IDOR\")\n"
        "    return out\n"
    ))
    assert _h_keys(scan(hc), "m/test_a.py") != []
