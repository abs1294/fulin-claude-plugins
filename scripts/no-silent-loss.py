#!/usr/bin/env python3
"""推 PR 前的防覆寫檢查:比對 base 與 head,任何在 base 定義、head 消失的
function/const/class 名稱都擋下。整檔 snapshot 覆蓋洗掉功能時會在這裡爆。
用法: no-silent-loss.py <repo> <base_ref> <head_ref> [--allow name1,name2]
"""
import re, subprocess, sys

SYMBOL = re.compile(r'(?:function\s+|class\s+)([A-Za-z_$][\w$]{2,})|(?:const|let)\s+([A-Za-z_$][\w$]{2,})\s*=\s*(?:async\s*)?\(')
TEXT = ('.js', '.html', '.md', '.json', '.css')

def git(repo, *a):
    return subprocess.run(['git', '-C', repo, *a], capture_output=True, text=True)

def show(repo, ref, path):
    r = git(repo, 'show', f'{ref}:{path}')
    return r.stdout if r.returncode == 0 else None

def main():
    repo, base, head = sys.argv[1], sys.argv[2], sys.argv[3]
    allow = set()
    if '--allow' in sys.argv:
        allow = set(sys.argv[sys.argv.index('--allow') + 1].split(','))
    files = git(repo, 'diff', '--name-only', base, head).stdout.splitlines()
    problems = []
    for f in files:
        if not f.endswith(TEXT):
            continue
        old, new = show(repo, base, f), show(repo, head, f)
        if old is None:
            continue
        if new is None:
            problems.append(f'{f}: 整檔被刪')
            continue
        sym=lambda t:{a or b for a,b in SYMBOL.findall(t)}
        lost = sorted(sym(old) - sym(new) - allow)
        if lost:
            problems.append(f'{f}: 消失的定義 {", ".join(lost)}')
        # 大檔被整份換掉的徵兆:行數驟減
        lo, ln = old.count("\n"), new.count("\n")
        if lo > 500 and ln < lo * 0.9:
            problems.append(f'{f}: 行數 {lo} -> {ln}（驟減，疑似整檔覆蓋）')
    if problems:
        print('擋下：疑似功能遺失')
        print('\n'.join(problems))
        return 1
    print(f'通過：{len(files)} 個變更檔，無定義消失')
    return 0

if __name__ == '__main__':
    sys.exit(main())
