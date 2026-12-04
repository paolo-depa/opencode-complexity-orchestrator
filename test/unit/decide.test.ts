import { test } from "node:test"
import assert from "node:assert/strict"
import { decide } from "../../src/decide.ts"
import { parseOptions } from "../../src/config.ts"
import { AGENT_IDS } from "../../src/permissions.ts"

const options = { models: { low: "acme/small", medium: "acme/mid", high: "acme/strong" } }

test("a valid config registers the orchestrator and the three tiers", () => {
  const decision = decide(parseOptions(options), "b")
  assert.deepEqual(decision.errors, [])
  assert.deepEqual(
    decision.agents.map((agent) => agent.id),
    [AGENT_IDS.orchestrator, AGENT_IDS.low, AGENT_IDS.medium, AGENT_IDS.high],
  )
})

test("a model id that no catalog contains is still accepted (the catalog is never consulted)", () => {
  const decision = decide(parseOptions({ models: { low: "nope/a", medium: "nope/b", high: "nope/c" } }), "b")
  assert.deepEqual(decision.errors, [])
  assert.deepEqual(
    decision.agents.map((agent) => agent.id),
    [AGENT_IDS.orchestrator, AGENT_IDS.low, AGENT_IDS.medium, AGENT_IDS.high],
  )
})

test("invalid options register a single setup-needed agent that lists every parse error", () => {
  const parsed = parseOptions({ models: { low: "acme/small" } })
  assert.ok(!parsed.ok)
  if (parsed.ok) return

  const decision = decide(parsed, "b")
  assert.deepEqual(decision.errors, parsed.errors)
  assert.deepEqual(decision.agents.map((agent) => agent.id), [AGENT_IDS.orchestrator])
  assert.match(decision.agents[0].description, /SETUP NEEDED/)
  assert.equal(decision.agents[0].model, undefined, "no tier and no fallback model")
  for (const error of parsed.errors) {
    assert.ok(decision.agents[0].system.includes(error), `the setup-needed prompt lists "${error}"`)
  }
})

test("a malformed provider/model string is a setup-needed option error", () => {
  const decision = decide(
    parseOptions({ models: { low: "not-a-model", medium: "acme/mid", high: "acme/strong" } }),
    "b",
  )
  assert.deepEqual(decision.agents.map((agent) => agent.id), [AGENT_IDS.orchestrator])
  assert.match(decision.errors.join("\n"), /models\.low: .*not in provider\/model form/)
  assert.ok(decision.agents[0].system.includes(decision.errors[0]))
})
