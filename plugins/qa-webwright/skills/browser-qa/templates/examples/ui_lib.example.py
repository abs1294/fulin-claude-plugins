"""元件庫操作封裝範例（不預設複製；依專案元件庫改寫後放 tests/e2e/helpers/ui_lib.py）。

把元件庫的雷封成 helper、在這裡記一次，測試檔就不用各自踩：
- 下拉選單的選項常渲染在 body 底下的 portal，不在觸發元件裡——從 page 層找，不從元件內找
- 同時開兩層對話框時，最上層的是容器裡的**最後一個**
- 上傳元件的 input 常是隱藏的：直接 set_input_files，不要點按鈕等檔案視窗
- tab／選單用產品既有的穩定屬性定位（元件庫產生的 name／key 屬性），不用顯示文字
- 找不到就 raise AssertionError——靜默跳過比失敗更難查
- 要數元素先 wait_for(state="attached") 再數，不然數到的是渲染前的 0；容器出現了，裡面的項目也可能還沒渲染，
  要找的那一項本身也要等
選擇器字串（下面的 .xx-*）是範例，換成專案元件庫實際的 class。
"""


def _must_appear(loc, what, state="visible", timeout=10000):
    """等元素出現；等不到就 AssertionError（wait_for 逾時丟的是 Playwright 的逾時錯誤，訊息看不出找的是什麼）。"""
    try:
        loc.wait_for(state=state, timeout=timeout)
    except Exception:  # noqa: BLE001 — 逾時與頁面已關閉都一樣當作找不到
        raise AssertionError("找不到%s" % what) from None
    return loc


def select_option(page, trigger, option_text):
    trigger.click()
    menu = page.locator(".xx-select-menu").last          # portal：在 body 底下，取最後開的那個
    menu.wait_for(state="visible")
    # 選單可見時選項可能還在渲染（遠端載入、虛擬捲動），直接數會數到 0
    opt = _must_appear(menu.get_by_text(option_text, exact=True).first, "下拉選單選項：%r" % option_text)
    opt.click()


def top_modal(page):
    modal = page.locator(".xx-modal").last
    modal.wait_for(state="visible")
    return modal


def upload(page, container, path):
    inp = container.locator("input[type=file]")
    inp.wait_for(state="attached")
    inp.set_input_files(path)


def click_tab(page, name_attr):
    tab = page.locator(".xx-tabs-tab[data-name=%r]" % name_attr)
    _must_appear(tab.first, " tab：%s" % name_attr, state="attached").click()
