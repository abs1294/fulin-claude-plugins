"""業務鏈 helper 範例（不預設複製）：「走產品入口造前提資料＋自刪」的形狀。

規則（條文正本見 browser-qa skill 的 methodology/critical-points.md 五條硬規則 ①、methodology/test-asset-hygiene.md §6）：
- seed() 走產品 API（或 UI）造資料，**不直接 INSERT 業務主體表**；名稱帶測試前綴（qa-webwright.json 的 test_data_prefix）
- 回傳新資料的識別（API 回的 id），不寫死既有 Id
- cleanup() 只刪自己造的那幾筆（用 seed 回的 id 或唯一前綴鎖定），不 UPDATE 回原值
- snapshot() 前後對照時查的是「來源」，不抄被測程式那句查詢
- 回歸測試傳自造的資料、對既有資料探查時傳既有 id：同一條鏈、同一份邏輯
下面以假的「待辦清單 API」示意；路徑與欄位換成專案實際的。
"""
import time

from helpers import db
from helpers.api import assert_business_ok

PREFIX = "E2E-"


def seed(api_context, title=None):
    title = title or "%stodo-%d" % (PREFIX, int(time.time() * 1000))
    resp = assert_business_ok(api_context.post("/todos", data={"title": title}), what="建立待辦")
    return {"id": resp["json"]["data"]["id"], "title": title}


def snapshot(todo_id):
    return db.rows("SELECT id, title, done FROM todos WHERE id = ?", (todo_id,))


def cleanup(api_context, item):
    resp = api_context.delete("/todos/%s" % item["id"])
    assert resp.status < 400, "清理失敗：%s" % resp.status
