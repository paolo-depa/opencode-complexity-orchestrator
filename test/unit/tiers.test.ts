import { test } from "node:test"
import assert from "node:assert/strict"
import { AGENT_IDS, COMPLEXITIES, tierOfAgent } from "../../src/tiers.ts"

test("tierOfAgent maps the three worker agent ids", () => {
  assert.equal(tierOfAgent(AGENT_IDS.low), "low")
  assert.equal(tierOfAgent(AGENT_IDS.medium), "medium")
  assert.equal(tierOfAgent(AGENT_IDS.high), "high")
})

test("tierOfAgent accepts exactly the three complexity agent names", () => {
  for (const tier of COMPLEXITIES) {
    assert.equal(tierOfAgent(`complexity-${tier}`), tier)
  }
})

test("tierOfAgent rejects names that are not worker agent ids", () => {
  assert.equal(tierOfAgent("tier-low"), undefined)
  assert.equal(tierOfAgent(AGENT_IDS.orchestrator), undefined)
  assert.equal(tierOfAgent(undefined), undefined)
  assert.equal(tierOfAgent("complexity-"), undefined)
})
