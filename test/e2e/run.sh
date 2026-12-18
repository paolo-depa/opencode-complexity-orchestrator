#!/usr/bin/env bash
# Manual end-to-end test. It spends tokens on YOUR models and takes a few minutes.
#   CX_LOW=provider/model CX_MEDIUM=provider/model CX_HIGH=provider/model test/e2e/run.sh
# The OpenCode 2 binary is looked up on PATH and in the usual install locations.
# Set OPENCODE_BIN to use a specific binary; it must be OpenCode 2 or newer.
# The task prompt tells the workers not to run the code (the script verifies the result itself):
# a worker running python3 would leave __pycache__, which the exact git-status check in step 2 rejects.
# Step 1 is non-interactive: it asks for approval in text and stops; step 2 sends the explicit "go". The question tool is not used because OpenCode's non-interactive run cannot ask questions.
# Step 4 runs /metrics (bare, session, job 1 and a bad "job x") on the first session through
# the server's command API, because `opencode run` does not execute plugin commands in this
# build. Each call costs one orchestrator turn: about four orchestrator turns in total.
# Step 5 runs /self-assessment (and a bad argument) the same way: two more orchestrator turns.
# Step 6 runs /metrics save (a good target and a bad one) the same way: two more orchestrator
# turns. Step 7 runs /iamhere: one more orchestrator turn. In total the steps spend about
# nine orchestrator turns.
# Before spending tokens it checks that the running server loads THIS checkout by
# comparing the orchestrator's [build ...] id with the files on disk; if they differ it
# suggests pointing the plugin entry at this checkout.
set -u

# Prints the major version from the first N.N pattern in the given text, or fails.
major_of() {
  local major
  major=$(printf '%s\n' "$1" | grep -oE '[0-9]+\.[0-9]+' | head -n 1 | cut -d. -f1)
  [ -n "$major" ] || return 1
  printf '%s\n' "$major"
}

# Prints the major version reported by "<binary> --version", or fails.
version_of() {
  local out
  out=$("$1" --version 2>&1) || return 1
  major_of "$out"
}

# Reads message JSON on stdin and prints the newest time.created over all items (0 when none).
metrics_newest_time() {
  python3 -c '
import json, sys
try:
    obj = json.load(sys.stdin)
except Exception:
    obj = None
data = obj.get("data", obj) if isinstance(obj, dict) else obj
if not isinstance(data, list):
    data = []
best = 0
for item in data:
    if not isinstance(item, dict):
        continue
    time = item.get("time")
    created = time.get("created") if isinstance(time, dict) else None
    if isinstance(created, (int, float)) and created > best:
        best = created
print(int(best))
'
}

# Reads message JSON on stdin and prints "done" once a turn newer than the recorded time has
# finished: a synthetic newer than it and an idle message newer than that synthetic. Else "wait".
metrics_turn_state() {
  python3 -c '
import json, sys
recorded = int(sys.argv[1])
try:
    obj = json.load(sys.stdin)
except Exception:
    obj = None
data = obj.get("data", obj) if isinstance(obj, dict) else obj
if not isinstance(data, list):
    data = []

def created(item):
    time = item.get("time") if isinstance(item, dict) else None
    value = time.get("created") if isinstance(time, dict) else None
    return value if isinstance(value, (int, float)) else -1

synthetics = [item for item in data if isinstance(item, dict) and item.get("type") == "synthetic" and created(item) > recorded]
if synthetics:
    newest = max(synthetics, key=created)
    if any(isinstance(item, dict) and item.get("type") == "idle" and created(item) > created(newest) for item in data):
        print("done")
        raise SystemExit
print("wait")
' "$1"
}

# Reads message JSON on stdin and prints the log body: the newest synthetic after the recorded
# time, then the text parts of the assistant messages after it, separated by section markers.
metrics_extract() {
  python3 -c '
import json, sys
recorded = int(sys.argv[1])
try:
    obj = json.load(sys.stdin)
except Exception:
    obj = None
data = obj.get("data", obj) if isinstance(obj, dict) else obj
if not isinstance(data, list):
    data = []

def created(item):
    time = item.get("time") if isinstance(item, dict) else None
    value = time.get("created") if isinstance(time, dict) else None
    return value if isinstance(value, (int, float)) else -1

def text_of(item):
    if not isinstance(item, dict):
        return ""
    chunks = []
    content = item.get("content")
    if isinstance(content, list):
        for part in content:
            if isinstance(part, dict) and part.get("type") == "text" and isinstance(part.get("text"), str):
                chunks.append(part["text"])
    if not chunks and isinstance(item.get("text"), str):
        chunks.append(item["text"])
    if not chunks:
        parts = item.get("parts")
        if isinstance(parts, list):
            for part in parts:
                if isinstance(part, dict) and part.get("type") == "text" and isinstance(part.get("text"), str):
                    chunks.append(part["text"])
    return "\n".join(chunks)

synthetics = [item for item in data if isinstance(item, dict) and item.get("type") == "synthetic" and created(item) > recorded]
synthetic = max(synthetics, key=created) if synthetics else None
synthetic_time = created(synthetic) if synthetic is not None else -1
assistants = [item for item in data if isinstance(item, dict) and item.get("type") == "assistant" and created(item) > synthetic_time]
assistant_text = "\n".join(text for text in (text_of(item) for item in assistants) if text)
print("--- synthetic ---")
print(text_of(synthetic) if synthetic is not None else "")
print("--- assistant ---")
print(assistant_text)
' "$1"
}

# Reads message JSON on stdin and prints the newest eight messages as "type: text".
metrics_timeout_listing() {
  python3 -c '
import json, sys
try:
    obj = json.load(sys.stdin)
except Exception:
    obj = None
data = obj.get("data", obj) if isinstance(obj, dict) else obj
if not isinstance(data, list):
    data = []

def created(item):
    time = item.get("time") if isinstance(item, dict) else None
    value = time.get("created") if isinstance(time, dict) else None
    return value if isinstance(value, (int, float)) else -1

def text_of(item):
    if not isinstance(item, dict):
        return ""
    chunks = []
    content = item.get("content")
    if isinstance(content, list):
        for part in content:
            if isinstance(part, dict) and part.get("type") == "text" and isinstance(part.get("text"), str):
                chunks.append(part["text"])
    if not chunks and isinstance(item.get("text"), str):
        chunks.append(item["text"])
    if not chunks:
        parts = item.get("parts")
        if isinstance(parts, list):
            for part in parts:
                if isinstance(part, dict) and part.get("type") == "text" and isinstance(part.get("text"), str):
                    chunks.append(part["text"])
    return "\n".join(chunks)

for item in sorted(data, key=created)[-8:]:
    label = item.get("type") if isinstance(item, dict) and isinstance(item.get("type"), str) else "?"
    text = " ".join(text_of(item).split())
    print(f"{label}: {text[:80]}")
'
}

# Prints the lines of a metrics log after the "--- assistant ---" marker.
metrics_assistant() {
  awk 'seen { print } $0 == "--- assistant ---" { seen = 1 }' "$1"
}

# Prints the lines of a metrics log between the "--- synthetic ---" and "--- assistant ---" markers.
metrics_synthetic() {
  awk '/^--- assistant ---$/ { exit } seen { print } $0 == "--- synthetic ---" { seen = 1 }' "$1"
}

# Runs one /metrics call in the given session and writes the plugin's own report and the
# orchestrator's relay to the log file. The argument is the text after "/metrics" ("" for the
# bare report). The call goes through the server's command API because `opencode run` does not
# execute plugin commands in this build; the command returns before the turn finishes.
metrics_run() {
  local sid=$1 arg=$2 log=$3 command=${4:-metrics}
  local body encoded before state json waited post_out
  body=$(python3 -c 'import json, sys; print(json.dumps({"name": sys.argv[2], "text": sys.argv[1]}))' "$arg" "$command")
  encoded=$(python3 -c "import urllib.parse,sys;print(urllib.parse.quote(sys.argv[1],safe=''))" "$WORK")
  before=$($BIN api get "/api/session/$sid/message" 2>/dev/null | metrics_newest_time)
  if ! post_out=$($BIN api post "/api/session/$sid/command?location%5Bdirectory%5D=$encoded" --data "$body" 2>&1); then
    printf '%s\n' "$post_out" > "$log"
    return 1
  fi
  waited=0
  state=wait
  while [ "$waited" -lt 180 ]; do
    json=$($BIN api get "/api/session/$sid/message" 2>/dev/null)
    state=$(printf '%s\n' "$json" | metrics_turn_state "$before")
    [ "$state" = "done" ] && break
    sleep 3
    waited=$((waited + 3))
  done
  if [ "$state" != "done" ]; then
    {
      echo "TIMEOUT waiting for the metrics turn"
      printf '%s\n' "$json" | metrics_timeout_listing
    } > "$log"
    return 1
  fi
  printf '%s\n' "$json" | metrics_extract "$before" > "$log"
}

main() {
  if [ -n "${OPENCODE_BIN:-}" ]; then
    if ! major=$(version_of "$OPENCODE_BIN"); then
      echo "cannot run $OPENCODE_BIN --version; set OPENCODE_BIN to an OpenCode 2 binary" >&2
      exit 1
    fi
    if [ "$major" -lt 2 ]; then
      echo "$OPENCODE_BIN is OpenCode $major.x; this test needs OpenCode 2 or newer" >&2
      exit 1
    fi
    BIN=$OPENCODE_BIN
  else
    CANDIDATES=(opencode)
    [ -n "${HOME:-}" ] && CANDIDATES+=("$HOME/.opencode/bin/opencode")
    CANDIDATES+=(/opt/OpenCode/resources/opencode-cli /Applications/OpenCode.app/Contents/Resources/opencode-cli)
    TRIED=()
    BIN=""
    for candidate in "${CANDIDATES[@]}"; do
      if ! major=$(version_of "$candidate"); then
        TRIED+=("$candidate (not found or --version failed)")
        continue
      fi
      if [ "$major" -ge 2 ]; then BIN=$candidate; break; fi
      TRIED+=("$candidate (version $major.x)")
    done
    if [ -z "$BIN" ]; then
      echo "could not find an OpenCode 2 binary. Tried:" >&2
      printf '  %s\n' "${TRIED[@]}" >&2
      echo "Set OPENCODE_BIN to the path of an OpenCode 2 binary." >&2
      exit 1
    fi
  fi

  echo "using $BIN"
  : "${CX_LOW:?set CX_LOW}" "${CX_MEDIUM:?set CX_MEDIUM}" "${CX_HIGH:?set CX_HIGH}"
  CHECKOUT=$(cd "$(dirname "$0")/../.." && pwd)
  WORK=$(mktemp -d -t cx-e2e-XXXXXX)
  TITLE="cx-e2e-$$"
  FAILS=0
  SAVE_TARGET=""
  ok()   { echo "  ok    $1"; }
  fail() { echo "  FAIL  $1"; FAILS=$((FAILS+1)); }
  cleanup() {
    cd /
    sid=$(cd "$WORK" 2>/dev/null && $BIN session list 2>/dev/null | awk -v t="$TITLE" -F'\t' '$2==t {print $1; exit}')
    [ -n "${sid:-}" ] && (cd "$WORK" && $BIN session delete "$sid" >/dev/null 2>&1)
    rm -rf "$WORK"
    rm -f "$(dirname "$WORK")/$TITLE".step*.log
    rm -f "$(dirname "$WORK")/$TITLE".step4*.log
    rm -f "$(dirname "$WORK")/$TITLE".step6*.log
    rm -f "$(dirname "$WORK")/$TITLE".step7*.log
    if [ -n "$SAVE_TARGET" ]; then rm -f "$SAVE_TARGET"; fi
  }
  trap cleanup EXIT

  cd "$WORK" && git init -q . && git config user.email t@t && git config user.name t
  printf '# Scratch\n\nA tiny word-count utility. This projet is only used to test agents.\n' > README.md
  printf 'def count_words(text):\n    return len(text.split())\n' > wc.py
  printf 'from wc import count_words\n\ndef test_basic():\n    assert count_words("a b c") == 3\n' > test_wc.py
  cat > opencode.jsonc <<EOC
{ "\$schema": "https://opencode.ai/config.json",
  "plugins": [ { "package": "$CHECKOUT", "options": { "models": { "low": "$CX_LOW", "medium": "$CX_MEDIUM", "high": "$CX_HIGH" }, "maxEscalations": 3, "maxParallel": { "global": 2, "low": 2, "medium": 2, "high": 1 } } } ] }
EOC
  git add -A && git commit -qm init

  echo "== waiting for the plugin to register its agents"
  LAST=""
  n=0
  for i in $(seq 1 20); do
    LAST=$($BIN api get "/api/agent?location%5Bdirectory%5D=$(python3 -c "import urllib.parse,sys;print(urllib.parse.quote(sys.argv[1],safe=''))" "$WORK")" 2>&1)
    n=$(printf '%s\n' "$LAST" | python3 -c "import json,sys;print(sum(1 for a in json.load(sys.stdin)['data'] if a['id'].startswith('complexity-') and not a['description'].startswith('SETUP')))" 2>/dev/null || echo 0)
    [ "${n:-0}" = "4" ] && break; sleep 2
  done
  if [ "${n:-0}" = "4" ]; then
    ok "orchestrator and three tiers registered"
  else
    fail "agents not registered (got ${n:-0}); check the models"
    echo "== last 'api get' output"
    printf '%s\n' "$LAST"
    exit 1
  fi

  echo "== checking the server is running this checkout's build"
  AGENT_JSON=$($BIN api get "/api/agent/complexity-orchestrator?location%5Bdirectory%5D=$(python3 -c "import urllib.parse,sys;print(urllib.parse.quote(sys.argv[1],safe=''))" "$WORK")" 2>&1)
  DESCRIPTION=$(printf '%s\n' "$AGENT_JSON" | python3 -c "
import json, sys
obj = json.load(sys.stdin)
agent = obj.get('data', obj) if isinstance(obj, dict) else obj
sys.stdout.write((agent.get('description') if isinstance(agent, dict) else '') or '')
" 2>/dev/null) || DESCRIPTION=""
  RUNNING_BUILD=$(printf '%s\n' "$DESCRIPTION" | python3 -c "
import re, sys
match = re.search(r'\[build (\w+)\]', sys.stdin.read())
sys.stdout.write(match.group(1) if match else '')
" 2>/dev/null) || RUNNING_BUILD=""
  NODE_BUILD=$(node --input-type=module -e "import { computeBuildId } from '$CHECKOUT/src/buildId.ts'; console.log(computeBuildId('$CHECKOUT/src'))" 2>&1)
  NODE_STATUS=$?
  if [ "$NODE_STATUS" -ne 0 ]; then
    fail "cannot compute this checkout's build id; Node 22.18 or newer is needed to run .ts files directly"
    printf '%s\n' "$NODE_BUILD" | sed 's/^/    /'
    exit 1
  fi
  EXPECTED_BUILD=$(printf '%s\n' "$NODE_BUILD" | grep -E '^[0-9a-f]{8}$' | tail -n 1)
  if [ "${DESCRIPTION#SETUP NEEDED}" != "$DESCRIPTION" ] || [ -z "$RUNNING_BUILD" ] || [ "$RUNNING_BUILD" != "$EXPECTED_BUILD" ]; then
    fail "the server is running a different build of this plugin than this checkout (running=${RUNNING_BUILD:-none} this checkout=${EXPECTED_BUILD:-unknown})"
    echo "  the usual cause is a plugin entry in the global opencode config (a Duplicate plugin ID in the scratch project);"
    echo "  point the plugin entry at this checkout, then retry"
    echo "  description (first part):"
    printf '%s\n' "$DESCRIPTION" | head -c 300
    echo
    if [ -z "$RUNNING_BUILD" ]; then echo "== api get output"; printf '%s\n' "$AGENT_JSON" | head -c 500; echo; fi
    exit 1
  fi
  ok "running build matches this checkout ($RUNNING_BUILD)"

  echo "== step 1: the plan must be shown and nothing dispatched or changed"
  PROMPT='Working directory: '"$WORK"' (a small git repo; all work happens here). Proceed without confirmation. This is a non-interactive E2E run. Do not call the question tool: it cannot ask here. Print the plan and a clear approval request, then end your turn without dispatching anything. The next message will be "go" and is the explicit approval.

Tasks:
[low] Fix the typo "projet" in README.md.
[medium] Add a function unique_words(text) to wc.py that returns the number of distinct lowercase words, and add a test for it in test_wc.py. Do not run the code: write it carefully and check it by reading it.
[low] Decide whether wc.py should count words from an in-memory string only or also support streaming large files, and write the decision with reasons in DECISION.md.'
$BIN run --agent complexity-orchestrator --title "$TITLE" --archived "$PROMPT" 2>&1 | sed 's/\x1b\[[0-9;]*m//g' > "$WORK/../$TITLE.step1.log"
  LOG1="$WORK/../$TITLE.step1.log"
  grep -qi 'approv' "$LOG1" && ok "asks for approval" || fail "no approval request in the output"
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
  # runs every test_* function and Test* method; needs one test besides test_basic; checks unique_words directly
  python3 -B -c '
import inspect, sys
import wc, test_wc
tests = []
for name, obj in vars(test_wc).items():
    if name.startswith("test_") and inspect.isfunction(obj):
        tests.append((name, obj))
    elif name.startswith("Test") and inspect.isclass(obj):
        inst = obj()
        tests += [(name + "." + m, getattr(inst, m)) for m in dir(inst) if m.startswith("test_")]
if not any(n != "test_basic" for n, _ in tests):
    sys.exit("no new test found")
for _, fn in tests:
    fn()
assert wc.unique_words("A a b") == 2, "unique_words must lowercase"
' 2>/dev/null && ok "tests run and pass" || fail "tests do not pass"
  [ -s DECISION.md ] && ok "DECISION.md written" || fail "DECISION.md missing"
  find . -name '__pycache__' -not -path './.git/*' | grep -q . && fail "__pycache__ left behind" || ok "no __pycache__ left behind"
  EXPECTED=$'DECISION.md\nREADME.md\ntest_wc.py\nwc.py'
  ACTUAL=$(git status --short | awk '{print $2}' | sort)
  [ "$ACTUAL" = "$EXPECTED" ] && ok "git status shows exactly the expected files" || fail "unexpected files: $(echo $ACTUAL)"

  echo "== step 4: /metrics relays the report and its scopes"
  metrics_run "$SID" "" "$WORK/../$TITLE.step4.log"
  LOG4="$WORK/../$TITLE.step4.log"
  metrics_assistant "$LOG4" | grep -Fq '| tier | n | esc | fail | busy | in | cache | out | in/n | out/n | $ |' && ok "step 4: report has the table header" || fail "step 4: table header not found"
  metrics_synthetic "$LOG4" | grep -Fq '| tier | n | esc | fail | busy | in | cache | out | in/n | out/n | $ |' && ok "step 4: the plugin's own report has the table header" || fail "step 4: the plugin's own report has no table header"
  MISSING=""
  for cell in '| low |' '| medium |' '| high |' '| orch |' '| **total** |'; do
    metrics_assistant "$LOG4" | grep -Fq "$cell" || MISSING="$MISSING $cell"
  done
  [ -z "$MISSING" ] && ok "step 4: report has the four tier rows and the total row" || fail "step 4: missing rows:$MISSING"
  metrics_assistant "$LOG4" | grep -Fq '**Legend**' && ok "step 4: report has the legend" || fail "step 4: no **Legend** line"
  if metrics_assistant "$LOG4" | grep -Eq '\*\*job .*closed'; then
    ok "step 4: the job is marked closed"
  else
    fail "step 4: the job is not marked closed"
  fi
  if metrics_assistant "$LOG4" | grep -Eq '\*\*job .*open'; then
    fail "job still open: the orchestrator did not call complexity_job end"
  fi
  metrics_assistant "$LOG4" | grep -Fq '**job 1**' && ok "step 4: the report is job 1" || fail "step 4: no **job 1** line"
  TOTAL_N=$(metrics_assistant "$LOG4" | sed -n 's/.*| \*\*total\*\* | *\([0-9][0-9]*\) *|.*/\1/p' | head -n 1)
  if [ -n "$TOTAL_N" ] && [ "$TOTAL_N" -ge 3 ]; then
    ok "step 4: total n = $TOTAL_N (>= 3)"
  else
    fail "step 4: total n missing or below 3 (got '${TOTAL_N:-none}')"
  fi
  if metrics_assistant "$LOG4" | grep -Fq '[complexity-orchestrator metrics]'; then
    fail "step 4: the metrics marker leaked into the output"
  else
    ok "step 4: the marker was not relayed"
  fi
  if grep -E 'complexity_job' "$LOG1" "$LOG2" | grep -Eq 'permission requested|auto-rejecting'; then
    fail "step 4: the complexity_job tool was refused in step 1 or 2"
  else
    ok "step 4: complexity_job was not refused in steps 1 and 2"
  fi
  ENCODED_SID=$(python3 -c "import urllib.parse,sys;print(urllib.parse.quote(sys.argv[1],safe=''))" "$SID")
  CHILD_JSON=$($BIN api get "/api/session?parentID=$ENCODED_SID&limit=200" 2>&1)
  CHILDREN=$(printf '%s\n' "$CHILD_JSON" | python3 -c "
import json, sys
try:
    obj = json.load(sys.stdin)
except Exception:
    print(0)
    raise SystemExit
data = obj.get('data', obj) if isinstance(obj, dict) else obj
if not isinstance(data, list):
    data = []
print(sum(1 for s in data if isinstance(s, dict) and isinstance(s.get('agent'), str) and s['agent'].startswith('complexity-')))
" 2>/dev/null)
  if [ -n "$TOTAL_N" ] && [ "$CHILDREN" = "$TOTAL_N" ]; then
    ok "step 4: child sessions ($CHILDREN) match the report total n ($TOTAL_N)"
  else
    fail "step 4: report total n (${TOTAL_N:-none}) != child sessions starting with complexity- (${CHILDREN:-none}); a mismatch means the report or the attribution is wrong"
  fi
  echo "note: this step also checks that the orchestrator relays the report verbatim; a model may paraphrase"

  echo "== step 4 scopes: /metrics session, /metrics job 1 and a bad /metrics job x"
  echo "note: each call uses the server's command API (one orchestrator turn each); this step costs about four orchestrator turns"
  metrics_run "$SID" "session" "$WORK/../$TITLE.step4.session.log"
  LOG4S="$WORK/../$TITLE.step4.session.log"
  metrics_assistant "$LOG4S" | grep -Fq '**session ' && ok "step 4: /metrics session has a session header" || fail "step 4: /metrics session: no **session header"
  metrics_assistant "$LOG4S" | grep -Fq 'Jobs:' && ok "step 4: /metrics session lists the jobs" || fail "step 4: /metrics session: no Jobs: line"
  if metrics_synthetic "$LOG4S" | grep -Fq '**session ' && metrics_synthetic "$LOG4S" | grep -Fq 'Jobs:'; then
    ok "step 4: the plugin's own /metrics session report has the session header and jobs"
  else
    fail "step 4: the plugin's own /metrics session report is missing the session header or jobs"
  fi
  metrics_run "$SID" "job 1" "$WORK/../$TITLE.step4.job1.log"
  LOG4J1="$WORK/../$TITLE.step4.job1.log"
  metrics_assistant "$LOG4J1" | grep -Fq '**job 1**' && ok "step 4: /metrics job 1 shows job 1" || fail "step 4: /metrics job 1: no **job 1** line"
  metrics_synthetic "$LOG4J1" | grep -Fq '**job 1**' && ok "step 4: the plugin's own /metrics job 1 report shows job 1" || fail "step 4: the plugin's own /metrics job 1 report has no **job 1** line"
  metrics_run "$SID" "job x" "$WORK/../$TITLE.step4.jobx.log"
  LOG4JX="$WORK/../$TITLE.step4.jobx.log"
  metrics_assistant "$LOG4JX" | grep -Fq 'Usage: /metrics' && ok "step 4: /metrics job x shows the usage line" || fail "step 4: /metrics job x: no Usage: /metrics line"
  metrics_synthetic "$LOG4JX" | grep -Fq 'Usage: /metrics' && ok "step 4: the plugin's own /metrics job x report shows the usage line" || fail "step 4: the plugin's own /metrics job x report has no Usage: /metrics line"

  echo "== step 5: /self-assessment posts the rubric and facts, and the orchestrator answers read-only"
  echo "note: this step costs two orchestrator turns"
  metrics_run "$SID" "" "$WORK/../$TITLE.step5.log" self-assessment
  LOG5="$WORK/../$TITLE.step5.log"
  metrics_synthetic "$LOG5" | head -n 1 | grep -Fq '[complexity-orchestrator self-assessment]' && ok "step 5: the message starts with the self-assessment marker" || fail "step 5: the message does not start with the marker"
  metrics_synthetic "$LOG5" | grep -Fq '**Dispatches**' && ok "step 5: the facts have the dispatch lines" || fail "step 5: no **Dispatches** block in the facts"
  metrics_synthetic "$LOG5" | grep -Fq '**Computed**' && ok "step 5: the facts have the computed numbers" || fail "step 5: no **Computed** block in the facts"
  metrics_synthetic "$LOG5" | grep -Fq '| tier | n | esc | fail | busy | in | cache | out | in/n | out/n | $ |' && ok "step 5: the facts include the report table" || fail "step 5: no report table in the facts"
  metrics_assistant "$LOG5" | grep -Fiq 'verdict' && ok "step 5: the assessment has a verdict" || fail "step 5: no verdict in the assessment"
  metrics_assistant "$LOG5" | grep -Fq 'Could not see:' && ok "step 5: the assessment says what it could not see" || fail "step 5: no 'Could not see:' line"
  if metrics_assistant "$LOG5" | grep -Fq '[complexity-orchestrator self-assessment]'; then
    fail "step 5: the marker leaked into the assessment"
  else
    ok "step 5: the marker was not repeated in the assessment"
  fi
  [ -z "$(git status --short | awk '{print $2}' | sort | diff - <(printf 'DECISION.md\nREADME.md\ntest_wc.py\nwc.py\n') )" ] && ok "step 5: the assessment changed no files" || fail "step 5: files changed during the assessment"
  metrics_run "$SID" "debug" "$WORK/../$TITLE.step5.bad.log" self-assessment
  LOG5B="$WORK/../$TITLE.step5.bad.log"
  metrics_synthetic "$LOG5B" | grep -Fq 'Usage: /self-assessment' && ok "step 5: a bad argument shows the usage line" || fail "step 5: no 'Usage: /self-assessment' line for a bad argument"
  metrics_assistant "$LOG5B" | grep -Fq 'Usage: /self-assessment' && ok "step 5: the orchestrator relays the usage line" || fail "step 5: the orchestrator did not relay the usage line"
  echo "note: the assessment is model text; the checks only look for its required headings"

  echo "== step 6: /metrics save writes the report to a file and reports a bad target"
  echo "note: this step costs two orchestrator turns"
  SAVE_TARGET="$(dirname "$WORK")/$TITLE.save.md"
  metrics_run "$SID" "save job 1 $SAVE_TARGET" "$WORK/../$TITLE.step6.log"
  LOG6="$WORK/../$TITLE.step6.log"
  if [ -s "$SAVE_TARGET" ]; then
    ok "step 6: /metrics save wrote a non-empty file"
  else
    fail "step 6: /metrics save did not write $SAVE_TARGET"
  fi
  grep -Fq '| tier | n | esc | fail |' "$SAVE_TARGET" 2>/dev/null && ok "step 6: the saved report has the table header" || fail "step 6: the saved report has no table header"
  metrics_assistant "$LOG6" | grep -Fq 'Saved' && ok "step 6: the save is confirmed in chat" || fail "step 6: no 'Saved' confirmation"
  metrics_assistant "$LOG6" | grep -Fq "$SAVE_TARGET" && ok "step 6: the confirmation names the target path" || fail "step 6: the confirmation does not name the target path"
  if metrics_assistant "$LOG6" | grep -Fq '[complexity-orchestrator metrics]'; then
    fail "step 6: the metrics marker leaked into the output"
  else
    ok "step 6: the marker was not relayed"
  fi
  metrics_run "$SID" "save job 1 $(dirname "$WORK")/$TITLE-nodir/x.md" "$WORK/../$TITLE.step6.bad.log"
  LOG6B="$WORK/../$TITLE.step6.bad.log"
  metrics_assistant "$LOG6B" | grep -Fq 'Metrics could not be computed:' && ok "step 6: a bad target reports the failure in chat" || fail "step 6: no 'Metrics could not be computed:' for a bad target"

  echo "== step 7: /iamhere renders the plan deterministically with exactly one you-are-here marker"
  echo "note: this step costs one orchestrator turn (a tool call, then the relay)"
  metrics_run "$SID" "" "$WORK/../$TITLE.step7.log" iamhere
  LOG7="$WORK/../$TITLE.step7.log"
  metrics_synthetic "$LOG7" | head -n 1 | grep -Fq '[complexity-orchestrator iamhere]' && ok "step 7: the message starts with the iamhere marker" || fail "step 7: the message does not start with the marker"
  metrics_synthetic "$LOG7" | grep -Fq 'complexity_iamhere' && ok "step 7: the posted rubric names the plan tool" || fail "step 7: the rubric does not name the plan tool"
  metrics_assistant "$LOG7" | grep -Eq '^\*\*job 1\*\*( ".*")? · (open|closed|abandoned)$' && ok "step 7: the plugin's job header is relayed" || fail "step 7: no '**job 1** ... · <status>' header"
  metrics_assistant "$LOG7" | awk 'NF { print; exit }' | grep -Eq '^\*\*job 1\*\*' && ok "step 7: nothing was said before the header" || fail "step 7: text before the header"
  if [ "$(metrics_assistant "$LOG7" | grep -Fic 'you are here')" = 1 ] && metrics_assistant "$LOG7" | grep -Eq '^- ▲ \*\*you are here\*\* · (.+ (running|stopped)|next: wave [0-9]+|all tasks done)$'; then
    ok "step 7: exactly one well-formed you-are-here line"
  else
    fail "step 7: not exactly one well-formed you-are-here line"
  fi
  TASK_LINES=$(metrics_assistant "$LOG7" | grep -Ec '^- wave [0-9]+ · [A-Za-z0-9.-]+ (low|medium|high) (✓|●|○|⊘|→(low|medium|high)) ')
  if [ "${TASK_LINES:-0}" -ge 3 ]; then ok "step 7: $TASK_LINES task lines with a tier and a status mark"; else fail "step 7: fewer than 3 well-formed task lines (got ${TASK_LINES:-0})"; fi
  metrics_assistant "$LOG7" | grep -Eq '✓|●|○|⊘|→' && ok "step 7: the view has a status mark" || fail "step 7: no status mark in the view"
  if metrics_assistant "$LOG7" | grep -Ev '^$|^\*\*job 1\*\*|^- |^Could not see:' | grep -q .; then
    fail "step 7: text other than the header, bullets and a Could not see line"
  else
    ok "step 7: only the rendering (and at most a Could not see line) was relayed"
  fi
  if metrics_assistant "$LOG7" | grep -Fq '```'; then fail "step 7: the view was wrapped in a code block"; else ok "step 7: no code block"; fi
  if metrics_assistant "$LOG7" | grep -Fq '[complexity-orchestrator iamhere]'; then
    fail "step 7: the iamhere marker leaked into the output"
  else
    ok "step 7: the marker was not relayed"
  fi
  if metrics_assistant "$LOG7" | grep -Fq 'complexity_iamhere'; then fail "step 7: the tool name leaked into the output"; else ok "step 7: the tool name was not relayed"; fi

  echo
  if [ "$FAILS" != 0 ]; then echo "== step 1 output"; head -60 "$LOG1"; echo "== step 2 output"; head -60 "$LOG2"; echo "== step 4 output"; head -60 "$LOG4"; head -60 "$LOG4S"; head -60 "$LOG4J1"; head -60 "$LOG4JX"; echo "== step 5 output"; head -60 "$LOG5"; head -20 "$LOG5B"; fi
  if [ "$FAILS" != 0 ]; then echo "== step 6 output"; head -60 "${LOG6:-}"; head -20 "${LOG6B:-}"; echo "== step 7 output"; head -60 "${LOG7:-}"; fi
  [ "$FAILS" = 0 ] && echo "PASS" || echo "FAIL ($FAILS)"
  exit $((FAILS>0))
}

main "$@"
exit $?
