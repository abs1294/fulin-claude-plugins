"""給人看的截圖（不預設複製；放 tests/e2e/helpers/qa_shot.py）。

**截圖不是證據**：斷言一律打在 DOM／API／DB 上；截圖只給人事後看「當時畫面長怎樣」。
只在 `<前綴>SHOT_DIR` 有設時才存，並在同名 .txt 寫說明；要標示的元素加紅框。
"""
import os
import re

from helpers import env


def shot(page, name, note="", highlight=None):
    out = env.getenv("SHOT_DIR")
    if not out:
        return None
    os.makedirs(out, exist_ok=True)
    safe = re.sub(r"[^A-Za-z0-9_.-]", "_", name)
    if highlight is not None:
        highlight.evaluate("el => { el.style.outline = '3px solid red'; }")
    path = os.path.join(out, safe + ".png")
    page.screenshot(path=path, full_page=True)
    with open(os.path.join(out, safe + ".txt"), "w", encoding="utf-8") as fh:
        fh.write(note + "\n")
    return path
