"""測試端 DB 連線（qa-flow.sh scaffold 骨架；之後由專案維護）。

## 連線怎麼決定（不寫死任何帳密）

connector 規格依序取：環境變數 `<前綴>DB_CONNECTOR` > `qa-webwright.json` 的 `db.connector`。可用的值：

- `sqlite:<相對 tests/e2e 的路徑>`——本機 SQLite 檔（示範與自測用）
- `helpers.db:sqlcmd_connector`——SQL Server，走 `sqlcmd` 命令列（不需要裝 Python 驅動）
- `helpers.db:pyodbc_connector`——任何有 ODBC 驅動的 DB（需 `pip install pyodbc`）
- `<module>:<factory>`——專案自己的 factory，回傳帶 `query(sql, params)` 與 `execute(sql, params)` 的物件

這和殘留清掃工具（tools/sweep_residue.py）讀的是同一個 `db.connector`，同一份契約：參數佔位符用 `?`。

連線參數（server／database／user／密碼）依序取：環境變數 `<前綴>DB_SERVER`、`<前綴>DB_NAME`、`<前綴>DB_USER`、
`<前綴>DB_PASSWORD`（或 `<前綴>DB_DSN` 一次給完整連線字串）> `qa-webwright.json` 的 `db.server`／`db.database`／`db.user`／
`db.password_env`（密碼所在的環境變數名）。

伺服器憑證：連本機（localhost、127.x、`.`、`(local)`）時信任自簽憑證；連遠端照常驗憑證。遠端測試庫確定是自簽憑證時，
在 `qa-webwright.json` 寫 `db.trust_server_certificate: true` 明示放寬（sqlcmd 加 `-C`、ODBC 加 `TrustServerCertificate=yes`）。

## 【待填】由 QA 從 repo 推回

測試庫的位址、庫名、測試帳號讀後端本機設定（例：appsettings.<本機環境>.json 的 ConnectionStrings、.env、application-local.yml），
**只用專案指定的測試帳號，不用高權限帳號、不憑印象試密碼**（連續登入失敗會觸發鎖定）。
推回的值與出處寫進 tests/Project_Detail/environment.md；密碼放環境變數，不進版控。

## 用法

    from helpers import db
    n = db.scalar("SELECT COUNT(*) FROM orders WHERE title = ?", (title,))
    rows = db.rows("SELECT id, status FROM orders WHERE title LIKE ?", (prefix + "%",))
    db.execute("DELETE FROM orders WHERE id = ?", (oid,))     # teardown 只刪自己造的那幾筆
"""
import importlib
import os
import re
import sqlite3
import subprocess
import sys
import tempfile
import time
import warnings

from helpers import env

_DB_CFG = env.QA_CONFIG.get("db") if isinstance(env.QA_CONFIG.get("db"), dict) else {}


def _param(name, cfg_key):
    return env.getenv(name) or (str(_DB_CFG[cfg_key]) if _DB_CFG.get(cfg_key) else None)


def _password():
    var = _DB_CFG.get("password_env") or env.env_name("DB_PASSWORD")
    return os.environ.get(var) or env.getenv("DB_PASSWORD")


class SqliteConnector(object):
    def __init__(self, path):
        self.conn = sqlite3.connect(path, isolation_level=None)

    def query(self, sql, params=()):
        return [tuple(r) for r in self.conn.execute(sql, params).fetchall()]

    def execute(self, sql, params=()):
        self.conn.execute(sql, params)


class PyodbcConnector(object):
    def __init__(self, conn_str):
        import pyodbc
        self.conn = pyodbc.connect(conn_str, autocommit=True)

    def query(self, sql, params=()):
        cur = self.conn.cursor()
        cur.execute(sql, params)
        return [tuple(r) for r in cur.fetchall()]

    def execute(self, sql, params=()):
        self.conn.cursor().execute(sql, params)


def _trust_server_cert(server):
    """伺服器憑證放不放寬：db.trust_server_certificate 明寫就照寫的，沒寫只對本機放寬（判準與瀏覽器共用 env.tls_relaxed）。"""
    return env.tls_relaxed(_DB_CFG.get("trust_server_certificate"), server)


def pyodbc_connector():
    dsn = env.getenv("DB_DSN")
    if not dsn:
        server, name, user, pwd = _param("DB_SERVER", "server"), _param("DB_NAME", "database"), _param("DB_USER", "user"), _password()
        if not (server and name and user and pwd):
            raise RuntimeError("pyodbc 連線參數不齊：需 %s 或 server／database／user／密碼（見 helpers/db.py 檔頭）" % env.env_name("DB_DSN"))
        driver = _param("DB_DRIVER", "driver") or "ODBC Driver 18 for SQL Server"
        dsn = "DRIVER={%s};SERVER=%s;DATABASE=%s;UID=%s;PWD=%s" % (driver, server, name, user, pwd)
        if _trust_server_cert(server):
            dsn += ";TrustServerCertificate=yes"
    return PyodbcConnector(dsn)


# ── sqlcmd：SQL Server 命令列 ──────────────────────────────────────────────
# 輸出一律導到暫存檔（-f o:65001 -o）再以 UTF-8 讀回：sqlcmd 寫 stdout 的編碼跟著主控台 code page 走，
# 非 UTF-8 主控台下中文會被打壞，用「中文字面」比對的斷言就跟著錯。
# -b 讓嚴重性 >= 11 的 SQL 錯誤反映到 exit code；rc=0 時輸出裡仍可能有錯誤行，再用「Msg <n>, Level <n>」骨架攔一次
# （不依賴中文訊息字面——非 UTF-8 主控台下中文字會變成替代字元）。
_SQL_ERROR = re.compile(r"\bMsg\s*\d+\s*,\s*Level\s*\d+", re.I)
_DEADLOCK = re.compile(r"\bMsg\s*1205\b", re.I)
_LOGIN_TIMEOUT = re.compile(r"Login timeout expired|Unable to complete login process", re.I)
# 死結只回滾當下那一句，同批前面的句子已提交：只有重做不改變結果的批次（查詢、刪除）才重跑
_NON_REPEATABLE = re.compile(r"\b(INSERT|UPDATE|MERGE|EXEC|EXECUTE|CREATE|ALTER|DROP|TRUNCATE)\b", re.I)
_SEP = "\x1f"


def _literal(v):
    if v is None:
        return "NULL"
    if isinstance(v, bool):
        return "1" if v else "0"
    if isinstance(v, (int, float)):
        return repr(v)
    return "N'%s'" % str(v).replace("'", "''")


def _inline(sql, params):
    """把 ? 佔位符換成字面值（sqlcmd 沒有參數綁定）。字串一律 N'…' 並跳脫單引號。
    字串字面值（'…'，'' 為跳脫）、引號識別字（"…"、[…]）與註解（-- 到行尾、/* … */）裡的 ? 是內容不是佔位符，原樣保留。"""
    params = list(params or ())
    out, i, k, n = [], 0, 0, len(sql)
    closers = {"'": "'", '"': '"', "[": "]"}
    while k < n:
        ch = sql[k]
        if ch in closers:
            end = sql.find(closers[ch], k + 1)
            while ch == "'" and end != -1 and sql[end + 1:end + 2] == "'":   # '' 是字串內的單引號
                end = sql.find("'", end + 2)
            end = n if end == -1 else end + 1
            out.append(sql[k:end])
            k = end
        elif sql.startswith("--", k):
            end = sql.find("\n", k)
            end = n if end == -1 else end
            out.append(sql[k:end])
            k = end
        elif sql.startswith("/*", k):
            end = sql.find("*/", k + 2)
            end = n if end == -1 else end + 2
            out.append(sql[k:end])
            k = end
        elif ch == "?":
            if i >= len(params):
                raise ValueError("SQL 的 ? 比參數多：%s" % sql[:80])
            out.append(_literal(params[i]))
            i += 1
            k += 1
        else:
            out.append(ch)
            k += 1
    if i != len(params):
        raise ValueError("參數比 SQL 的 ? 多：%s" % sql[:80])
    return "".join(out)


class SqlcmdConnector(object):
    def __init__(self, cli, conn_args, timeout=30, env=None):
        # env：只給 sqlcmd 子程序的額外環境變數（密碼走 SQLCMDPASSWORD，不放命令列：命令列同機器的人看得到）
        self.cli, self.conn_args, self.timeout, self.env = cli, conn_args, timeout, dict(env or {})

    def _once(self, sql):
        # SQL 寫進暫存檔以 -i 執行，不放 -Q 命令列：內嵌的參數值（測試資料、token）放在命令列，同機器的人看得到。
        # 檔案帶 BOM：sqlcmd 才會以 UTF-8 讀入（沒有 BOM 時依主控台字碼頁解讀，中文變亂碼且照樣 exit 0）。
        # mkstemp 建的檔只有本人可讀寫（POSIX 0600）。
        fd, path = tempfile.mkstemp(suffix=".sqlout")
        os.close(fd)
        sfd, spath = tempfile.mkstemp(suffix=".sql")
        try:
            with open(sfd, "w", encoding="utf-8-sig", newline="\n") as fh:
                fh.write("SET NOCOUNT ON; SET QUOTED_IDENTIFIER ON; " + sql + "\n")
            r = subprocess.run(self.cli + self.conn_args + ["-b", "-h", "-1", "-W", "-s", _SEP, "-f", "o:65001",
                                                            "-o", path, "-i", spath],
                               capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=self.timeout,
                               env=dict(os.environ, **self.env) if self.env else None)
            with open(path, encoding="utf-8-sig", errors="replace") as fh:
                out = fh.read() + (r.stdout or "")
        finally:
            for p in (path, spath):
                try:
                    os.remove(p)
                except OSError as e:
                    warnings.warn("sqlcmd 暫存檔 %s 刪除失敗：%s" % (p, e))
        return r.returncode, out, r.stderr or ""

    def _run(self, sql):
        rc, out, err = self._once(sql)
        for attempt in range(1, 3):
            if rc != 0 and _LOGIN_TIMEOUT.search(out + err):
                time.sleep(attempt * 3)
                rc, out, err = self._once(sql)
            elif _DEADLOCK.search(out) and not _NON_REPEATABLE.search(sql):
                time.sleep(attempt)
                rc, out, err = self._once(sql)
            else:
                break
        if rc != 0:
            raise RuntimeError("sqlcmd 失敗（rc=%s）：\n%s\n%s" % (rc, out, err))
        if _SQL_ERROR.search(out):
            raise RuntimeError("sqlcmd 回 rc=0 但輸出有 SQL 錯誤：\n%s" % out)
        return out

    def query(self, sql, params=()):
        # 不 strip、不丟空行：sqlcmd（-W -h -1）輸出的前後空白就是欄位值本身，單欄空字串那一列印成空行、
        # 查無列則什麼都不印。strip 會把 N'  a' 讀成 'a'、把 N'' 那一列整列丟掉，欄位級讀回就驗不出空值與空白。
        # 文字輸出分不出 NULL 與字串 'NULL'（兩者都印 NULL）；要分就改用 pyodbc 連線。
        # 文字欄位值本身含換行時，sqlcmd 的文字輸出會把那一列印成好幾行，這裡分不出來（同一批多個 SELECT
        # 本來就會有欄數不同的列）——要讀回可能含換行的文字欄位，改用 pyodbc 連線，或在 SQL 端先 REPLACE 掉換行。
        out = self._run(_inline(sql, params))
        return [tuple(line.split(_SEP)) for line in out.splitlines()]

    def execute(self, sql, params=()):
        self._run(_inline(sql, params))


def sqlcmd_connector():
    server, name, user, pwd = _param("DB_SERVER", "server"), _param("DB_NAME", "database"), _param("DB_USER", "user"), _password()
    if not (server and name and user and pwd):
        raise RuntimeError("sqlcmd 連線參數不齊：需 server／database／user／密碼（見 helpers/db.py 檔頭；密碼放環境變數）")
    cli = _DB_CFG.get("cli") or ["sqlcmd"]
    args = ["-S", server, "-d", name, "-U", user] + (["-C"] if _trust_server_cert(server) else [])
    args += [a for a in (_DB_CFG.get("extra_args") or []) if a != "-C"]   # 信任與否只由上一行決定，extra_args 帶 -C 不算數
    return SqlcmdConnector(list(cli), args, timeout=int(_DB_CFG.get("timeout_s") or 30), env={"SQLCMDPASSWORD": pwd})


def _spec():
    return env.getenv("DB_CONNECTOR") or _DB_CFG.get("connector")


def make_connector(spec=None):
    spec = spec or _spec()
    if not spec:
        raise RuntimeError("沒有設定 DB 連線：設 %s 或 qa-webwright.json 的 db.connector（見 helpers/db.py 檔頭）"
                           % env.env_name("DB_CONNECTOR"))
    if spec.startswith("sqlite:"):
        path = spec[len("sqlite:"):]
        if not os.path.isabs(path):
            path = os.path.join(env.E2E_DIR, path)
        if not os.path.isfile(path):
            raise RuntimeError("db.connector 指到的 SQLite 檔不存在：%s（不自動建立空檔）" % path)
        return SqliteConnector(path)
    mod, _, fn = spec.partition(":")
    if not fn:
        raise RuntimeError("db.connector 格式錯誤：%s（應為 module:factory 或 sqlite:<路徑>）" % spec)
    if env.E2E_DIR not in sys.path:
        sys.path.insert(0, env.E2E_DIR)
    return getattr(importlib.import_module(mod), fn)()


_conn = {}


def connector():
    """這一輪共用的 connector（第一次用才連；站台沒有 DB 存取時直接擋）。"""
    env.require_db("DB 連線")
    if "c" not in _conn:
        _conn["c"] = make_connector()
    return _conn["c"]


def rows(sql, params=()):
    return connector().query(sql, params)


def scalar(sql, params=()):
    r = rows(sql, params)
    return r[0][0] if r else None


def execute(sql, params=()):
    connector().execute(sql, params)
