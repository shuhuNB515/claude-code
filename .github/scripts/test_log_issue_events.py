#!/usr/bin/env python3
"""Regression tests for the run step in log-issue-events.yml.

The step's shell script is executed directly from the YAML file (not copied
here), with a stub `curl` on PATH capturing the HTTP POST body.
Run from the repository root: python3 .github/scripts/test_log_issue_events.py
"""

import json
import os
import pathlib
import re
import stat
import subprocess
import sys
import tempfile

WORKFLOW = pathlib.Path(".github/workflows/log-issue-events.yml")


def run_step(env):
    """Extract the `run: |` block and execute it with a stub curl on PATH."""
    lines = WORKFLOW.read_text(encoding="utf-8").splitlines()
    match = next((i for i, line in enumerate(lines) if re.match(r"^\s*run:\s*\|\s*$", line)), None)
    if match is None:
        raise AssertionError("no `run: |` block found in log-issue-events.yml")
    indent = len(lines[match]) - len(lines[match].lstrip())
    block = []
    for line in lines[match + 1 :]:
        if line.strip() and len(line) - len(line.lstrip()) <= indent:
            break
        block.append(line[indent + 2 :] if line.startswith(" " * (indent + 2)) else line)
    script = "\n".join(block)

    with tempfile.TemporaryDirectory() as temp:
        payload_path = pathlib.Path(temp) / "payload.json"
        url_path = pathlib.Path(temp) / "url.txt"
        curl = pathlib.Path(temp) / "curl"
        curl.write_text(
            "#!/bin/sh\n"
            'printf "%s\\n" "$*" > "$URL_PATH"\n'
            'cat > "$PAYLOAD_PATH"\n',
            encoding="utf-8",
        )
        curl.chmod(curl.stat().st_mode | stat.S_IXUSR)
        result_env = dict(os.environ)
        result_env.update(env)
        result_env["PATH"] = temp + os.pathsep + result_env["PATH"]
        result_env["PAYLOAD_PATH"] = str(payload_path)
        result_env["URL_PATH"] = str(url_path)
        proc = subprocess.run(
            ["bash", "-c", script],
            env=result_env,
            capture_output=True,
            text=True,
            check=False,
        )
        url = url_path.read_text(encoding="utf-8") if url_path.exists() else ""
        payload = payload_path.read_text(encoding="utf-8") if payload_path.exists() else ""
    return proc, url, payload


def base_env(**overrides):
    env = {
        "STATSIG_API_KEY": "secret-test-key",
        "EVENT_ACTION": "opened",
        "ISSUE_NUMBER": "12345",
        "REPO": "anthropics/claude-code",
        "ISSUE_TITLE": "A normal issue title",
        "AUTHOR": "octocat",
        "CREATED_AT": "2026-01-01T00:00:00Z",
        "CLOSED_AT": "",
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

    source = WORKFLOW.read_text(encoding="utf-8")
    check("subscribes to opened and closed", "types: [opened, closed]" in source)

    # opened -> github_issue_created
    proc, url, payload = run_step(base_env())
    data = json.loads(payload) if payload else {}
    event = data.get("events", [{}])[0] if data.get("events") else {}
    check("opened exit 0", proc.returncode == 0, proc.stderr)
    check("opened eventName", event.get("eventName") == "github_issue_created", event)
    check(
        "opened metadata",
        event.get("metadata", {}).get("issue_number") == "12345"
        and event.get("metadata", {}).get("created_at") == "2026-01-01T00:00:00Z"
        and "closed_at" not in event.get("metadata", {}),
        event,
    )
    check("time is epoch ms", isinstance(event.get("time"), int) and len(str(event["time"])) == 13, event)
    check(
        "posts to Statsig with API key",
        "https://events.statsigapi.net/v1/log_event" in url
        and "statsig-api-key: secret-test-key" in url,
        url,
    )

    # closed -> github_issue_closed + closed_at
    proc, _, payload = run_step(
        base_env(EVENT_ACTION="closed", CLOSED_AT="2026-01-02T00:00:00Z")
    )
    event = json.loads(payload)["events"][0] if payload else {}
    check("closed exit 0", proc.returncode == 0, proc.stderr)
    check("closed eventName", event.get("eventName") == "github_issue_closed", event)
    check(
        "closed metadata includes closed_at",
        event.get("metadata", {}).get("closed_at") == "2026-01-02T00:00:00Z",
        event,
    )

    # Hostile title with quotes, backslashes, newlines, control chars and shell syntax.
    nasty = 'Fix "quotes" \\ backslash\nnewline `id` $(touch /tmp/pwned)\t\x01'
    proc, _, payload = run_step(base_env(ISSUE_TITLE=nasty))
    event = json.loads(payload)["events"][0] if payload else {}
    check("hostile title exit 0", proc.returncode == 0, proc.stderr)
    check("hostile title round-trips", event.get("metadata", {}).get("title") == nasty, event)

    # Unknown action fails loudly instead of silently logging a misleading event.
    proc, _, payload = run_step(base_env(EVENT_ACTION="reopened"))
    check("unknown action fails", proc.returncode != 0 and not payload, proc.stderr)

    print(f"\n{passed}/{len(checks)} checks passed")
    return 0 if passed == len(checks) else 1


if __name__ == "__main__":
    sys.exit(main())
