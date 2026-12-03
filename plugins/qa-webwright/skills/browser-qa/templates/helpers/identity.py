"""測試身分：從**當前生效的 token** 反查，不寫死帳號／部門（qa-flow.sh scaffold 骨架；之後由專案維護）。

## 為什麼不能寫死

換一顆 token、換一個測試帳號，這支測試還會綠嗎？寫死的帳號在換身分後會以「權限不足」「查無此人」
這種**看起來像產品缺陷**的形式紅出來。連「宣告一個常數讓大家引用」都不夠——常數仍然要人工同步。
單一事實來源＝那顆 token 本身：它變，測試跟著變。

## token 來源優先序

1. 環境變數 `<前綴>TEST_TOKEN`（要換身分時覆寫，不用改碼）
2. 目標站台的 token 檔（targets/<站台>.toml 的 `auth_mode = "token_file"`，見 helpers/env.py）
3. 本檔的 `DEFAULT_TEST_TOKEN`（【待填】見下）

## 【待填】由 QA 從 repo 推回

- `DEFAULT_TEST_TOKEN`：repo 裡**已進版控**的測試 token（`git ls-files` 查得到的檔，例：前端內建的測試 token 檔、
  後端本機驗證用的測試簽章）。只複製已進版控的，不新增祕密；來源檔路徑寫在下方註解與 tests/Project_Detail/environment.md。
  只在本機或被 ignore 的檔（.env.local 之類）裡的 token 不得抄進來（本檔會被提交）：這裡留空字串，改設環境變數 `<前綴>TEST_TOKEN`。
  前端 dev 模式自己會登入（不需要測試端給 token）時留空字串。
- `CLAIMS`：token payload 裡代表「帳號／email／顯示名稱」的欄位名，照實際 token 解出來的鍵填。

## 用法

    from helpers import identity
    me = identity.current("user_id")        # 當前登入者
    other = identity.other_user()           # 另一個真實存在的人（驗權限隔離）
    identity.NONEXISTENT_USER               # 刻意不存在的人（驗查無、驗守門）
"""
from helpers import env

# 【待填】repo 已進版控的測試 token（來源：<repo 內的檔案路徑>）；不需要、或來源沒進版控時留空字串
DEFAULT_TEST_TOKEN = ""

# 【待填】payload 欄位名對照：左邊是測試裡用的名字，右邊是 token 裡實際的鍵（可列多個，取第一個有值的）
CLAIMS = {
    "user_id": ("sub", "user_id", "uid"),
    "email": ("email", "mail"),
    "name": ("name", "display_name"),
}

# 刻意不存在的值：命名照刻意值慣例（qa-webwright.json 的 intentional_prefixes），衛生工具不列為違規
NONEXISTENT_USER = "NONEXISTENT_QA_USER"

_cache = {}


def token():
    """當前生效的 token；三個來源都沒有時回空字串（前端自己登入的專案就是這樣）。"""
    v = env.getenv("TEST_TOKEN")
    if v:
        return v
    t = env.target_token()
    if t:
        return t
    return DEFAULT_TEST_TOKEN


def payload():
    # 以 token 當快取鍵：測試中途換 token（切身分）時要解新的那個，不能沿用第一次的 claims
    tok = token()
    if not tok:
        raise RuntimeError("沒有可用的測試 token（%s 未設、站台 auth_mode 不是 token_file、identity.DEFAULT_TEST_TOKEN 空白）。"
                           "repo 已進版控的測試 token 填進 helpers/identity.py；只在本機或被 ignore 的檔裡的 token 改設 %s。"
                           % (env.env_name("TEST_TOKEN"), env.env_name("TEST_TOKEN")))
    if tok not in _cache:
        _cache[tok] = env.jwt_payload(tok)
    return _cache[tok]


def current(field):
    """當前登入者的某個欄位（field 是 CLAIMS 的左邊名字）；token 帶不出來直接 raise，不猜。"""
    data = payload()
    for key in CLAIMS.get(field, (field,)):
        # 0 是合法的代號：只把「沒有這個鍵」與空值當成帶不出來
        if data.get(key) not in (None, ""):
            return data[key]
    raise RuntimeError("當前 token 的 payload 沒有 %s（試過 %s）。換 token 時確認新 token 帶得出這個欄位，"
                       "或修正 helpers/identity.py 的 CLAIMS。" % (field, list(CLAIMS.get(field, (field,)))))


def current_user_id():
    return current("user_id")


def current_email():
    return current("email")


def other_user():
    """另一個**真實存在**、且不等於當前登入者的使用者。

    【待填】依專案改成「走產品入口建立一位測試使用者」或「查使用者主檔取一位不是自己的人」；
    在那之前讀 <前綴>OTHER_USER，沒設就 raise（不要寫死一個同事的帳號）。
    """
    v = env.getenv("OTHER_USER")
    if not v:
        raise RuntimeError("helpers/identity.other_user() 尚未實作：設 %s 或改寫成走產品入口建立測試使用者"
                           % env.env_name("OTHER_USER"))
    # 環境變數一律是字串，JWT 的 user_id／uid 可能是數字：比字串形式，同一人不會因型別不同被當成兩個人
    if str(v).strip() == str(current_user_id()).strip():
        raise RuntimeError("%s 與當前登入者相同，無法驗權限隔離" % env.env_name("OTHER_USER"))
    return v
