"""目標站台設定與環境變數覆寫的唯一解析點（qa-flow.sh scaffold 骨架；之後由專案維護）。

## 優先序

    個別環境變數（<前綴>BASE_URL、<前綴>API_URL…）  >  targets/<站台>.toml  >  （無，直接報錯）

- 站台用 `<前綴>TARGET=<名稱>` 選，未設＝`localhost`；設定檔放 `tests/e2e/targets/<名稱>.toml`。
- 環境變數前綴讀 `tests/e2e/qa-webwright.json` 的 `env_prefix`（預設 `QA_`）；設定檔目錄讀 `targets_dir`（預設 `targets`）。
- 有明確選站台時，解析結果回填進 `os.environ`（只補沒設的），直接讀環境變數的地方才不會拿本機預設去打別的站；
  沒選站台時完全不動 `os.environ`。

## 其他地方一律問能力，不問站台名字

`capability("db_access")`、`capability("local_services")`……站台名字寫進判斷式，下一個站台進來就要全庫再改一輪。
設定檔沒宣告的能力一律當 False：新站台忘了宣告時寧可少做，不要對陌生站台寫入。

## 【待填】由 QA 從 repo 推回後填進 targets/localhost.toml（不是填在這裡）

- `[urls]` 前端與後端網址：讀前端 dev server 設定（vite.config.*／package.json scripts／.env.*）、
  後端啟動設定（launchSettings.json、appsettings.*.json、application*.yml、.env）推回 port 與 scheme。
- `[identity]` 測試身分怎麼拿：前端若有內建測試 token（例：testAccessToken 之類的檔）或 dev 模式自動登入，
  寫 `auth_mode = "builtin"` 並把 token 來源寫進 tests/Project_Detail/environment.md；遠端站台的真人 token 用 `token_file`。
- `[capabilities]` 這個站台測試端能做什麼（能不能連 DB、是不是本機起的服務）。
"""
import base64
import json
import os
import re
import time

E2E_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def _qa_config():
    path = os.path.join(E2E_DIR, "qa-webwright.json")
    if not os.path.isfile(path):
        return {}
    with open(path, encoding="utf-8-sig") as fh:
        data = json.load(fh)
    return data if isinstance(data, dict) else {}


QA_CONFIG = _qa_config()
PREFIX = str(QA_CONFIG.get("env_prefix") or "QA_")
TARGETS_DIR = os.path.join(E2E_DIR, str(QA_CONFIG.get("targets_dir") or "targets"))


def env_name(name):
    """專案前綴＋名稱，例：env_name("BASE_URL") → "QA_BASE_URL"。"""
    return PREFIX + name


def getenv(name, default=None):
    v = os.environ.get(env_name(name))
    return v.strip() if isinstance(v, str) and v.strip() else default


# ── TOML 讀取：Python 3.11+ 用 tomllib；更舊的版本（macOS 內建 python3 常是 3.9）用下面的最小解析器 ──
def _toml_scalar(raw):
    raw = raw.strip()
    if raw.startswith(("\"", "'")):
        q = raw[0]
        end = raw.find(q, 1)
        if end < 0:
            raise ValueError("字串沒有結尾引號：%s" % raw)
        return raw[1:end]
    if raw.startswith("["):
        inner = raw[1:raw.rindex("]")].strip()
        if not inner:
            return []
        return [_toml_scalar(p) for p in re.findall(r"\"[^\"]*\"|'[^']*'|[^,\s][^,]*", inner)]
    raw = raw.split("#", 1)[0].strip()
    if raw in ("true", "false"):
        return raw == "true"
    try:
        return int(raw)
    except ValueError:
        return float(raw)


def _parse_toml_min(text):
    """只支援本骨架用到的形狀：[段]、[段.子段]、key = 字串／布林／數字／單行陣列。"""
    data = {}
    cur = data
    for line in text.splitlines():
        s = line.strip()
        if not s or s.startswith("#"):
            continue
        if s.startswith("["):
            # 表頭後面可以接註解（[urls] # 註解）：只取括號裡的段名
            m = re.match(r"^\[\s*([^\]]+?)\s*\]\s*(?:#.*)?$", s)
            if not m:
                raise ValueError("看不懂的段落表頭：%s" % s)
            cur = data
            for part in m.group(1).split("."):
                cur = cur.setdefault(part.strip().strip("\""), {})
            continue
        key, _, val = s.partition("=")
        cur[key.strip().strip("\"")] = _toml_scalar(val)
    return data


def _load_toml(path):
    try:
        import tomllib
    except ImportError:
        tomllib = None
    if tomllib is not None:
        with open(path, "rb") as fh:
            return tomllib.load(fh)
    with open(path, encoding="utf-8") as fh:
        return _parse_toml_min(fh.read())


TARGET_SELECTED = getenv("TARGET") is not None
TARGET_NAME = getenv("TARGET", "localhost")


def _load_target(name):
    path = os.path.join(TARGETS_DIR, "%s.toml" % name)
    if not os.path.isfile(path):
        have = sorted(f[:-5] for f in os.listdir(TARGETS_DIR) if f.endswith(".toml")) if os.path.isdir(TARGETS_DIR) else []
        raise FileNotFoundError("%s=%r 找不到設定檔 %s；現有目標站台：%s"
                                % (env_name("TARGET"), name, path, have))
    return _load_toml(path)


TARGET = _load_target(TARGET_NAME)
URLS = TARGET.get("urls", {})
IDENTITY = TARGET.get("identity", {})
CAPS = TARGET.get("capabilities", {})
BROWSER = TARGET.get("browser", {})
DATA = TARGET.get("data", {})
SOURCE = TARGET.get("source", {})

AUTH_MODE = str(IDENTITY.get("auth_mode", "none"))
SEED_PREFIX = str(DATA.get("seed_prefix", ""))


def capability(name):
    """問目標站台有沒有某項能力（設定檔 [capabilities]；沒宣告＝沒有）。"""
    return bool(CAPS.get(name, False))


DB_ACCESS = capability("db_access")


def _pick(env_key, url_key):
    v = getenv(env_key) or URLS.get(url_key)
    if not v:
        raise RuntimeError("沒有 %s，%s 的 [urls] 也沒寫 %s——從 repo 推回後填進 targets/%s.toml"
                           % (env_name(env_key), TARGET_NAME, url_key, TARGET_NAME))
    return str(v).rstrip("/")


WEB_BASE_URL = _pick("BASE_URL", "web_base_url")
API_BASE_URL = _pick("API_URL", "api_base_url")


# ── 憑證信任：只對本機放寬 ─────────────────────────────────────────────────
# 本機開發站、本機 DB 常是自簽憑證；遠端一律照常驗憑證與主機名，要放寬得在設定檔明寫（瀏覽器 [browser] ignore_https_errors、
# DB 的 db.trust_server_certificate）。瀏覽器、API 請求、DB 連線三處共用這一個判斷。
_LOCAL_HOST = re.compile(r"^(?:localhost|127(?:\.\d{1,3}){3}|::1|0\.0\.0\.0|(?:[a-z0-9-]+\.)+localhost|\.|\(local\))$", re.I)


def is_local_host(target):
    """target 可以是網址（https://localhost:5173/x）或 SQL Server 位址（host、host,1433、host\\instance、tcp:host）。"""
    s = str(target or "").strip()
    if "://" in s:
        from urllib.parse import urlsplit
        try:
            s = urlsplit(s).hostname or ""
        except ValueError:
            return False
    else:
        s = re.sub(r"^(?:tcp|np|lpc):", "", s, flags=re.I)
        s = re.split(r"[,\\]", s, maxsplit=1)[0]
        if s.startswith("[") and "]" in s:
            s = s[1:s.index("]")]
    return bool(_LOCAL_HOST.match(s.rstrip(".") if s not in (".",) else s))


def shown_url(url):
    """要寫進報告、斷言訊息、紀錄檔的網址：去掉內嵌帳密與查詢字串（查詢字串常帶 token）。所有對外顯示網址的地方共用這一個。"""
    if not url:
        return url
    from urllib.parse import urlsplit, urlunsplit
    try:
        p = urlsplit(str(url))
    except ValueError:
        return "（網址無法解析）"
    netloc = p.netloc.rsplit("@", 1)[-1]
    return urlunsplit((p.scheme, netloc, p.path, "…" if p.query else "", ""))


_URL_IN_TEXT = re.compile(r"(?<![A-Za-z0-9+.-])[A-Za-z][A-Za-z0-9+.-]{0,31}://[^\s'\"<>()\[\]{}`]+")
# 沒有 scheme 的相對路徑（/api/x?code=…）：查詢字串整段換成 …
_REL_QUERY_IN_TEXT = re.compile(r"(?<![\w/:.~-])(/[^\s'\"<>()\[\]{}`?]*)\?[^\s'\"<>()\[\]{}`]+")
_BEARER_IN_TEXT = re.compile(r"(?i)\b(bearer|basic|ntlm|negotiate)\s+[A-Za-z0-9._~+/=-]{8,}")
_JWT_IN_TEXT = re.compile(r"\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*")
_KV_SEP = r"(\s{0,20}\\?[\"']?\s{0,20}[=:]\s{0,20})"
# 引號包住的值：跳脫引號（\"…\"，最多 512 字）、雙引號、單引號；都對不上（超長或沒閉合）就從引號遮到行尾
_QUOTED = r"\\\"((?:(?!\\\")[^\r\n]){0,512})\\\"|\"((?:[^\"\\\r\n]|\\.)*)\"|'((?:[^'\\\r\n]|\\.)*)'|(\\?[\"'][^\r\n]*)"
# 值中間的一段引號（Cookie a="x"、Digest a="x"）：最多 256 字；超長或沒閉合就遮到行尾（上限是防回溯，不能變成漏遮）
_QSEG = r"(?:\"[^\"\r\n]{0,256}\"|'[^'\r\n]{0,256}'|[\"'][^\r\n]*)"
# 沒加引號的值的一個字元：逗號後不是空白、; 或另一個逗號時屬於同一個值（lang=en,zh、prefs={"a":1,"b":2}
# 的逗號，後者逗號後接引號），逗號後是空白或分隔符才算分隔
_VCH = r"(?:[^\s;\"',]|,(?=[^\s;,]))"
# Cookie：值是用 ; 串起來的多組 k=v，整串都遮（原本只遮第一組，後面的 cookie 會原樣留下）
# 整段引號值只在值到此結束時採用：引號後緊接 =、值字元或「; 下一組」（Cookie: "x"; sid=…、"a"=1; sid=…）
# 代表引號只是第一組的一部分，改走逐組那條、整串遮
_COOKIE_IN_TEXT = re.compile(
    r"(?i)\b((?:set-)?cookies?)" + _KV_SEP
    + r"(?:(?:" + _QUOTED + r")(?![^\s;,\"'}\])]|[ \t]*;[ \t]*[^\s;=,\"']+=)|((?:" + _VCH + r"|" + _QSEG + r")+(?:;[ \t]*[^\s;=,\"']+=(?:" + _VCH + r"|" + _QSEG + r")*)*))")
# Authorization：任意 scheme 加憑證（Token xxx、ApiKey xxx、Digest a=1, b=2），遮到這個值結束為止
_AUTH_IN_TEXT = re.compile(
    r"(?i)\b((?:proxy-)?authorization)" + _KV_SEP
    + r"(?:" + _QUOTED + r"|((?:" + _VCH + r"|" + _QSEG + r")+(?:[ \t]+(?:" + _VCH + r"|" + _QSEG + r")+"
    r"(?:,[ \t]*(?:" + _VCH + r"|" + _QSEG + r")+)*)?))")
# 鍵名可帶前綴（client_secret、x-api-key、userToken、AWS_SECRET_ACCESS_KEY）；值三種寫法：
# 引號包住的整段（含跳脫引號）、連線字串裡 = 之後到 ; 之前的整段（可含空白，最多 128 字）、其餘到空白或分隔符為止
# （逗號後緊接值字元時屬於同一個值：password=alpha,beta 整段遮；逗號後是空白或分隔符才算分隔）
_SECRET_KV_IN_TEXT = re.compile(
    r"(?i)(?<![A-Za-z0-9_-])([A-Za-z0-9_-]{0,40}?(?:token|password|passwd|pwd|passphrase|secret|(?:api|secret|access|private)[_-]?key"
    r"|(?:subscription|functions)[_-]?key|credentials?|jwt|session(?:[ _-]?id)?|sess(?:ion)?[_-]?id|sid|otp|passcode"
    r"|sig(?:nature)?|hmac|aspxauth)(?:[_-]?\d{1,4})?)" + _KV_SEP
    + r"(?:" + _QUOTED + r"|([^;&\"'=\r\n]{1,128}(?=;)|(?:[^\s\"'&,;]|,(?=[^\s\"'&,;]))+(?:[\"'](?:[^\s\"'&,;]|,(?=[^\s\"'&,;]))+)*))")


def _mask_kv(m):
    if m.group(3) is not None:
        return m.group(1) + m.group(2) + '\\"***\\"'
    if m.group(4) is not None:
        return m.group(1) + m.group(2) + '"***"'
    if m.group(5) is not None:
        return m.group(1) + m.group(2) + "'***'"
    return m.group(1) + m.group(2) + "***"


def shown_location(u):
    """網址或「網址:行號:欄」整串：結尾的 :行號(:欄) 先拆下來，遮完再接回（app.js?v=hash:10:5 → app.js?…:10:5）。"""
    if not u:
        return u
    tail = re.search(r"(?::\d+){1,2}$", u)
    if tail and "?" in u[:tail.start()]:
        return shown_url(u[:tail.start()]) + tail.group(0)
    return shown_url(u)


def _mask_rel_query(m):
    tail = re.search(r"(?::\d+){1,2}$", m.group(0))
    return m.group(1) + "?…" + (tail.group(0) if tail else "")


def shown_text(text):
    """要寫進報告、紀錄檔的自由文字（console 訊息、例外堆疊）：網址照 shown_url 處理、相對路徑的查詢字串換成 …，
    Cookie／Authorization 的整個值、Bearer／Basic 憑證、JWT，以及 token／password／secret／api key／private key／
    credential／session 這類鍵（可帶前綴）後面的值遮成 ***（引號包住的值整段遮、連線字串遮到分號為止）。"""
    if not text:
        return text
    s = _URL_IN_TEXT.sub(lambda m: shown_location(m.group(0)), str(text))
    s = _REL_QUERY_IN_TEXT.sub(_mask_rel_query, s)
    s = _COOKIE_IN_TEXT.sub(_mask_kv, s)
    s = _AUTH_IN_TEXT.sub(_mask_kv, s)
    s = _BEARER_IN_TEXT.sub(lambda m: m.group(1) + " ***", s)
    s = _JWT_IN_TEXT.sub("***", s)
    return _SECRET_KV_IN_TEXT.sub(_mask_kv, s)


def tls_relaxed(explicit, target):
    """設定檔有明寫（true／false）就照寫的；沒寫才看 target 是不是本機。"""
    if explicit is not None:
        return bool(explicit)
    return is_local_host(target)


# ── 原始碼定位：找不到一律 raise，不得變成 skip ─────────────────────────────
# 驗「原始碼裡不該出現某字串」這類測試沒有 runtime 可打，只能讀檔；找不到＝環境沒配好，該紅給人看。
REPO_ROOT = getenv("REPO_ROOT") or os.path.dirname(os.path.dirname(E2E_DIR))


def source_path(*parts):
    """回 repo 內某支原始碼的絕對路徑；不存在直接 raise（佈局不同請設 <前綴>REPO_ROOT）。"""
    p = os.path.join(REPO_ROOT, *parts)
    if not os.path.isfile(p):
        raise FileNotFoundError("找不到原始碼 %s（REPO_ROOT=%s）。這支測試驗的就是這份檔案，找不到代表環境未配好；"
                                "佈局不同請設 %s，不要把它變成 skip。" % (p, REPO_ROOT, env_name("REPO_ROOT")))
    return p


# ── 有明確選站台時回填 os.environ（只補沒設的）──────────────────────────────
def _materialize():
    fill = {env_name("BASE_URL"): WEB_BASE_URL, env_name("API_URL"): API_BASE_URL}
    for env_key, src_key in (("I18N_DIR", "i18n_dir"),):
        rel = SOURCE.get(src_key)
        if rel:
            fill[env_name(env_key)] = os.path.join(REPO_ROOT, *str(rel).split("/"))
    for k, v in fill.items():
        os.environ.setdefault(k, v)


if TARGET_SELECTED:
    _materialize()


# ── 遠端站台的真人 token（auth_mode = "token_file"）───────────────────────────
# 設定檔只寫「去哪個環境變數找檔案路徑」，token 檔放 repo 外；這裡讀檔＋驗效期，過期或快過期直接擋。
TOKEN_MIN_REMAINING_SECONDS = 10 * 60


def jwt_payload(token):
    """解 JWT payload（不驗簽——驗簽是後端的事，測試只需要知道這顆 token 代表誰）。"""
    try:
        raw = token.split(".")[1]
        raw += "=" * (-len(raw) % 4)
        return json.loads(base64.urlsafe_b64decode(raw).decode("utf-8"))
    except (IndexError, ValueError, UnicodeDecodeError) as e:
        raise RuntimeError("token 不是可解的 JWT（%s）" % type(e).__name__)


def _read_token_file(kind):
    var = IDENTITY.get("%s_token_file_env" % kind)
    if not var:
        raise RuntimeError("目標站台 %s 沒宣告 [identity] %s_token_file_env" % (TARGET_NAME, kind))
    path = (os.environ.get(var) or "").strip()
    if not path or not os.path.isfile(path):
        raise RuntimeError("%s 沒設或檔案不存在（%s token 檔路徑，檔案放 repo 外）" % (var, kind))
    real = os.path.normcase(os.path.realpath(path))
    if real.startswith(os.path.normcase(os.path.realpath(REPO_ROOT)) + os.sep):
        raise RuntimeError("%s=%s 位於 repo 內；真人 token 不得放在會被 commit 的地方" % (var, path))
    with open(path, encoding="utf-8") as fh:
        token = fh.read().strip()
    exp = jwt_payload(token).get("exp")
    if isinstance(exp, (int, float)):
        left = exp - time.time()
        if left <= 0:
            raise RuntimeError("%s 指向的 token 已過期——跟使用者要新的，不要拿舊的試" % var)
        if left < TOKEN_MIN_REMAINING_SECONDS:
            raise RuntimeError("%s 指向的 token 只剩 %d 分鐘，不足以跑完一輪——先換新的" % (var, int(left // 60)))
    return token


_TOKENS = {}


def target_token(kind="default"):
    """回目標站台的 token；auth_mode 不是 token_file 時回 None。"""
    if AUTH_MODE != "token_file":
        return None
    if kind not in _TOKENS:
        _TOKENS[kind] = _read_token_file(kind)
    return _TOKENS[kind]


# ── DB：站台不給連就擋；只有 DB 讀得到的斷言，DB 不可用時記一筆「未執行」───────
def require_db(what="這個操作"):
    if not DB_ACCESS:
        raise RuntimeError("目標站台 %s 無 DB 存取（db_access=false），%s被擋下；請改用 API 讀回。" % (TARGET_NAME, what))


SKIPPED_DB_READBACKS = []


def db_readback(what):
    """DB 可用回 True；否則記下 what（總結區彙總，「沒驗」要看得見）並回 False。

        if env.db_readback("主表狀態與畫面一致"):
            assert db.scalar("SELECT status FROM orders WHERE id = ?", (oid,)) == ui_status
    整支測試都只能靠 DB 驗的，改用 @pytest.mark.needs_db("理由")。
    """
    if DB_ACCESS:
        return True
    SKIPPED_DB_READBACKS.append(what)
    return False
