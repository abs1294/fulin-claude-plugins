"""以指定身分重啟被測服務、用完還原（不預設複製；放 tests/e2e/helpers/identity_swap.py）。

什麼時候要用：被測服務只在「啟動當下」讀一次身分設定（環境變數或設定檔，例：多租戶系統以環境變數決定
「目前是哪一家公司／哪個租戶」）。測試端改 os.environ 傳不過去，要換身分只能用新的環境變數重啟服務。

規則（理由見 knowledge/pitfalls.md「測試身分取決於被測服務『啟動時』讀的參數」）：
- 只重啟**本輪自己起的那一份**服務（port 與執行檔由專案設定），不碰別人的程序；
- 找不到服務執行檔、起不來、健康檢查不過 → 直接 **fail**，不要 skip（skip 會讓「沒驗」看起來像「驗過」）；
- 重啟後向服務查它「實際」的身分，與要求的身分比對，對不上就 fail；
- 用完一律還原成預設身分（module scope fixture 的 teardown），下一支測試不受影響；
  還原後的那一份服務在 pytest 行程結束時收掉（atexit），不留孤兒佔 port。

用法（範例）：
    @pytest.fixture(scope="module")
    def as_other_tenant():
        tid = other_tenant_id()
        with swap_identity({"TENANT_ID": tid}, expected_identity=tid):
            yield

【待填】由 QA 從 repo 推回：SERVICE_CMD（服務的啟動指令，例：已建置好的執行檔路徑與參數）、PORT、HEALTH_PATH、
WHOAMI_PATH（服務回報目前身分的端點）與 IDENTITY_KEY（回應裡代表身分的欄位），出處寫進 tests/Project_Detail/environment.md。
"""
import atexit
import contextlib
import json
import os
import socket
import subprocess
import time
import urllib.request

SERVICE_CMD = []          # 【待填】例：["<repo>/<專案>/bin/Release/<服務>.exe", "--urls", "http://localhost:<port>"]
PORT = 0                  # 【待填】本輪自己起的那一份服務的 port
HEALTH_PATH = "/health"   # 【待填】
WHOAMI_PATH = ""          # 【待填】回報目前身分的端點；沒填時 _verify 直接 fail（沒有這種端點就改寫 _verify）
IDENTITY_KEY = ""         # 【待填】WHOAMI 回應裡代表身分的欄位名
STARTUP_TIMEOUT_S = 90

_proc = None


def _port_open(port):
    with socket.socket() as s:
        s.settimeout(0.5)
        return s.connect_ex(("127.0.0.1", port)) == 0


def _get_json(path):
    with urllib.request.urlopen("http://localhost:%d%s" % (PORT, path), timeout=5) as r:
        return json.loads(r.read().decode("utf-8"))


def _start(extra_env, drop=()):
    global _proc
    if not SERVICE_CMD or not os.path.exists(SERVICE_CMD[0]):
        raise RuntimeError("找不到服務執行檔（SERVICE_CMD 沒填或路徑不存在）：先建置服務；不可 skip")
    env = dict(os.environ)
    # drop：不從測試行程繼承的變數（還原時拿掉切換用的身分變數，否則測試行程剛好設了同名變數就還原不回預設）
    for k in drop:
        env.pop(k, None)
    env.update({k: str(v) for k, v in extra_env.items()})
    _proc = subprocess.Popen(SERVICE_CMD, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    deadline = time.time() + STARTUP_TIMEOUT_S
    while time.time() < deadline:
        if _proc.poll() is not None:
            raise RuntimeError("服務啟動後立刻結束（exit %s）：看服務自己的 log" % _proc.returncode)
        try:
            if _port_open(PORT):
                with urllib.request.urlopen("http://localhost:%d%s" % (PORT, HEALTH_PATH), timeout=5) as r:
                    if r.status < 500:
                        return
        except OSError:
            pass
        time.sleep(1)
    _stop()     # 起了但不健康：收掉，不留著佔 port（還原那次失敗時沒有後續的 _stop 會收它）
    raise RuntimeError("服務 %d 秒內沒通過健康檢查" % STARTUP_TIMEOUT_S)


def _stop():
    global _proc
    if _proc is not None and _proc.poll() is None:
        _proc.terminate()
        try:
            _proc.wait(timeout=20)
        except subprocess.TimeoutExpired:
            _proc.kill()
    _proc = None


# 還原後重啟的那一份也是本工具起的：行程結束時收掉，免得留成孤兒佔著 port，
# 下一輪進來時被「port 已有別的程序在聽」擋下
atexit.register(_stop)


def _verify(want):
    """向服務查它實際的身分，與要求的值比對。沒填對帳端點就直接 fail：沒對帳的切換不能當成切換成功。"""
    if not WHOAMI_PATH or not IDENTITY_KEY:
        raise RuntimeError("WHOAMI_PATH／IDENTITY_KEY 沒填：無法確認服務真的換了身分，不可當成已切換"
                           "（沒有身分端點就改寫本函式，改查一支會依身分回不同資料的 API）")
    got = _get_json(WHOAMI_PATH).get(IDENTITY_KEY)
    if str(got) != str(want):
        raise RuntimeError("服務實際身分 %r 與要求的 %r 不符：整輪不跑" % (got, want))


@contextlib.contextmanager
def swap_identity(identity_env, expected_identity, default_env=None):
    """以 identity_env 重啟服務、對帳 expected_identity；離開時一律以 default_env 重啟還原
    （沒給＝不加任何身分變數，即服務的預設身分）。只動本檔自己起的程序。"""
    if _port_open(PORT) and _proc is None:
        raise RuntimeError("port %d 已有別的程序在聽（不是本工具起的）：不重啟別人的服務，改用自己的 port" % PORT)
    _stop()
    try:
        _start(identity_env)            # 起不來或健康檢查失敗也會進 finally，收掉已起的程序再還原
        _verify(expected_identity)
        yield
    finally:
        _stop()
        _start(default_env or {}, drop=[k for k in identity_env if k not in (default_env or {})])
