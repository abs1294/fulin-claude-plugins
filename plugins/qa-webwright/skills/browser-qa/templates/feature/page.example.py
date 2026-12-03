"""__FEATURE__ 的 Page Object（qa-flow.sh scaffold 骨架）：導航與操作封成語意方法，測試檔只描述步驟與斷言。

【待填】`PATH` 由 QA 從前端路由設定推回（例：src/router/、app/routes、pages/ 目錄）。
定位錨照語系無關的優先序取（產品既有錨 → helpers/i18n 的 t() → 測試端 setAttribute），不寫死顯示文字。
找不到元素要直接 raise，不要靜默跳過；要數元素先等它出現再數。
"""


class __CLASS__(object):
    PATH = "/"

    def __init__(self, page, base_url):
        self.page = page
        self.base_url = base_url.rstrip("/")

    def goto(self):
        self.page.goto(self.base_url + self.PATH)
        return self
