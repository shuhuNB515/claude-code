#!/usr/bin/env bash
#
# Tests for the shell scripts in scripts/ that talk to GitHub.
# Run from anywhere: bash scripts/tests/shell_scripts.test.sh
#
# Each test runs a script with a stub `gh` first on PATH. The stub records the
# arguments it was called with, so the tests assert what would be sent to GitHub.

set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

mkdir -p "$TMP/bin"
cat > "$TMP/bin/gh" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$GH_LOG"
if [[ "$1 $2" == "label list" ]]; then
  printf 'bug\nenhancement\nneeds-repro\nneeds-info\nstale\ninvalid\n'
fi
exit 0
STUB
chmod +x "$TMP/bin/gh"

export PATH="$TMP/bin:$PATH"
export GH_REPO="anthropics/claude-code"
export GH_LOG="$TMP/gh.log"
unset GITHUB_REPOSITORY || true

PASS=0
FAIL=0

ok() { PASS=$((PASS + 1)); printf 'ok   %s\n' "$1"; }
fail() { FAIL=$((FAIL + 1)); printf 'FAIL %s\n' "$1"; }

assert_status() { # name expected actual
  if [[ "$2" == "$3" ]]; then ok "$1"; else fail "$1 (status $3, expected $2)"; fi
}

assert_contains() { # name needle haystack
  case "$3" in
    *"$2"*) ok "$1" ;;
    *) fail "$1 (missing: $2)"; printf '  in: %s\n' "$3" ;;
  esac
}

assert_not_contains() { # name needle haystack
  case "$3" in
    *"$2"*) fail "$1 (unexpected: $2)" ;;
    *) ok "$1" ;;
  esac
}

assert_empty() { # name value
  if [[ -z "$2" ]]; then ok "$1"; else fail "$1 (unexpected call: $2)"; fi
}

# Runs a command with an empty gh log and records its output, status and gh calls.
run() {
  : > "$GH_LOG"
  OUTPUT="$("$@" 2>&1)"
  STATUS=$?
  CALLS="$(cat "$GH_LOG")"
}

event() { # writes a GITHUB_EVENT_PATH payload for issue $1
  printf '{"issue": {"number": %s}}' "$1" > "$TMP/event.json"
  export GITHUB_EVENT_PATH="$TMP/event.json"
}

echo "== scripts/gh.sh"

run "$ROOT/scripts/gh.sh" issue view 123
assert_status "issue view with no flags" 0 "$STATUS"
assert_contains "issue view calls gh" "issue view 123" "$CALLS"

run "$ROOT/scripts/gh.sh" issue view 123 --comments
assert_status "issue view --comments" 0 "$STATUS"
assert_contains "issue view passes --comments" "issue view 123 --comments" "$CALLS"

run "$ROOT/scripts/gh.sh" issue list --state open --limit 20
assert_status "issue list" 0 "$STATUS"
assert_contains "issue list passes flags" "issue list --state open --limit 20" "$CALLS"

run "$ROOT/scripts/gh.sh" search issues "bug report" --limit 10
assert_status "search issues" 0 "$STATUS"
assert_contains "search issues scopes to the repo" "search issues bug report --repo anthropics/claude-code --limit 10" "$CALLS"

run "$ROOT/scripts/gh.sh" label list --limit 100
assert_status "label list" 0 "$STATUS"
assert_contains "label list passes --limit" "label list --limit 100" "$CALLS"

run "$ROOT/scripts/gh.sh" pr view 1
assert_status "rejects other subcommands" 1 "$STATUS"
assert_contains "rejection names the allowed commands" "only 'issue view'" "$OUTPUT"
assert_empty "rejected subcommand does not call gh" "$CALLS"

run "$ROOT/scripts/gh.sh" issue view 123 --json body
assert_status "rejects other flags" 1 "$STATUS"
assert_contains "flag rejection names allowed flags" "only --comments, --state, --limit, --label flags are allowed" "$OUTPUT"
assert_empty "rejected flag does not call gh" "$CALLS"

run "$ROOT/scripts/gh.sh" issue view abc
assert_status "issue view needs a number" 1 "$STATUS"
assert_contains "numeric issue number message" "numeric issue number" "$OUTPUT"

run "$ROOT/scripts/gh.sh" issue view
assert_status "issue view needs an argument" 1 "$STATUS"

run "$ROOT/scripts/gh.sh" search issues "repo:other/repo bug"
assert_status "search rejects repo: qualifier" 1 "$STATUS"
assert_contains "search qualifier message" "must not contain repo:, org:, or user:" "$OUTPUT"
assert_empty "rejected search does not call gh" "$CALLS"

run "$ROOT/scripts/gh.sh" issue list extra
assert_status "issue list rejects positional arguments" 1 "$STATUS"
assert_contains "positional rejection message" "do not accept positional arguments" "$OUTPUT"

run env GH_REPO=not-a-repo "$ROOT/scripts/gh.sh" issue view 123
assert_status "rejects a malformed repository" 1 "$STATUS"
assert_contains "repository format message" "owner/repo format" "$OUTPUT"

echo "== scripts/edit-issue-labels.sh"

event 123
run "$ROOT/scripts/edit-issue-labels.sh" --add-label bug --add-label nope --remove-label stale --remove-label ghost
assert_status "adds and removes known labels" 0 "$STATUS"
assert_contains "only known labels reach gh" "issue edit 123 --add-label bug --remove-label stale" "$CALLS"
assert_not_contains "unknown add label is filtered" "nope" "$CALLS"
assert_not_contains "unknown remove label is filtered" "ghost" "$CALLS"

run "$ROOT/scripts/edit-issue-labels.sh" --add-label nope --remove-label ghost
assert_status "no known labels exits 0" 0 "$STATUS"
assert_not_contains "no known labels does not edit the issue" "issue edit" "$CALLS"

run "$ROOT/scripts/edit-issue-labels.sh" --add-label bug
assert_status "adds a label without --remove-label" 0 "$STATUS"
assert_contains "add-only reaches gh" "issue edit 123 --add-label bug" "$CALLS"

run "$ROOT/scripts/edit-issue-labels.sh" --remove-label stale
assert_status "removes a label without --add-label" 0 "$STATUS"
assert_contains "remove-only reaches gh" "issue edit 123 --remove-label stale" "$CALLS"

run "$ROOT/scripts/edit-issue-labels.sh" --add-label bug --bogus
assert_status "unknown argument exits 1" 1 "$STATUS"
assert_contains "unknown argument message" "unknown argument" "$OUTPUT"
assert_empty "unknown argument calls nothing" "$CALLS"

run "$ROOT/scripts/edit-issue-labels.sh"
assert_status "no labels given exits 1" 1 "$STATUS"

printf '{"issue": {}}' > "$TMP/event.json"
run "$ROOT/scripts/edit-issue-labels.sh" --add-label bug
assert_status "event without an issue number exits 1" 1 "$STATUS"
assert_contains "missing issue number message" "no issue number" "$OUTPUT"

echo "== scripts/comment-on-duplicates.sh"

event 123
run "$ROOT/scripts/comment-on-duplicates.sh" --potential-duplicates 456 789
assert_status "posts a comment for duplicates" 0 "$STATUS"
assert_contains "comment lists the first duplicate" "https://github.com/anthropics/claude-code/issues/456" "$CALLS"
assert_contains "comment lists the second duplicate" "https://github.com/anthropics/claude-code/issues/789" "$CALLS"
assert_contains "comment announces auto-close" "automatically closed as a duplicate in 3 days" "$CALLS"

run "$ROOT/scripts/comment-on-duplicates.sh" --potential-duplicates 1 2 3 4
assert_status "more than 3 duplicates exits 1" 1 "$STATUS"
assert_contains "too many duplicates message" "at most 3" "$OUTPUT"
assert_empty "too many duplicates calls nothing" "$CALLS"

run "$ROOT/scripts/comment-on-duplicates.sh" --potential-duplicates 456 abc
assert_status "non-numeric duplicate exits 1" 1 "$STATUS"
assert_contains "non-numeric message" "must be a number" "$OUTPUT"

run "$ROOT/scripts/comment-on-duplicates.sh" --potential-duplicates
assert_status "missing duplicates exits 1" 1 "$STATUS"
assert_contains "missing duplicates message" "at least one issue number" "$OUTPUT"

run "$ROOT/scripts/comment-on-duplicates.sh" --bogus
assert_status "unknown argument exits 1" 1 "$STATUS"

echo
echo "passed: $PASS, failed: $FAIL"
[[ "$FAIL" -eq 0 ]]
