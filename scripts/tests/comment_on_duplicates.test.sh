#!/usr/bin/env bash
# Tests for comment-on-duplicates.sh using a stub `gh`.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
SCRIPT="$ROOT/scripts/comment-on-duplicates.sh"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

mkdir -p "$TMP/bin"
cat > "$TMP/bin/gh" <<'STUB'
#!/usr/bin/env bash
echo "gh $*" >> "$CALLS_LOG"
case "$1 $2" in
  "issue view")
    # Any numeric issue/PR number exists in this stub.
    exit 0
    ;;
  "api repos/anthropics/claude-code/issues/"*)
    number="${2##*/}"
    case ",${PR_NUMBERS}," in
      *,"$number",*) echo "true" ;;
      *) echo "false" ;;
    esac
    ;;
  "issue comment")
    echo "commented" >> "$COMMENTS_LOG"
    ;;
  *) echo "unexpected gh call: $*" >&2; exit 2 ;;
esac
STUB
chmod +x "$TMP/bin/gh"

event="$TMP/event.json"
printf '{"issue":{"number":100}}\n' > "$event"
export GITHUB_EVENT_PATH="$event"
export PATH="$TMP/bin:$PATH"
export CALLS_LOG="$TMP/calls.log"
export COMMENTS_LOG="$TMP/comments.log"

pass=0
fail=0
check() {
  local name="$1" expected_exit="$2" expected_comments="$3" pr_numbers="$4"
  shift 4
  : > "$CALLS_LOG"; : > "$COMMENTS_LOG"
  export PR_NUMBERS="$pr_numbers"
  set +e
  bash "$SCRIPT" "$@" > "$TMP/stdout" 2> "$TMP/stderr"
  local code=$?
  set -e
  local comments
  comments=$(wc -l < "$COMMENTS_LOG" | tr -d ' ')
  if [[ "$code" == "$expected_exit" && "$comments" == "$expected_comments" ]]; then
    echo "PASS $name"
    pass=$((pass + 1))
  else
    echo "FAIL $name (exit=$code expected=$expected_exit comments=$comments expected=$expected_comments)"
    echo "  stderr: $(head -2 "$TMP/stderr" | tr '\n' ' ')"
    fail=$((fail + 1))
  fi
}

check "PR as duplicate is rejected" 1 0 "200" --potential-duplicates 200
check "PR as base is rejected" 1 0 "100" --potential-duplicates 300
check "issue duplicate posts one comment" 0 1 "" --potential-duplicates 300
check "two issue duplicates post one comment" 0 1 "999" --potential-duplicates 300 400

echo "passed: $pass, failed: $fail"
[[ "$fail" -eq 0 ]]
