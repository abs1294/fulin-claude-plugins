"""遠端站台的副作用預算與攔截（不預設複製；放 tests/e2e/helpers/side_effect_budget.py）。

對共用的遠端測試站跑測試時：
- 會寄信／推播的端點過**滑動窗預算**（跨行程共用一個計數檔，並行的 pytest 也算在同一個額度裡），超過就 abort 那個請求
- 打到 localhost 的請求一律 abort 並計數（遠端站台的頁面不該回打本機，打到了代表設定錯）
- 列在禁用清單的端點直接 abort
用法：context.route("**/*", route_handler)。端點片段與額度換成專案實際的；跑前先確認收件人收斂防線（見 tests/Project_Detail）。
"""
import json
import os
import time

from helpers import env

MAIL_PATHS = ("/notify/send",)          # 會寄信的端點片段
DENY_PATHS = ()                         # 禁用端點片段
WINDOW_S, MAX_IN_WINDOW = 3600, 20
_COUNTER = os.path.join(env.E2E_DIR, ".runs", "side_effect_budget.json")
BLOCKED = {"localhost": 0, "budget": 0, "deny": 0}


def _lock(timeout_s=5.0, stale_s=30.0):
    """<計數檔>.lock 獨占建立當鎖：並行的 pytest 一個一個讀改寫，不會各自讀到舊計數而超出額度。
    鎖檔超過 stale_s 沒動視為持有者已死，刪掉接手；等不到鎖丟例外（寧可這個請求失敗，也不放超額的信出去）。"""
    path = _COUNTER + ".lock"
    deadline = time.time() + timeout_s
    while True:
        try:
            return os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY), path
        except FileExistsError:
            try:
                if time.time() - os.path.getmtime(path) > stale_s:
                    os.remove(path)
                    continue
            except OSError:
                continue
            if time.time() > deadline:
                raise RuntimeError("等不到副作用額度計數檔的鎖：%s" % path)
            time.sleep(0.05)


def _take():
    os.makedirs(os.path.dirname(_COUNTER), exist_ok=True)
    fd, lock = _lock()
    try:
        now = time.time()
        try:
            with open(_COUNTER, encoding="utf-8") as fh:
                stamps = [t for t in json.load(fh) if now - t < WINDOW_S]
        except (OSError, ValueError):
            stamps = []
        if len(stamps) >= MAX_IN_WINDOW:
            return False
        stamps.append(now)
        tmp = "%s.%d.tmp" % (_COUNTER, os.getpid())
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump(stamps, fh)
        os.replace(tmp, _COUNTER)
        return True
    finally:
        os.close(fd)
        try:
            os.remove(lock)
        except OSError:
            pass


def route_handler(route):
    url = route.request.url
    # 本機判斷用 helpers/env 共用的那一個（含 [::1]、127.x、0.0.0.0、*.localhost；子字串比對會漏也會誤判）
    if env.is_local_host(url):
        BLOCKED["localhost"] += 1
        return route.abort()
    if any(p in url for p in DENY_PATHS):
        BLOCKED["deny"] += 1
        return route.abort()
    if any(p in url for p in MAIL_PATHS) and not _take():
        BLOCKED["budget"] += 1
        return route.abort()
    return route.continue_()
