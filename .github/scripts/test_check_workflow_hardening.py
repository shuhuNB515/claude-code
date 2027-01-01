#!/usr/bin/env python3
"""Tests for check_workflow_hardening.py. Run: python3 .github/scripts/test_check_workflow_hardening.py"""

import contextlib
import importlib.util
import io
import pathlib
import tempfile
import unittest
from unittest import mock

SCRIPT = pathlib.Path(__file__).with_name("check_workflow_hardening.py")
spec = importlib.util.spec_from_file_location("check_workflow_hardening", SCRIPT)
check = importlib.util.module_from_spec(spec)
spec.loader.exec_module(check)


def claude_step(claude_args: str, **extra):
    return {
        "name": "Run Claude",
        "uses": "anthropics/claude-code-action@v1",
        "with": {"claude_args": claude_args, **extra},
    }


class PredatesAutoModeTest(unittest.TestCase):
    def test_models_that_support_auto_mode(self):
        for model in ("claude-opus-4-6", "claude-opus-4-6[1m]", "claude-sonnet-5-5", "opus", "sonnet", "default", "claude-opus-4-7-20260101"):
            with self.subTest(model=model):
                self.assertFalse(check.predates_auto_mode(model))

    def test_models_that_predate_auto_mode(self):
        for model in ("claude-sonnet-4-5", "claude-sonnet-4-5-20250929", "claude-haiku-4-5", "claude-3-5-sonnet-latest", "haiku"):
            with self.subTest(model=model):
                self.assertTrue(check.predates_auto_mode(model))


class FlagValuesTest(unittest.TestCase):
    def test_both_spellings_and_absent_flag(self):
        args = ["--model", "a", "--fallback-model=b", "--settings", "s.json", "--model=c"]
        self.assertEqual(check.flag_values(args, "--model"), ["a", "c"])
        self.assertEqual(check.flag_values(args, "--fallback-model"), ["b"])
        self.assertEqual(check.flag_values(args, "--settings"), ["s.json"])
        self.assertEqual(check.flag_values(args, "--nope"), [])

    def test_flag_without_value_is_ignored(self):
        self.assertEqual(check.flag_values(["--model"], "--model"), [])


class PermissionModeProblemTest(unittest.TestCase):
    def test_auto_mode_on_a_current_model_passes(self):
        self.assertIsNone(check.permission_mode_problem(claude_step("--permission-mode auto --model claude-sonnet-5-5"), False, {}))

    def test_equals_syntax_passes(self):
        self.assertIsNone(check.permission_mode_problem(claude_step("--permission-mode=auto --model=claude-opus-4-6"), False, {}))

    def test_missing_mode_is_reported(self):
        problem = check.permission_mode_problem(claude_step("--model claude-sonnet-5-5"), False, {})
        self.assertIn("add '--permission-mode auto'", problem)

    def test_other_mode_is_reported(self):
        problem = check.permission_mode_problem(claude_step("--permission-mode acceptEdits"), False, {})
        self.assertIn("--permission-mode acceptEdits", problem)

    def test_empty_mode_is_reported(self):
        problem = check.permission_mode_problem(claude_step("--permission-mode"), False, {})
        self.assertIn("nothing after it", problem)

    def test_skip_permissions_is_reported(self):
        problem = check.permission_mode_problem(claude_step("--permission-mode auto --dangerously-skip-permissions"), False, {})
        self.assertIn("--dangerously-skip-permissions", problem)

    def test_unclosed_quote_is_reported(self):
        problem = check.permission_mode_problem(claude_step('--permission-mode auto --model "claude-sonnet-5-5'), False, {})
        self.assertIn("never closed", problem)

    def test_exempt_job_must_set_no_mode(self):
        self.assertIsNone(check.permission_mode_problem(claude_step("--model claude-sonnet-5-5"), True, {}))
        problem = check.permission_mode_problem(claude_step("--permission-mode auto"), True, {})
        self.assertIn("EXEMPT_FROM_AUTO_MODE", problem)

    def test_old_model_in_each_place_is_reported(self):
        cases = [
            ("--model flag", claude_step("--permission-mode auto --model claude-sonnet-4-5"), {}),
            ("with.model", claude_step("--permission-mode auto", model="claude-sonnet-4-5"), {}),
            ("inherited env", claude_step("--permission-mode auto"), {"ANTHROPIC_MODEL": "claude-haiku-4-5"}),
            ("fallback model", claude_step("--permission-mode auto --fallback-model claude-sonnet-4-5"), {}),
        ]
        for label, step, env in cases:
            with self.subTest(label=label):
                problem = check.permission_mode_problem(step, False, env)
                self.assertIsNotNone(problem)
                self.assertIn("auto mode", problem)

    def test_step_env_model_is_read(self):
        step = claude_step("--permission-mode auto")
        step["env"] = {"ANTHROPIC_MODEL": "claude-sonnet-4-5"}
        self.assertIsNotNone(check.permission_mode_problem(step, False, {}))

    def test_model_in_inline_settings_is_checked(self):
        step = claude_step("""--permission-mode auto --settings '{"model": "claude-sonnet-4-5"}'""")
        self.assertIsNotNone(check.permission_mode_problem(step, False, {}))

    def test_default_mode_in_settings_is_reported(self):
        step = claude_step("""--permission-mode auto --settings '{"permissions": {"defaultMode": "acceptEdits"}}'""")
        problem = check.permission_mode_problem(step, False, {})
        self.assertIn("defaultMode", problem)

    def test_settings_file_outside_repository_is_reported(self):
        step = claude_step("--permission-mode auto --settings /etc/claude/settings.json")
        problem = check.permission_mode_problem(step, False, {})
        self.assertIn("outside the repository", problem)

    def test_settings_file_inside_repository_is_read(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / "settings.json"
            path.write_text('{"permissions": {"defaultMode": "acceptEdits"}}', encoding="utf-8")
            step = claude_step(f"--permission-mode auto --settings {path}")
            with mock.patch("pathlib.Path.cwd", return_value=pathlib.Path(tmp)):
                problem = check.permission_mode_problem(step, False, {})
            self.assertIn("defaultMode", problem)


class JobChecksTest(unittest.TestCase):
    def job(self, **overrides):
        job = {
            "runs-on": check.FIREWALL_RUNNER,
            "steps": [claude_step("--permission-mode auto --model claude-sonnet-5-5")],
        }
        job.update(overrides)
        return job

    def test_hardened_job_passes(self):
        self.assertEqual(check.check_job("claude.yml", "claude", self.job(), {}), [])

    def test_runner_other_than_firewall_is_reported(self):
        errors = check.check_job("claude.yml", "claude", self.job(**{"runs-on": "ubuntu-latest"}), {})
        self.assertEqual(len(errors), 1)
        self.assertIn("ubuntu-24.04-firewall", errors[0])

    def test_missing_runner_is_reported(self):
        job = self.job()
        del job["runs-on"]
        errors = check.check_job("claude.yml", "claude", job, {})
        self.assertIn("no 'runs-on'", errors[0])

    def test_exemptions_are_keyed_by_file_and_job(self):
        job = self.job(**{"runs-on": "ubuntu-latest"})
        with mock.patch.dict(check.EXEMPT_FROM_FIREWALL_RUNNER, {"claude.yml:claude": "test"}):
            with contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(check.check_job("claude.yml", "claude", job, {}), [])
                self.assertNotEqual(check.check_job("other.yml", "claude", job, {}), [])

    def test_default_mode_anywhere_in_job_is_reported(self):
        job = self.job()
        job["steps"].append({"name": "Write settings", "run": 'echo \'{"defaultMode": "auto"}\' > s.json'})
        errors = check.check_job("claude.yml", "claude", job, {})
        self.assertTrue(any("defaultMode" in error for error in errors))

    def test_workflow_env_model_is_inherited(self):
        errors = check.check_job("claude.yml", "claude", self.job(), {"ANTHROPIC_MODEL": "claude-sonnet-4-5"})
        self.assertEqual(len(errors), 1)
        self.assertIn("ANTHROPIC_MODEL", errors[0])

    def test_job_calls_claude_only_when_it_does(self):
        self.assertTrue(check.job_calls_claude(self.job()))
        self.assertTrue(check.job_calls_claude({"steps": [{"run": "echo ${{ vars.ANTHROPIC_FEDERATION_RULE_ID }}"}]}))
        self.assertFalse(check.job_calls_claude({"runs-on": "ubuntu-latest", "steps": [{"uses": "actions/checkout@v4"}]}))

    def test_contains_marker_ignores_case_and_nesting(self):
        self.assertTrue(check.contains_marker({"env": {"x": ["Anthropic_Federation_Rule_ID"]}}))
        self.assertFalse(check.contains_marker({"env": {"x": "ANTHROPIC_API_KEY"}}))


class PolicyChecksTest(unittest.TestCase):
    def check_policy(self, policy, exists=True):
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / "egress-firewall.yaml"
            if exists:
                path.write_text("", encoding="utf-8")
            with mock.patch.object(check, "POLICY_PATH", path), mock.patch.object(check, "load_yaml", return_value=policy):
                return check.check_policy()

    def test_valid_policy_passes(self):
        self.assertEqual(self.check_policy({"mode": "enforce", "allow": ["api.anthropic.com"]}), [])

    def test_missing_policy_is_reported(self):
        self.assertIn("missing", self.check_policy(None, exists=False)[0])

    def test_non_mapping_policy_is_reported(self):
        self.assertIn("mode: enforce", self.check_policy(["api.anthropic.com"])[0])

    def test_wrong_mode_is_reported(self):
        errors = self.check_policy({"mode": "audit", "allow": ["api.anthropic.com"]})
        self.assertIn("'audit'", errors[0])

    def test_missing_or_empty_allow_is_reported(self):
        self.assertTrue(any("missing or empty" in error for error in self.check_policy({"mode": "enforce"})))
        self.assertTrue(any("missing or empty" in error for error in self.check_policy({"mode": "enforce", "allow": []})))

    def test_wildcard_host_is_reported(self):
        errors = self.check_policy({"mode": "enforce", "allow": ["*.anthropic.com"]})
        self.assertIn("contains '*'", errors[0])


class LocalActionAndYqFallbackTest(unittest.TestCase):
    def test_local_action_with_claude_args_is_detected(self):
        action = {"inputs": {"claude_args": {"default": ""}}}
        with mock.patch.object(check, "load_local_action", return_value=action):
            step = {"uses": "./local-action"}
            self.assertTrue(check.runs_claude_code_action(step))
            self.assertTrue(check.job_calls_claude({"steps": [step]}))

    def test_local_action_with_marker_is_detected(self):
        action = {"runs": {"env": {"ANTHROPIC_FEDERATION_RULE_ID": "abc"}}}
        with mock.patch.object(check, "load_local_action", return_value=action):
            self.assertTrue(check.job_calls_claude({"steps": [{"uses": "./local-action"}]}))

    def test_load_local_action_reads_action_yml(self):
        with tempfile.TemporaryDirectory(dir=".") as tmp:
            action_dir = pathlib.Path(tmp)
            (action_dir / "action.yml").write_text("inputs:\n  claude_args: {}\n", encoding="utf-8")
            with mock.patch.object(check, "load_yaml", return_value={"inputs": {"claude_args": {}}}) as loader:
                self.assertEqual(check.load_local_action(f"./{action_dir.name}"), {"inputs": {"claude_args": {}}})
                loader.assert_called_once()
                self.assertEqual(loader.call_args[0][0].name, "action.yml")

    def test_load_yaml_uses_yq_when_pyyaml_missing(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / "workflow.yml"
            path.write_text("name: Test\non: push\n", encoding="utf-8")
            with mock.patch.dict("sys.modules", {"yaml": None}):
                parsed = check.load_yaml(path)
            self.assertEqual(parsed["name"], "Test")

    def test_load_yaml_reports_invalid_yaml(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / "workflow.yml"
            path.write_text("name: [unclosed\n", encoding="utf-8")
            with mock.patch.dict("sys.modules", {"yaml": None}), self.assertRaises(SystemExit) as caught:
                check.load_yaml(path)
            self.assertIn("could not parse it", str(caught.exception))

    def test_check_job_reports_default_mode_in_job(self):
        job = {
            "runs-on": "ubuntu-24.04-firewall",
            "defaultMode": "acceptEdits",
            "steps": [claude_step("--permission-mode auto")],
        }
        errors = check.check_job("test.yml", "claude", job, {})
        self.assertTrue(any("defaultMode" in e for e in errors))

    def test_exempt_from_firewall_runner_prints_reason(self):
        key = "test.yml:claude"
        job = {"runs-on": "ubuntu-latest", "steps": [claude_step("--permission-mode auto")]}
        with mock.patch.dict(check.EXEMPT_FROM_FIREWALL_RUNNER, {key: "test exemption"}):
            buf = io.StringIO()
            with contextlib.redirect_stdout(buf):
                errors = check.check_job("test.yml", "claude", job, {})
            self.assertEqual(errors, [])
            self.assertIn("test exemption", buf.getvalue())


if __name__ == "__main__":
    unittest.main()
