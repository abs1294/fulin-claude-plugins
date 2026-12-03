"""baseline.py 計數式（format 2）：讀寫、舊清單格式相容、四道保護同樣成立；清單格式的既有 API 不受影響。"""
import json
import sys

import pytest

from conftest import SKILL

TOOLS = SKILL / "tools"
if str(TOOLS) not in sys.path:
    sys.path.insert(0, str(TOOLS))
import baseline as bl  # noqa: E402


def _write(path, payload):
    path.write_text(json.dumps(payload), encoding="utf-8")
    return str(path)


def test_load_counts_reads_format2_and_legacy(tmp_path):
    p2 = _write(tmp_path / "a.json", {"format": 2, "fingerprints": {"X|a|1": 2, "X|b|1": 1}})
    assert bl.load_counts(p2) == ({"X|a|1": 2, "X|b|1": 1}, False)
    p1 = _write(tmp_path / "b.json", {"fingerprints": ["X|a|1"]})
    assert bl.load_counts(p1) == ({"X|a|1": 1}, True)
    assert bl.load_counts(str(tmp_path / "missing.json")) == (None, False)


def test_list_api_reads_format2_as_set(tmp_path):
    """drift／skip／i18n_locator 走的 load()／load_for_gate() 讀到計數式檔時只取指紋集合（向下相容）。"""
    p2 = _write(tmp_path / "a.json", {"format": 2, "fingerprints": {"X|a|1": 3}})
    assert bl.load(p2) == {"X|a|1"}
    assert bl.load_for_gate(p2) == {"X|a|1"}


@pytest.mark.parametrize("fps", [{"X": "2"}, {"X": -1}, {"X": True}, [1, 2], "x"])
def test_broken_counts_raise(tmp_path, fps):
    p = _write(tmp_path / "a.json", {"fingerprints": fps})
    with pytest.raises(bl.BaselineError):
        bl.load_counts(p)


def test_split_counts_extra_occurrence_is_new():
    rows = [("F|a", "r1"), ("F|a", "r2"), ("F|b", "r3")]
    new, old = bl.split_counts(rows, {"F|a": 1})
    assert old == ["r1"] and new == ["r2", "r3"]
    new, old = bl.split_counts(rows, None)
    assert old == [] and len(new) == 3


def test_write_counts_guards(tmp_path):
    path = str(tmp_path / "b.json")
    rc, msgs = bl.write_counts(path, {"F|a": 2}, "初始")
    assert rc == 0 and json.load(open(path, encoding="utf-8"))["fingerprints"] == {"F|a": 2}
    data = json.load(open(path, encoding="utf-8"))
    assert data["format"] == 2 and data["total"] == 2 and data["why"] == "初始"
    rc, msgs = bl.write_counts(path, {"F|a": 3}, "多寫一處")
    assert rc == 2 and any("登記 2 處 → 現在 3 處" in m for m in msgs)
    rc, msgs = bl.write_counts(path, {"F|a": 3}, "判準改了", allow_raise=True)
    assert rc == 0
    rc, msgs = bl.write_counts(path, {"F|a": 1}, "清掉兩處")
    assert rc == 0 and json.load(open(path, encoding="utf-8"))["prev_count"] == 1
    assert bl.write_counts(path, {}, "")[0] == 2                         # 理由必填
    assert bl.write_counts(path, {}, "x", full_scan=False)[0] == 2       # 部分掃描不得重產


def test_write_counts_converts_legacy_with_current_counts(tmp_path):
    path = _write(tmp_path / "b.json", {"fingerprints": ["F|a"]})
    rc, msgs = bl.write_counts(path, {"F|a": 2}, "轉換")
    assert rc == 0 and any("[轉換]" in m for m in msgs), msgs
    assert json.load(open(path, encoding="utf-8"))["fingerprints"] == {"F|a": 2}


def test_write_counts_refuses_when_old_is_broken(tmp_path):
    path = tmp_path / "b.json"
    path.write_text("{not json", encoding="utf-8")
    rc, msgs = bl.write_counts(str(path), {"F|a": 1}, "x")
    assert rc == 2 and "壞掉" in msgs[0]
    rc, _ = bl.write_counts(str(path), {"F|a": 1}, "整份重建", allow_raise=True)
    assert rc == 0
