"""前端 console 閘：每支用到瀏覽器的測試自動收 warning／error／pageerror／HTTP >= 400（qa-flow.sh scaffold 骨架；之後由專案維護）。

模式由 `<前綴>CONSOLE_GATE` 決定：
- `off`：不收
- `warn`（預設）：收、寫明細檔、總結區印筆數，不讓測試失敗
- `fail`：收到非 baseline 的項目就讓該測試失敗

baseline：`tests/e2e/console_gate_baseline.txt`，一行一個 regex，比對「種類 訊息 網址」；用來排除**已知未修**的雜訊，
不要拿來蓋新問題。預期會出錯的測試標 `@pytest.mark.expect_console_errors`。
明細：`tests/e2e/reports/console/<批次>.jsonl`（批次名讀 QA_BATCH，沒設用日期），每輪各寫各的。
"""
import json
import os
import re
import time

from helpers import env

MODE = (env.getenv("CONSOLE_GATE") or "warn").lower()
_BASELINE_FILE = os.path.join(env.E2E_DIR, "console_gate_baseline.txt")
_OUT_DIR = os.path.join(env.E2E_DIR, "reports", "console")
SUMMARY = {"tests": 0, "items": 0, "baselined": 0}


def enabled():
    return MODE in ("warn", "fail")


def _baseline():
    if not os.path.isfile(_BASELINE_FILE):
        return []
    with open(_BASELINE_FILE, encoding="utf-8") as fh:
        return [re.compile(ln.strip()) for ln in fh if ln.strip() and not ln.lstrip().startswith("#")]


_BASE = _baseline()


class Collector(object):
    def __init__(self, nodeid):
        self.nodeid, self.items = nodeid, []

    def _add(self, kind, text, url=""):
        line = "%s %s %s" % (kind, text, url)
        # 寫進明細的網址去掉查詢字串與內嵌帳密（query 常帶 token），訊息內文裡的網址與 token 類值也遮掉；
        # baseline 比對仍用原文
        self.items.append({"kind": kind, "text": env.shown_text(text)[:500], "url": env.shown_location(url),
                           "baselined": any(p.search(line) for p in _BASE)})

    def attach(self, context):
        def on_page(pg):
            pg.on("console", lambda m: self._add("console-" + m.type, m.text) if m.type in ("warning", "error") else None)
            pg.on("pageerror", lambda e: self._add("pageerror", str(e)))
            pg.on("response", lambda r: self._add("http", str(r.status), r.url) if r.status >= 400 else None)
        for pg in context.pages:
            on_page(pg)
        context.on("page", on_page)

    def blocking(self):
        return [it for it in self.items if not it["baselined"]]

    def flush(self, expected):
        SUMMARY["tests"] += 1
        SUMMARY["items"] += len(self.blocking())
        SUMMARY["baselined"] += len(self.items) - len(self.blocking())
        if not self.items:
            return
        os.makedirs(_OUT_DIR, exist_ok=True)
        batch = os.environ.get("QA_BATCH") or time.strftime("%Y-%m-%d")
        safe = re.sub(r"[^A-Za-z0-9_.-]", "_", batch)
        with open(os.path.join(_OUT_DIR, safe + ".jsonl"), "a", encoding="utf-8") as fh:
            for it in self.items:
                fh.write(json.dumps(dict(it, nodeid=self.nodeid, expected=expected), ensure_ascii=False) + "\n")
