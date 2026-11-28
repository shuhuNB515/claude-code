#!/usr/bin/env python3
"""Tests for check_workflow_hardening.py.

Run from anywhere:

    python3 .github/scripts/test_check_workflow_hardening.py

The unit tests build a throwaway repository layout in a temp directory and
call `check_workflow_file` directly. The end-to-end tests run the checker as a
subprocess against the real repository.
"""

import os
import pathlib
import shutil
import subprocess
import sys
import tempfile
import textwrap
import unittest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import check_workflow_hardening as checker  # noqa: E402

FIREWALL = "ubuntu-24.04-firewall"

COMPLIANT_CLAUDE_STEP = textwrap.dedent(
    """
    - name: Run Claude
      uses: anthropics/claude-code-action@v1
      with:
        claude_args: "--permission-mode auto --model claude-opus-4-6"
    """
)

# A composite action with no claude_args input, whose embedded step calls the
# Claude Code action directly. runs_claude_code_action() misses this shape.
COMPOSITE_ACTION = textwrap.dedent(
    """
    name: 'My Claude Wrapper'
    description: 'Runs Claude without exposing a claude_args input'
    inputs: {}
    runs:
      using: composite
      steps:
        - name: Run Claude
          uses: anthropics/claude-code-action@v1
          with:
            claude_args: "--model claude-opus-4-6"
    """
)

COMPOSITE_COMPLIANT_ACTION = COMPOSITE_ACTION.replace(
    'claude_args: "--model claude-opus-4-6"',
    'claude_args: "--permission-mode auto --model claude-opus-4-6"',
)


def write(pathlib_path: pathlib.Path, content: str) -> None:
    pathlib_path.parent.mkdir(parents=True, exist_ok=True)
    pathlib_path.write_text(textwrap.dedent(content), encoding="utf-8")


def indent(snippet: str, width: int) -> str:
    """Indent a non-empty snippet for embedding in a YAML mapping value."""
    return textwrap.indent(snippet.strip("\n"), " " * width)


class CheckerTestCase(unittest.TestCase):
    """Base that builds a throwaway repo layout and chdirs into it."""

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.root = pathlib.Path(self._tmp.name)
        self._old_cwd = os.getcwd()
        os.chdir(self.root)
        self.addCleanup(self._old_cwd and os.chdir, self._old_cwd)
        self.addCleanup(self._tmp.cleanup)

    def errors_for(self, rel_path: str) -> list[str]:
        errors: list[str] = []
        checker.check_workflow_file(checker.WORKFLOW_DIR / rel_path, errors)
        return errors


class ReusableWorkflowTests(CheckerTestCase):
    def test_noncompliant_child_is_checked_through_parent(self):
        write(
            self.root / ".github/workflows/parent.yml",
            """
            name: Parent
            on: push
            jobs:
              delegate:
                uses: ./.github/workflows/child.yml
            """,
        )
        write(
            self.root / ".github/workflows/child.yml",
            f"""
            name: Child
            on:
              workflow_call:
            jobs:
              call-claude:
                runs-on: ubuntu-latest
                steps:
                  - uses: anthropics/claude-code-action@v1
                    with:
                      claude_args: "--model claude-opus-4-6"
            """,
        )
        errors = self.errors_for("parent.yml")
        joined = "\n".join(errors)
        # Both the firewall rule and the auto-mode rule apply to the child job,
        # and messages name child.yml, not parent.yml.
        self.assertIn("child.yml", joined)
        self.assertIn(FIREWALL, joined)
        self.assertIn("auto", joined)
        self.assertEqual(len(errors), 2)

    def test_compliant_child_produces_no_errors(self):
        write(
            self.root / ".github/workflows/parent.yml",
            """
            name: Parent
            on: push
            jobs:
              delegate:
                uses: ./.github/workflows/child.yml
            """,
        )
        write(
            self.root / ".github/workflows/child.yml",
            f"""
            name: Child
            on:
              workflow_call:
            jobs:
              call-claude:
                runs-on: {FIREWALL}
                steps:
{indent(COMPLIANT_CLAUDE_STEP, 16)}
            """,
        )
        self.assertEqual(self.errors_for("parent.yml"), [])

    def test_reference_cycle_terminates(self):
        for name, other in (("a.yml", "b.yml"), ("b.yml", "a.yml")):
            write(
                self.root / f".github/workflows/{name}",
                f"""
                name: {name}
                on:
                  workflow_call:
                jobs:
                  delegate:
                    uses: ./.github/workflows/{other}
                """,
            )
        # Neither file calls Claude directly, so nothing to check, but the
        # walk must terminate rather than recurse forever.
        self.assertEqual(self.errors_for("a.yml"), [])

    def test_remote_reusable_workflow_is_left_alone(self):
        # Remote workflows are opaque; CLAUDE.md asks for manual review. The
        # checker must neither crash nor invent errors.
        write(
            self.root / ".github/workflows/parent.yml",
            """
            name: Parent
            on: push
            jobs:
              delegate:
                uses: some-org/some-repo/.github/workflows/child.yml@v1
            """,
        )
        self.assertEqual(self.errors_for("parent.yml"), [])


class CompositeActionTests(CheckerTestCase):
    def test_composite_action_job_requires_firewall_runner(self):
        write(self.root / ".github/actions/wrapper/action.yml", COMPOSITE_ACTION)
        write(
            self.root / ".github/workflows/uses-composite.yml",
            """
            name: UsesComposite
            on: push
            jobs:
              job:
                runs-on: ubuntu-latest
                steps:
                  - uses: ./.github/actions/wrapper
            """,
        )
        errors = self.errors_for("uses-composite.yml")
        joined = "\n".join(errors)
        self.assertIn(FIREWALL, joined)

    def test_composite_embedded_args_are_checked(self):
        write(self.root / ".github/actions/wrapper/action.yml", COMPOSITE_ACTION)
        write(
            self.root / ".github/workflows/uses-composite.yml",
            f"""
            name: UsesComposite
            on: push
            jobs:
              job:
                runs-on: {FIREWALL}
                steps:
                  - uses: ./.github/actions/wrapper
            """,
        )
        errors = self.errors_for("uses-composite.yml")
        joined = "\n".join(errors)
        self.assertIn("embedded", joined)
        self.assertIn("auto", joined)

    def test_compliant_composite_passes(self):
        write(
            self.root / ".github/actions/wrapper/action.yml",
            COMPOSITE_COMPLIANT_ACTION,
        )
        write(
            self.root / ".github/workflows/uses-composite.yml",
            f"""
            name: UsesComposite
            on: push
            jobs:
              job:
                runs-on: {FIREWALL}
                steps:
                  - uses: ./.github/actions/wrapper
            """,
        )
        self.assertEqual(self.errors_for("uses-composite.yml"), [])

    def test_noncomposite_action_without_marker_is_ignored(self):
        write(
            self.root / ".github/actions/plain/action.yml",
            """
            name: 'Plain'
            runs:
              using: node20
              main: index.js
            """,
        )
        write(
            self.root / ".github/workflows/uses-plain.yml",
            """
            name: UsesPlain
            on: push
            jobs:
              job:
                runs-on: ubuntu-latest
                steps:
                  - uses: ./.github/actions/plain
            """,
        )
        self.assertEqual(self.errors_for("uses-plain.yml"), [])


class RegressionTests(CheckerTestCase):
    def test_direct_call_still_checked(self):
        write(
            self.root / ".github/workflows/direct.yml",
            """
            name: Direct
            on: push
            jobs:
              job:
                runs-on: ubuntu-latest
                steps:
                  - uses: anthropics/claude-code-action@v1
                    with:
                      claude_args: "--model claude-opus-4-6"
            """,
        )
        errors = self.errors_for("direct.yml")
        self.assertEqual(len(errors), 2)
        joined = "\n".join(errors)
        self.assertIn(FIREWALL, joined)
        self.assertIn("auto", joined)

    def test_dangerously_skip_permissions_still_rejected(self):
        write(
            self.root / ".github/workflows/direct.yml",
            f"""
            name: Direct
            on: push
            jobs:
              job:
                runs-on: {FIREWALL}
                steps:
                  - uses: anthropics/claude-code-action@v1
                    with:
                      claude_args: "--dangerously-skip-permissions"
            """,
        )
        joined = "\n".join(self.errors_for("direct.yml"))
        self.assertIn("dangerously-skip-permissions", joined)


class EndToEndTests(unittest.TestCase):
    """Run the checker as a subprocess against the real repository."""

    REPO_ROOT = pathlib.Path(__file__).resolve().parents[2]
    SCRIPT = pathlib.Path(__file__).resolve().parent / "check_workflow_hardening.py"

    def test_real_repo_passes(self):
        proc = subprocess.run(
            [sys.executable, str(self.SCRIPT)],
            cwd=self.REPO_ROOT,
            capture_output=True,
            text=True,
            timeout=120,
        )
        self.assertEqual(
            proc.returncode,
            0,
            f"checker failed on the real repo:\n{proc.stdout}\n{proc.stderr}",
        )
        self.assertIn("OK: checked", proc.stdout)

    def test_real_repo_flags_a_bad_temp_workflow(self):
        with tempfile.TemporaryDirectory() as tmp:
            # Copy the repo's .github into the temp dir so the real policy
            # file is present, then add a workflow that breaks the rules.
            shutil.copytree(
                self.REPO_ROOT / ".github", pathlib.Path(tmp) / ".github"
            )
            write(
                pathlib.Path(tmp) / ".github/workflows/zz-bad.yml",
                """
                name: Bad
                on: push
                jobs:
                  job:
                    runs-on: ubuntu-latest
                    steps:
                      - uses: anthropics/claude-code-action@v1
                """,
            )
            proc = subprocess.run(
                [sys.executable, str(self.SCRIPT)],
                cwd=tmp,
                capture_output=True,
                text=True,
                timeout=120,
            )
            self.assertEqual(proc.returncode, 1)
            self.assertIn("zz-bad.yml", proc.stdout + proc.stderr)


if __name__ == "__main__":
    unittest.main()
