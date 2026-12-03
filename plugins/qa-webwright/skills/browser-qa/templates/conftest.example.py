"""tests/e2e 共用 fixtures（pytest-playwright）。qa-flow.sh scaffold 由骨架產生，之後由專案維護。

把「瀏覽器參數／登入態／API 請求／console 閘／站台能力」做成 fixture，每支測試不必重寫 setup；
pytest-playwright 已提供 page／context／browser，這裡只覆寫需要的部分。站台值一律來自 helpers/env.py
（targets/<站台>.toml ＋ 環境變數覆寫），本檔不寫任何網址、帳號、token。

| fixture | 用途 |
|---------|------|
| `base_url` | 前端網址（`--base-url` 有給就用它，否則 helpers/env.WEB_BASE_URL） |
| `browser_type_launch_args` | Chromium 只對本機放寬憑證（`--allow-insecure-localhost`，見 `_tls_plan`） |
| `browser_context_args` | 自簽 HTTPS、介面語系（與 helpers/i18n 的 `t()` 同源，兩邊各設會出現「畫面英文、期望值中文」的假失敗） |
| `authed_page` | 已帶測試身分的 page（注入方式由 targets/<站台>.toml 的 `[identity] inject` 決定） |
| `api` | 掛在 authed_page 上的 ApiRecorder（攔回應、等 API 回來才往下） |
| `api_context` | 帶同一身分、直打後端的 APIRequestContext（資料準備、讀回驗證用；使用者操作仍走 UI；只准打 API_BASE_URL 那台、不跟轉址） |
| `console_gate`（autouse） | 用到瀏覽器的測試自動收 console／pageerror／HTTP >= 400（見 helpers/console_gate.py） |

標記（pytest.ini 已註冊）：
- `@pytest.mark.needs_db("理由")`：整支只能靠 DB 驗；站台 `db_access=false` 時收集期排除，理由帶「環境限制」歸 B 類
- `@pytest.mark.requires_capability("能力名", "理由")`：同上，問的是 `[capabilities]` 的任一項
- `@pytest.mark.expect_console_errors`：這支本來就預期前端報錯（console 閘不擋）
"""
import json

import pytest

from helpers import console_gate as _cg
from helpers import env as _env
from helpers import identity as _identity
from helpers.api import ApiRecorder
from helpers.i18n import default_locale as _default_locale

# 因站台缺能力而在收集期排除的測試：[(nodeid, 理由)]，總結區逐支列出——「沒跑」要看得見
_TARGET_EXCLUDED = []


@pytest.fixture(scope="session")
def base_url(request):
    return request.config.getoption("base_url", None) or _env.WEB_BASE_URL


def _tls_plan(explicit, web_url, browser_name):
    """瀏覽器怎麼放寬自簽憑證：回 (ignore_https_errors, 額外啟動參數)。

    ignore_https_errors 是整個 browser context 的設定，開了之後頁面導向或載入的遠端 HTTPS 也一起不驗；
    所以設定檔沒明寫時，Chromium 改用 --allow-insecure-localhost：只放寬本機（localhost、127.x、*.localhost、::1），
    遠端照常驗。Firefox／WebKit 沒有對應的旗標，前端是本機站時只能整個 context 放寬。
    targets/<站>.toml 的 [browser] ignore_https_errors 明寫 true／false 就照寫的（明寫 true＝整個 context 放寬）。"""
    if explicit is not None:
        return bool(explicit), []
    if browser_name == "chromium":
        return False, ["--allow-insecure-localhost"]
    return _env.is_local_host(web_url), []


@pytest.fixture(scope="session")
def browser_type_launch_args(browser_type_launch_args, browser_name):
    args = dict(browser_type_launch_args)
    _ignore, extra = _tls_plan(_env.BROWSER.get("ignore_https_errors"), _env.WEB_BASE_URL, browser_name)
    if extra:
        args["args"] = list(args.get("args") or []) + extra
    return args


@pytest.fixture(scope="session")
def browser_context_args(browser_context_args, browser_name):
    args = dict(browser_context_args)
    args["ignore_https_errors"] = _tls_plan(_env.BROWSER.get("ignore_https_errors"), _env.WEB_BASE_URL, browser_name)[0]
    args["locale"] = _default_locale()
    if _env.BROWSER.get("viewport_width"):
        args["viewport"] = {"width": int(_env.BROWSER["viewport_width"]),
                            "height": int(_env.BROWSER.get("viewport_height", 1000))}
    return args


def _auth_header():
    tok = _identity.token()
    if not tok:
        return {}
    name = str(_env.IDENTITY.get("header_name", "Authorization"))
    fmt = str(_env.IDENTITY.get("header_format", "Bearer {token}"))
    return {name: fmt.replace("{token}", tok)}


def _same_origin(url, api_root):
    """scheme、主機、port 完全相同（明寫預設 port 與省略視為相同）；網址解析不了算不同。"""
    from urllib.parse import urlsplit
    try:
        u, r = urlsplit(url), urlsplit(api_root)
        default = {"http": 80, "https": 443}
        return (u.scheme.lower(), u.hostname, u.port or default.get(u.scheme.lower())) == \
            (r.scheme.lower(), r.hostname, r.port or default.get(r.scheme.lower()))
    except ValueError:
        return False


def _under_api_root(url, api_root):
    """請求網址在不在 API 根網址底下：scheme、主機、port 完全相同，路徑切在 / 邊界。
    只比字串開頭會讓 https://api.example.test.evil.test/ 這種同前綴的別的網域也拿到測試身分 header。"""
    from urllib.parse import urlsplit
    if not _same_origin(url, api_root):
        return False
    base = urlsplit(api_root).path.rstrip("/")
    path = urlsplit(url).path
    return not base or path == base or path.startswith(base + "/")


@pytest.fixture
def authed_page(page):
    """已帶測試身分的 page。`[identity] inject`：
    - `none`（預設）：前端 dev 模式自己登入、或測試自己走登入畫面
    - `local_storage`：導航前把 token 寫進 localStorage 的 `storage_key`
    - `cookie`：寫進 `cookie_name`
    - `header`：對後端（API_BASE_URL）的請求加上身分 header
    """
    mode = str(_env.IDENTITY.get("inject", "none"))
    if mode == "none":
        return page
    tok = _identity.token()
    if not tok:
        raise RuntimeError("targets/%s.toml 設了 inject=%s 但沒有測試 token（見 helpers/identity.py）" % (_env.TARGET_NAME, mode))
    if mode == "local_storage":
        key = str(_env.IDENTITY.get("storage_key", "token"))
        page.context.add_init_script("window.localStorage.setItem(%s, %s);" % (json.dumps(key), json.dumps(tok)))
    elif mode == "cookie":
        page.context.add_cookies([{"name": str(_env.IDENTITY.get("cookie_name", "token")), "value": tok,
                                   "url": _env.WEB_BASE_URL}])
    elif mode == "header":
        extra = _auth_header()
        api_root = _env.API_BASE_URL

        def _route(route):
            if _under_api_root(route.request.url, api_root):
                # 自己送、不跟轉址：continue_(headers=…) 改過的 header 會被瀏覽器沿用到轉址後的請求，
                # API 轉到別的網域時 token 就跟著送過去。轉址交回瀏覽器去跟，後續請求不會再經過這裡、不帶 header
                # （同網域轉址也一樣不帶；API 會自己轉址的，api_root 指到轉址後的路徑）
                route.fulfill(response=route.fetch(headers=dict(route.request.headers, **extra), max_redirects=0))
            else:
                route.continue_()
        page.route("**/*", _route)
    else:
        raise RuntimeError("targets/%s.toml 的 [identity] inject=%r 不認得（none／local_storage／cookie／header）"
                           % (_env.TARGET_NAME, mode))
    return page


@pytest.fixture
def api(authed_page):
    return ApiRecorder(authed_page)


def _api_headers():
    """api_context 帶的身分：有 token 就帶身分 header；inject=cookie 時另帶同一個 cookie（只認 cookie 的後端也認得）。"""
    headers = dict(_auth_header(), Accept="application/json")
    tok = _identity.token()
    if tok and str(_env.IDENTITY.get("inject", "none")) == "cookie":
        headers["Cookie"] = "%s=%s" % (str(_env.IDENTITY.get("cookie_name", "token")), tok)
    return headers


# api_context 收的網址只認兩種寫法，其他一律擋（不嘗試猜它最後打到哪台）：
# 相對路徑（單一 / 開頭，或開頭就是路徑字元、沒有 scheme）、scheme://非空主機 的絕對網址（不帶 user@）。
# Playwright 照 WHATWG 規則解析（///主機、http:///主機、反斜線都當成別台），Python 的 urlsplit 判法不同，
# 兩邊判讀不一致的寫法若靠 Python 去推算，就可能把 token 送到別台
_REL_URL = __import__("re").compile(r"^(?:/(?!/)|[?#]|$|[^/:?#]+(?:[/?#]|$))")
_ABS_URL = __import__("re").compile(r"^[A-Za-z][A-Za-z0-9+.-]*://[^/?#@]+(?:[/?#]|$)")


def _api_url_ok(url, api_root):
    """api_context 能不能送這個網址：上面兩種寫法之一，且絕對網址與 API_BASE_URL 同源；
    含空白、反斜線、控制字元的一律不收。"""
    import re
    if not isinstance(url, str) or re.search(r"[\s\\\x00-\x1f\x7f]", url):
        return False
    if _ABS_URL.match(url):
        return _same_origin(url, api_root)
    return bool(_REL_URL.match(url))


class _ApiOnlyContext:
    """api_context 的外層：只准打 API_BASE_URL 那台（同 scheme、主機、port）。
    身分 header 與 ignore_https_errors 是整個 request context 的設定，測試手寫絕對網址（或 //主機/ 開頭）打到別台時
    token 會跟著送過去、憑證也不驗——送出前就擋下，要打別台請自己另開 playwright.request.new_context。"""
    _SEND = ("fetch", "get", "post", "put", "patch", "delete", "head")

    def __init__(self, ctx, api_root):
        self._ctx, self._root = ctx, api_root

    def __getattr__(self, name):
        attr = getattr(self._ctx, name)
        if name not in self._SEND:
            return attr

        def send(*args, **kwargs):
            # 網址可用位置參數或關鍵字傳（get(url=…)、fetch(url_or_request=…)）
            target = args[0] if args else kwargs.get("url", kwargs.get("url_or_request", ""))
            url = target if isinstance(target, str) else getattr(target, "url", "")
            if not _api_url_ok(url, self._root):
                raise ValueError("api_context 只打 API_BASE_URL（%s）那台，%r 是別台或寫法無法確定是哪一台："
                                 "要打別台請另開 request context，不要帶測試身分" % (self._root, url))
            return attr(*args, **kwargs)
        return send


@pytest.fixture
def api_context(playwright):
    # 不跟轉址（max_redirects=0，轉址回應原樣交給測試）：extra_http_headers 的身分 header 與 ignore_https_errors
    # 會套用到 context 送出的每個請求，跟著轉址走就把 token 送到別的主機、也對那台不驗憑證。
    # 同理，測試手寫別台的絕對網址也擋（_ApiOnlyContext）
    ctx = playwright.request.new_context(
        base_url=_env.API_BASE_URL,
        ignore_https_errors=_env.tls_relaxed(_env.BROWSER.get("ignore_https_errors"), _env.API_BASE_URL),
        extra_http_headers=_api_headers(),
        max_redirects=0,
    )
    yield _ApiOnlyContext(ctx, _env.API_BASE_URL)
    ctx.dispose()


@pytest.fixture(autouse=True)
def console_gate(request):
    """只在測試本身用到瀏覽器時才掛：純 API 測試不會因此多開一個瀏覽器。"""
    names = set(request.fixturenames)
    if not _cg.enabled() or not ({"page", "context", "authed_page"} & names):
        yield
        return
    collector = _cg.Collector(request.node.nodeid)
    collector.attach(request.getfixturevalue("context"))
    yield
    expected = request.node.get_closest_marker("expect_console_errors") is not None
    collector.flush(expected)
    if _cg.MODE == "fail" and not expected and collector.blocking():
        lines = ["[%s] %s %s" % (it["kind"], it["text"], it["url"]) for it in collector.blocking()[:10]]
        pytest.fail("前端 console 出現 warning／error（%s=fail）：\n  " % _env.env_name("CONSOLE_GATE") + "\n  ".join(lines),
                    pytrace=False)


def pytest_sessionstart(session):
    """遠端站台的真人 token 過期或快過期：整輪不跑（拿死 token 去打只會得到一整片 401）。"""
    if _env.AUTH_MODE == "token_file":
        try:
            _env.target_token()
        except RuntimeError as e:
            raise pytest.UsageError("[%s] %s" % (_env.TARGET_NAME, e))


def pytest_collection_modifyitems(session, config, items):
    for it in items:
        need = [("db_access", m.args[0] if m.args else "只能靠 DB 讀回驗證") for m in it.iter_markers("needs_db")]
        need += [(m.args[0], m.args[1] if len(m.args) > 1 else "") for m in it.iter_markers("requires_capability")]
        for cap, why in need:
            if not _env.capability(cap):
                reason = "此目標站台（%s）不執行（環境限制：%s=false）：%s" % (_env.TARGET_NAME, cap, why)
                it.add_marker(pytest.mark.skip(reason=reason))
                _TARGET_EXCLUDED.append((it.nodeid, reason))
                break


def pytest_terminal_summary(terminalreporter, exitstatus, config):
    tr = terminalreporter
    tr.write_line("目標站台：%s（前端 %s；後端 %s）" % (_env.TARGET_NAME, _env.WEB_BASE_URL, _env.API_BASE_URL))
    if _TARGET_EXCLUDED:
        tr.write_line("因站台缺能力而排除 %d 支：" % len(_TARGET_EXCLUDED))
        for nodeid, why in _TARGET_EXCLUDED:
            tr.write_line("  - %s：%s" % (nodeid, why))
    if _env.SKIPPED_DB_READBACKS:
        tr.write_line("站台無 DB 存取，未執行的 DB 讀回斷言 %d 處：" % len(_env.SKIPPED_DB_READBACKS))
        for what in _env.SKIPPED_DB_READBACKS:
            tr.write_line("  - %s" % what)
    if _cg.SUMMARY["tests"]:
        tr.write_line("console 閘（%s）：%d 支測試、%d 筆未排除、%d 筆 baseline 排除（明細 reports/console/）"
                      % (_cg.MODE, _cg.SUMMARY["tests"], _cg.SUMMARY["items"], _cg.SUMMARY["baselined"]))
