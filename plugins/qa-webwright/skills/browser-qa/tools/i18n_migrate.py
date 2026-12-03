"""把測試碼裡「以顯示文字定位」的寫法，批次改成由 i18n key 推出（切語系也找得到元素）。

用法（於 tests/e2e 下）：
    python tools/i18n_migrate.py --plan                  # 只印會怎麼改，不動檔
    python tools/i18n_migrate.py --apply [--only <路徑片段>]
    python tools/i18n_migrate.py --find "<顯示文字>" --site <站別>   # 子字串型：列出值含該文字的 key 與穩定片段（人工判斷用）

與 i18n_locator_check.py 互補：那支找出切語系會失效的定位器，這支把能確定對應的那些自動改寫。

## 判準

1. **先確定該檔屬於哪一站** → 決定譯文來源。各前端的譯文內容常常分歧，查錯一份會得到「查無」的假結論。
   站別依參數檔 i18n.site_rules 依序比對（path_regex 對相對 tests/e2e 的路徑、content_regex 對檔案內容），
   都不中用 i18n.default_site；仍無站別的檔不改（列出）。
2. **key 要與該站前端實際用到的取交集**（i18n.sites.<站>.src_dir 底下 .vue/.js/.ts 裡 t('key') 出現過的），
   不取反查第一順位——同一段文字常對多個 key，第一順位往往屬別的模組。
3. 再依模組收斂：i18n.module_hints（資料夾名或前綴 → key 須含的關鍵字）優先，其次 i18n.generic_prefixes
   （全站共用前綴，如 action.／label.）；都不中就不猜、留人工。
4. **精確反查抓不到時不硬猜**：值與測試字串不完全相等的（帶插值、值比測試字串長）一律跳過；
   這類用 --find 列出候選與穩定片段，由人工逐處確認。
5. 只改「定位器」，不改斷言（含 assert／expect( 的那行）——斷言在該語系下是正確意圖。
6. 改寫成 `<t 函式>("key")`（i18n.t_function_names 的第一個，預設 i18n_t）；設了 i18n.helper_import 時，
   該行不在檔內就插在模組 docstring 之後。改完必須仍能 ast.parse，否則整檔跳過。

只處理「單一參數就是顯示文字字面值」的寫法：get_by_role(…, name="…")、get_by_text("…")、get_by_placeholder("…")、
has_text="…"、"text=…"、'…:has-text("…")…'（外層與內層引號不同）。已是 f-string、字串含 {} 插值、
或內層引號用反斜線跳脫（"…:has-text(\\"…\\")…"）的一律留人工。
"""
import argparse
import ast
import io
import json
import os
import shutil
import re
import sys
import tokenize
import warnings

try:
    from . import qa_config
except ImportError:
    import qa_config

ASSERT_HINT = re.compile(r"\bassert\b|\bexpect\(")
VUE_KEY_RE = re.compile(r"""\$?\bt\(\s*['"]([A-Za-z][^'"]*)['"]""")
_PLACEHOLDER = re.compile(r"\{[^}]*\}")
_SEPARATORS = "，,。;；"
_EXCLUDE_DIRS = ("__pycache__", ".runs", "outputs", "tools", "helpers", "reports", "_reports", "node_modules")


def stable_fragment(value):
    """取譯文值中不含插值、能拿來做子字串比對的穩定片段：插值前那段 → 分隔符前那段 → 整個值。"""
    m = _PLACEHOLDER.search(value)
    if m:
        head = value[:m.start()].strip()
        if head:
            return head.rstrip(_SEPARATORS + " (（")
        return value[m.end():].strip().lstrip(_SEPARATORS + " )）").strip()
    for sep in _SEPARATORS:
        if sep in value:
            return value.split(sep)[0].strip()
    return value.strip()


def _flatten(node, prefix="", out=None):
    out = {} if out is None else out
    if isinstance(node, dict):
        for k, v in node.items():
            _flatten(v, "%s.%s" % (prefix, k) if prefix else k, out)
    elif isinstance(node, str):
        out.setdefault(node, []).append(prefix)
    return out


_SIMPLE_STMTS = (ast.Expr, ast.Assign, ast.AugAssign, ast.AnnAssign, ast.Return)


def _assert_lines(src):
    """斷言跨到的所有行（0 起算）：assert 陳述，以及含 expect(...) 呼叫的整個陳述。

    逐行看 assert／expect( 只護得到斷言的第一行，跨行寫的斷言後面幾行會被改寫。
    語法樹建不出來、或檔內有單獨的 \\r（語法樹與 split("\\n") 行號對不上）時回空集合，退回逐行判斷。
    """
    if re.search(r"\r(?!\n)", src):
        return set()
    try:
        with warnings.catch_warnings():   # \s 這類舊寫法的 SyntaxWarning 不要混進輸出
            warnings.simplefilter("ignore")
            tree = ast.parse(src)
    except (SyntaxError, ValueError):
        return set()

    def has_expect(node):
        for sub in ast.walk(node):
            if isinstance(sub, ast.Call):
                f = sub.func
                if (isinstance(f, ast.Name) and f.id == "expect") or (
                        isinstance(f, ast.Attribute) and f.attr == "expect"):
                    return True
        return False

    lines = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Assert) or (isinstance(node, _SIMPLE_STMTS) and has_expect(node)):
            lines.update(range(node.lineno - 1, node.end_lineno))
    return lines

_PH = re.compile("\x01(\\d+)\x02")
_FS_START = {getattr(tokenize, n) for n in ("FSTRING_START", "TSTRING_START") if hasattr(tokenize, n)}
_FS_END = {getattr(tokenize, n) for n in ("FSTRING_END", "TSTRING_END") if hasattr(tokenize, n)}


def _mask_noncode(src, inner_hit):
    """把不是程式的地方換成佔位符，回傳 (各行, 佔位符原文)；斷詞失敗回 None，由呼叫端退回不遮。

    註解、單獨成句的字串（docstring）整段遮；其他字串只在「字串裡面」寫著定位器時遮
    （例：'page.get_by_text("儲存")' 這種說明文字），字串本身就是定位器參數的（"text=儲存"）不遮。
    佔位符逐行放、換行不動，行號與語法樹一致。
    """
    if "\x01" in src or "\x02" in src or re.search(r"\r(?!\n)", src):
        return None
    try:
        toks = list(tokenize.generate_tokens(io.StringIO(src).readline))
    except (tokenize.TokenError, SyntaxError, ValueError, SystemError):   # 3.13 遇 NUL 字元丟 SystemError
        return None
    _FS_MIDDLE = getattr(tokenize, "FSTRING_MIDDLE", None)
    units, depth, start, literal = [], 0, None, []
    for t in toks:
        if t.type in _FS_START:
            if depth == 0:
                start, literal = t.start, []
            depth += 1
        elif depth:
            if t.type == _FS_MIDDLE:
                literal.append(t.string)
            elif t.type in _FS_END:
                depth -= 1
                if depth == 0:
                    # f-string 只拿文字部分判斷有沒有寫定位器；插值 {…} 裡是程式碼，照一般程式處理
                    units.append(("fstr", start, t.end, tokenize.STRING, "".join(literal)))
        elif t.type == tokenize.STRING:
            units.append(("str", t.start, t.end, t.type, None))
        elif t.type == tokenize.COMMENT:
            units.append(("comment", t.start, t.end, t.type, None))
        elif t.type != tokenize.NL:
            units.append(("code", t.start, t.end, t.type, None))
    lines = src.split("\n")

    def text_of(a, b):
        if a[0] == b[0]:
            return lines[a[0] - 1][a[1]:b[1]]
        return "\n".join([lines[a[0] - 1][a[1]:]] + lines[a[0]:b[0] - 1] + [lines[b[0] - 1][:b[1]]])

    sig = [u for u in units if u[0] != "comment"]
    pos = {id(u): i for i, u in enumerate(sig)}
    spans = []
    for u in units:
        if u[0] == "comment":
            spans.append(u)
        elif u[0] in ("str", "fstr"):
            i = pos[id(u)]
            prev = sig[i - 1][3] if i else None
            nxt = sig[i + 1][3] if i + 1 < len(sig) else None
            alone = prev in (None, tokenize.NEWLINE, tokenize.INDENT, tokenize.DEDENT) and \
                nxt in (None, tokenize.NEWLINE, tokenize.ENDMARKER)
            if alone or inner_hit(u[4] if u[0] == "fstr" else text_of(u[1], u[2])):
                spans.append(u)
    store, per_row = [], {}
    for _k, (r1, c1), (r2, c2), _t, _lit in spans:
        for r in range(r1, r2 + 1):
            cs = c1 if r == r1 else 0
            ce = c2 if r == r2 else len(lines[r - 1])
            if ce > cs:
                per_row.setdefault(r - 1, []).append((cs, ce))
    for r, segs in per_row.items():
        line = lines[r]
        for cs, ce in sorted(segs, reverse=True):
            store.append(line[cs:ce])
            line = line[:cs] + "\x01%d\x02" % (len(store) - 1) + line[ce:]
        lines[r] = line
    return lines, store


def _unmask(line, store):
    return _PH.sub(lambda m: store[int(m.group(1))], line) if store else line


def _module_imports(body):
    """模組層的 import 陳述（含頂層 if／try 區塊裡的）；函式、類別裡的 import 對模組層名稱無效，不算。"""
    for node in body:
        if isinstance(node, (ast.Import, ast.ImportFrom)):
            yield node
        elif isinstance(node, (ast.If, ast.Try)):
            for part in (node.body, node.orelse, getattr(node, "finalbody", []),
                         [s for h in getattr(node, "handlers", []) for s in h.body]):
                for sub in _module_imports(part):
                    yield sub


def _has_import(src, imp):
    """src 是否已經真的 import 了 imp 那句（比語法樹，不比子字串：註解、docstring 裡提到同一句不算）。"""
    try:
        want = [ast.dump(n) for n in ast.parse(imp).body]
    except SyntaxError:
        want = None
    try:
        have = {ast.dump(n) for n in _module_imports(ast.parse(src).body)}
    except SyntaxError:
        have = None
    if want is None or have is None:
        return any(line.strip() == imp.strip() for line in src.splitlines())
    return bool(want) and all(w in have for w in want)


class Migrator(object):
    def __init__(self, cfg):
        self.cfg = cfg
        self.i18n = cfg.get("i18n") or {}
        self.root = cfg.root
        self.locale = self.i18n.get("key_locale") or "zh-TW"
        names = [n for n in self.i18n.get("t_function_names") or [] if n]
        self.tname = names[0] if names else "i18n_t"
        self.rules = [(re.compile(r["path_regex"]) if r.get("path_regex") else None,
                       re.compile(r["content_regex"]) if r.get("content_regex") else None, r["site"])
                      for r in self.i18n.get("site_rules") or []]
        self.hints = {k: v for k, v in (self.i18n.get("module_hints") or {}).items() if not k.startswith("_")}
        self.generic = tuple(p for p in self.i18n.get("generic_prefixes") or [] if p)
        c = self.i18n.get("script_class") or "一-鿿"
        self.patterns = [
            re.compile(r'(get_by_role\(\s*["\'][a-z]+["\']\s*,\s*name\s*=\s*)(["\'])([^"\'{}]*[%s][^"\'{}]*)\2' % c),
            re.compile(r'(get_by_text\(\s*)(["\'])([^"\'{}]*[%s][^"\'{}]*)\2' % c),
            re.compile(r'(get_by_placeholder\(\s*)(["\'])([^"\'{}]*[%s][^"\'{}]*)\2' % c),
            re.compile(r'(has_text\s*=\s*)(["\'])([^"\'{}]*[%s][^"\'{}]*)\2' % c),
        ]
        self.css_text = re.compile(r"""(?<![f\w])(["'])text=([^"'{}]*[%s][^"'{}]*)\1""" % c)
        self.css_has = re.compile(r"""(?<![f\w])(["'])([^"'{}]*:has-text\()(["'])([^"'{}]*[%s][^"'{}]*)\3(\)[^"'{}]*)\1"""
                                  % c)
        self._sites = {}

    def _inner_hit(self, text):
        """字串內文是否寫著定位器（說明文字裡的範例）；整串就是 "text=…" 這類定位器參數的不算。"""
        if any(p.search(text) for p in self.patterns):
            return True
        return any(m.start() != 0 or m.end() != len(text)
                   for rx in (self.css_text, self.css_has) for m in rx.finditer(text))

    def _path(self, p):
        return p if os.path.isabs(p) else os.path.join(self.root, p)

    def site_data(self, site):
        """(值 → [key], 該站前端實際用到的 key 集合或 None＝沒設 src_dir 不取交集)。"""
        if site in self._sites:
            return self._sites[site]
        spec = (self.i18n.get("sites") or {}).get(site) or {}
        flat, used = {}, None
        lang = os.path.join(self._path(spec.get("lang_dir") or ""), "%s.json" % self.locale)
        if spec.get("lang_dir") and os.path.isfile(lang):
            with io.open(lang, encoding="utf-8-sig") as fh:
                flat = _flatten(json.load(fh))
        if spec.get("src_dir"):
            used = set()
            for dirpath, dirnames, files in os.walk(self._path(spec["src_dir"])):
                dirnames[:] = [d for d in dirnames if d not in ("node_modules", "dist") and not d.startswith(".")]
                for f in files:
                    if f.endswith((".vue", ".js", ".ts")):
                        try:
                            with io.open(os.path.join(dirpath, f), encoding="utf-8", errors="replace") as fh:
                                used |= set(VUE_KEY_RE.findall(fh.read()))
                        except OSError:
                            pass
        self._sites[site] = (flat, used)
        return self._sites[site]

    def site_of(self, rel, src):
        for prx, crx, site in self.rules:
            if (prx is None or prx.search(rel)) and (crx is None or crx.search(src)):
                return site
        return self.i18n.get("default_site")

    def module_hints(self, module):
        hints = self.hints.get(module)
        if hints is None and module:
            for name, hs in self.hints.items():
                if module.startswith(name) or name in module:
                    return hs
        return hints or ()

    def resolve(self, term, site, module):
        """該站實際使用、且值與 term 完全相等的 key：同模組 > 全站共用前綴 > 放棄（不猜）。"""
        flat, used = self.site_data(site)
        cands = [k for k in flat.get(term, []) if used is None or k in used]
        if not cands:
            return None
        hints = self.module_hints(module)
        for k in cands:
            if any(h.lower() in k.lower() for h in hints):
                return k
        for k in cands:
            if self.generic and k.startswith(self.generic):
                return k
        return None

    def process(self, path, apply_changes):
        rel = os.path.relpath(path, self.root).replace("\\", "/")
        try:
            with io.open(path, encoding="utf-8", newline="") as fh:
                src = fh.read()
        except UnicodeDecodeError:
            # 非 UTF-8（例：宣告 coding: cp950 的舊檔）以替換字元讀進來再寫回，原本的中文會永久變成亂碼
            return -1, "非 UTF-8 編碼，整檔跳過（改寫會毀損原檔；轉成 UTF-8 後再跑）", []
        site = self.site_of(rel, src)
        if not site:
            return 0, None, []
        module = rel.split("/")[0]
        changes = []
        out_lines = []
        t = self.tname
        guarded = _assert_lines(src)
        masked = _mask_noncode(src, self._inner_hit)
        lines, store = masked if masked else (src.split("\n"), [])
        for n, line in enumerate(lines):
            if n in guarded or ASSERT_HINT.search(line):
                out_lines.append(_unmask(line, store))
                continue
            new = line
            for pat in self.patterns:
                def sub(m):
                    key = self.resolve(m.group(3), site, module)
                    if not key:
                        return m.group(0)
                    changes.append((m.group(3), key))
                    # 沿用原字串的引號：寫在 f"…" 裡的 '儲存' 改寫後還在同一個 f-string 裡，換成另一種引號在 3.12 以前是語法錯誤
                    return '%s%s(%s%s%s)' % (m.group(1), t, m.group(2), key, m.group(2))
                new = pat.sub(sub, new)

            def sub_text(m):
                q, term = m.group(1), m.group(2)
                key = self.resolve(term, site, module)
                if not key:
                    return m.group(0)
                iq = "'" if q == '"' else '"'
                changes.append((term, key))
                return "f%stext={%s(%s%s%s)}%s" % (q, t, iq, key, iq, q)

            def sub_has(m):
                q, prefix, iq, term, suffix = m.groups()
                key = self.resolve(term, site, module)
                if not key:
                    return m.group(0)
                kq = "'" if q == '"' else '"'
                changes.append((term, key))
                return "f%s%s%s{%s(%s%s%s)}%s%s%s" % (q, prefix, iq, t, kq, key, kq, iq, suffix, q)
            new = self.css_text.sub(sub_text, new)
            new = self.css_has.sub(sub_has, new)
            out_lines.append(_unmask(new, store))
        if not changes:
            return 0, site, []
        new_src = "\n".join(out_lines)
        imp = self.i18n.get("helper_import")
        if imp and not _has_import(new_src, imp):
            nl = "\r\n" if "\r\n" in src else "\n"
            # 插入點：模組 docstring 與 from __future__ import 之後（future import 必須在檔案最前面，插在它前面會編譯失敗）
            try:
                tree = ast.parse(new_src)
                at, k = 0, 0
                if tree.body and isinstance(tree.body[0], ast.Expr) and ast.get_docstring(tree):
                    at, k = tree.body[0].end_lineno, 1
                while k < len(tree.body) and isinstance(tree.body[k], ast.ImportFrom) and tree.body[k].module == "__future__":
                    at, k = tree.body[k].end_lineno, k + 1
            except SyntaxError:
                at = 0
            lines = new_src.split("\n")
            lines.insert(at, imp + ("\r" if nl == "\r\n" else ""))
            new_src = "\n".join(lines)
        try:
            ast.parse(new_src)
        except SyntaxError as exc:
            return -1, "%s（改寫後語法錯，整檔跳過：%s）" % (site, exc.msg), []
        if apply_changes:
            # 先寫同目錄暫存檔再 os.replace：寫到一半失敗（磁碟滿、中斷）不會留下截斷的測試檔
            tmp = os.path.join(os.path.dirname(path) or ".", ".%s.tmp-%d" % (os.path.basename(path), os.getpid()))
            try:
                with io.open(tmp, "w", encoding="utf-8", newline="") as fh:
                    fh.write(new_src)
                if os.name != "nt" and os.path.exists(path):
                    # 沿用原檔權限：暫存檔是依 umask 新建的（Windows 只有唯讀旗標可帶，帶了反而刪不掉失敗留下的暫存檔，故不做），直接換過去會讓唯讀、僅限本人讀或可執行的檔改成預設權限
                    shutil.copymode(path, tmp)
                os.replace(tmp, path)
            finally:
                if os.path.exists(tmp):
                    os.remove(tmp)
        return len(changes), site, changes


def find_substring_keys(mig, term, site, limit=5):
    """值包含 term 的 key（完全相等者排前面）：[(key, value, 穩定片段)]。"""
    flat, _used = mig.site_data(site)
    hits = [(k, v, stable_fragment(v)) for v, ks in flat.items() if term in v for k in ks]
    hits.sort(key=lambda h: (h[1] != term, len(h[1]), h[0]))
    return hits[:limit]


def main(argv=None):
    qa_config.force_utf8_stdio()
    cfg = qa_config.load_or_exit()
    ap = argparse.ArgumentParser(description="顯示文字定位器 → i18n key 批次改寫")
    ap.add_argument("--apply", action="store_true")
    ap.add_argument("--plan", action="store_true")
    ap.add_argument("--only", default=None, help="只處理路徑含此片段的檔")
    ap.add_argument("--find", default=None, help="列出值含此文字的 key 與穩定片段（不改檔）")
    ap.add_argument("--site", default=None)
    args = ap.parse_args(argv)
    mig = Migrator(cfg)
    if not (mig.i18n.get("sites") or {}):
        print("[i18n_migrate] 參數檔 i18n.sites 沒設：不知道各站的譯文在哪，無從改寫。")
        return 2
    if args.find:
        site = args.site or mig.i18n.get("default_site")
        if not site or site not in mig.i18n["sites"]:
            print("[i18n_migrate] --find 要帶 --site（可用：%s）" % "、".join(sorted(mig.i18n["sites"])))
            return 2
        for key, value, frag in find_substring_keys(mig, args.find, site):
            print("  %-50s %s  → 片段「%s」" % (key, value, frag))
        return 0
    if not (args.apply or args.plan):
        print("要 --plan、--apply 或 --find")
        return 2
    targets = []
    linked = []
    real_root = os.path.normcase(os.path.realpath(cfg.root))
    for dirpath, dirnames, files in os.walk(cfg.root):
        dirnames[:] = sorted(d for d in dirnames if d not in _EXCLUDE_DIRS and not d.startswith("."))
        for f in sorted(files):
            if f.endswith(".py"):
                p = os.path.join(dirpath, f)
                rel = os.path.relpath(p, cfg.root).replace("\\", "/")
                if args.only and args.only not in rel:
                    continue
                # 原地改寫會跟著 symlink 寫到連結目標：連結檔、或實際位置不在 tests/e2e 底下的檔一律不碰
                real = os.path.normcase(os.path.realpath(p))
                if os.path.islink(p) or not real.startswith(real_root + os.sep):
                    linked.append(rel)
                    continue
                targets.append(p)
    if linked:
        print("略過 %d 個連結檔（實際位置不在測試目錄、或本身是 symlink，不改寫）：%s" % (len(linked), "、".join(linked)))
    total = touched = 0
    no_site = []
    for p in targets:
        n, site, _ch = mig.process(p, args.apply)
        rel = os.path.relpath(p, cfg.root).replace("\\", "/")
        if site is None:
            no_site.append(rel)
        elif n > 0:
            total += n
            touched += 1
            print("  %-66s %3d 處  [%s]" % (rel, n, site))
        elif n < 0:
            print("  %-66s 跳過  %s" % (rel, site))
    print("\n%s：%d 個檔、共 %d 處" % ("已改" if args.apply else "可改（--plan 未動檔）", touched, total))
    if no_site:
        print("站別不明而未處理 %d 個檔（i18n.site_rules／default_site 沒涵蓋）" % len(no_site))
    return 0


if __name__ == "__main__":
    sys.exit(main())
