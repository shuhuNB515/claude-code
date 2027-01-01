#!/usr/bin/env python3
"""Unit tests for the example Bash command validator hook."""

import json
import subprocess
import sys
import unittest
from pathlib import Path

SCRIPT = Path(__file__).with_name("bash_command_validator_example.py")


def run_hook(payload):
    return subprocess.run(
        [sys.executable, str(SCRIPT)],
        input=json.dumps(payload),
        text=True,
        capture_output=True,
    )


class ValidatorTest(unittest.TestCase):
    def assertBlocked(self, command):
        result = run_hook({"tool_name": "Bash", "tool_input": {"command": command}})
        self.assertEqual(result.returncode, 2, f"expected block for {command!r}: {result.stderr}")

    def assertAllowed(self, command):
        result = run_hook({"tool_name": "Bash", "tool_input": {"command": command}})
        self.assertEqual(result.returncode, 0, f"expected allow for {command!r}: {result.stderr}")

    def test_plain_commands_are_caught(self):
        self.assertBlocked("grep -R foo .")
        self.assertBlocked("find . -name '*.log'")

    def test_prefixes_before_grep_are_caught(self):
        self.assertBlocked("sudo grep -R foo .")
        self.assertBlocked("FOO=1 grep -R foo .")
        self.assertBlocked('MSG="a b" grep -R foo .')
        self.assertBlocked("env FOO=1 grep -R foo .")
        self.assertBlocked("cd /tmp && grep -R foo .")
        self.assertBlocked("echo start; grep -R foo .")
        self.assertBlocked("command grep -R foo .")

    def test_downstream_filter_is_not_flagged(self):
        self.assertAllowed("cat foo | grep bar")

    def test_leading_pipeline_command_is_caught(self):
        self.assertBlocked("grep foo | wc -l")

    def test_non_string_command_does_not_crash(self):
        for command in (None, 123, ["grep", "foo"]):
            result = run_hook({"tool_name": "Bash", "tool_input": {"command": command}})
            self.assertEqual(result.returncode, 0)
            self.assertNotIn("Traceback", result.stderr)

    def test_other_tools_are_ignored(self):
        result = run_hook({"tool_name": "Read", "tool_input": {"command": "grep foo"}})
        self.assertEqual(result.returncode, 0)


if __name__ == "__main__":
    unittest.main()
