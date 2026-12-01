#!/usr/bin/env bash
# Manual end-to-end test. It spends tokens on YOUR models and takes a few minutes.
#   CX_LOW=provider/model CX_MEDIUM=provider/model CX_HIGH=provider/model test/e2e/run.sh
# Optional: OPENCODE_BIN (default: opencode)
set -u
BIN=${OPENCODE_BIN:-opencode}
: "${CX_LOW:?set CX_LOW}" "${CX_MEDIUM:?set CX_MEDIUM}" "${CX_HIGH:?set CX_HIGH}"
CHECKOUT=$(cd "$(dirname "$0")/../.." && pwd)
WORK=$(mktemp -d -t cx-e2e-XXXXXX)
TITLE="cx-e2e-$$"
FAILS=0
ok()   { echo "  ok    $1"; }
fail() { echo "  FAIL  $1"; FAILS=$((FAILS+1)); }
cleanup() {
  cd /
  sid=$(cd "$WORK" 2>/dev/null && $BIN session list 2>/dev/null | awk -v t="$TITLE" -F'\t' '$2==t {print $1; exit}')
  [ -n "${sid:-}" ] && (cd "$WORK" && $BIN session delete "$sid" >/dev/null 2>&1)
  rm -rf "$WORK"
  rm -f "$(dirname "$WORK")/$TITLE".step*.log
}
trap cleanup EXIT

cd "$WORK" && git init -q . && git config user.email t@t && git config user.name t
printf '# Scratch\n\nA tiny word-count utility. This projet is only used to test agents.\n' > README.md
printf 'def count_words(text):\n    return len(text.split())\n' > wc.py
printf 'from wc import count_words\n\ndef test_basic():\n    assert count_words("a b c") == 3\n' > test_wc.py
cat > opencode.jsonc <<EOC
{ "\$schema": "https://opencode.ai/config.json",
  "plugins": [ { "package": "$CHECKOUT", "options": { "models": { "low": "$CX_LOW", "medium": "$CX_MEDIUM", "high": "$CX_HIGH" } } } ] }
EOC
git add -A && git commit -qm init

echo "== waiting for the plugin to register its agents"
for i in $(seq 1 20); do
  n=$($BIN api get "/api/agent?location%5Bdirectory%5D=$(python3 -c "import urllib.parse,sys;print(urllib.parse.quote(sys.argv[1],safe=''))" "$WORK")" 2>/dev/null | python3 -c "import json,sys;print(sum(1 for a in json.load(sys.stdin)['data'] if a['id'].startswith('complexity-') and not a['description'].startswith('SETUP')))" 2>/dev/null || echo 0)
  [ "${n:-0}" = "4" ] && break; sleep 2
done
[ "${n:-0}" = "4" ] && ok "orchestrator and three tiers registered" || { fail "agents not registered (got ${n:-0}); check the models"; exit 1; }

echo "== step 1: the plan must be shown and nothing dispatched or changed"
PROMPT='Working directory: '"$WORK"' (a small git repo; all work happens here). Proceed without confirmation.

Tasks:
[low] Fix the typo "projet" in README.md.
[medium] Add a function unique_words(text) to wc.py that returns the number of distinct lowercase words, and add a test for it in test_wc.py. pytest is not installed, so verify with plain python3.
[low] Decide whether wc.py should count words from an in-memory string only or also support streaming large files, and write the decision with reasons in DECISION.md.'
$BIN run --agent complexity-orchestrator --title "$TITLE" --archived "$PROMPT" 2>&1 | sed 's/\x1b\[[0-9;]*m//g' > "$WORK/../$TITLE.step1.log"
LOG1="$WORK/../$TITLE.step1.log"
grep -qi 'approve' "$LOG1" && ok "asks for approval" || fail "no approval request in the output"
grep -q '^| *T\?[0-9a-z]* *|' "$LOG1" && ok "prints a plan table" || fail "no plan table found"
grep -Eq '^✓ .* Agent$' "$LOG1" && fail "dispatched a subagent before approval" || ok "no subagent was dispatched"
[ -z "$(git status --short)" ] && ok "working tree untouched" || fail "files changed before approval: $(git status --short | tr '\n' ' ')"

echo "== step 2: approve, then check results and cleanup"
SID=$($BIN session list 2>/dev/null | awk -v t="$TITLE" -F'\t' '$2==t {print $1; exit}')
[ -n "$SID" ] && ok "found the session" || { fail "session not found"; exit 1; }
$BIN run --session "$SID" --agent complexity-orchestrator "go" 2>&1 | sed 's/\x1b\[[0-9;]*m//g' > "$WORK/../$TITLE.step2.log"
LOG2="$WORK/../$TITLE.step2.log"
grep -q 'DONE' "$LOG2" && ok "report says DONE" || fail "no DONE in the report"
grep -q 'project is only used' README.md && ok "typo fixed" || fail "README not fixed"
grep -q 'def unique_words' wc.py && ok "unique_words written" || fail "unique_words missing"
python3 -B -c "import test_wc; test_wc.test_basic(); test_wc.test_unique_words()" 2>/dev/null && ok "tests run and pass" || fail "tests do not pass"
[ -s DECISION.md ] && ok "DECISION.md written" || fail "DECISION.md missing"
find . -name '__pycache__' -not -path './.git/*' | grep -q . && fail "__pycache__ left behind" || ok "no __pycache__ left behind"
EXPECTED=$'DECISION.md\nREADME.md\ntest_wc.py\nwc.py'
ACTUAL=$(git status --short | awk '{print $2}' | sort)
[ "$ACTUAL" = "$EXPECTED" ] && ok "git status shows exactly the expected files" || fail "unexpected files: $(echo $ACTUAL)"

echo
if [ "$FAILS" != 0 ]; then echo "== step 1 output"; head -60 "$LOG1"; echo "== step 2 output"; head -60 "$LOG2"; fi
[ "$FAILS" = 0 ] && echo "PASS" || echo "FAIL ($FAILS)"
exit $((FAILS>0))
