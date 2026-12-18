import { test } from "node:test"
import assert from "node:assert/strict"
import { orchestratorPrompt, setupNeededPrompt, tierPrompt } from "../../src/prompts.ts"
import { ASSESS_MARKER, IAMHERE_MARKER, METRICS_MARKER, assessmentRubric } from "../../src/metrics/messages.ts"
import { JOB_TOOL, IAMHERE_TOOL } from "../../src/permissions.ts"
import { parseOptions, type Complexity } from "../../src/config.ts"
import { CAPACITY_STOP_MARKER } from "../../src/parallelGate.ts"

function config(extra: Record<string, unknown> = {}) {
  const result = parseOptions({ models: { low: "acme/small", medium: "acme/mid", high: "acme/strong" }, ...extra })
  assert.ok(result.ok)
  if (!result.ok) throw new Error("unreachable")
  return result.config
}

const COMPLEXITIES: Complexity[] = ["low", "medium", "high"]

test("no prompt mentions the removed local-only rule or remote allowance", () => {
  const forbidden = ["local-only", "remote allowance", "remote action", "orchestratorRemote", "Remote injection"]
  const prompts = [
    orchestratorPrompt(config()),
    setupNeededPrompt(["some problem"]),
    ...COMPLEXITIES.map((complexity) => tierPrompt(complexity, config())),
  ]
  for (const prompt of prompts) {
    for (const text of forbidden) {
      assert.ok(!prompt.toLowerCase().includes(text.toLowerCase()), `prompt leaked ${text}`)
    }
  }
})

test("tier prompts keep the scope, shell, escalation and DONE instructions", () => {
  for (const complexity of COMPLEXITIES) {
    const prompt = tierPrompt(complexity, config())
    assert.ok(prompt.includes("BLOCKED: need path"), `${complexity} tier is missing the need-path block`)
    assert.ok(prompt.includes("BLOCKED: command not permitted"), `${complexity} tier is missing the command-not-permitted block`)
    assert.ok(prompt.includes("ESCALATE:"), `${complexity} tier is missing the ESCALATE format`)
    assert.ok(prompt.includes("DONE: <summary>"), `${complexity} tier is missing the DONE format`)
    assert.ok(prompt.includes("Files changed: <list>"))
    assert.ok(prompt.includes("Verification: <what you ran and the result>"))
    assert.ok(prompt.includes("Leftovers removed: <list, or none>"))
  }
})

test("orchestrator prompt keeps Steps 1-5, job marking and quota stop", () => {
  const prompt = orchestratorPrompt(config())
  for (const heading of ["Step 1", "Step 2", "Step 3", "Step 4", "Step 5"]) {
    assert.ok(prompt.includes(heading), `missing heading: ${heading}`)
  }
  assert.ok(!prompt.includes("Step 6"), "the report should be Step 5 after the cleanup step was removed")
  assert.match(prompt, /Job marking/)
  assert.match(prompt, /## Quota stop/)
})

test("tier prompts say the shell follows the host defaults and what to do when a command is refused", () => {
  for (const complexity of COMPLEXITIES) {
    const prompt = tierPrompt(complexity, config())
    assert.match(prompt, /## Shell/)
    assert.match(prompt, /host's default permission rules/)
    assert.ok(prompt.includes("BLOCKED: command not permitted - <the command>"))
    assert.match(prompt, /Do not escalate and do not retry another way/)
    // The allow-list wording must be gone.
    assert.doesNotMatch(prompt, /allow-list/)
    assert.doesNotMatch(prompt, /Allowed shell commands/)
  }
})

test("orchestrator Step 4 never re-dispatches a refused command", () => {
  const prompt = orchestratorPrompt(config())
  assert.ok(prompt.includes("BLOCKED: command not permitted - <command>"))
  assert.match(prompt, /is not an escalation/)
  assert.match(prompt, /Do not re-dispatch it to a higher tier/)
  assert.match(prompt, /report the refused command to the user and ask whether to run it/)
})

test("job marking section is present", () => {
  const prompt = orchestratorPrompt(config())
  assert.match(prompt, /Job marking/)
  assert.match(prompt, new RegExp(JOB_TOOL))
  assert.match(prompt, /"action":"start"/)
  assert.match(prompt, /"action":"end"/)
  assert.match(prompt, /before the plan text/)
})

test("orchestrator prompt no longer carries the relay sections or a cleanup step", () => {
  const prompt = orchestratorPrompt(config())
  assert.ok(!prompt.includes(METRICS_MARKER))
  assert.ok(!prompt.includes(ASSESS_MARKER))
  assert.ok(!prompt.includes("## Metrics blocks"))
  assert.ok(!prompt.includes("## Self-assessment blocks"))
  assert.doesNotMatch(prompt, /## Step \d+ - clean up/)
  assert.ok(!prompt.includes("files changed, leftovers removed"))
})

test("orchestrator delegates every edit and shell command to a subagent", () => {
  const prompt = orchestratorPrompt(config())
  assert.match(prompt, /no shell and cannot edit files/)
  assert.match(prompt, /Any edit or shell command/)
  assert.match(prompt, /delegated to a subagent as a task/)
  assert.match(prompt, /normally to `complexity-low` when it is mechanical/)
  assert.match(prompt, /Reading, globbing and grep-only searching to plan remain yours/)
})

test("splits re-dispatch automatically while escalations and Quota-stop choices need approval", () => {
  const prompt = orchestratorPrompt(config())
  assert.match(prompt, /A re-plan that only splits a task into smaller tasks \(same job, no tier moved up\) does not need approval/)
  assert.match(prompt, /dispatch the pieces at once and list each automatic split in the final report/)
  assert.match(prompt, /The first plan, a re-plan after an ESCALATE, and the choices after a Quota stop all still need the user's explicit approval/)
})

test("tier prompts invite no delegation", () => {
  for (const tier of ["low", "medium", "high"] as const) {
    const prompt = tierPrompt(tier, config())
    assert.ok(!/delegat/i.test(prompt), tier)
  }
})

test("workers and the setup-needed prompt never hear about the job tool or the metrics marker", () => {
  const forbidden = [JOB_TOOL, "Job marking", METRICS_MARKER, ASSESS_MARKER, IAMHERE_TOOL, IAMHERE_MARKER]
  for (const complexity of COMPLEXITIES) {
    const prompt = tierPrompt(complexity, config())
    for (const text of forbidden) assert.ok(!prompt.includes(text), `${complexity} tier leaked ${text}`)
  }
  const setup = setupNeededPrompt(["some problem"])
  for (const text of forbidden) assert.ok(!setup.includes(text), `setup-needed prompt leaked ${text}`)
})

test("the orchestrator prompt never mentions the iamhere tool or marker (prompts.ts is untouched)", () => {
  const prompt = orchestratorPrompt(config())
  assert.ok(!prompt.includes(IAMHERE_TOOL), "orchestrator prompt leaked the iamhere tool name")
  assert.ok(!prompt.includes(IAMHERE_MARKER), "orchestrator prompt leaked the iamhere marker")
})

test("no prompt contains a key or token", () => {
  const forbidden = /sk-[A-Za-z0-9]{8,}|glpat|BEGIN [A-Z ]*PRIVATE KEY/i
  const prompt = orchestratorPrompt(config())
  assert.doesNotMatch(prompt, forbidden)
  // The new job-marking, metrics and self-assessment text carries no key, token or vendor name either.
  assert.doesNotMatch(`${JOB_TOOL}\n${METRICS_MARKER}\n${ASSESS_MARKER}\n${assessmentRubric()}`, forbidden)
  for (const complexity of COMPLEXITIES) assert.doesNotMatch(tierPrompt(complexity, config()), forbidden)
})

test("Quota stop section recognizes the failure and is not an escalation", () => {
  const prompt = orchestratorPrompt(config())
  assert.match(prompt, /## Quota stop/)
  for (const word of ["rate limit", "quota", "429", "too many requests", "exhausted", "insufficient", "limit reached"]) {
    assert.ok(prompt.includes(word), `missing recognition word: ${word}`)
  }
  assert.match(prompt, /A worker dispatch whose background-result arrives with `state="error"` and whose error text mentions a rate limit/)
  assert.match(prompt, /A `state="completed"` reply \(a `DONE`, `ESCALATE` or `BLOCKED`\) that merely contains such wording is not a Quota stop/)
  assert.match(prompt, /is NOT an escalation and NOT a `BLOCKED` reply/)
  assert.match(prompt, /never apply the escalation or blocked rules to it/)
  assert.match(prompt, /same provider and model id, ignoring any `#variant`/)
  assert.match(prompt, /one at a time/)
})

test("Quota stop ask mode offers wait, stop and scale up, and no scale up for high", () => {
  const prompt = orchestratorPrompt(config({ onBackoffExpire: { low: "loop", medium: "ask", high: "ask" } }))
  assert.match(prompt, /\*\*wait\*\* \(re-dispatch the same task, which gives one more ladder round\)/)
  assert.match(prompt, /\*\*stop\*\* \(end the task or the job\)/)
  assert.match(prompt, /\*\*scale up\*\*/)
  assert.match(prompt, /NOT offered for a high task, which has no upper tier/)
  assert.match(prompt, /limit of 2 escalations per task/)
})

test("Quota stop ask mode waits for every in-flight dispatch and asks once for all stopped tasks", () => {
  for (const extra of [
    { onBackoffExpire: { low: "loop", medium: "ask", high: "ask" } },
    { onBackoffExpire: { low: "loop", medium: "loop", high: "loop" } },
  ]) {
    const prompt = orchestratorPrompt(config(extra))
    assert.match(prompt, /every dispatch that is still running has reported back/)
    assert.match(prompt, /ONE plan that covers all the stopped tasks together/)
    assert.match(prompt, /asked once and not once per task/)
    assert.match(prompt, /Do not ask while other dispatches are still running/)
  }
})

test("Quota stop table shows the configured expiry action per tier and no backoff column", () => {
  const prompt = orchestratorPrompt(config({ onBackoffExpire: { low: "loop", medium: "ask", high: "ask" } }))
  assert.match(prompt, /\| Complexity \| expiry action \|/)
  assert.match(prompt, /\| low \| loop \|/)
  assert.match(prompt, /\| medium \| ask \|/)
  assert.match(prompt, /\| high \| ask \|/)
  assert.ok(!prompt.includes("| Complexity | backoff | expiry action |"), "backoff column should be gone")
})

test("Quota stop is referenced from Step 4 and required in Step 5", () => {
  const prompt = orchestratorPrompt(config())
  assert.match(prompt, /A worker dispatch that ended in failure \(its background-result arrived with `state="error"`\) whose error text mentions a rate limit, a quota or `429`, with no `DONE`, `ESCALATE` or `BLOCKED` reply, is a \*\*Quota stop\*\*: see the Quota stop section/)
  assert.match(prompt, /List every Quota stop and what was done about each one/)
})

test("orchestrator prompt for a default config stays at or below the size budget", () => {
  const prompt = orchestratorPrompt(config())
  // Measured 9551 chars after the token cuts; 5% headroom rounded to the nearest 100 is 10000.
  assert.ok(prompt.length <= 10000, `orchestrator prompt is ${prompt.length} chars, budget is 10000`)
})

test("maxEscalations is reflected in the Step 4 escalation limit and the Quota stop scale-up choice", () => {
  const prompt = orchestratorPrompt(config({ maxEscalations: 5 }))
  assert.match(prompt, /at most 5 times/)
  assert.match(prompt, /limit of 5 escalations per task/)
})

test("maxParallel is absent from the default prompt and added when configured", () => {
  const defaultPrompt = orchestratorPrompt(config())
  assert.doesNotMatch(defaultPrompt, /Run at most/)
  const cappedPrompt = orchestratorPrompt(config({ maxParallel: 3 }))
  assert.match(cappedPrompt, /Run at most 3 tasks in parallel/)
})

test("the default maxEscalations of 2 is reflected in both escalation sentences", () => {
  const prompt = orchestratorPrompt(config())
  assert.match(prompt, /at most 2 times/)
  assert.match(prompt, /limit of 2 escalations per task/)
})

test("maxEscalations of 1 is reflected in both escalation sentences", () => {
  const prompt = orchestratorPrompt(config({ maxEscalations: 1 }))
  assert.match(prompt, /at most 1 times/)
  assert.match(prompt, /limit of 1 escalations per task/)
})

test("maxParallel of 1 renders the cap note", () => {
  const prompt = orchestratorPrompt(config({ maxParallel: 1 }))
  assert.match(prompt, /Run at most 1 tasks in parallel/)
})

const SUBAGENT_ONLY = "Dispatch tiers only through the `subagent` tool: never Code Mode `agent()`"
const NO_SUBAGENT_TIER = "Do not start subagents: dispatch is the orchestrator's job, and the plugin denies you the `subagent` action, including Code Mode `agent()`."

test("default config adds no cap, Capacity stop or gate text to the orchestrator prompt", () => {
  for (const extra of [{}, { maxParallel: {} }, { maxParallel: undefined }]) {
    const prompt = orchestratorPrompt(config(extra))
    for (const text of ["Run at most", "CAPACITY STOP", CAPACITY_STOP_MARKER, "Capacity stop", "agent()", "Per-tier caps", "tiers do not borrow"]) {
      assert.ok(!prompt.includes(text), `default prompt leaked ${text}`)
    }
    assert.doesNotMatch(prompt, /\bgate\b/)
  }
})

test("numeric maxParallel renders the global phrase, the Capacity stop and the subagent-only rule", () => {
  const prompt = orchestratorPrompt(config({ maxParallel: 3 }))
  assert.ok(prompt.includes("Run at most 3 tasks in parallel"))
  assert.ok(prompt.includes(CAPACITY_STOP_MARKER))
  assert.ok(prompt.includes("## Capacity stop"))
  assert.ok(prompt.includes(SUBAGENT_ONLY))
  assert.ok(!prompt.includes("[object Object]"))
})

test("object maxParallel lists per-tier caps, the growth rule and the Capacity stop", () => {
  const prompt = orchestratorPrompt(config({ maxParallel: { global: 4, low: 2, medium: 1 } }))
  assert.ok(prompt.includes("Run at most 4 tasks in parallel"))
  assert.ok(prompt.includes("low 2"))
  assert.ok(prompt.includes("medium 1"))
  assert.ok(prompt.includes("A tier may take free global slots up to its own cap, never beyond it; tiers do not borrow from each other."))
  assert.ok(prompt.includes("The gate enforces these caps at dispatch time."))
  assert.ok(prompt.includes(CAPACITY_STOP_MARKER))
  assert.ok(prompt.includes(SUBAGENT_ONLY))
  assert.ok(!prompt.includes("[object Object]"))
  // The Capacity stop refers to the existing expiry table rather than repeating it.
  assert.ok(prompt.includes("using the tier's expiry action from the table above"))
  assert.equal(prompt.split("| Complexity | expiry action |").length - 1, 1)
})

test("tier-only maxParallel states there is no global total cap and claims no global limit", () => {
  const prompt = orchestratorPrompt(config({ maxParallel: { high: 1 } }))
  assert.ok(prompt.includes("high 1"))
  assert.ok(prompt.includes("there is no global total cap"))
  assert.ok(!prompt.includes("Run at most"))
  assert.ok(prompt.includes(CAPACITY_STOP_MARKER))
  assert.ok(!prompt.includes("[object Object]"))
})

test("Capacity stop shows the configured expiry actions through the existing table", () => {
  const prompt = orchestratorPrompt(config({ maxParallel: { low: 2, medium: 1 }, onBackoffExpire: { low: "loop", medium: "ask", high: "loop" } }))
  assert.match(prompt, /\| low \| loop \|/)
  assert.match(prompt, /\| medium \| ask \|/)
  assert.match(prompt, /\| high \| loop \|/)
  assert.match(prompt, /`loop` re-dispatches the same task, which starts a fresh wait/)
  assert.match(prompt, /does not count toward the `maxEscalations` limit of 2/)
})

test("tier prompts for every tier forbid starting subagents, and the orchestrator prompt does not get that sentence", () => {
  for (const complexity of COMPLEXITIES) {
    assert.ok(tierPrompt(complexity, config()).includes(NO_SUBAGENT_TIER), `${complexity} tier lacks the no-subagent sentence`)
    assert.ok(tierPrompt(complexity, config({ maxParallel: 2 })).includes(NO_SUBAGENT_TIER))
  }
  assert.ok(!orchestratorPrompt(config({ maxParallel: 2 })).includes(NO_SUBAGENT_TIER))
})
