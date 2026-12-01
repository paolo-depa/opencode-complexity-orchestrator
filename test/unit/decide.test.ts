import { test } from "node:test"
import assert from "node:assert/strict"
import { decide, type AvailableModels } from "../../src/decide.ts"
import { buildAgents, buildSetupNeeded } from "../../src/agents.ts"
import { findUnavailable, parseOptions } from "../../src/config.ts"
import { AGENT_IDS } from "../../src/permissions.ts"

const options = { models: { low: "acme/small", medium: "acme/mid", high: "acme/strong" } }
const all = [{ providerID: "acme", id: "small" }, { providerID: "acme", id: "mid" }, { providerID: "acme", id: "strong" }]

test("catalog not known yet: a well-formed config is accepted optimistically", () => {
  const decision = decide(parseOptions(options), undefined, "b")
  assert.deepEqual(decision.errors, [])
  assert.equal(decision.agents.length, 4)
})

test("catalog known and complete: tiers are registered", () => {
  assert.equal(decide(parseOptions(options), all, "b").agents.length, 4)
})

test("catalog known but a model is missing: fail closed to setup-needed", () => {
  const decision = decide(parseOptions(options), all.slice(0, 2), "b")
  assert.equal(decision.agents.length, 1)
  assert.equal(decision.agents[0].id, AGENT_IDS.orchestrator)
  assert.match(decision.errors[0], /acme\/strong/)
})

test("malformed options fail closed even before the catalog is known", () => {
  const decision = decide(parseOptions({}), undefined, "b")
  assert.equal(decision.agents.length, 1)
  assert.match(decision.agents[0].description, /SETUP NEEDED/)
})

test("the decision recovers when the missing model appears", () => {
  assert.equal(decide(parseOptions(options), all.slice(0, 2), "b").agents.length, 1)
  assert.equal(decide(parseOptions(options), all, "b").agents.length, 4)
})

// ---- Equivalence with the old, parse-inside `decide` --------------------------------------------------------

/**
 * The reference implementation: exactly what `decide` used to do before it stopped parsing. Kept here so the
 * equivalence test can prove the new (parse-once) signature yields the same `{ agents, errors }`.
 */
function oldDecide(raw: unknown, available: AvailableModels | undefined, buildId: string): { agents: ReturnType<typeof buildAgents>; errors: string[] } {
  const parsed = parseOptions(raw)
  if (!parsed.ok) return { agents: buildSetupNeeded(parsed.errors, buildId), errors: parsed.errors }
  const errors = available ? findUnavailable(parsed.config, available) : []
  if (errors.length > 0) return { agents: buildSetupNeeded(errors, buildId), errors }
  return { agents: buildAgents(parsed.config, buildId), errors: [] }
}

test("decide(parseOptions(o), ...) matches the old parse-inside decision", () => {
  const optionCases: unknown[] = [
    options,
    {}, // missing models
    { ...options, nope: true }, // unknown key
    { models: { low: "not-a-model", medium: "acme/mid", high: "acme/strong" } }, // bad model string
    { models: { low: "acme/small", medium: "acme/mid", high: "acme/strong" } }, // unknown model in the catalog
  ]
  const availableCases: Array<AvailableModels | undefined> = [
    undefined,
    all,
    all.slice(0, 2), // one configured model missing from the catalog
    all.filter((model) => model.id !== "small"), // a different configured model missing
  ]

  for (const raw of optionCases) {
    for (const available of availableCases) {
      const expected = oldDecide(raw, available, "build")
      const actual = decide(parseOptions(raw), available, "build")
      assert.deepEqual(actual.errors, expected.errors, `errors for ${JSON.stringify(raw)} / ${JSON.stringify(available)}`)
      assert.deepEqual(actual.agents, expected.agents, `agents for ${JSON.stringify(raw)} / ${JSON.stringify(available)}`)
    }
  }
})
