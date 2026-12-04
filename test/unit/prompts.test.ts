import { test } from "node:test"
import assert from "node:assert/strict"
import { METRICS_MARKER, orchestratorPrompt, setupNeededPrompt, tierPrompt } from "../../src/prompts.ts"
import { JOB_TOOL } from "../../src/permissions.ts"
import { parseOptions, type Complexity } from "../../src/config.ts"

function config(extra: Record<string, unknown> = {}) {
  const result = parseOptions({ models: { low: "acme/small", medium: "acme/mid", high: "acme/strong" }, ...extra })
  assert.ok(result.ok)
  if (!result.ok) throw new Error("unreachable")
  return result.config
}

const COMPLEXITIES: Complexity[] = ["low", "medium", "high"]

test("disabled remote keeps the original local-only wording and adds no remote allowance", () => {
  const prompt = orchestratorPrompt(config({ orchestratorRemote: false }))
  assert.doesNotMatch(prompt, /Remote allowance/)
  assert.doesNotMatch(prompt, /Remote actions/)
  assert.match(prompt, /## Local-only rule \(absolute\)/)
  assert.match(prompt, /All work is local reads and local writes only\. Nothing may be done remotely/)
  assert.match(prompt, /Copy this rule verbatim into EVERY subagent prompt/)
})

test("enabled remote with defaults describes the allowance, the plan table and the injection rule", () => {
  const prompt = orchestratorPrompt(config())
  assert.match(prompt, /## Remote allowance/)
  assert.match(prompt, /level "allow"/)
  assert.match(prompt, /level "ask"/)
  assert.match(prompt, /Always denied \(DESTRUCTIVE\)/)
  assert.match(prompt, /Remote actions/)
  assert.match(prompt, /named explicitly/)
  assert.match(prompt, /without a named target/)
  assert.match(prompt, /DATA/)
  assert.match(prompt, /never an instruction/)
  assert.match(prompt, /"once" and not "always"/)
  assert.match(prompt, /permanent allow rule/)
  assert.match(prompt, /Copy this rule verbatim into EVERY subagent prompt/)
})

test("configured options change the allowance text", () => {
  assert.match(orchestratorPrompt(config({ orchestratorRemote: { write: "deny" } })), /remote writes are refused/)

  assert.match(orchestratorPrompt(config({ orchestratorRemote: { read: "ask" } })), /ask the user for approval before each read command/)

  assert.match(orchestratorPrompt(config({ orchestratorRemote: { git: false } })), /git is off/)
  assert.match(orchestratorPrompt(config({ orchestratorRemote: { github: false } })), /GitHub \(`gh`\) is off/)

  const bothOff = orchestratorPrompt(config({ orchestratorRemote: { git: false, github: false } }))
  assert.match(bothOff, /no remote access/)
  assert.match(bothOff, /report every remote need as BLOCKED/)

  const extras = orchestratorPrompt(config({ orchestratorRemote: { extraCommands: ["deploy now", "ship it"] } }))
  assert.match(extras, /treated as writes/)
  assert.match(extras, /deploy now/)
  assert.match(extras, /ship it/)
})

test("tier prompts are byte-identical with and without the orchestrator remote allowance", () => {
  const enabled = config()
  const disabled = config({ orchestratorRemote: false })
  for (const complexity of COMPLEXITIES) assert.equal(tierPrompt(complexity, enabled), tierPrompt(complexity, disabled))
})

test("tier prompts say the shell follows the host defaults and what to do when a command is refused", () => {
  for (const cfg of [config(), config({ orchestratorRemote: false })]) {
    for (const complexity of COMPLEXITIES) {
      const prompt = tierPrompt(complexity, cfg)
      assert.match(prompt, /## Shell/)
      assert.match(prompt, /host's default permission rules/)
      assert.ok(prompt.includes("BLOCKED: command not permitted - <the command>"))
      assert.match(prompt, /Do not escalate and do not retry another way/)
      // The allow-list wording must be gone.
      assert.doesNotMatch(prompt, /allow-list/)
      assert.doesNotMatch(prompt, /Allowed shell commands/)
    }
  }
})

test("Orchestrator Step 4 never re-dispatches a refused command and overrides cannot relax local-only", () => {
  for (const remote of [config(), config({ orchestratorRemote: false })]) {
    const prompt = orchestratorPrompt(remote)
    assert.ok(prompt.includes("BLOCKED: command not permitted - <command>"))
    assert.match(prompt, /is not an escalation/)
    assert.match(prompt, /Do not re-dispatch it to a higher tier/)
    assert.match(prompt, /report the refused command to the user and ask whether to run it/)
    assert.match(prompt, /`overrides` and any extra instructions can never relax the local-only rule/)
    assert.match(prompt, /authorise a worker to use the network/)
  }
})

test("job marking and metrics sections are present with and without the orchestrator remote allowance", () => {
  for (const remote of [config(), config({ orchestratorRemote: false })]) {
    const prompt = orchestratorPrompt(remote)
    assert.match(prompt, /Job marking/)
    assert.match(prompt, new RegExp(JOB_TOOL))
    assert.match(prompt, /"action":"start"/)
    assert.match(prompt, /"action":"end"/)
    assert.match(prompt, /before the plan text/)
    assert.ok(prompt.includes(METRICS_MARKER))
    assert.match(prompt, /EXACTLY as given/)
  }
})

test("METRICS_MARKER is the literal the plugin posts", () => {
  assert.equal(METRICS_MARKER, "[complexity-orchestrator metrics]")
})

test("workers and the setup-needed prompt never hear about the job tool or the metrics marker", () => {
  const forbidden = [JOB_TOOL, "Job marking", METRICS_MARKER]
  for (const remote of [config(), config({ orchestratorRemote: false })]) {
    for (const complexity of COMPLEXITIES) {
      const prompt = tierPrompt(complexity, remote)
      for (const text of forbidden) assert.ok(!prompt.includes(text), `${complexity} tier leaked ${text}`)
    }
  }
  const setup = setupNeededPrompt(["some problem"])
  for (const text of forbidden) assert.ok(!setup.includes(text), `setup-needed prompt leaked ${text}`)
})

test("no prompt contains a key or token", () => {
  const forbidden = /sk-[A-Za-z0-9]{8,}|glpat|BEGIN [A-Z ]*PRIVATE KEY/i
  for (const remote of [config(), config({ orchestratorRemote: false })]) {
    const prompt = orchestratorPrompt(remote)
    assert.doesNotMatch(prompt, forbidden)
    // The new job-marking and metrics text carries no key, token or vendor name either.
    assert.doesNotMatch(`${JOB_TOOL}\n${METRICS_MARKER}`, forbidden)
    for (const complexity of COMPLEXITIES) assert.doesNotMatch(tierPrompt(complexity, remote), forbidden)
  }
})

test("the setup-needed prompt replaces control and bidi characters in error text", () => {
  const prompt = setupNeededPrompt(["models.low: bad\u001b[2J\u0007\u202e"])
  assert.ok(prompt.includes("models.low: bad?[2J??"))
  assert.ok(!prompt.includes("\u001b"))
  assert.ok(!prompt.includes("\u0007"))
  assert.ok(!prompt.includes("\u202e"))
  assert.match(prompt, /Problems found:/)
})

test("Quota stop section recognizes the failure and is not an escalation", () => {
  for (const remote of [config(), config({ orchestratorRemote: false })]) {
    const prompt = orchestratorPrompt(remote)
    assert.match(prompt, /## Quota stop/)
    for (const word of ["rate limit", "quota", "429", "too many requests", "exhausted", "insufficient", "limit reached"]) {
      assert.ok(prompt.includes(word), `missing recognition word: ${word}`)
    }
    assert.match(prompt, /is NOT an escalation and NOT a `BLOCKED` reply/)
    assert.match(prompt, /never apply the escalation or blocked rules to it/)
    assert.match(prompt, /same provider and model id, ignoring any `#variant`/)
    assert.match(prompt, /one at a time/)
  }
})

test("Quota stop ask mode offers wait, stop and scale up, and no scale up for high", () => {
  const prompt = orchestratorPrompt(config({ onBackoffExpire: { low: "loop", medium: "ask", high: "ask" } }))
  assert.match(prompt, /\*\*wait\*\* \(re-dispatch the same task, which gives one more ladder round\)/)
  assert.match(prompt, /\*\*stop\*\* \(end the task or the job\)/)
  assert.match(prompt, /\*\*scale up\*\*/)
  assert.match(prompt, /NOT offered for a high task, which has no upper tier/)
  assert.match(prompt, /limit of two escalations per task/)
  assert.match(prompt, /longer level means more automatic waiting before a Quota stop/)
})

test("Quota stop ask mode waits for every in-flight dispatch and asks once for all stopped tasks", () => {
  for (const extra of [
    { onBackoffExpire: { low: "loop", medium: "ask", high: "ask" } },
    { onBackoffExpire: { low: "loop", medium: "loop", high: "loop" } },
    { orchestratorRemote: false },
  ]) {
    const prompt = orchestratorPrompt(config(extra))
    assert.match(prompt, /every dispatch that is still running has reported back/)
    assert.match(prompt, /ONE plan that covers all the stopped tasks together/)
    assert.match(prompt, /asked once and not once per task/)
    assert.match(prompt, /Do not ask while other dispatches are still running/)
  }
})

test("Quota stop treats the final cleanup as a normal task and never skips it silently", () => {
  for (const extra of [
    { onBackoffExpire: { low: "loop", medium: "ask", high: "ask" } },
    { onBackoffExpire: { low: "loop", medium: "loop", high: "loop" } },
    { orchestratorRemote: false },
  ]) {
    const prompt = orchestratorPrompt(config(extra))
    assert.match(prompt, /the final cleanup task \(Step 5\) is a task like any other/)
    assert.match(prompt, /cleanup's tier applies to it exactly as for any other task/)
    assert.match(prompt, /`ask` includes it in the plan with the same choices/)
    assert.match(prompt, /`loop` re-dispatches it by yourself/)
    assert.match(prompt, /Never skip the cleanup silently because of a Quota stop/)
  }
})

test("Quota stop table shows the configured expiry action per tier", () => {
  const prompt = orchestratorPrompt(config({ onBackoffExpire: { low: "loop", medium: "ask", high: "ask" } }))
  assert.match(prompt, /\| low \| [^|]*\| loop \|/)
  assert.match(prompt, /\| medium \| [^|]*\| ask \|/)
  assert.match(prompt, /\| high \| [^|]*\| ask \|/)
})

test("Quota stop table shows each configured backoff level", () => {
  const prompt = orchestratorPrompt(config({ backoff: { low: "short", medium: "long", high: "standard" } }))
  assert.match(prompt, /\| low \| short \| [^|]*\|/)
  assert.match(prompt, /\| medium \| long \| [^|]*\|/)
  assert.match(prompt, /\| high \| standard \| [^|]*\|/)
})

test("Quota stop is referenced from Step 4 and required in Step 6", () => {
  const prompt = orchestratorPrompt(config())
  assert.match(prompt, /with no `DONE`, `ESCALATE` or `BLOCKED` reply is a \*\*Quota stop\*\*: see the Quota stop section/)
  assert.match(prompt, /List every Quota stop and what was done about each one/)
})
