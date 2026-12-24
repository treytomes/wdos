"""Scratch-only Git/hook checks and mocked read-only GitHub verification.

No target-repository commits, remote writes, polling, or personal config access.
"""
import contextlib
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
SCRIPTS = ROOT / ".opencode/skills/sdd/scripts"
sys.path.insert(0, str(SCRIPTS))
import check_issue_refs as refs
import github_check as check

SHA = "a" * 40
NAME = "SDD checks"


def run_record(name=NAME, conclusion="success", id=1, **extra):
    return dict(databaseId=id, workflowName=name, status="completed",
                conclusion=conclusion, headSha=SHA, headBranch="main", event="push", **extra)


def pr_record(state="MERGED", sha=SHA):
    return dict(number=9, state=state, title="#8: setup", baseRefName="main",
                mergeCommit={"oid": sha} if sha else None)


class ScratchGit(unittest.TestCase):
    def setUp(self):
        base = Path("/tmp/opencode")
        self.tmp = tempfile.TemporaryDirectory(prefix="wdos-sdd-", dir=base if base.is_dir() else None)
        self.addCleanup(self.tmp.cleanup)
        self.cwd = Path(self.tmp.name)
        self.env = {**os.environ, "GIT_CONFIG_GLOBAL": os.devnull, "GIT_CONFIG_NOSYSTEM": "1"}
        self.call("git", "init", "-q", check_result=True)
        self.call("git", "config", "user.name", "SDD fixture", check_result=True)
        self.call("git", "config", "user.email", "sdd@example.invalid", check_result=True)

    def call(self, *args, check_result=False):
        return subprocess.run(args, cwd=self.cwd, env=self.env, capture_output=True,
                              text=True, check=check_result)

    def install(self):
        return self.call("sh", str(SCRIPTS / "install_hook.sh"))

    def test_install_executable_idempotent_unstaged(self):
        self.assertEqual(self.install().returncode, 0)
        self.assertTrue(os.access(self.cwd / ".githooks/commit-msg", os.X_OK))
        self.assertEqual(self.call("git", "config", "core.hooksPath").stdout.strip(), ".githooks")
        self.assertEqual(self.install().returncode, 0)
        self.assertEqual((self.cwd / ".gitattributes").read_text().count(".githooks/* text eol=lf"), 1)
        self.assertEqual(self.call("git", "diff", "--cached", "--name-only").stdout, "")

    def test_existing_hooks_and_path_are_preserved(self):
        self.assertEqual(self.install().returncode, 0)
        hook = self.cwd / ".githooks/commit-msg"
        original = "#!/bin/sh\n# unrelated work\nexit 0\n"
        hook.write_text(original)
        self.assertEqual(self.install().returncode, 2)
        self.assertEqual(hook.read_text(), original)
        self.call("git", "config", "core.hooksPath", "other-hooks", check_result=True)
        self.assertEqual(self.install().returncode, 2)
        self.assertEqual(self.call("git", "config", "core.hooksPath").stdout.strip(), "other-hooks")
        self.assertEqual(hook.read_text(), original)

    def test_hook_accepts_and_rejects_actual_messages(self):
        self.assertEqual(self.install().returncode, 0)
        message = self.cwd / "message"
        for subject, expected in [
            ("fix UTF-8 decoding", 1), ("#0: invalid", 1), ("#8abc: invalid", 1),
            ("x#8: invalid", 1), ("#8: setup", 0), ("treytomes/wdos#8: setup", 0),
            ('Revert "#8: setup"', 0), ("Merge pull request #9 from owner/branch", 0),
        ]:
            with self.subTest(subject=subject):
                message.write_text(subject + "\n")
                result = self.call("sh", ".githooks/commit-msg", str(message))
                self.assertEqual(result.returncode, expected, result.stderr)

    def test_reference_cli_rejects_keyless_title_and_unhooked_commit(self):
        # Fresh fixture has no installed hook; simulates commits authored elsewhere.
        self.call("git", "commit", "-q", "--allow-empty", "-m", "#8: base", check_result=True)
        base = self.call("git", "rev-parse", "HEAD").stdout.strip()
        self.call("git", "commit", "-q", "--allow-empty", "-m", "#8: setup", check_result=True)
        head = self.call("git", "rev-parse", "HEAD").stdout.strip()

        def cli(title):
            return self.call(sys.executable, "-B", str(SCRIPTS / "check_issue_refs.py"),
                             "--title", title, "--base", base, "--head", head).returncode

        self.assertEqual(cli("#8: setup"), 0)
        self.assertEqual(cli("keyless title"), 1)
        self.call("git", "commit", "-q", "--allow-empty", "-m", "keyless work", check_result=True)
        head = self.call("git", "rev-parse", "HEAD").stdout.strip()
        self.assertEqual(cli("#8: setup"), 1)

    def test_watcher_cli_with_fake_gh_never_accepts_missing_failed_or_skipped(self):
        fake = self.cwd / "gh"
        fake.write_text("""#!/bin/sh
case "$1 $2" in
  'repo view') printf '{"nameWithOwner":"treytomes/wdos"}\\n' ;;
  'pr view') cat "$FAKE_DIR/pr.json" ;;
  'run list') cat "$FAKE_DIR/runs.json" ;;
  *) exit 1 ;;
esac
""")
        fake.chmod(0o755)
        (self.cwd / "pr.json").write_text(json.dumps(pr_record()))
        self.env.update(PATH=str(self.cwd) + os.pathsep + os.environ["PATH"],
                        FAKE_DIR=str(self.cwd), SDD_REQUIRED_WORKFLOWS=NAME,
                        PYTHON=sys.executable, PYTHONDONTWRITEBYTECODE="1")
        for runs, expected in [
            ([run_record()], 0), ([run_record(conclusion="failure")], 1),
            ([run_record(conclusion="skipped")], 5), ([], 5),
        ]:
            with self.subTest(runs=runs):
                (self.cwd / "runs.json").write_text(json.dumps(runs))
                result = self.call("sh", str(SCRIPTS / "watch_pr.sh"), "9", "0", "5")
                self.assertEqual(result.returncode, expected, result.stdout + result.stderr)


class References(unittest.TestCase):
    def test_issue_and_repo_match_not_prefix(self):
        self.assertTrue(refs.references("treytomes/wdos#8: setup", 8, "treytomes/wdos"))
        for text in ("#80: other", "other/repo#8: other", "#0", "#08", "x#8", "#8abc"):
            self.assertFalse(refs.references(text, 8, "treytomes/wdos"), text)


class Workflows(unittest.TestCase):
    def result(self, runs):
        return check.workflow_result(runs, [NAME], SHA, "main")[0]

    def test_success_requires_exact_workflow_name(self):
        self.assertEqual(self.result([run_record()]), 0)
        self.assertEqual(self.result([run_record("ci")]), 5)
        self.assertEqual(self.result([]), 5)

    def test_failed_skipped_and_pending_do_not_pass(self):
        self.assertEqual(self.result([run_record(conclusion="failure")]), 1)
        self.assertEqual(self.result([run_record(conclusion="skipped")]), 5)
        queued = {**run_record(), "status": "queued", "conclusion": ""}
        self.assertEqual(self.result([queued]), 3)

    def test_newest_run_wins_over_old_success(self):
        self.assertEqual(self.result([run_record(), run_record(id=2, conclusion="failure")]), 1)
        self.assertEqual(self.result([run_record(id=2), run_record(id=1, conclusion="failure")]), 0)

    def test_wrong_sha_branch_or_event_refuses(self):
        for extra in ({"headSha": "b" * 40}, {"headBranch": "feature"}, {"event": "pull_request"}):
            with self.subTest(extra=extra), self.assertRaises(check.Unreadable):
                self.result([{**run_record(), **extra}])


class Watcher(unittest.TestCase):
    def watch(self, prs, results=None, timeout=5):
        with patch.object(check, "pr_data", side_effect=prs), \
             patch.object(check, "actions_result", side_effect=results), \
             patch.object(check.time, "sleep"), contextlib.redirect_stdout(io.StringIO()):
            return check.watch(9, "treytomes/wdos", [NAME], 0, timeout)

    def test_open_then_merge_positive_control(self):
        self.assertEqual(self.watch([pr_record("OPEN"), pr_record()], [(0, "passed")]), 0)

    def test_failure_skipped_closed_and_missing_merge_sha(self):
        self.assertEqual(self.watch([pr_record("CLOSED")]), 2)
        self.assertEqual(self.watch([pr_record(sha=None)]), 5)
        for code in (1, 5):
            self.assertEqual(self.watch([pr_record()], [(code, "failure or skipped")]), code)

    def test_missing_workflow_grace_expires_without_sleeping(self):
        self.assertEqual(self.watch([pr_record()] * 10,
                                   [(5, "missing required workflows: SDD checks")] * 10), 5)

    def test_pending_and_unreadable_never_pass(self):
        self.assertEqual(self.watch([pr_record("OPEN")], timeout=0), 3)
        self.assertEqual(self.watch([check.Unreadable("offline")] * 5), 4)


if __name__ == "__main__":
    unittest.main()
