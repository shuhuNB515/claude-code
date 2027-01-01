#!/usr/bin/env bash
# Argument and repo-binding tests for edit-issue-labels.sh using a stub `gh`.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
SCRIPT="$ROOT/scripts/edit-issue-labels.sh"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

mkdir -p "$TMP/bin"
cat > "$TMP/bin/gh" <<'STUB'
#!/usr/bin/env bash
echo "gh $*" >> "$CALLS_LOG"
case "$1 $2" in
  "label list") printf 'bug\nenhancement\nstale\n' ;;
  "issue edit") echo "edited" >> "$EDITS_LOG" ;;
  *) echo "unexpected gh call: $*" >&2; exit 2 ;;
esac
STUB
chmod +x "$TMP/bin/gh"

printf '{"issue":{"number":123}}\n' > "$TMP/event.json"
export GITHUB_EVENT_PATH="$TMP/event.json"
export PATH="$TMP/bin:$PATH"
export CALLS_LOG="$TMP/calls.log"
export EDITS_LOG="$TMP/edits.log"

# Run from a directory that is not a git checkout to ensure --repo is explicit.
cd "$TMP"

pass=0
fail=0
check() {
  local name="$1" expected_exit="$2" expected_edits="$3" expected_repo="$4" expected_err="$5"
  shift 5
  : > "$CALLS_LOG"; : > "$EDITS_LOG"
  unset GH_REPO
  export GITHUB_REPOSITORY="o/r"
  set +e
  bash "$SCRIPT" "$@" > "$TMP/stdout" 2> "$TMP/stderr"
  local code=$?
  set -e
  local edits repo_ok
  edits=$(wc -l < "$EDITS_LOG" | tr -d ' ')
  if grep -q -- "--repo o/r" "$CALLS_LOG"; then repo_ok=yes; else repo_ok=no; fi
  local err_ok=yes
  if [[ -n "$expected_err" ]] && ! grep -qF "$expected_err" "$TMP/stderr"; then err_ok=no; fi
  if [[ "$code" == "$expected_exit" && "$edits" == "$expected_edits" && "$repo_ok" == "$expected_repo" && "$err_ok" == yes ]]; then
    echo "PASS $name"
    pass=$((pass + 1))
  else
    echo "FAIL $name (exit=$code/$expected_exit edits=$edits/$expected_edits repo=$repo_ok/$expected_repo err=$err_ok/$expected_err)"
    echo "  stderr: $(head -2 "$TMP/stderr" | tr '\n' ' ')"
    fail=$((fail + 1))
  fi
}

check "flag used as label value is rejected" 1 0 no "requires a label value" --add-label --add-label bug
check "missing trailing value is rejected" 1 0 no "requires a label value" --add-label bug --remove-label
check "add and remove use explicit --repo" 0 1 yes "" --add-label bug --remove-label stale

echo "passed: $pass, failed: $fail"
[[ "$fail" -eq 0 ]]
