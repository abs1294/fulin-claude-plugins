"""骨架 helpers 的行為：在 scaffold 出來的假專案裡實跑（不碰任何真實服務）。"""
import base64
import json
import os
import sqlite3
import sys
import time

import pytest

from conftest import TEMPLATES, needs_bash

FAKE_SQLCMD = r'''import os
import sys
args = sys.argv[1:]
if "-P" in args or os.environ.get("SQLCMDPASSWORD") != "pw-from-env":
    sys.stderr.write("password must come from SQLCMDPASSWORD, not -P\n")
    sys.exit(1)
out = args[args.index("-o") + 1]
if "-Q" in args or "-i" not in args:
    sys.stderr.write("SQL must come from -i file, not -Q\n")
    sys.exit(1)
raw = open(args[args.index("-i") + 1], "rb").read()
if not raw.startswith(b"\xef\xbb\xbf"):
    sys.stderr.write("SQL file must start with UTF-8 BOM\n")
    sys.exit(1)
sql = raw[3:].decode("utf-8")
log = open(out + ".log", "w", encoding="utf-8")
log.write("\n".join(args))
log.close()
if "SHAPE" in sql:
    # 真實 sqlcmd（-W -h -1）對 SELECT N'  lead', N'trail  ', N'', NULL; SELECT N''; SELECT N'x' WHERE 1=0; SELECT N'last'
    # 寫出的原始位元組（2026-11-30 對測試庫實跑取得）
    open(out, "wb").write(b"\xef\xbb\xbf  lead\x1ftrail  \x1f\x1fNULL\r\n\r\nlast\r\n")
    sys.exit(0)
with open(out, "w", encoding="utf-8") as fh:
    if "BOOM" in sql:
        fh.write("Msg 515, Level 16, State 2, Server x, Line 1\n")
    else:
        fh.write("1\x1f" + "中文值" + "\n2\x1fb\n")
'''

FAKE_PYODBC = '''import sqlite3


class _Conn(object):
    def __init__(self, dsn):
        self.dsn = dsn
        self.c = sqlite3.connect(dsn.split("DATABASE=")[1].split(";")[0], isolation_level=None)

    def cursor(self):
        return self.c.cursor()


def connect(dsn, autocommit=False):
    return _Conn(dsn)
'''

HELPER_TESTS = r'''import os
import sys

import pytest

from helpers import db, env
from helpers.i18n import t


def test_sqlcmd_connector_parses_rows_inlines_params_and_catches_errors(monkeypatch):
    seen = []
    real_run = db.subprocess.run
    monkeypatch.setattr(db.subprocess, "run", lambda args, **kw: (seen.append(list(args)), real_run(args, **kw))[1])
    c = db.sqlcmd_connector()
    rows = c.query("SELECT id, v FROM t WHERE name = ? AND tok = ?", ("O'Brien", "tok-SECRET-123"))
    assert rows == [("1", "中文值"), ("2", "b")]
    # 參數值與 SQL 本文都不出現在命令列（同機器的人看得到命令列），用過的暫存 SQL 檔已刪
    assert seen and not any("tok-SECRET-123" in a or "SELECT" in a for a in seen[0]), seen
    assert not os.path.exists(seen[0][seen[0].index("-i") + 1])
    with pytest.raises(RuntimeError, match="SQL 錯誤"):
        c.execute("SELECT BOOM")
    with pytest.raises(ValueError):
        c.query("SELECT ?", ())


def test_sqlcmd_connector_keeps_whitespace_and_empty_rows():
    rows = db.sqlcmd_connector().query("SELECT SHAPE")
    assert rows == [("  lead", "trail  ", "", "NULL"), ("",), ("last",)]


def test_sqlcmd_connector_args(tmp_path):
    c = db.sqlcmd_connector()
    assert c.conn_args[:6] == ["-S", "dbhost", "-d", "qa_db", "-U", "qa_user"]
    assert "-P" not in c.conn_args and "pw-from-env" not in c.conn_args
    assert c.env == {"SQLCMDPASSWORD": "pw-from-env"}
    assert db._inline("WHERE a = ? AND b = ?", ("x'y", None)) == "WHERE a = N'x''y' AND b = NULL"
    # 字串字面值、引號識別字、註解裡的 ? 是內容不是佔位符
    assert db._inline("SELECT '?', N'it''s ?', [a?], \"b?\" -- c?\nFROM t WHERE x = ? /* d? */", (5,)) == \
        "SELECT '?', N'it''s ?', [a?], \"b?\" -- c?\nFROM t WHERE x = 5 /* d? */"
    with pytest.raises(ValueError):
        db._inline("WHERE note = '?'", (1,))   # 字串裡的 ? 不算，參數多出一個


def test_db_cert_trust_local_only(monkeypatch):
    for h in ("localhost", "localhost,1433", ".", "(local)", "tcp:127.0.0.1,1433", "localhost\\SQLEXPRESS",
              "https://localhost:5173/", "https://app.localhost/x"):
        assert env.is_local_host(h), h
    for h in ("dbhost", "db.example.com,1433", "localhost.example.com", "10.0.0.5", "https://qa.example.com/"):
        assert not env.is_local_host(h), h
    assert "-C" not in db.sqlcmd_connector().conn_args                    # dbhost 是遠端：照常驗憑證
    monkeypatch.setitem(db._DB_CFG, "extra_args", ["-C", "-l", "5"])
    args = db.sqlcmd_connector().conn_args
    assert "-C" not in args and args[-2:] == ["-l", "5"]                  # extra_args 帶 -C 不算數
    monkeypatch.setitem(db._DB_CFG, "trust_server_certificate", True)
    assert "-C" in db.sqlcmd_connector().conn_args                        # 明寫 true 才放寬
    monkeypatch.setitem(db._DB_CFG, "server", "localhost,1433")
    monkeypatch.setitem(db._DB_CFG, "trust_server_certificate", False)
    assert "-C" not in db.sqlcmd_connector().conn_args                    # 明寫 false 連本機也不放寬
    monkeypatch.delitem(db._DB_CFG, "trust_server_certificate")
    assert "-C" in db.sqlcmd_connector().conn_args                        # 沒寫＋本機 → 放寬
    monkeypatch.setattr(db, "PyodbcConnector", lambda dsn: dsn)
    for k in list(os.environ):
        if k.endswith("DB_DSN"):
            monkeypatch.delenv(k)
    assert db.pyodbc_connector().endswith(";TrustServerCertificate=yes")
    monkeypatch.setitem(db._DB_CFG, "server", "dbhost")
    assert "TrustServerCertificate" not in db.pyodbc_connector()


def test_localhost_target_template_does_not_force_tls_relax():
    # 預設目標檔（骨架裝進專案的 targets/localhost.toml）不寫死 ignore_https_errors=true：
    # 用 QA_BASE_URL 改指到遠端站時，遠端照常驗憑證
    flag = env.BROWSER.get("ignore_https_errors")
    assert flag is None, flag
    assert env.tls_relaxed(flag, "https://localhost:5173/") is True
    assert env.tls_relaxed(flag, "https://qa.example.com/") is False


def test_pyodbc_connector_query_execute():
    c = db.make_connector("helpers.db:pyodbc_connector")
    c.execute("SELECT 1", ())
    assert c.query("SELECT title FROM e2e_scratch WHERE id = ?", (1,)) == [("E2E-seeded",)]


def test_i18n_no_fallback(monkeypatch):
    assert t("orders.save") == "Save order"
    with pytest.raises(KeyError):
        t("orders.missing")
    with pytest.raises(KeyError):
        t("orders")
    monkeypatch.delenv("QA_I18N_DIR")
    from helpers import i18n
    i18n._cache.clear()
    with pytest.raises(RuntimeError, match="QA_I18N_DIR"):
        t("orders.save")


def test_i18n_reads_target_source_dir(monkeypatch):
    # 沒設 QA_I18N_DIR、目標設定檔 [source] i18n_dir 有寫：照設定值讀（相對 repo 根），不報未設
    from helpers import i18n
    d = os.environ["QA_I18N_DIR"]
    monkeypatch.delenv("QA_I18N_DIR")
    monkeypatch.setattr(env, "SOURCE", {"i18n_dir": os.path.relpath(d, env.REPO_ROOT).replace(os.sep, "/")})
    i18n._cache.clear()
    assert t("orders.save") == "Save order"
    i18n._cache.clear()


def test_assert_business_ok_masks_backend_message():
    # 後端訊息回顯密碼或 token：斷言訊息（會寫進 junit 報告）不得出現明文
    from helpers import api
    resp = {"status": 200, "url": "https://h.example.test/api/x?token=s3cr3t",
            "json": {api.CODE_FIELD: "E1", api.MESSAGE_FIELD: "login failed password=Hunter2pw Bearer abc.def.ghi"}}
    with pytest.raises(AssertionError) as ei:
        api.assert_business_ok(resp, ok_code="0000")
    msg = str(ei.value)
    assert "Hunter2pw" not in msg and "abc.def.ghi" not in msg and "s3cr3t" not in msg, msg
    assert "login failed" in msg, msg


def test_console_gate_url_drops_query_and_userinfo():
    from helpers import console_gate as cg
    c = cg.Collector("x::y")
    c._add("http", "403", "https://bob:pw@h.example.test/api/x?token=s3cr3t&id=1")
    assert c.items[0]["url"] == "https://h.example.test/api/x?…", c.items


def test_console_gate_text_masks_urls_and_secrets():
    from helpers import console_gate as cg
    c = cg.Collector("x::y")
    c._add("console-error", "401 at https://bob:pw@h.example.test/api/x?token=s3cr3t "
           "Authorization: Bearer abcdefghijklmnop password=hunter2 eyJhbGciOiJIUzI1.eyJzdWIiOiIxMjM0.sig_abc",
           "https://h.example.test/app.js?v=1:10:5")
    text = c.items[0]["text"]
    for secret in ("s3cr3t", "bob:pw", "abcdefghijklmnop", "hunter2", "eyJhbGciOiJIUzI1"):
        assert secret not in text, text
    assert "https://h.example.test/api/x?…" in text and "password=***" in text, text
    assert env.shown_text("at https://h.example.test/app.js?v=1:10:5") == "at https://h.example.test/app.js?…:10:5"
    assert env.shown_text("http://localhost:5173/src/a.vue:12:3") == "http://localhost:5173/src/a.vue:12:3"
    # 引號包住、含空白的值整段遮；連線字串遮到 ; 為止；帶前綴的鍵與 jwt／private_key／credential 也遮
    for raw, shown in (('{"password": "correct horse battery"}', '{"password": "***"}'),
                       ("secret='x y' token: \"a\\\"b c\"", "secret='***' token: \"***\""),
                       ("Server=db;User Id=sa;Password=p@ss word;", "Server=db;User Id=sa;Password=***;"),
                       ("client_secret=abc jwt=a.b.c private_key=xyz credential: hunter2 x-api-key: K1",
                        "client_secret=*** jwt=*** private_key=*** credential: *** x-api-key: ***"),
                       ("Cookie: a=b; c=d", "Cookie: ***"), ("Authorization: Token abcdef", "Authorization: ***"),
                       ("userToken=a secretKey=b AWS_SECRET_ACCESS_KEY=c", "userToken=*** secretKey=*** AWS_SECRET_ACCESS_KEY=***"),
                       ('Authorization: Digest username="bob", nonce="N1", response="R2" next', "Authorization: *** next"),
                       ('body: "{\\"password\\":\\"S1\\",\\"user\\":\\"bob\\"}"',
                        'body: "{\\"password\\":\\"***\\",\\"user\\":\\"bob\\"}"'),
                       ("Api-Subscription-Key: K2 x-functions-key: K3",
                        "Api-Subscription-Key: *** x-functions-key: ***"),
                       ("PHPSESSID=S5 connect.sid=S6 .AspNetCore.Cookies=S8 otp=O1 sig=Z9",
                        "PHPSESSID=*** connect.sid=*** .AspNetCore.Cookies=*** otp=*** sig=***"),
                       ("NTLM TlRMTVNTUAABAAAAB4IIog== ok", "NTLM *** ok"),
                       # 值中間帶引號的 Cookie、超長或沒閉合的引號：從引號遮到行尾，不能只遮前半
                       ('Cookie: a="xyz"; b=c tail', "Cookie: *** tail"),
                       # 第一組本身就是引號（或引號後接 =）：後面的 cookie 照樣遮，不能停在第一個引號
                       ('Cookie: "x"; ASPNET_SessionId=VAL123ABC; lang=zh', "Cookie: ***"),
                       ('cookie: "a"=1; foo=VAL123ABC', "cookie: ***"),
                       ('Cookie: ""; foo=VAL123ABC', "Cookie: ***"),
                       ('{"Cookie": "a=1; foo=VAL123ABC", "X": "keep"}', '{"Cookie": "***", "X": "keep"}'),
                       ('Authorization: Digest a="' + "S" * 300 + '", b="x" tail', "Authorization: ***"),
                       ('body: "{\\"password\\":\\"' + "S" * 600 + '\\"}" tail', 'body: "{\\"password\\":***'),
                       ('token: "abc def', "token: ***"),
                       ("Session ID: V1 sess_id=V2 .ASPXAUTH=V3 hmac=V5", "Session ID: *** sess_id=*** .ASPXAUTH=*** hmac=***"),
                       ("X-Hub-Signature-256: sha256=V4 x", "X-Hub-Signature-256: *** x"),
                       ("password=abc'def ghi pwd=it's tail", "password=*** ghi pwd=*** tail"),
                       # 沒加引號的值裡有逗號：逗號後緊接值字元仍是同一個值；逗號後是空白或分隔符才算分隔
                       ("password=alpha,beta token=a1,b2 x", "password=*** token=*** x"),
                       ("password=alpha, user=bob,alice", "password=***, user=bob,alice"),
                       # Cookie／Authorization 的值裡有逗號：後面那組 cookie 照樣遮
                       ("Cookie: lang=en,zh; auth_cookie=SECRETV x", "Cookie: *** x"),
                       ('Cookie: prefs={"a":1,"b":2}; auth_cookie=SECRETV x', "Cookie: *** x"),
                       ("authorization=SECRETV,x tail", "authorization=***"),  # 不帶 scheme 時第二個字也當憑證遮（Token xxx 寫法）
                       ('{"token":abc,"x":1}', '{"token":***,"x":1}'),
                       ("Authorization: Digest username='V6', response='V7' tail", "Authorization: *** tail"),
                       ("session id expired; hmac verification failed", "session id expired; hmac verification failed"),
                       ("WWW-Authenticate: Digest realm=x", "WWW-Authenticate: Digest realm=x"),
                       ("GET /api/x?code=abc&state=z failed", "GET /api/x?… failed"),
                       ("Failed to load 3 tokens; Password field is required; secretary: Bob",
                        "Failed to load 3 tokens; Password field is required; secretary: Bob")):
        assert env.shown_text(raw) == shown, (raw, env.shown_text(raw))
    assert env.shown_location("http://x/a(1)?code=abc:3:4") == "http://x/a(1)?…:3:4"
    import time
    t0 = time.time()
    env.shown_text("a-" * 50000)
    assert time.time() - t0 < 2   # 超長文字不能因 regex 回溯卡住


def test_capability_and_db_readback():
    assert env.capability("db_access") is False
    assert env.capability("never_declared") is False
    assert env.db_readback("orders 讀回") is False
    with pytest.raises(RuntimeError, match="無 DB 存取"):
        db.connector()


def test_source_path_raises_not_skip():
    with pytest.raises(FileNotFoundError, match="不要把它變成 skip"):
        env.source_path("no", "such", "file.vue")


@pytest.mark.needs_db("只能從 DB 驗")
def test_only_db():
    assert False, "站台沒有 DB 存取，這支應在收集期排除"


def test_min_toml_parser_matches_tomllib():
    import tomllib
    path = os.path.join(env.TARGETS_DIR, "localhost.toml")
    with open(path, "rb") as fh:
        want = tomllib.load(fh)
    with open(path, encoding="utf-8") as fh:
        assert env._parse_toml_min(fh.read()) == want
    # 表頭後面接註解（合法 TOML）：段名不能把註解吃進去
    text = '[urls]  # 站台網址\nweb_base_url = "http://a"\n[ identity . sub ] # x\ninject = "none"\n'
    assert env._parse_toml_min(text) == tomllib.loads(text)
'''


def _scaffolded(project):
    r = project.flow("scaffold", "orders", "pytest")
    assert r.returncode == 0, r.stdout + r.stderr
    return project


@needs_bash
def test_helpers_behaviour_in_scaffolded_project(project, tmp_path):
    _scaffolded(project)
    dbfile = project.e2e / "odbc.sqlite"
    con = sqlite3.connect(str(dbfile))
    con.execute("CREATE TABLE e2e_scratch (id INTEGER PRIMARY KEY, title TEXT)")
    con.execute("INSERT INTO e2e_scratch (id, title) VALUES (1, 'E2E-seeded')")
    con.commit()
    con.close()
    project.write("fake_sqlcmd.py", FAKE_SQLCMD)
    project.write("pyodbc.py", FAKE_PYODBC)
    cfg = json.loads(project.read("qa-webwright.json"))
    cfg["db"] = {"connector": "helpers.db:sqlcmd_connector", "server": "dbhost", "database": "qa_db", "user": "qa_user",
                 "cli": [sys.executable, str(project.e2e / "fake_sqlcmd.py")]}
    project.write("qa-webwright.json", json.dumps(cfg, ensure_ascii=False, indent=1))
    i18n = tmp_path / "i18n"
    i18n.mkdir()
    (i18n / "en-US.json").write_text(json.dumps({"orders": {"save": "Save order"}}), encoding="utf-8")
    project.write("orders/test_helpers.py", HELPER_TESTS)
    env = {"QA_DB_PASSWORD": "pw-from-env", "QA_I18N_DIR": str(i18n),
           "QA_DB_DSN": "DRIVER={x};DATABASE=%s;" % dbfile.as_posix()}
    r = project.pytest("orders/test_helpers.py", "-rs", env=env)
    out = r.stdout + r.stderr
    assert r.returncode == 0, out
    assert "14 passed, 1 skipped" in out, out
    assert "因站台缺能力而排除 1 支" in out and "環境限制：db_access=false" in out
    assert "未執行的 DB 讀回斷言 1 處" in out


@needs_bash
def test_sweep_residue_uses_same_connector_contract(project):
    """helpers/db 的 connector 與殘留清掃工具讀同一個 db.connector：清掃器拿得到它、照樣能列出殘留。"""
    _scaffolded(project)
    dbfile = project.e2e / "odbc.sqlite"
    con = sqlite3.connect(str(dbfile))
    con.execute("CREATE TABLE orders (id INTEGER PRIMARY KEY, title TEXT, created_at TEXT)")
    con.execute("INSERT INTO orders (title, created_at) VALUES ('E2E-left', '2026-01-01 00:00:00'), ('real', '2026-01-01')")
    con.commit()
    con.close()
    project.write("pyodbc.py", FAKE_PYODBC)
    cfg = json.loads(project.read("qa-webwright.json"))
    cfg["db"] = {"connector": "helpers.db:pyodbc_connector"}
    cfg["residue"] = {"targets": [{"table": "orders", "marker_column": "title", "pk_column": "id"}]}
    project.write("qa-webwright.json", json.dumps(cfg, ensure_ascii=False, indent=1))
    r = project.tool("sweep_residue.py", env={"QA_DB_DSN": "DRIVER={x};DATABASE=%s;" % dbfile.as_posix()})
    assert r.returncode == 0, r.stdout + r.stderr
    assert "E2E-left" in r.stdout and "real" not in r.stdout.replace("E2E-left", "")


def _jwt(payload):
    seg = lambda d: base64.urlsafe_b64encode(json.dumps(d).encode("utf-8")).decode("ascii").rstrip("=")  # noqa: E731
    return "%s.%s.sig" % (seg({"alg": "none"}), seg(payload))


def test_identity_payload_follows_current_token(tmp_path):
    """測試中途換 token（切身分）：payload 要解新的 token，不能沿用第一次的 claims。"""
    import subprocess
    e2e = tmp_path / "tests" / "e2e"
    (e2e / "helpers").mkdir(parents=True)
    (e2e / "targets").mkdir()
    for name in ("__init__.py", "env.py", "identity.py"):
        (e2e / "helpers" / name).write_bytes((TEMPLATES / "helpers" / name).read_bytes())
    (e2e / "targets" / "localhost.toml").write_bytes((TEMPLATES / "targets" / "localhost.example.toml").read_bytes())
    code = ("import os\nfrom helpers import env, identity\n"
            "n = env.env_name('TEST_TOKEN')\n"
            "os.environ[n] = %r\nprint(identity.payload()['sub'])\n"
            "os.environ[n] = %r\nprint(identity.payload()['sub'])\n" % (_jwt({"sub": "first"}), _jwt({"sub": "second"})))
    r = subprocess.run([sys.executable, "-c", code], cwd=str(e2e), capture_output=True, text=True, encoding="utf-8",
                       env={"SYSTEMROOT": os.environ.get("SYSTEMROOT", ""), "PATH": ""})
    assert r.returncode == 0, r.stderr
    assert r.stdout.split() == ["first", "second"], r.stdout


def test_identity_other_user_same_numeric_id_is_rejected(tmp_path):
    """JWT 的 user_id 是數字、OTHER_USER 環境變數是字串：同一個人不能被當成「另一位使用者」。"""
    import subprocess
    e2e = tmp_path / "tests" / "e2e"
    (e2e / "helpers").mkdir(parents=True)
    (e2e / "targets").mkdir()
    for name in ("__init__.py", "env.py", "identity.py"):
        (e2e / "helpers" / name).write_bytes((TEMPLATES / "helpers" / name).read_bytes())
    (e2e / "targets" / "localhost.toml").write_bytes((TEMPLATES / "targets" / "localhost.example.toml").read_bytes())
    claims = {"sub": 42, "user_id": 42, "uid": 42}
    code = ("import os\nfrom helpers import env, identity\n"
            "os.environ[env.env_name('TEST_TOKEN')] = %r\n"
            "print(repr(identity.current_user_id()))\n"
            "os.environ[env.env_name('OTHER_USER')] = '42'\n"
            "try:\n    identity.other_user()\n    print('ACCEPTED')\nexcept RuntimeError as e:\n    print('REJECTED')\n"
            "os.environ[env.env_name('OTHER_USER')] = '43'\nprint(identity.other_user())\n" % _jwt(claims))
    r = subprocess.run([sys.executable, "-c", code], cwd=str(e2e), capture_output=True, text=True, encoding="utf-8",
                       env={"SYSTEMROOT": os.environ.get("SYSTEMROOT", ""), "PATH": ""})
    assert r.returncode == 0, r.stderr
    assert r.stdout.split() == ["42", "REJECTED", "43"], r.stdout


def test_identity_zero_user_id_is_a_value(tmp_path):
    """JWT 的 user_id 是 0：合法代號，不能被當成帶不出來。"""
    import subprocess
    e2e = tmp_path / "tests" / "e2e"
    (e2e / "helpers").mkdir(parents=True)
    (e2e / "targets").mkdir()
    for name in ("__init__.py", "env.py", "identity.py"):
        (e2e / "helpers" / name).write_bytes((TEMPLATES / "helpers" / name).read_bytes())
    (e2e / "targets" / "localhost.toml").write_bytes((TEMPLATES / "targets" / "localhost.example.toml").read_bytes())
    code = ("import os\nfrom helpers import env, identity\n"
            "os.environ[env.env_name('TEST_TOKEN')] = %r\n"
            "print(repr(identity.current_user_id()))\n" % _jwt({"sub": 0, "user_id": 0, "uid": 0}))
    r = subprocess.run([sys.executable, "-c", code], cwd=str(e2e), capture_output=True, text=True, encoding="utf-8",
                       env={"SYSTEMROOT": os.environ.get("SYSTEMROOT", ""), "PATH": ""})
    assert r.returncode == 0, r.stderr
    assert r.stdout.split() == ["0"], r.stdout


@needs_bash
@pytest.mark.parametrize("exp_delta,expect", [(-60, "已過期"), (150, "只剩 2 分鐘"), (3600, None)])
def test_token_file_expiry_blocks_whole_run(project, tmp_path, exp_delta, expect):
    _scaffolded(project)
    project.write("targets/remote.toml", "\n".join([
        'name = "remote"', "[urls]", 'web_base_url = "https://qa.example.test"', 'api_base_url = "https://api.example.test"',
        "[identity]", 'auth_mode = "token_file"', 'default_token_file_env = "QA_REMOTE_TOKEN_FILE"', "[capabilities]",
        "db_access = false", ""]))
    tok = tmp_path / "token.txt"
    tok.write_text(_jwt({"sub": "u1", "exp": int(time.time()) + exp_delta}), encoding="utf-8")
    project.write("orders/test_t.py", "def test_t():\n    assert True\n")
    r = project.pytest("orders/test_t.py", env={"QA_TARGET": "remote", "QA_REMOTE_TOKEN_FILE": str(tok)})
    out = r.stdout + r.stderr
    if expect is None:
        assert r.returncode == 0, out
        assert "目標站台：remote" in out
    else:
        assert r.returncode != 0 and expect in out, out


@needs_bash
def test_token_file_inside_repo_refused(project):
    _scaffolded(project)
    project.write("targets/remote.toml", "\n".join([
        'name = "remote"', "[urls]", 'web_base_url = "https://qa.example.test"', 'api_base_url = "https://api.example.test"',
        "[identity]", 'auth_mode = "token_file"', 'default_token_file_env = "QA_REMOTE_TOKEN_FILE"', ""]))
    inside = project.write("token.txt", _jwt({"sub": "u1", "exp": int(time.time()) + 3600}))
    project.write("orders/test_t.py", "def test_t():\n    assert True\n")
    r = project.pytest("orders/test_t.py", env={"QA_TARGET": "remote", "QA_REMOTE_TOKEN_FILE": str(inside)})
    assert r.returncode != 0 and "位於 repo 內" in r.stdout + r.stderr


@needs_bash
def test_unknown_target_and_missing_url_fail_loudly(project):
    _scaffolded(project)
    project.write("orders/test_t.py", "def test_t():\n    assert True\n")
    r = project.pytest("orders/test_t.py", env={"QA_TARGET": "nosuch"})
    assert r.returncode != 0 and "找不到設定檔" in r.stdout + r.stderr


def test_env_prefix_from_config(tmp_path):
    """env_prefix 改成專案自己的前綴時，helpers 讀的環境變數跟著換。"""
    import subprocess
    e2e = tmp_path / "tests" / "e2e"
    (e2e / "helpers").mkdir(parents=True)
    (e2e / "targets").mkdir()
    for name in ("__init__.py", "env.py"):
        (e2e / "helpers" / name).write_bytes((TEMPLATES / "helpers" / name).read_bytes())
    (e2e / "targets" / "localhost.toml").write_bytes((TEMPLATES / "targets" / "localhost.example.toml").read_bytes())
    (e2e / "qa-webwright.json").write_text(json.dumps({"env_prefix": "E2E_"}), encoding="utf-8")
    code = "from helpers import env; print(env.WEB_BASE_URL, env.env_name('X'))"
    r = subprocess.run([sys.executable, "-c", code], cwd=str(e2e), capture_output=True, text=True, encoding="utf-8",
                       env={"E2E_BASE_URL": "http://127.0.0.1:9", "QA_BASE_URL": "http://wrong",
                            "SYSTEMROOT": os.environ.get("SYSTEMROOT", ""), "PATH": ""})
    assert r.returncode == 0, r.stderr
    assert r.stdout.split() == ["http://127.0.0.1:9", "E2E_X"]


def test_side_effect_budget_blocks_every_local_host_form(tmp_path):
    """副作用範例的本機攔截：[::1]、127.x、0.0.0.0、*.localhost 都算本機；localhost.example.com 不是。"""
    import subprocess
    e2e = tmp_path / "tests" / "e2e"
    (e2e / "helpers").mkdir(parents=True)
    (e2e / "targets").mkdir()
    for name in ("__init__.py", "env.py"):
        (e2e / "helpers" / name).write_bytes((TEMPLATES / "helpers" / name).read_bytes())
    (e2e / "helpers" / "side_effect_budget.py").write_bytes(
        (TEMPLATES / "examples" / "side_effect_budget.example.py").read_bytes())
    (e2e / "targets" / "localhost.toml").write_bytes((TEMPLATES / "targets" / "localhost.example.toml").read_bytes())
    code = ("from helpers import side_effect_budget as s\n"
            "class Req:\n    def __init__(self, u): self.url = u\n"
            "class Route:\n    def __init__(self, u): self.request = Req(u); self.done = None\n"
            "    def abort(self): self.done = 'abort'\n    def continue_(self): self.done = 'continue'\n"
            "for u in ['http://[::1]:8080/x', 'http://127.0.0.2/x', 'http://0.0.0.0:5173/', 'http://app.localhost/x',\n"
            "          'http://localhost.example.com/x', 'https://api.example.test/x']:\n"
            "    r = Route(u); s.route_handler(r); print(r.done)\n")
    r = subprocess.run([sys.executable, "-c", code], cwd=str(e2e), capture_output=True, text=True, encoding="utf-8",
                       env={"SYSTEMROOT": os.environ.get("SYSTEMROOT", ""), "PATH": ""})
    assert r.returncode == 0, r.stderr
    assert r.stdout.split() == ["abort"] * 4 + ["continue"] * 2, r.stdout
