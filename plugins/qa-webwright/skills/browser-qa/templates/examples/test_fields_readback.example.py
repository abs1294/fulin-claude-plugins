"""欄位級 readback 範例（不預設複製）：填 → 暫存 → 重開 → 讀回，逐欄比對畫面 ↔ API ↔ DB。

要點（正本見 browser-qa skill 的 methodology/test-plan-design.md §11 與 knowledge/pitfalls.md）：
- bool／int 用**非預設值**（填預設值的話，「根本沒存」也會讀回一樣的值）
- 集合欄位驗多筆＋順序＋筆數
- 不驗的欄位逐個列理由（寫在 COVERAGE.md 或報告）
- DB 用戶端在非 UTF-8 主控台輸出時，中文欄位改以十六進位取回再比對（helpers/db.py 的 sqlcmd_connector 已改走 UTF-8 檔案輸出）
- 帶等級 marker（P0／P1／P2，分級 smoke 依它挑）；自己造的那一筆在 finally 刪掉，只刪這一筆，重跑不殘留
檔名改成 test_<模組>.py、放進 <模組>/ 後才會被收集；頁面、欄位與刪除入口換成專案實際的。
"""
import warnings

import pytest

from helpers import db, env
from helpers.api import ApiRecorder, assert_business_ok

FIELDS = {"title": "E2E-欄位讀回", "quantity": 7, "urgent": True, "tags": ["b", "a", "c"]}


@pytest.mark.P1
def test_form_fields_round_trip(authed_page, base_url, api_context):
    rec = ApiRecorder(authed_page)
    authed_page.goto(base_url + "/orders/new")
    authed_page.locator("#title").fill(FIELDS["title"])
    authed_page.locator("#quantity").fill(str(FIELDS["quantity"]))
    authed_page.locator("#urgent").check()
    for tag in FIELDS["tags"]:
        authed_page.locator("#tags input").fill(tag)
        authed_page.keyboard.press("Enter")
    oid = None
    try:
        authed_page.locator("#save-draft").click()
        raw = rec.wait_for(authed_page, "/orders/draft")
        # 先取 id 再判業務碼：回應帶了 id 就代表已建立，業務碼不對也要清掉
        data = ((raw or {}).get("json") or {}).get("data") if isinstance((raw or {}).get("json"), dict) else None
        oid = data.get("id") if isinstance(data, dict) else None
        assert_business_ok(raw, what="暫存")

        # 重開：讀回畫面
        authed_page.goto(base_url + "/orders/%s/edit" % oid)
        assert authed_page.locator("#title").input_value() == FIELDS["title"]
        assert authed_page.locator("#quantity").input_value() == str(FIELDS["quantity"])
        assert authed_page.locator("#urgent").is_checked() is True
        assert authed_page.locator("#tags .tag").all_inner_texts() == FIELDS["tags"]   # 順序＋筆數

        # 讀回 DB（站台沒有 DB 存取時記一筆「未執行」，總結區會列出）
        if env.db_readback("orders 主表與標籤表逐欄讀回"):
            row = db.rows("SELECT title, quantity, urgent FROM orders WHERE id = ?", (oid,))[0]
            assert (row[0], int(row[1]), bool(int(row[2]))) == (FIELDS["title"], FIELDS["quantity"], FIELDS["urgent"])
            tags = [r[0] for r in db.rows("SELECT tag FROM order_tags WHERE order_id = ? ORDER BY seq", (oid,))]
            assert tags == FIELDS["tags"]
    finally:
        # 走產品的刪除入口清掉自己造的這一筆（沒建出來就沒得清）；清理失敗只警告，不蓋掉上面真正的斷言失敗。
        # 用 api_context 打後端：authed_page.request 不經 page.route，inject=header／local_storage 時不帶測試身分
        if oid is not None:
            try:
                r = api_context.delete("/orders/%s" % oid)
                if r.status >= 400:
                    warnings.warn("清理暫存單 %s 失敗：HTTP %s（重跑前手動刪除）" % (oid, r.status))
            except Exception as exc:  # noqa: BLE001 — 清理連線失敗也只警告
                warnings.warn("清理暫存單 %s 失敗：%s（重跑前手動刪除）" % (oid, type(exc).__name__))
