import { test } from "node:test"
import assert from "node:assert/strict"
import { decide } from "../../src/decide.ts"
import { AGENT_IDS } from "../../src/permissions.ts"

const options = { models: { low: "acme/small", medium: "acme/mid", high: "acme/strong" } }
const all = [{ providerID: "acme", id: "small" }, { providerID: "acme", id: "mid" }, { providerID: "acme", id: "strong" }]

test("catalog not known yet: a well-formed config is accepted optimistically", () => {
  const decision = decide(options, undefined, "b")
  assert.deepEqual(decision.errors, [])
  assert.equal(decision.agents.length, 4)
})

test("catalog known and complete: tiers are registered", () => {
  assert.equal(decide(options, all, "b").agents.length, 4)
})

test("catalog known but a model is missing: fail closed to setup-needed", () => {
  const decision = decide(options, all.slice(0, 2), "b")
  assert.equal(decision.agents.length, 1)
  assert.equal(decision.agents[0].id, AGENT_IDS.orchestrator)
  assert.match(decision.errors[0], /acme\/strong/)
})

test("malformed options fail closed even before the catalog is known", () => {
  const decision = decide({}, undefined, "b")
  assert.equal(decision.agents.length, 1)
  assert.match(decision.agents[0].description, /SETUP NEEDED/)
})

test("the decision recovers when the missing model appears", () => {
  assert.equal(decide(options, all.slice(0, 2), "b").agents.length, 1)
  assert.equal(decide(options, all, "b").agents.length, 4)
})
