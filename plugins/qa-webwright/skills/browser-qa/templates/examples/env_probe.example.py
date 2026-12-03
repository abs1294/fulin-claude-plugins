"""具名環境條件探測（不預設複製；放 tests/e2e/helpers/env_probe.py）。

skip 只允許 B 類（真的環境邊界），而且要**具名條件**、在收集期就決定：
    from helpers.env_probe import reachable
    pytestmark = pytest.mark.skipif(not reachable("https://intranet.example.test/health"),
                                    reason="環境限制：內網服務連不上（VPN 未連）")
探測結果整輪快取一次；探測本身失敗（逾時、DNS）一律當「不可達」。
"""
import urllib.request

_cache = {}


def reachable(url, timeout=3):
    if url not in _cache:
        try:
            with urllib.request.urlopen(url, timeout=timeout) as r:
                _cache[url] = r.status < 500
        except Exception:  # noqa: BLE001 — 任何失敗都是「不可達」
            _cache[url] = False
    return _cache[url]
