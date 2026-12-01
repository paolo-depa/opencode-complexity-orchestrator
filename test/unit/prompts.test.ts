import { test } from "node:test"
import assert from "node:assert/strict"
import { orchestratorPrompt, tierPrompt } from "../../src/prompts.ts"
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

test("no prompt contains a key or token", () => {
  const forbidden = /sk-[A-Za-z0-9]{8,}|glpat|BEGIN [A-Z ]*PRIVATE KEY/i
  for (const remote of [config(), config({ orchestratorRemote: false })]) {
    assert.doesNotMatch(orchestratorPrompt(remote), forbidden)
    for (const complexity of COMPLEXITIES) assert.doesNotMatch(tierPrompt(complexity, remote), forbidden)
  }
})
