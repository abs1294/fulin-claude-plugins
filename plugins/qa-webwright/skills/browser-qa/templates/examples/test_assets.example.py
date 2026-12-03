"""上傳用測試檔：查無就地生成（不預設複製；放 tests/e2e/helpers/test_assets.py）。

測試要上傳的檔案不存在時不得 skip（那是 A 類「資料缺席」，該自己生）——在暫存目錄現做一份。
Excel／PDF 這類要內容合法的格式，用對應的函式庫產生（例：openpyxl），不要放一份二進位檔進 repo 期待別人也有。
檔案寫在每個程序自己的子目錄：平行跑（pytest-xdist 的各 worker）時不會互相覆寫、也不會讀到別人寫一半的檔；
檔名照呼叫端給的（上傳後畫面顯示的就是這個名字）。
"""
import base64
import os
import tempfile

_PNG_1X1 = ("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==")


def _asset_dir():
    d = os.path.join(tempfile.gettempdir(), "e2e-assets-%d" % os.getpid())
    os.makedirs(d, exist_ok=True)
    return d


def _check_name(name):
    # 只收檔名：含路徑分隔或 .. 會寫到資產目錄外、覆寫別處的檔
    if not name or os.path.basename(name) != name or name in (".", "..") or "/" in name or "\\" in name:
        raise ValueError("只收檔名，不收路徑：%r" % (name,))


def png(name="e2e-upload.png"):
    _check_name(name)
    path = os.path.join(_asset_dir(), name)
    if not os.path.isfile(path):
        with open(path, "wb") as fh:
            fh.write(base64.b64decode(_PNG_1X1))
    return path


def text_file(name="e2e-upload.txt", content="E2E upload\n"):
    _check_name(name)
    path = os.path.join(_asset_dir(), name)
    with open(path, "w", encoding="utf-8", newline="\n") as fh:
        fh.write(content)
    return path
