#!/usr/bin/env python3
"""Check the job-level `if:` gate in issue-lifecycle-comment.yml.

Reads the workflow's real `if:` expression and evaluates it against synthetic
GitHub event payloads. Run from the repository root:
python3 .github/scripts/test_lifecycle_comment_gate.py
"""

import json
import pathlib
import re
import subprocess
import sys

WORKFLOW = pathlib.Path(".github/workflows/issue-lifecycle-comment.yml")
LIFECYCLE = pathlib.Path("scripts/issue-lifecycle.ts")


def workflow_json():
    result = subprocess.run(
        ["yq", "-o=json", ".", str(WORKFLOW)], check=True, capture_output=True, text=True
    )
    return json.loads(result.stdout)


def gate_expression():
    job = workflow_json()["jobs"]["comment"]
    expr = job.get("if", "")
    expr = re.sub(r"^\s*>-\s*", "", expr)
    return " ".join(line.strip() for line in expr.splitlines())


def evaluate(expr, github):
    """Evaluate the subset of GitHub Actions expressions used by this gate."""
    if not expr:
        return False
    py = re.sub(r"fromJSON\((?P<q>['\"])(?P<s>.*?)(?P=q)\)", lambda m: repr(json.loads(m.group("s"))), expr)
    py = py.replace("&&", " and ").replace("||", " or ")
    py = re.sub(r"\bcontains\(([^,]+),\s*([^)]+)\)", r"contains(\1, \2)", py)
    # 'contains(a, b)' in GHA checks whether a contains b; for a list, b in a.
    def contains(a, b):
        if isinstance(a, list):
            return b in a
        return str(b) in str(a)
    # github.event.label.name -> dict lookup
    py = re.sub(r"github\.event\.(\w+)\.(\w+)\.(\w+)", r"github['event']['\1']['\2']['\3']", py)
    py = re.sub(r"github\.event\.(\w+)\.(\w+)", r"github['event']['\1']['\2']", py)
    return bool(eval(py, {"__builtins__": {}}, {"github": github, "contains": contains}))


def main():
    expr = gate_expression()
    checks = []

    def check(name, got, expected):
        checks.append((name, got == expected))
        print(("PASS " if got == expected else "FAIL ") + name + ("" if got == expected else f" (got {got}, want {expected})"))

    lifecycle_labels = set(re.findall(r'label:\s*"([^"]+)"', LIFECYCLE.read_text(encoding="utf-8")))
    listed = (
        set(re.findall(r'"([^"]+)"', expr.split("fromJSON", 1)[1].split(")", 1)[0]))
        if "fromJSON" in expr
        else set()
    )
    check("gate lists exactly the lifecycle labels", listed, lifecycle_labels)
    check("job has `if:` gate", bool(expr), True)

    def payload(state, label):
        return {"event": {"issue": {"state": state}, "label": {"name": label}}}

    for label in sorted(lifecycle_labels):
        check(f"open + {label} runs", evaluate(expr, payload("open", label)), True)
        check(f"closed + {label} skipped", evaluate(expr, payload("closed", label)), False)

    for label in ("bug", "enhancement", "area:security", "has repro"):
        check(f"open + non-lifecycle {label} skipped", evaluate(expr, payload("open", label)), False)

    check("job has timeout-minutes", "timeout-minutes" in workflow_json()["jobs"]["comment"], True)

    passed = sum(ok for _, ok in checks)
    print(f"\n{passed}/{len(checks)} checks passed")
    return 0 if passed == len(checks) else 1


if __name__ == "__main__":
    sys.exit(main())
