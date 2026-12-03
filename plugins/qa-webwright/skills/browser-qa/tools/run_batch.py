"""批次 runner：照清單逐目錄跑 pytest，junit XML 當事實來源；可續跑、每目錄前探針、被環境閘中止就停。

用法（於 tests/e2e 下）：
    python tools/run_batch.py <清單檔> [--out-dir DIR] [--env-file 環境檔.sh] [--deadline "YYYY-MM-DD HH:MM:SS"]
                              [--max-parallel N] [--rerun]

清單檔（# 開頭為註解）：
    一般模式：每行「<資料夾或 pytest 目標> par|seq [KEY=VALUE ...]」——par＝帶 `-n <batch.par_xdist>`，
              seq＝帶 `-p no:xdist`（pytest.ini 若預設 -n，序列目錄才不會被偷偷並行）；KEY=VALUE 只套用在該行
    --rerun： 每行「<label>|<pytest 目標…>」（目標以空白分隔，可為資料夾、檔案或 nodeid），一律 `-p no:xdist`；
              用於收尾時把被並行／殘留污染的目錄或單檔一個一個重跑
    兩種模式的名稱（資料夾／label）在同一份清單內不可重複：結果檔與續跑以名稱區分

輸出（--out-dir 預設 reports/batch/<YYYY-MM-DD>，相對 tests/e2e）：
    <名>.xml／.log／.cases.json（每支 case 的狀態與訊息，訊息截 300 字）
    summary.jsonl（--rerun 為 rerun_summary.jsonl）：每完成一項追加一行；**續跑時已在其中的項目略過**
    STATUS.json：state＝RUNNING／WAITING_PROBE／ABORTED_PROBE／STOPPED_GATE／STOPPED_DEADLINE／DONE，含進度與事件紀錄
    NOT_RUN.txt：截止時刻到了還沒開跑的項目

行為（參數檔 batch.*）：
    - 每項開跑前跑 batch.probe_command（exit 0＝通過；空＝不探）。不通就每 probe_wait_s 秒重探，
      最多 probe_max_wait_s 秒，期間寫 WAITING_PROBE；逾時整輪中止（ABORTED_PROBE，exit 3）。
      探針用子行程跑：被探的對象常在行程內有快取，同一行程重查會拿到舊答案。
    - 輸出命中 batch.gate_markers（regex）任一＝被環境閘中止：再跑下去全是假結果，停止後續項目（STOPPED_GATE，exit 4）。
    - 單項逾時 batch.dir_timeout_s 秒（記 rc=-9、照樣寫摘要）。
    - --deadline 之後不再開新項目，手上的跑完就收尾（STOPPED_DEADLINE，未開跑的寫進 NOT_RUN.txt）。
    - --max-parallel N（預設 1）：par 項目最多 N 個同時跑；seq 項目等手上全部跑完才開、跑時不開別的。
    - 環境檔只認 `export K=V`／`export K="V"`／`export K='V'`／`unset K` 四種行；batch.pytest_args 與
      probe_command 裡的 ${VAR} 以（環境檔套用後的）環境變數展開。

exit：0＝全部跑完（不論測試紅綠，紅綠看摘要）；2＝參數錯；3＝探針等不到；4＝被環境閘中止；5＝截止時刻到。
"""
import argparse
import hashlib
import hmac
import io
import json
import os
import re
import subprocess
import sys
import time
import xml.etree.ElementTree as ET
from datetime import date
from urllib.parse import quote

try:
    from . import qa_config
    from . import env_gates
except ImportError:
    import qa_config
    import env_gates


def _masked_extra(extra):
    """寫進 summary.jsonl 的清單額外變數：值照命令列同一套規則遮罩（名稱像 token／密碼的值、網址內嵌帳密）。"""
    out = {}
    for k, v in (extra or {}).items():
        out[k] = env_gates.mask_command_line("%s=%s" % (k, v)).split("=", 1)[1]
    return out

KEYS = ("passed", "failed", "error", "xfail", "skip")
_EXPORT_RE = re.compile(r"""^export\s+([A-Za-z_][A-Za-z0-9_]*)=(?:"([^"]*)"|'([^']*)'|(\S*))$""")
_UNSET_RE = re.compile(r"^unset\s+([A-Za-z_][A-Za-z0-9_]*)$")
_VAR_RE = re.compile(r"\$\{([A-Za-z_][A-Za-z0-9_]*)\}")


def now():
    return time.strftime("%Y-%m-%d %H:%M:%S")


def load_env(path, base=None):
    env = dict(os.environ if base is None else base)
    if not path:
        return env
    with io.open(path, encoding="utf-8-sig") as fh:
        for line in fh:
            line = line.strip()
            if not line or line.startswith("#"):
                continue
            m = _EXPORT_RE.match(line)
            if m:
                env[m.group(1)] = next(g for g in m.groups()[1:] if g is not None)
                continue
            m = _UNSET_RE.match(line)
            if m:
                env.pop(m.group(1), None)
    return env


def expand(args, env):
    """${VAR} → 環境變數值；變數沒設 → 回報缺哪個（不默默換成空字串）。"""
    out, missing = [], []
    for a in args:
        def sub(m):
            v = env.get(m.group(1))
            if v is None:
                missing.append(m.group(1))
                return ""
            return v
        out.append(_VAR_RE.sub(sub, a))
    return out, missing


def parse_plan(path, rerun):
    plan = []
    with io.open(path, encoding="utf-8-sig") as fh:
        for n, line in enumerate(fh, 1):
            line = line.strip()
            if not line or line.startswith("#"):
                continue
            if rerun:
                if "|" not in line:
                    raise ValueError("第 %d 行不是「label|目標…」：%s" % (n, line))
                label, targets = line.split("|", 1)
                if not label.strip() or not targets.split():
                    raise ValueError("第 %d 行缺 label 或目標：%s" % (n, line))
                plan.append({"name": label.strip(), "targets": targets.split(), "mode": "seq", "extra": {}})
                continue
            parts = line.split()
            if len(parts) < 2 or parts[1] not in ("par", "seq"):
                raise ValueError("第 %d 行不是「資料夾 par|seq [K=V…]」：%s" % (n, line))
            extra = {}
            for kv in parts[2:]:
                if "=" not in kv:
                    raise ValueError("第 %d 行的額外環境變數要寫成 K=V：%s" % (n, kv))
                k, v = kv.split("=", 1)
                extra[k] = v
            plan.append({"name": parts[0], "targets": [parts[0]], "mode": parts[1], "extra": extra})
    # 結果檔（xml／log）與續跑都以名稱為鍵：同名兩行會互蓋、續跑時第二行被當成已跑過，直接擋下。
    # 不分大小寫比：Windows／macOS 的檔名不分大小寫，Orders 與 orders 寫的是同一個結果檔
    seen = {}
    for item in plan:
        key = safe_name(item["name"]).lower()
        if key in seen:
            raise ValueError("「%s」在清單裡出現兩次（與「%s」同名）：結果檔與續跑以名稱區分，"
                             "同一資料夾要用不同環境各跑一次請分成兩份清單、各用不同的 --out-dir" % (item["name"], seen[key]))
        seen[key] = item["name"]
    return plan


def _resume_key():
    """續跑簽章用的本機金鑰（~/.qa-webwright/resume.key）；沒有就產生一把，讀寫不了回 None。
    以 O_EXCL 建檔且建立當下就是 0600：不會有其他使用者讀得到的空窗，兩支同時第一次執行時
    後到的那支讀先建好的那把，不會互蓋。空檔（上次寫到一半）刪掉重建。"""
    path = os.path.join(os.path.expanduser("~"), ".qa-webwright", "resume.key")
    for attempt in range(3):
        try:
            with io.open(path, "rb") as fh:
                key = fh.read()
            if key:
                return key
            if attempt == 1:
                os.remove(path)
        except FileNotFoundError:
            pass
        except OSError:
            return None
        try:
            os.makedirs(os.path.dirname(path), exist_ok=True)
            fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_BINARY", 0), 0o600)
        except FileExistsError:
            time.sleep(0.05)
            continue
        except OSError:
            return None
        key = os.urandom(32)
        try:
            with os.fdopen(fd, "wb") as fh:
                fh.write(key)
        except OSError:
            return None
        return key
    return None


def safe_name(name):
    s = quote(name.strip("/\\").replace("\\", "/") or ".", safe="")
    return "%2E" if s == "." else s


def cases_from_junit(xml_path):
    if not os.path.exists(xml_path):
        return None
    try:
        root = ET.parse(xml_path).getroot()
    except ET.ParseError:
        return None
    c = dict.fromkeys(KEYS, 0)
    cases = []
    for tc in root.iter("testcase"):
        kids = {child.tag: child for child in tc}
        status, msg = "passed", ""
        if "error" in kids:
            status, msg = "error", kids["error"].get("message") or ""
        elif "failure" in kids:
            status, msg = "failed", kids["failure"].get("message") or ""
        elif "skipped" in kids:
            sk = kids["skipped"]
            msg = sk.get("message") or ""
            status = "xfail" if "xfail" in ((sk.get("type") or "") + " " + msg).lower() else "skip"
        c[status] += 1
        cases.append({"classname": tc.get("classname"), "name": tc.get("name"), "status": status,
                      "message": msg[:300]})
    return c, cases


def write_json(path, obj):
    tmp = path + ".tmp"
    with io.open(tmp, "w", encoding="utf-8", newline="") as fh:
        json.dump(obj, fh, ensure_ascii=False, indent=1)
    os.replace(tmp, path)


class Runner(object):
    def __init__(self, cfg, args, env):
        self.cfg = cfg
        self.bc = cfg.get("batch") or {}
        self.args = args
        self.env = env
        self.root = cfg.root
        self.out = args.out_dir
        self.status_path = os.path.join(self.out, "STATUS.json")
        self.summary_path = os.path.join(self.out, "rerun_summary.jsonl" if args.rerun else "summary.jsonl")
        self.markers = [re.compile(p) for p in self.bc.get("gate_markers") or [] if p]
        self.status = {}

    # ---- 狀態 ----
    def log(self, msg):
        # 訊息可能夾帶探針輸出的最後一行（網址、token）：寫進 status.json 前照命令列同一套規則遮罩
        self.status.setdefault("log", []).append("%s %s" % (now(), env_gates.mask_command_line(str(msg))))
        self.save()

    def save(self):
        write_json(self.status_path, self.status)

    def extra_sig(self, extra):
        """額外變數原值的簽章：summary 只寫遮罩後的值，換了 token／密碼遮罩後仍相同，靠它分辨。
        以這台機器的金鑰做 HMAC：金鑰放使用者家目錄（~/.qa-webwright/resume.key，第一次用時產生），不放在輸出目錄，
        報告被分享出去時拿不到金鑰，就無法拿常見密碼離線比對簽章。
        金鑰讀寫不了（家目錄唯讀、路徑被佔用）回 None：這一筆不記簽章、比對時只比遮罩值，不中斷整批。"""
        key = _resume_key()
        if key is None:
            return None
        body = json.dumps(sorted((extra or {}).items()), ensure_ascii=False).encode("utf-8")
        return hmac.new(key, body, hashlib.sha256).hexdigest()

    def done_records(self):
        """輸出目錄裡已跑完的項目：名稱（小寫）→ (原名稱, 目標, 額外變數（遮罩後）, 原值簽章, 執行模式)。"""
        key = "label" if self.args.rerun else "folder"
        done = {}
        if os.path.exists(self.summary_path):
            with io.open(self.summary_path, encoding="utf-8") as fh:
                for ln in fh:
                    try:
                        rec = json.loads(ln)
                        # 鍵與結果檔名同一套（safe_name、不分大小寫）：orders/ 與 orders 寫的是同一個結果檔
                        done[safe_name(str(rec[key])).lower()] = (rec[key], rec.get("targets"), rec.get("extra") or {},
                                                       rec.get("extra_sig"), rec.get("mode"))
                    except (ValueError, KeyError, TypeError, AttributeError):
                        pass
        return done

    def done_keys(self):
        return set(self.done_records())

    def resume_conflicts(self, plan):
        """續跑只認名稱：同一個輸出目錄裡已有同名（不分大小寫：大小寫不分的檔案系統上是同一個結果檔）、
        但名稱寫法、目標、執行模式（par／seq）或額外變數（含被遮罩的原值）不同的紀錄（例：另一份清單以別的環境或身分跑過），
        照名稱略過會把這一份當成已跑過、結果檔也會互蓋 → 列出來，由呼叫端要求換輸出目錄。"""
        done = self.done_records()
        out = []
        for it in plan:
            rec = done.get(safe_name(it["name"]).lower())
            if rec is None:
                continue
            name, targets, masked, sig, mode = rec
            if (name, targets, masked, mode) != (it["name"], it["targets"], _masked_extra(it["extra"]), it["mode"]):
                out.append(it["name"])
            elif sig is not None:
                now_sig = self.extra_sig(it["extra"])
                if now_sig is not None and now_sig != sig:
                    out.append(it["name"])
        return out

    # ---- 探針 ----
    def probe_ok(self, extra=None):
        """extra：下一項那一行的 KEY=VALUE。探針要用該項實際會跑的環境檢查（各行指到不同目標時才不會探錯對象）。"""
        cmd = list(self.bc.get("probe_command") or [])
        if not cmd:
            return True, ""
        penv = dict(self.env)
        penv.update(extra or {})
        cmd, missing = expand(cmd, penv)
        if missing:
            return False, "probe_command 用到未設定的環境變數：%s" % "、".join(missing)
        if cmd[0].endswith(".py"):
            cmd = [sys.executable] + cmd
        try:
            p = subprocess.run(cmd, cwd=self.root, env=penv, capture_output=True, text=True,
                               encoding="utf-8", errors="replace", timeout=120)
        except (OSError, subprocess.TimeoutExpired) as exc:
            return False, "探針執行失敗：%s" % type(exc).__name__
        tail = ((p.stdout or "") + (p.stderr or "")).strip().splitlines()[-1:] or [""]
        return p.returncode == 0, "exit %d %s" % (p.returncode, tail[0][:200])

    def wait_probe(self, name, check=None, extra=None):
        """等探針通過（以下一項的環境 extra 探）。回 True＝可以開下一項；3＝等探針超過上限；其他整數＝check() 回的結束碼。
        check：每次探測前後都呼叫（收手上已結束的平行項目、看截止時間），回結束碼就不再等、也不開下一項。"""
        # 間隔要是正數：負數會讓累計等待不增反減、永遠到不了上限（0 視同沒設，用預設 60）
        wait_s = max(0.05, float(self.bc.get("probe_wait_s") or 60))
        max_s = max(0.0, float(self.bc.get("probe_max_wait_s") or 21600))
        # 等待上限量的是實際經過的時間（含每次探測本身花的時間，探針逾時最多 120 秒），不是只加總 sleep
        t0 = None
        since = None
        while True:
            stop = check() if check else None
            if stop:
                return stop
            t_probe = time.monotonic()
            ok, why = self.probe_ok(extra)
            if ok:
                stop = check() if check else None   # 探測本身要花時間，期間手上的項目可能已結束
                if stop:
                    return stop
                if since is not None:
                    self.status.update({"state": "RUNNING", "waiting_since": None})
                    self.log("探針恢復，繼續")
                return True
            if since is None:
                since = now()
                t0 = t_probe   # 從第一次失敗那次探測的開始算起（那次探測本身可能就耗掉 120 秒）
                self.status.update({"state": "WAITING_PROBE", "waiting_since": since})
                self.log("探針失敗（%s），在 %s 前暫停等待" % (why, name))
            left = max_s - (time.monotonic() - t0)
            if left <= 0:
                # 探測本身可能耗掉 120 秒：期間到了截止時間或手上的平行項目已結束，以那個結果收場，不記成探針逾時
                stop = check() if check else None
                if stop:
                    return stop
                self.status["state"] = "ABORTED_PROBE"
                self.log("等探針超過 %d 秒，整輪中止" % max_s)
                return 3
            time.sleep(min(wait_s, left))

    # ---- 執行 ----
    def start(self, item):
        name = safe_name(item["name"])
        xml_path = os.path.join(self.out, name + ".xml")
        if os.path.exists(xml_path):
            os.remove(xml_path)
        run_env = dict(self.env)
        run_env.update(item["extra"])
        run_env["PYTHONIOENCODING"] = "utf-8"
        extra_args, missing = expand(self.bc.get("pytest_args") or [], run_env)
        if missing:
            raise SystemExit("[run_batch] batch.pytest_args 用到未設定的環境變數：%s" % "、".join(missing))
        args = [sys.executable, "-m", "pytest"] + item["targets"] + ["-q", "--no-header", "--junitxml", xml_path]
        if item["mode"] == "par" and int(self.bc.get("par_xdist") or 0) > 0:
            args += ["-n", str(int(self.bc["par_xdist"]))]
        else:
            args += ["-p", "no:xdist"]
        args += extra_args
        logf = io.open(os.path.join(self.out, name + ".log"), "w", encoding="utf-8", newline="")
        proc = subprocess.Popen(args, cwd=self.root, env=run_env, stdout=logf, stderr=subprocess.STDOUT)
        return {"item": item, "name": name, "xml": xml_path, "proc": proc, "logf": logf, "t0": time.time()}

    def finish(self, job, timed_out=False):
        job["logf"].close()
        item = job["item"]
        rc = -9 if timed_out else job["proc"].returncode
        log_path = os.path.join(self.out, job["name"] + ".log")
        with io.open(log_path, encoding="utf-8", errors="replace") as fh:
            out = fh.read()
        if timed_out:
            with io.open(log_path, "a", encoding="utf-8", newline="") as fh:
                fh.write("\nTIMEOUT %ds\n" % float(self.bc.get("dir_timeout_s") or 7200))
        parsed = cases_from_junit(job["xml"])
        c, cases = parsed if parsed else (dict.fromkeys(KEYS, 0), [])
        aborted = any(m.search(out) for m in self.markers)
        rec = {("label" if self.args.rerun else "folder"): item["name"], "targets": item["targets"],
               "mode": item["mode"], "extra": _masked_extra(item["extra"]), "extra_sig": self.extra_sig(item["extra"]),
               "rc": rc,
               "duration_s": round(time.time() - job["t0"], 1), "total": sum(c.values()),
               "junit_ok": parsed is not None, "aborted_by_gate": aborted, "finished": now()}
        rec.update(c)
        write_json(os.path.join(self.out, job["name"] + ".cases.json"), cases)
        with io.open(self.summary_path, "a", encoding="utf-8", newline="") as fh:
            fh.write(json.dumps(rec, ensure_ascii=False) + "\n")
        self.status["done"] = self.status.get("done", 0) + 1
        self.log("%s rc=%s %ss pass=%d fail=%d err=%d skip=%d xfail=%d%s" % (
            item["name"], rc, rec["duration_s"], c["passed"], c["failed"], c["error"], c["skip"], c["xfail"],
            " ⚠ABORTED_BY_GATE" if aborted else ""))
        return aborted

    def poll(self, running, block):
        """回 (仍在跑的 jobs, 是否有任何一項被環境閘中止)。block＝等到至少一項結束。"""
        limit = float(self.bc.get("dir_timeout_s") or 7200)
        aborted = False
        while True:
            still = []
            for job in running:
                rc = job["proc"].poll()
                if rc is None and time.time() - job["t0"] > limit:
                    job["proc"].kill()
                    job["proc"].wait()
                    aborted = self.finish(job, timed_out=True) or aborted
                elif rc is None:
                    still.append(job)
                else:
                    aborted = self.finish(job) or aborted
            if not block or len(still) < len(running) or not still:
                return still, aborted
            running = still
            time.sleep(1)

    def run(self, plan):
        done = self.done_keys()
        todo = [it for it in plan if safe_name(it["name"]).lower() not in done]
        self.status = {"state": "RUNNING", "started": now(), "deadline": self.args.deadline, "total": len(plan),
                       "done": len(plan) - len(todo), "current": [], "waiting_since": None, "log": []}
        self.save()
        deadline = time.mktime(time.strptime(self.args.deadline, "%Y-%m-%d %H:%M:%S")) if self.args.deadline else None
        max_par = max(1, int(self.args.max_parallel or 1))
        running = []
        rc_final = 0
        pending = list(todo)
        while pending:
            item = pending[0]
            if deadline is not None and time.time() >= deadline:
                rc_final = 5
                break
            # seq 項目：等手上全部跑完才開；par 項目：手上滿了就等一項結束
            if running and (item["mode"] == "seq" or any(j["item"]["mode"] == "seq" for j in running)
                            or len(running) >= max_par):
                running, aborted = self.poll(running, block=True)
                self.status["current"] = [j["item"]["name"] for j in running]
                if aborted:
                    rc_final = 4
                    break
                continue
            # 等探針期間持續收手上已結束的平行項目（命中環境閘就停，rc 4）並看截止時間（到了就停，rc 5）
            box = {"running": running}

            def check():
                if deadline is not None and time.time() >= deadline:
                    return 5
                if box["running"]:
                    box["running"], hit = self.poll(box["running"], block=False)
                    self.status["current"] = [j["item"]["name"] for j in box["running"]]
                    if hit:
                        return 4
                return None
            got = self.wait_probe(item["name"], check, item["extra"])
            running = box["running"]
            if got is not True:
                rc_final = got
                break
            pending.pop(0)
            running.append(self.start(item))
            self.status["current"] = [j["item"]["name"] for j in running]
            self.save()
        while running:   # 收尾：手上的跑完
            running, aborted = self.poll(running, block=True)
            if aborted and rc_final == 0:
                rc_final = 4
        if rc_final in (4, 5) or (rc_final == 3 and pending):
            with io.open(os.path.join(self.out, "NOT_RUN.txt"), "w", encoding="utf-8", newline="") as fh:
                fh.write("".join("%s\n" % it["name"] for it in pending))
        self.status["state"] = {0: "DONE", 3: "ABORTED_PROBE", 4: "STOPPED_GATE", 5: "STOPPED_DEADLINE"}[rc_final]
        self.status["current"] = []
        self.status["finished"] = now()
        if rc_final == 4:
            self.log("被環境閘中止（輸出命中 batch.gate_markers）：環境錯了，再跑下去全是假結果，停止後續項目")
        elif rc_final == 5:
            self.log("截止時刻到，未開跑 %d 項（見 NOT_RUN.txt）" % len(pending))
        else:
            self.save()
        return rc_final


def main(argv=None):
    qa_config.force_utf8_stdio()
    cfg = qa_config.load_or_exit()
    ap = argparse.ArgumentParser(description="批次 runner（可續跑、探針、環境閘停止）")
    ap.add_argument("plan")
    ap.add_argument("--out-dir", default=None)
    ap.add_argument("--env-file", default=None, help="只認 export K=V／unset K 的 .sh 環境檔")
    ap.add_argument("--deadline", default=None, help="本機時間 \"YYYY-MM-DD HH:MM:SS\"；之後不再開新項目")
    ap.add_argument("--max-parallel", type=int, default=1, help="par 項目最多同時幾個（預設 1）")
    ap.add_argument("--rerun", action="store_true", help="清單為「label|目標…」的序列重跑模式")
    args = ap.parse_args(argv)
    if args.max_parallel < 1:
        ap.error("--max-parallel 是同時跑的項目數，至少 1（實際是 %d）" % args.max_parallel)
    if args.deadline:
        try:
            time.strptime(args.deadline, "%Y-%m-%d %H:%M:%S")
        except ValueError:
            print("[run_batch] --deadline 格式要是 \"YYYY-MM-DD HH:MM:SS\"：%s" % args.deadline)
            return 2
    try:
        plan = parse_plan(args.plan, args.rerun)
    except (OSError, ValueError) as exc:
        print("[run_batch] 清單檔錯誤：%s" % exc)
        return 2
    try:
        env = load_env(args.env_file)
    except OSError as exc:
        print("[run_batch] 環境檔讀不到：%s" % exc)
        return 2
    out = args.out_dir or os.path.join("reports", "batch", date.today().isoformat())
    args.out_dir = out if os.path.isabs(out) else os.path.join(cfg.root, out)
    os.makedirs(args.out_dir, exist_ok=True)
    runner = Runner(cfg, args, env)
    clash = runner.resume_conflicts(plan)
    if clash:
        print("[run_batch] 輸出目錄 %s 已有同名但目標或環境不同的結果：%s。續跑以名稱判斷、結果檔也以名稱命名，"
              "同一資料夾以不同環境各跑一次時請用不同的 --out-dir"
              "（清單沒改卻出現這個訊息：多半是換了一台機器續跑，或 ~/.qa-webwright/resume.key 被刪除，簽章對不上）"
              % (args.out_dir, "、".join(clash)))
        return 2
    rc = runner.run(plan)
    print("[run_batch] %s（%s）" % ({0: "全部跑完", 3: "探針等不到，中止", 4: "被環境閘中止",
                                     5: "截止時刻到"}[rc], os.path.join(args.out_dir, "STATUS.json")))
    return rc


if __name__ == "__main__":
    sys.exit(main())
