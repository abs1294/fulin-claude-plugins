"""產品碼測試屬性閘（guard-product-test-attr.js）：以子程序實跑 hook，驗寫檔當下與提交前兩個攔截點。"""
import json
from pathlib import Path

import pytest

from test_w3_gates import _git, needs_git, needs_node, run_hook, verdict

pytestmark = needs_node
HOOK = "guard-product-test-attr.js"
HOOKS_DIR = Path(__file__).resolve().parent.parent / "hooks"
WITH = '<button data-testid="save">存</button>\n'
PLAIN = "<button>存</button>\n"


def proj(tmp_path, cfg=None):
    root = tmp_path / "proj"
    (root / "tests" / "e2e").mkdir(parents=True)
    (root / "src").mkdir()
    if cfg is not False:
        (root / "tests" / "e2e" / "qa-webwright.json").write_text(json.dumps(cfg or {}), encoding="utf-8")
    return root


def write(root, rel, content, cwd=None):
    return verdict(run_hook(HOOK, {"cwd": str(cwd or root), "tool_name": "Write",
                                   "tool_input": {"file_path": str(root / rel), "content": content}}))


def edit(root, old, new, rel="src/A.vue"):
    return verdict(run_hook(HOOK, {"cwd": str(root), "tool_name": "Edit",
                                   "tool_input": {"file_path": str(root / rel), "old_string": old, "new_string": new}}))


def bash(root, command, tool="Bash"):
    return verdict(run_hook(HOOK, {"cwd": str(root), "tool_name": tool, "tool_input": {"command": command}}))


def test_new_attr_blocked_without_config_section(tmp_path):
    tag, msg = write(proj(tmp_path), "src/A.vue", WITH)
    assert tag == "DENY" and "data-testid" in msg and "setAttribute" in msg and "語系鍵" in msg


@pytest.mark.parametrize("attr", ['data-test="x"', 'data-test-id="x"', 'data-qa="x"', 'data-qa-row="x"', 'data-cy="x"',
                                  'data-e2e="x"', ':data-testid="`r-${id}`"', "v-bind=\"{ 'data-testid': id }\"",
                                  "data-testid={id}", 'data-testid = "x"', "data-testid=x"])
def test_attr_variants_blocked(tmp_path, attr):
    assert edit(proj(tmp_path), "<b>", "<b %s>" % attr)[0] == "DENY"


@pytest.mark.parametrize("text", ['data-testimonial="x"', 'data-name="x"', 'data-id="x"', "my-data-test-x", 'aria-label="x"',
                                  "const data_test = 1"])
def test_ordinary_code_allowed(tmp_path, text):
    assert edit(proj(tmp_path), "<b>", "<b %s>" % text)[0] == "SILENT"


def test_existing_attrs_are_not_a_licence(tmp_path):
    """畫面已有這類屬性：再加一個照擋；保留、改值、移除放行。"""
    root = proj(tmp_path)
    (root / "src" / "A.vue").write_text(WITH, encoding="utf-8")
    assert write(root, "src/A.vue", WITH + WITH.replace("save", "del"))[0] == "DENY"
    assert write(root, "src/A.vue", WITH + PLAIN)[0] == "SILENT"
    assert edit(root, WITH, WITH.replace("save", "ok"))[0] == "SILENT"
    assert edit(root, WITH, PLAIN)[0] == "SILENT"


@pytest.mark.parametrize("rel", ["tests/e2e/a.ts", "src/__tests__/A.tsx", "src/A.spec.ts", "src/A.stories.tsx", "docs/a.md",
                                 "tools/a.py"])
def test_test_code_and_docs_allowed(tmp_path, rel):
    assert write(proj(tmp_path), rel, WITH)[0] == "SILENT"


@pytest.mark.parametrize("cfg", [False, {"product_test_attr": {"enabled": False}}, {"hook": {"enabled": False}},
                                 {"product_test_attr": {"exclude_globs": ["src/**"]}}, {"product_test_attr": "bad"}])
def test_off_switches(tmp_path, cfg):
    assert write(proj(tmp_path, cfg), "src/A.vue", WITH)[0] == "SILENT"


def test_session_in_subdir_and_sibling_worktree(tmp_path):
    root = proj(tmp_path)
    assert write(root, "src/A.vue", WITH, cwd=root / "src")[0] == "DENY"
    other = tmp_path / "wt"
    (other / "src").mkdir(parents=True)
    assert write(other, "src/A.vue", WITH, cwd=root)[0] == "DENY"


def repo(tmp_path, base=PLAIN):
    root = proj(tmp_path)
    fe = root / "fe"
    (fe / "src").mkdir(parents=True)
    (fe / "src" / "A.vue").write_text(base, encoding="utf-8")
    (fe / "src" / "B.vue").write_text(PLAIN, encoding="utf-8")
    _git(fe, "init", "-q")
    _git(fe, "add", "-A")
    assert _git(fe, "commit", "-q", "-m", "init").returncode == 0
    return root, fe


@needs_git
@pytest.mark.parametrize("cmd,tool", [
    ('bash "/x/flow.sh" amend fe --confirm-rewrite', "Bash"), ('bash "/x/flow.sh" ship fe Fix "x"', "PowerShell"),
    ('bash "/x/flow.sh" ship fe Modify "x"', "Bash"), ('bash /x/flow.sh review-record fe --codex "a"', "Bash")])
def test_commit_blocks_attr_written_by_shell(tmp_path, cmd, tool):
    root, fe = repo(tmp_path)
    (fe / "src" / "A.vue").write_text(WITH, encoding="utf-8")
    _git(fe, "add", "-A")
    tag, msg = bash(root, cmd, tool)
    assert tag == "DENY" and "src/A.vue" in msg


@needs_git
def test_commit_release_marker_needs_reason(tmp_path):
    root, fe = repo(tmp_path)
    (fe / "src" / "A.vue").write_text(WITH, encoding="utf-8")
    _git(fe, "add", "-A")
    assert bash(root, "bash /x/flow.sh ship fe Fix x # test-attr-ok:使用者同意保留")[0] == "SILENT"
    assert bash(root, "bash /x/flow.sh ship fe Fix x # test-attr-ok:")[0] == "DENY"


@needs_git
def test_commit_removal_move_and_mention_allowed(tmp_path):
    root, fe = repo(tmp_path, base=WITH)
    (fe / "src" / "A.vue").write_text(PLAIN, encoding="utf-8")
    _git(fe, "add", "-A")
    assert bash(root, "bash /x/flow.sh ship fe Fix x")[0] == "SILENT"          # 移除
    (fe / "src" / "B.vue").write_text(PLAIN + WITH, encoding="utf-8")
    _git(fe, "add", "-A")
    assert bash(root, "bash /x/flow.sh ship fe Fix x")[0] == "SILENT"          # 從 A 搬到 B
    (fe / "src" / "B.vue").write_text(PLAIN + WITH + WITH.replace("save", "del"), encoding="utf-8")
    _git(fe, "add", "-A")
    assert bash(root, "bash /x/flow.sh ship fe Fix x")[0] == "DENY"            # 搬移之外又多一個
    assert bash(root, 'echo "bash /x/flow.sh ship fe Fix x"')[0] == "SILENT"


@pytest.mark.parametrize("text", [
    "import a from './data-test.json'", "fetch('/api/data-qa/list')", "// 不可加 data-testid", "el.removeAttribute('data-testid')",
    "el.getAttribute('data-testid')", "document.querySelector('[data-testid=\"x\"]')", "if (a.dataset.id === 'data')",
    "const id = el.dataset.testid", "delete el.dataset.testid", "if (attr.name === 'data-testid') {}", "$('.a').removeAttr('data-qa')",
    '<!-- data-testid="x" 不可加 -->', "open('/list?data-test=1')",
    "if (el.dataset.testid === id) {}", "s.replace('data-testid', '')", 'const key = "data-testid"', "case 'data-testid': break",
    "const k = c ? 'data-qa' : 'id'", "go('http://a.b/#data-test=1')", "<p>說明 data-testid = 測試用</p>", "map.get('data-qa', def)",
    "$('a[ data-testid=\"x\"]')", 'go() // data-testid="x"', '@* data-testid="x" *@', '<%-- data-testid="x" --%>',
    '/* data-testid="x" */', '<b>{/* data-testid="x" */}</b>', 'go(); /* data-testid="x" */',
     "s.replace(/ data-testid=\"[^\"]*\"/g, '')"])
def test_only_setting_an_attribute_counts(tmp_path, text):
    assert edit(proj(tmp_path), "x", text)[0] == "SILENT"


@pytest.mark.parametrize("text", [
    "const { 'data-testid': testId, ...rest } = props", "const { meta: { 'data-testid': id } } = props",
    "const { style = {}, 'data-testid': id }: P = props", "({ 'data-testid': id } = props)", "  'data-testid': id,"])
def test_receiving_the_attribute_counts(tmp_path, text):
    """產品自己接收 data-testid 就是替測試留掛鉤，不管寫成哪種解構；原本就有的改寫不受影響。"""
    root = proj(tmp_path)
    assert edit(root, "x", text)[0] == "DENY"
    assert edit(root, text, text + "\nlog()")[0] == "SILENT"


def test_setattribute_and_dataset_assignment_blocked(tmp_path):
    root = proj(tmp_path)
    assert edit(root, "x", "el.setAttribute('data-testid', id)")[0] == "DENY"
    assert edit(root, "x", "el.dataset.testid = id")[0] == "DENY"
    assert edit(root, "x", "attrs['data-testid'] = id")[0] == "DENY"
    assert edit(root, "x", 'b.Attributes.Add("data-testid", id);')[0] == "DENY"
    assert edit(root, "x", "h('b', { 'data-testid': id })")[0] == "DENY"
    assert edit(root, "x", "interface P { 'data-testid'?: string }")[0] == "DENY"
    assert edit(root, "x", "function A({ 'data-testid': id }: P) {}")[0] == "DENY"
    assert edit(root, "x", '<b /* c */ data-testid="x">')[0] == "DENY"
    assert edit(root, "x", "<X {...(c ? {'data-testid': id} : {})} className=\"x\">")[0] == "DENY"
    assert edit(root, "x", "function A({ 'data-testid': id }: P = {}) {}")[0] == "DENY"
    assert edit(root, "x", "const p = c ? {'data-testid': id} : fallback = make()")[0] == "DENY"
    assert edit(root, "x", "const p = { 'data-testid': id }\nq = 1")[0] == "DENY"
    assert edit(root, "x", "const p = c ? { 'data-testid': 'a' } : undefined, k = 1")[0] == "DENY"
    assert edit(root, "x", "const u = `${base}/*`\n" + WITH + "/* c */")[0] == "DENY"


@pytest.mark.parametrize("rel", ["Shop.Tests/LoginTests.cs", "UnitTests/Login.cs", "e2e-tests/login.ts", "tests_e2e/login.ts",
                                 "playwright.config.ts", "src/setupTests.ts"])
def test_common_test_layouts_allowed(tmp_path, rel):
    assert write(proj(tmp_path), rel, WITH)[0] == "SILENT"


@pytest.mark.parametrize("rel", ["src/Contest.vue", "src/latest/A.vue", "src/Attestation.tsx"])
def test_product_names_containing_test_still_checked(tmp_path, rel):
    assert write(proj(tmp_path), rel, WITH)[0] == "DENY"


def test_multiedit_counts_all_edits(tmp_path):
    root = proj(tmp_path)
    def run(edits):
        return verdict(run_hook(HOOK, {"cwd": str(root), "tool_name": "MultiEdit",
                                       "tool_input": {"file_path": str(root / "src" / "A.vue"), "edits": edits}}))[0]
    assert run([{"old_string": "a", "new_string": "b"}, {"old_string": PLAIN, "new_string": WITH}]) == "DENY"
    assert run([{"old_string": WITH, "new_string": ""}, {"old_string": "x", "new_string": "x" + WITH}]) == "SILENT"


@needs_git
def test_write_stage_allows_moving_existing_element(tmp_path):
    """拆元件：HEAD 已有同一段屬性就放行；夾帶新的照擋。"""
    root, fe = repo(tmp_path, base=WITH)
    assert write(root, "fe/src/parts/New.vue", WITH)[0] == "SILENT"
    assert write(root, "fe/src/parts/New.vue", WITH + WITH.replace("save", "del"))[0] == "DENY"


def hook(event, root, command, uid="t1"):
    return run_hook(HOOK, {"cwd": str(root), "hook_event_name": event, "tool_name": "Bash", "tool_use_id": uid,
                           "tool_input": {"command": command}})


def around(root, command, action=lambda: None, end="PostToolUse"):
    """一條提交指令的完整過程：執行前 hook → 真的執行 → 執行後 hook。"""
    hook("PreToolUse", root, command)
    action()
    r = hook(end, root, command)
    return r.returncode, r.stderr


def commit(fe, *args, **env):
    r = _git(fe, "commit", "-q", *args)
    assert r.returncode == 0, r.stderr


@needs_git
@pytest.mark.parametrize("cmd", [
    "cd fe && git add -A && git commit -m x", "git -Cfe commit -m x", 'git -C "fe" commit -m x', "cd fe && git commit -am x", "cd fe && git commit -m x src/A.vue",
    'cd fe && F=src/A.vue && git add "$F" && git commit -m x',
    "cd fe && git commit -m \"$(cat <<'EOF'\nFix: the \"save all\" button\nEOF\n)\"", 'F=/x/flow.sh; bash "$F" ship fe Modify "x"'])
def test_after_commit_checks_real_content(tmp_path, cmd):
    root, fe = repo(tmp_path)
    (fe / "src" / "A.vue").write_text(WITH, encoding="utf-8")
    _git(fe, "add", "-A")
    code, msg = around(root, cmd, lambda: commit(fe, "-m", "x"))
    assert code == 2 and "src/A.vue" in msg and "amend" in msg
    _git(fe, "reset", "-q", "--soft", "HEAD~1")
    assert around(root, cmd + " # test-attr-ok:使用者同意保留", lambda: commit(fe, "-m", "x"))[0] == 0


@needs_git
def test_one_removal_offsets_only_one_addition(tmp_path):
    """刪一個只能抵一個：不能靠 A 刪掉一個，換來 B、C 都加；整檔搬走照放行。"""
    root, fe = repo(tmp_path, base=WITH)
    ship = "bash /x/flow.sh ship fe Fix x"
    (fe / "src" / "A.vue").unlink()
    (fe / "src" / "B.vue").write_text(PLAIN + WITH, encoding="utf-8")
    _git(fe, "add", "-A")
    assert bash(root, ship)[0] == "SILENT"
    (fe / "src" / "C.vue").write_text(PLAIN * 9 + WITH, encoding="utf-8")
    _git(fe, "add", "-A")
    assert bash(root, ship)[0] == "DENY"
    (fe / "src" / "C.vue").unlink()
    (fe / "src" / "A.vue").write_text(WITH.replace("save", "ok"), encoding="utf-8")   # A 只是改值，不算搬走
    _git(fe, "add", "-A")
    assert bash(root, ship)[0] == "DENY"


@needs_git
def test_after_commit_catches_file_created_in_same_command(tmp_path):
    root, fe = repo(tmp_path)
    def run():
        (fe / "src" / "N.vue").write_text(WITH, encoding="utf-8")
        _git(fe, "add", "-A")
        commit(fe, "-m", "x")
    code, msg = around(root, "cd fe && cp ../t.vue src/N.vue && git add src/N.vue && git commit -m x", run)
    assert code == 2 and "src/N.vue" in msg


@needs_git
def test_after_commit_ignores_other_files_old_commits_and_merges(tmp_path):
    root, fe = repo(tmp_path)
    (fe / "src" / "B.vue").write_text(WITH, encoding="utf-8")          # 沒提交的改動
    (fe / "src" / "A.vue").write_text(PLAIN + "<i/>\n", encoding="utf-8")
    _git(fe, "add", "src/A.vue")
    assert around(root, "cd fe && git add src/A.vue && git commit -m x", lambda: commit(fe, "-m", "x")) == (0, "")
    _git(fe, "checkout", "-q", "-b", "other")
    _git(fe, "add", "-A")
    commit(fe, "-m", "other")
    _git(fe, "checkout", "-q", "-")
    assert _git(fe, "merge", "-q", "--no-ff", "--no-commit", "other").returncode == 0
    assert bash(root, "cd fe && git commit --no-edit")[0] == "SILENT"   # 合併收尾
    assert around(root, "cd fe && git commit --no-edit", lambda: commit(fe, "--no-edit")) == (0, "")


@needs_git
def test_after_commit_counts_only_what_this_command_committed(tmp_path):
    """上一顆剛提交（使用者已同意保留）、這次沒提交成功：不翻舊帳。同一條指令建多顆、提交後又切分支：都看得到。"""
    root, fe = repo(tmp_path)
    (fe / "src" / "A.vue").write_text(WITH, encoding="utf-8")
    _git(fe, "add", "-A")
    commit(fe, "-m", "x")
    assert around(root, "cd fe && git commit -m y; git status") == (0, "")
    assert hook("PostToolUse", root, "cd fe && git commit -m y", uid="other").returncode == 0      # 沒有執行前紀錄

    def many():
        (fe / "src" / "B.vue").write_text(WITH.replace("save", "b"), encoding="utf-8")
        commit(fe, "-am", "1")
        (fe / "src" / "A.vue").write_text(WITH + "<i/>\n", encoding="utf-8")
        commit(fe, "-am", "2")
        _git(fe, "checkout", "-q", "-b", "z")
    code, msg = around(root, "cd fe && git commit -am 1 && git commit -am 2 && git checkout -b z", many)
    assert code == 2 and "src/B.vue" in msg and "src/A.vue" not in msg


@needs_git
def test_commit_made_but_whole_command_failed(tmp_path):
    """提交成功、後面的 push 被拒：觸發的是 PostToolUseFailure，一樣要查。"""
    root, fe = repo(tmp_path)
    (fe / "src" / "A.vue").write_text(WITH, encoding="utf-8")
    run = lambda: commit(fe, "-am", "x")
    assert around(root, "cd fe && git commit -am x && git push", run, end="PostToolUseFailure")[0] == 2
    hooks = json.loads((HOOKS_DIR / "hooks.json").read_text(encoding="utf-8"))["hooks"]
    for ev in ("PreToolUse", "PostToolUse", "PostToolUseFailure"):
        assert any(HOOK in h["command"] and "Bash" in g["matcher"] for g in hooks[ev] for h in g["hooks"]), ev


@needs_git
def test_several_commits_judged_by_what_remains(tmp_path):
    root, fe = repo(tmp_path)

    def run():
        (fe / "src" / "A.vue").write_text(WITH, encoding="utf-8")
        commit(fe, "-am", "1")
        (fe / "src" / "A.vue").write_text(PLAIN, encoding="utf-8")
        commit(fe, "-am", "2")
    assert around(root, "cd fe && git commit -am 1 && git commit -am 2", run) == (0, "")


@needs_git
def test_orphan_branch_does_not_replay_history(tmp_path):
    root, fe = repo(tmp_path, base=WITH)
    _git(fe, "checkout", "-q", "--orphan", "pages")
    assert around(root, "cd fe && git commit -m pages", lambda: commit(fe, "-m", "pages")) == (0, "")


@needs_git
def test_first_commit_in_repo_is_checked(tmp_path):
    root = proj(tmp_path)
    _git(root, "init", "-q")
    (root / "src" / "A.vue").write_text(WITH, encoding="utf-8")
    _git(root, "add", "-A")
    assert around(root, "git commit -m init", lambda: commit(root, "-m", "init"))[0] == 2


@needs_git
def test_content_line_that_looks_like_a_diff_header(tmp_path):
    root, fe = repo(tmp_path, base="-- x;\n" + "<i/>\n" * 9)
    (fe / "src" / "A.vue").write_text("++ x;\n" + "<i/>\n" * 9 + WITH, encoding="utf-8")
    _git(fe, "add", "-A")
    tag, msg = bash(root, "bash /x/flow.sh ship fe Fix x")
    assert tag == "DENY" and "src/A.vue" in msg


@needs_git
def test_plain_git_commit_is_judged_after_not_before(tmp_path):
    """直接下的 git commit 範圍不確定（add、-a、指定路徑）：提交前一律不擋。"""
    root, fe = repo(tmp_path)
    (fe / "src" / "A.vue").write_text(WITH, encoding="utf-8")
    _git(fe, "add", "-A")
    for cmd in ("git add -A && git commit -m x", "git commit -am x", "git commit -m x src/B.vue", "git commit -m x"):
        assert bash(root, "cd fe && " + cmd)[0] == "SILENT", cmd
    assert bash(root, 'F=/x/flow.sh; bash "$F" ship fe Modify "x"')[0] == "DENY"


@needs_git
def test_after_commit_does_not_reopen_accepted_attr(tmp_path):
    """使用者同意保留後，只改訊息、預覽、送審這些後續指令不再翻出來。"""
    root, fe = repo(tmp_path)
    (fe / "src" / "A.vue").write_text(WITH, encoding="utf-8")
    _git(fe, "add", "-A")
    commit(fe, "-m", "x")
    assert around(root, "bash /x/flow.sh review-record fe --codex a") == (0, "")
    assert around(root, "cd fe && git commit --dry-run") == (0, "")
    assert around(root, "cd fe && git commit --amend -m y", lambda: commit(fe, "--amend", "-m", "y")) == (0, "")


@needs_git
def test_squash_merge_not_blocked(tmp_path):
    root, fe = repo(tmp_path)
    _git(fe, "checkout", "-q", "-b", "other")
    (fe / "src" / "A.vue").write_text(WITH, encoding="utf-8")
    _git(fe, "add", "-A")
    commit(fe, "-m", "other")
    _git(fe, "checkout", "-q", "-")
    assert _git(fe, "merge", "-q", "--squash", "other").returncode == 0
    assert bash(root, "bash /x/flow.sh ship fe Chore x")[0] == "SILENT"
    assert around(root, "bash /x/flow.sh ship fe Chore x", lambda: commit(fe, "-m", "squash")) == (0, "")


def test_image_accept_is_not_a_comment(tmp_path):
    text = '<input accept="image/*">\n' + WITH + "<style>\n/* c */\n</style>\n"
    assert write(proj(tmp_path), "src/A.vue", text)[0] == "DENY"
