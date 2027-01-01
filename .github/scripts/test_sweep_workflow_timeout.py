#!/usr/bin/env python3
"""Check that the scheduled sweep workflow bounds its runtime."""

import json
import subprocess
import sys

WORKFLOW = ".github/workflows/sweep.yml"


def main():
    data = json.loads(
        subprocess.run(["yq", "-o=json", ".", WORKFLOW], check=True, capture_output=True, text=True).stdout
    )
    job = data["jobs"]["sweep"]
    timeout = job.get("timeout-minutes")
    ok = isinstance(timeout, int) and 10 <= timeout <= 60
    print(("PASS " if ok else "FAIL ") + f"sweep job timeout-minutes={timeout} (expected 10..60)")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
