"""離線驗證：測試碼裡每個 i18n_t("key") 的 key，在該檔對應的譯文檔真的存在。

用法（於 tests/e2e 下）：
    python tools/i18n_key_check.py [folder|all]

## 為什麼需要這支

測試端取譯文的 helper 查無 key 時應該拋錯（靜默回 key 本身會讓定位器悄悄失效，變成 timeout
而非明確錯誤）。但那是 **runtime** 才發生——語法檢查過、pytest --collect-only 也過，只有真的
執行到那一行才炸。這支用另一條判準（key 存不存在）在開跑前兜底。

## 設定（qa-webwright.json 的 i18n 段）

    t_function_names  測試碼取譯文的函式名（預設 ["i18n_t"]）；只認第一個參數是字面字串的呼叫
    key_dirs          [{"path_regex": "...", "dirs": ["譯文目錄", ...]}]：path_regex 對「相對 tests/e2e 的檔路徑」，
                      第一條命中者生效；dirs 可多個（例：同一組的兩個前端各一份），**任一份有該 key 就算過**——
                      逐檔判定屬於哪個前端的線索常不準，誤報會淹掉真問題，所以只抓「每一份都沒有」這種必炸的錯
                      目錄相對 tests/e2e 或絕對路徑；dirs 給空清單＝命中的檔刻意不驗（例：helper 自己的定義檔）
    key_locale        譯文檔名（預設 zh-TW → <dir>/zh-TW.json）

鍵用點號分層（`a.b.c` 對到 {"a":{"b":{"c":"…"}}}），葉節點須是字串。
相鄰字串自動相接（"a." "b"）會接起來驗；後面接 + 或其他運算（"a." + x）＝執行期才知道，算動態、只計數不驗。
docstring 與註解裡的示例不算呼叫。沒有任何 key_dirs 條目命中的檔：列出並 exit 2（設定沒涵蓋＝沒驗，不當成乾淨）。

exit：0＝全部存在；1＝有查無的 key；2＝設定錯、譯文檔讀不到或有檔沒對到任何 key_dirs。
"""
import argparse
import ast
import io
import json
import os
import re
import sys
import tokenize

try:
    from . import qa_config
except ImportError:
    import qa_config

_EXCLUDE_DIRS = ("__pycache__", ".runs", "outputs", "tools", "reports", "_reports", "node_modules")


def _literal_value(tok_string):
    """字面字串的值；f-string 或解不出來回 None（當動態處理）。"""
    prefix = re.match(r"[A-Za-z]*", tok_string).group(0).lower()
    if "f" in prefix:
        return None
    try:
        value = ast.literal_eval(tok_string)
    except (ValueError, SyntaxError):
        return None
    return value if isinstance(value, str) else None   # b"..." 這類不是文字 key，當動態


def find_keys(text, names):
    """回 ([(行號, key)], 動態處數)。只看 tokenize 出來的真呼叫：註解與字串裡的示例不算。"""
    try:
        toks = list(tokenize.generate_tokens(io.StringIO(text).readline))
    except (tokenize.TokenError, IndentationError, SyntaxError):
        return None, 0
    skip = (tokenize.NL, tokenize.NEWLINE, tokenize.COMMENT)

    def next_sig(j):
        while j < len(toks) and toks[j].type in skip:
            j += 1
        return j

    found, dynamic = [], 0
    for i, tk in enumerate(toks):
        if tk.type != tokenize.NAME or tk.string not in names:
            continue
        if i > 0 and toks[i - 1].string in (".", "def"):
            continue   # obj.i18n_t(...)／def i18n_t(...)：不是對 helper 的呼叫
        j = next_sig(i + 1)
        if j >= len(toks) or toks[j].string != "(":
            continue
        j = next_sig(j + 1)
        if j >= len(toks) or toks[j].type != tokenize.STRING:
            dynamic += 1
            continue
        parts = []
        while j < len(toks) and toks[j].type == tokenize.STRING:
            parts.append(toks[j])
            j = next_sig(j + 1)
        end = toks[j].string if j < len(toks) else ""
        vals = [_literal_value(p.string) for p in parts]
        if end not in (")", ",") or any(v is None for v in vals):
            dynamic += 1
            continue
        found.append((parts[0].start[0], "".join(vals)))
    return found, dynamic


def has_key(data, key):
    node = data
    for part in key.split("."):
        if not isinstance(node, dict) or part not in node:
            return False
        node = node[part]
    return isinstance(node, str)


def main(argv=None):
    qa_config.force_utf8_stdio()
    cfg = qa_config.load_or_exit()
    ap = argparse.ArgumentParser(description="i18n key 存在性離線檢查")
    ap.add_argument("folder", nargs="?", default="all")
    args = ap.parse_args(argv)
    i18n = cfg.get("i18n") or {}
    names = set(n for n in i18n.get("t_function_names") or [] if n)
    rules = []
    for i, r in enumerate(i18n.get("key_dirs") or []):
        # 設定寫錯（缺鍵、型別不對、regex 壞）照檔頭承諾回 exit 2 並指出是哪一條，不丟 traceback
        if not isinstance(r, dict) or not isinstance(r.get("path_regex"), str) or \
                not isinstance(r.get("dirs"), list) or not all(isinstance(d, str) for d in r["dirs"]):
            print("[i18n_key_check] 參數檔錯誤：i18n.key_dirs[%d] 要是 {path_regex: str, dirs: [str, ...]}" % i)
            return 2
        try:
            rules.append((re.compile(r["path_regex"]), r["dirs"]))
        except re.error as exc:
            print("[i18n_key_check] 參數檔錯誤：i18n.key_dirs[%d].path_regex 不是合法 regex：%s" % (i, exc))
            return 2
    locale = i18n.get("key_locale") or "zh-TW"
    root = cfg.root
    if not names:
        print("[i18n_key_check] 參數檔 i18n.t_function_names 是空的，沒有要驗的呼叫。")
        return 0
    cache = {}

    def load(d):
        path = d if os.path.isabs(d) else os.path.join(root, d)
        path = os.path.join(path, "%s.json" % locale)
        if path not in cache:
            with open(path, encoding="utf-8-sig") as fh:
                cache[path] = json.load(fh)
        return cache[path]

    target = args.folder.strip("/\\")
    base = root if target in ("all", "", ".") else os.path.join(root, target)
    if not os.path.isdir(base):
        print("找不到資料夾：%s" % base)
        return 2
    missing, unrouted, errors = [], [], []
    checked = dynamic = 0
    for dirpath, dirnames, filenames in os.walk(base):
        dirnames[:] = sorted(d for d in dirnames if d not in _EXCLUDE_DIRS and not d.startswith("."))
        for fn in sorted(filenames):
            if not fn.endswith(".py"):
                continue
            path = os.path.join(dirpath, fn)
            rel = os.path.relpath(path, root).replace("\\", "/")
            try:
                with open(path, encoding="utf-8-sig", errors="replace") as fh:
                    text = fh.read()
            except OSError as exc:
                errors.append("%s（%s）" % (rel, type(exc).__name__))
                continue
            # 呼叫寫法：函式名後可有空白（含 tab）再接括號；只是預篩，真正的判斷在 find_keys 的 tokenize
            if not any(re.search(r"(?<!\w)" + re.escape(n) + r"\s*\(", text) for n in names):
                continue
            found, dyn = find_keys(text, names)
            if found is None:
                errors.append("%s（tokenize 失敗）" % rel)
                continue
            dynamic += dyn
            if not found and not dyn:
                continue
            # 路由先判：只有動態 key 的檔也要對得到 key_dirs——對不到代表設定漏了這個檔（之後改成字面 key 也不會被驗），
            # 不能因為這次剛好沒有字面 key 就當成乾淨
            dirs = next((d for rx, d in rules if rx.search(rel)), None)
            if dirs is None:
                unrouted.append(rel)
                continue
            if not dirs:
                continue   # 該條 dirs 是空清單＝刻意不驗（例：helper 本身的定義檔）
            # 只有動態 key 的檔也先載入譯文檔：檔案遺失或壞掉照樣報錯，不因這次沒有字面 key 就回報成功
            try:
                datas = [load(d) for d in dirs]
            except (OSError, ValueError) as exc:
                print("[i18n_key_check] 譯文檔讀不到（%s 對到 %s）：%s" % (rel, "、".join(dirs), type(exc).__name__))
                return 2
            for line_no, key in found:
                checked += 1
                if not any(has_key(data, key) for data in datas):
                    missing.append(("%s:%d" % (rel, line_no), key, " / ".join(dirs)))
    print("檢查 %d 個字面 key，動態組 key %d 處（無法靜態驗）" % (checked, dynamic))
    rc = 0
    if missing:
        print("\n查無 key %d 處：" % len(missing))
        for loc, key, src in missing:
            print("  %s\n    key=%s  （查 %s）" % (loc, key, src))
        print("QA-TOOL-RESULT: violations")
        rc = 1
    elif not unrouted and not errors:
        print("全部存在")
    if unrouted:
        print("\n[ERROR] %d 個檔用了 %s 但沒有任何 i18n.key_dirs 條目對到（沒驗＝不當成乾淨）：%s"
              % (len(unrouted), "／".join(sorted(names)), "、".join(unrouted[:10]) + ("…" if len(unrouted) > 10 else "")))
        rc = 2
    if errors:
        print("\n[ERROR] 讀不到 %d 個檔：%s" % (len(errors), "、".join(errors[:10])))
        print("QA-TOOL-RESULT: scan-error")
        rc = 2
    return rc


if __name__ == "__main__":
    sys.exit(main())
