"""API 攔截與業務碼斷言（qa-flow.sh scaffold 骨架；之後由專案維護）。

`ApiRecorder`：攔頁面送出的請求回應，`wait_for(page, "路徑片段")` 等到那支 API 回來才往下——取代「固定 sleep 後猜有沒有成功」。
`assert_business_ok`：成功判準看**業務碼**，不只看 HTTP 200（很多後端錯誤也回 200，錯誤碼放在回應本文）。

## 【待填】由 QA 從 repo 推回後填進 qa-webwright.json 的 `api` 段（不是填在這裡）

- `api.ok_code`：後端成功時回應本文的業務碼（例：讀後端統一回應包裝類別或錯誤碼列舉）；沒有業務碼的後端留 null，只看 HTTP 狀態。
- `api.code_field`／`api.message_field`：業務碼與訊息在回應本文的鍵名（預設 code／message）。

## 用法

    rec = ApiRecorder(page)                      # 動作「之前」掛上
    page.get_by_role("button", name=t("common.save")).click()
    resp = rec.wait_for(page, "/orders/save")
    assert_business_ok(resp)                      # HTTP < 400 且業務碼＝ok_code
"""
import time

from helpers import env

_API_CFG = env.QA_CONFIG.get("api") if isinstance(env.QA_CONFIG.get("api"), dict) else {}
OK_CODE = _API_CFG.get("ok_code")
CODE_FIELD = _API_CFG.get("code_field") or "code"
MESSAGE_FIELD = _API_CFG.get("message_field") or "message"


class ApiRecorder(object):
    """寫入類（POST／PUT／DELETE／PATCH）全記；GET 只記 xhr／fetch（靜態資源不記，免得雜訊淹掉業務 API）。"""

    def __init__(self, page):
        self._calls = []
        page.on("response", self._on_response)

    def _on_response(self, resp):
        try:
            req = resp.request
            if req.method in ("POST", "PUT", "DELETE", "PATCH") or (
                    req.method == "GET" and req.resource_type in ("xhr", "fetch")):
                body = None
                try:
                    body = req.post_data
                except Exception:  # noqa: BLE001 — 二進位本文取不到時照記其餘欄位
                    pass
                self._calls.append({"url": resp.url, "status": resp.status, "method": req.method,
                                    "request_body": body, "_resp": resp})
        except Exception:  # noqa: BLE001 — 頁面關閉後才到的回應：不讓監聽器把測試弄崩
            pass

    @staticmethod
    def _materialize(call):
        if "json" not in call and "text" not in call:
            try:
                call["json"] = call["_resp"].json()
            except Exception:  # noqa: BLE001 — 不是 JSON 就留文字
                try:
                    call["text"] = call["_resp"].text()
                except Exception:  # noqa: BLE001
                    call["text"] = None
        return call

    def calls_matching(self, url_substr=None, method=None):
        return [self._materialize(c) for c in self._calls
                if (url_substr is None or url_substr in c["url"]) and (method is None or c["method"] == method)]

    def count(self, url_substr):
        return len([c for c in self._calls if url_substr in c["url"]])

    def wait_for(self, page, url_substr, timeout=10000):
        """等到 URL 含 url_substr 的第一筆回應；逾時回 None（呼叫端自己 assert，訊息才寫得出是哪支 API 沒來）。
        已攔到多筆時回最早那筆——進頁自動打過同一支 API 的話，動作後要用 wait_for_count（before+1）取最新那筆。"""
        deadline = time.time() + timeout / 1000.0
        while True:
            for c in self._calls:
                if url_substr in c["url"]:
                    return self._materialize(c)
            if time.time() >= deadline:
                return None
            page.wait_for_timeout(200)

    def wait_for_count(self, page, url_substr, min_count, timeout=15000):
        """同一支 API 會被重複觸發（排序、換頁、重查）時：先記 before = count()，動作後等 before+1，取最新那筆。"""
        deadline = time.time() + timeout / 1000.0
        while True:
            calls = [c for c in self._calls if url_substr in c["url"]]
            if len(calls) >= min_count:
                return self._materialize(calls[-1])
            if time.time() >= deadline:
                return None
            page.wait_for_timeout(200)


def business_code(resp):
    body = (resp or {}).get("json")
    return body.get(CODE_FIELD) if isinstance(body, dict) else None


def assert_business_ok(resp, ok_code=None, what=""):
    """HTTP < 400，且（有設 ok_code 時）業務碼相符。resp 是 ApiRecorder 回的 dict，或 Playwright APIResponse。"""
    if resp is None:
        raise AssertionError("沒攔到 API 回應%s" % (("：" + what) if what else ""))
    if not isinstance(resp, dict):          # Playwright APIRequestContext 的回應
        try:
            body = resp.json()
        except Exception:  # noqa: BLE001
            body = None
        resp = {"status": resp.status, "json": body, "url": resp.url}
    want = OK_CODE if ok_code is None else ok_code
    assert resp["status"] < 400, "HTTP %s：%s %s" % (resp["status"], env.shown_url(resp.get("url")), what)
    if want is not None:
        got = business_code(resp)
        body = resp.get("json") if isinstance(resp.get("json"), dict) else {}
        assert str(got) == str(want), "業務碼 %s=%r（應為 %r）：%s %s" % (
            # 後端訊息可能回顯 token、密碼、連線字串：跟 console 訊息一樣先遮再進斷言訊息（會寫進 junit 報告）
            CODE_FIELD, got, want, env.shown_text(body.get(MESSAGE_FIELD)), env.shown_url(resp.get("url")))
    return resp
