#!/usr/bin/env python3
"""Regression tests for the dispatch step in issue-opened-dispatch.yml.

Executes the workflow's real `run: |` block with a stub `gh` on PATH.
Run from the repository root: python3 .github/scripts/test_issue_opened_dispatch.py
"""

import json
import os
import pathlib
import re
import stat
import subprocess
import sys
import tempfile

WORKFLOW = pathlib.Path(".github/workflows/issue-opened-dispatch.yml")


def run_step(env, *, gh_exit=0):
    lines = WORKFLOW.read_text(encoding="utf-8").splitlines()
    match = next((i for i, line in enumerate(lines) if re.match(r"^\s*run:\s*\|\s*$", line)), None)
    if match is None:
        raise AssertionError("no `run: |` block found")
    indent = len(lines[match]) - len(lines[match].lstrip())
    block = []
    for line in lines[match + 1 :]:
        if line.strip() and len(line) - len(line.lstrip()) <= indent:
            break
        block.append(line[indent + 2 :] if line.startswith(" " * (indent + 2)) else line)
    script = "\n".join(block)

    with tempfile.TemporaryDirectory() as temp:
        calls = pathlib.Path(temp) / "calls.log"
        gh = pathlib.Path(temp) / "gh"
        gh.write_text(
            "#!/bin/sh\n"
            'printf "%s\\n" "$*" >> "$GH_CALLS"\n'
            f"exit {gh_exit}\n",
            encoding="utf-8",
        )
        gh.chmod(gh.stat().st_mode | stat.S_IXUSR)
        result_env = dict(os.environ)
        result_env.update(env)
        result_env["PATH"] = temp + os.pathsep + result_env["PATH"]
        result_env["GH_CALLS"] = str(calls)
        proc = subprocess.run(["bash", "-c", script], env=result_env, capture_output=True, text=True)
        return proc, (calls.read_text(encoding="utf-8") if calls.exists() else "")


def base_env(**overrides):
    env = {
        "TARGET_REPO": "example/target-repo",
        "GH_TOKEN": "test-token",
        "ISSUE_URL": "https://github.com/anthropics/claude-code/issues/123",
        "ISSUE_NUMBER": "123",
    }
    env.update(overrides)
    return env


def main():
    checks = []
    passed = 0

    def check(name, condition, detail=""):
        nonlocal passed
        checks.append((name, condition, detail))
        if condition:
            passed += 1
            print(f"PASS {name}")
        else:
            print(f"FAIL {name}: {detail}")

    proc, calls = run_step(base_env())
    check("valid config dispatches", proc.returncode == 0 and "repos/example/target-repo/dispatches" in calls, calls + proc.stderr)
    check("includes issue number and url", "client_payload[issue_number]=123" in calls and "client_payload[issue_url]=" in calls, calls)
    check("no warning on success", "::warning::" not in proc.stdout + proc.stderr, proc.stdout + proc.stderr)

    for label, overrides in (
        ("missing TARGET_REPO", {"TARGET_REPO": ""}),
        ("missing GH_TOKEN", {"GH_TOKEN": ""}),
        ("malformed TARGET_REPO", {"TARGET_REPO": "not-a-repo"}),
        ("nested TARGET_REPO", {"TARGET_REPO": "a/b/c"}),
    ):
        proc, calls = run_step(base_env(**overrides))
        check(f"{label} warns and does not call gh", proc.returncode == 0 and "::warning::" in proc.stdout and not calls, calls + proc.stdout)

    proc, calls = run_step(base_env(), gh_exit=1)
    check("dispatch failure warns but does not fail issue", proc.returncode == 0 and "::warning::Failed to dispatch" in proc.stdout, proc.stdout + proc.stderr)

    print(f"\n{passed}/{len(checks)} checks passed")
    return 0 if passed == len(checks) else 1


if __name__ == "__main__":
    sys.exit(main())
