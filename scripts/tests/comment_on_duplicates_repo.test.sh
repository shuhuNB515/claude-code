#!/usr/bin/env bash
# Regression tests for repository scoping in comment-on-duplicates.sh.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
SCRIPT="$ROOT/scripts/comment-on-duplicates.sh"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

CALL_LOG="$TMP/calls.log"
: > "$CALL_LOG"

cat > "$TMP/gh" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$CALL_LOG"
exit 0
EOF
chmod +x "$TMP/gh"
export CALL_LOG

cat > "$TMP/event.json" <<'EOF'
{"issue": {"number": 42}}
EOF
export GITHUB_EVENT_PATH="$TMP/event.json"

passed=0
failed=0
check() {
  local name="$1" cond="$2"
  if eval "$cond"; then
    echo "PASS $name"
    passed=$((passed + 1))
  else
    echo "FAIL $name"
    failed=$((failed + 1))
  fi
}

# Default (event has no GITHUB_REPOSITORY): upstream fallback.
: > "$CALL_LOG"
env -u GITHUB_REPOSITORY PATH="$TMP:$PATH" bash "$SCRIPT" --potential-duplicates 7 >/dev/null
check "default repo is upstream" 'grep -q -- "--repo anthropics/claude-code" "$CALL_LOG"'
check "comment URL uses upstream" 'grep -q "https://github.com/anthropics/claude-code/issues/7" "$CALL_LOG"'

# Fork GITHUB_REPOSITORY: all gh calls and the comment URL use the fork.
: > "$CALL_LOG"
GITHUB_REPOSITORY="shuhuNB515/claude-code" PATH="$TMP:$PATH" bash "$SCRIPT" --potential-duplicates 7 >/dev/null
check "fork repo used in gh issue view" 'grep -q "issue view 42 --repo shuhuNB515/claude-code" "$CALL_LOG"'
check "fork repo used in gh issue comment" 'grep -q "issue comment 42 --repo shuhuNB515/claude-code" "$CALL_LOG"'
check "fork repo used in comment URL" 'grep -q "https://github.com/shuhuNB515/claude-code/issues/7" "$CALL_LOG"'
check "upstream not referenced" '! grep -q "anthropics/claude-code" "$CALL_LOG"'

# Invalid GITHUB_REPOSITORY fails fast before calling gh.
: > "$CALL_LOG"
if GITHUB_REPOSITORY="not-a-repo" PATH="$TMP:$PATH" bash "$SCRIPT" --potential-duplicates 7 >/dev/null 2>&1; then
  check "invalid GITHUB_REPOSITORY rejected" 'false'
else
  check "invalid GITHUB_REPOSITORY rejected" '[[ ! -s "$CALL_LOG" ]]'
fi

echo "passed: $passed, failed: $failed"
[[ "$failed" -eq 0 ]]
