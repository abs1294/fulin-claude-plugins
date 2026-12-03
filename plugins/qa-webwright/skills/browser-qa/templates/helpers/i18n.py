"""以 i18n key 取譯文來定位與斷言，取代寫死的顯示文字（qa-flow.sh scaffold 骨架；之後由專案維護）。

定位錨的優先序（見 browser-qa skill 的 methodology/critical-points.md 五條硬規則 ③）：
1. 產品本來就有、與語系無關的錨（元件庫 class、路由、id／name、元素結構）
2. 本模組的 `t()`：要用顯示文字定位時，文字由 key 推出來，切語系自動跟著變
3. 測試端執行時 setAttribute 自己打標記——**不在產品碼埋測試專用屬性**

## ⚠ 資源目錄必須明確指定，本模組不猜、不 fallback

沒設 `<前綴>I18N_DIR` 直接拋錯：多個前端的譯文檔內容常不同，照候選清單猜會靜默讀到別的前端的譯文，
定位器用錯譯文只會 timeout，看起來像功能壞掉。查無 key 也直接 KeyError，不回傳 key 本身。
同一輪要操作兩個前端時，各用 `site=`：`t("x", site="admin")` 讀 `<前綴>I18N_DIR_ADMIN`。

## 【待填】由 QA 從 repo 推回

前端譯文檔在哪（例：src/i18n/、src/locales/、public/locales/），檔名是不是 `<語系>.json`；
寫進 targets/<站台>.toml 的 `[source] i18n_dir`（相對 repo 根）或直接設環境變數，並記在 tests/Project_Detail/environment.md。
譯文檔不是 JSON（例：.ts／.js 物件）時，在 `_load()` 改成專案的讀法。

## 用法（匯入成 i18n_t：tools/i18n_key_check.py 預設認這個名字，離線驗每個字面 key 真的存在）

    from helpers.i18n import t as i18n_t
    page.get_by_role("button", name=i18n_t("common.submit")).click()
    assert i18n_t("order.title") in page.inner_text("h1")
    i18n_t("common.submit", locale="en-US")       # 驗雙語時明確指定
"""
import json
import os

from helpers import env

_cache = {}


def default_locale():
    return env.getenv("LOCALE") or str(env.TARGET.get("i18n", {}).get("default_locale", "en-US"))


def _dir(site):
    name = "I18N_DIR" + (("_" + site.upper()) if site else "")
    d = env.getenv(name)
    if not d and not site and env.SOURCE.get("i18n_dir"):
        # 目標設定檔明寫的 [source] i18n_dir（相對 repo 根）：不是猜，是設定值（沒設 QA_TARGET 走預設目標時也要讀得到）
        d = os.path.join(env.REPO_ROOT, *str(env.SOURCE["i18n_dir"]).split("/"))
    if not d:
        raise RuntimeError("未設 %s（前端譯文檔目錄）；本模組不猜路徑，見 helpers/i18n.py 檔頭" % env.env_name(name))
    if not os.path.isdir(d):
        raise RuntimeError("%s=%s 不是資料夾" % (env.env_name(name), d))
    return d


def _load(locale, site):
    key = (locale, site)
    if key not in _cache:
        path = os.path.join(_dir(site), "%s.json" % locale)
        if not os.path.isfile(path):
            raise FileNotFoundError("找不到譯文檔 %s" % path)
        with open(path, encoding="utf-8-sig") as fh:
            _cache[key] = json.load(fh)
    return _cache[key]


def t(key, locale=None, site=None):
    """巢狀 key（a.b.c）取譯文；查無即 KeyError，不 fallback。"""
    node = _load(locale or default_locale(), site)
    for part in key.split("."):
        if not isinstance(node, dict) or part not in node:
            raise KeyError("i18n key 不存在：%s（語系 %s）" % (key, locale or default_locale()))
        node = node[part]
    if not isinstance(node, str):
        raise KeyError("i18n key %s 不是葉節點（拿到 %s）" % (key, type(node).__name__))
    return node
