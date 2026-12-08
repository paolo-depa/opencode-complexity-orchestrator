import { test } from "node:test"
import assert from "node:assert/strict"
import { classify, parseEscalation } from "../../../src/metrics/classify.ts"
import { failureClass } from "../../../src/failure.ts"
import { tierOfAgent } from "../../../src/tiers.ts"
import type { ChildInfo, Tokens } from "../../../src/metrics/types.ts"

const tokens: Tokens = { input: 1, cacheRead: 2, cacheWrite: 3, output: 4, reasoning: 5 }

function childInfo(overrides: Partial<ChildInfo> = {}): ChildInfo {
  return {
    id: "child-1",
    parentID: "parent-1",
    agent: "complexity-medium",
    model: { providerID: "acme", id: "mid" },
    created: 1000,
    tokens,
    cost: 0.01,
    price: "priced",
    ...overrides,
  }
}

// ---- tierOfAgent --------------------------------------------------------------------------------------------

test("tierOfAgent maps current agent names", () => {
  assert.equal(tierOfAgent("complexity-low"), "low")
  assert.equal(tierOfAgent("complexity-medium"), "medium")
  assert.equal(tierOfAgent("complexity-high"), "high")
})

test("tierOfAgent rejects legacy agent names", () => {
  assert.equal(tierOfAgent("tier-low"), undefined)
  assert.equal(tierOfAgent("tier-medium"), undefined)
  assert.equal(tierOfAgent("tier-high"), undefined)
})

test("tierOfAgent rejects unknown and malformed names", () => {
  assert.equal(tierOfAgent(undefined), undefined)
  assert.equal(tierOfAgent(""), undefined)
  assert.equal(tierOfAgent("complexity-orchestrator"), undefined)
  assert.equal(tierOfAgent("build"), undefined)
  assert.equal(tierOfAgent("tier-ultra"), undefined)
  assert.equal(tierOfAgent("complexity-"), undefined)
  assert.equal(tierOfAgent("complexity-LOW"), undefined)
  assert.equal(tierOfAgent("tier-high-extra"), undefined)
})

// ---- parseEscalation ----------------------------------------------------------------------------------------

test("parseEscalation reads a plain escalation and its tier", () => {
  assert.deepEqual(parseEscalation("ESCALATE: high - too hard"), { kind: "escalated", to: "high" })
})

test("parseEscalation skips leading whitespace and newlines", () => {
  assert.deepEqual(parseEscalation("\n\n   ESCALATE: medium - harder than it looked"), { kind: "escalated", to: "medium" })
})

test("parseEscalation drops a leading background-result header line", () => {
  assert.deepEqual(parseEscalation("<background-result id=\"x\" state=\"completed\">\n\nESCALATE: low - blocked by a missing path"), {
    kind: "escalated",
    to: "low",
  })
})

test("parseEscalation accepts an escalation with no tier word", () => {
  assert.deepEqual(parseEscalation("ESCALATE:"), { kind: "escalated" })
})

test("parseEscalation reads the tier case-insensitively", () => {
  assert.deepEqual(parseEscalation("ESCALATE: HIGH"), { kind: "escalated", to: "high" })
})

test("parseEscalation ignores an unknown tier word", () => {
  assert.deepEqual(parseEscalation("ESCALATE: ultra - no such tier"), { kind: "escalated" })
})

test("parseEscalation reads a blocked reply", () => {
  assert.deepEqual(parseEscalation("BLOCKED: need path - src/thing.ts"), { kind: "blocked" })
})

test("parseEscalation ignores non-escalation replies", () => {
  assert.equal(parseEscalation("DONE: all good"), undefined)
  assert.equal(parseEscalation("ESCALATED"), undefined)
  assert.equal(parseEscalation(""), undefined)
  assert.equal(parseEscalation(undefined), undefined)
})

test("parseEscalation does not match ESCALATE in the middle of the text", () => {
  assert.equal(parseEscalation("some preface ESCALATE: high"), undefined)
  assert.equal(parseEscalation("first line\nESCALATE: high"), undefined)
})

// ---- failureClass -------------------------------------------------------------------------------------------

test("failureClass maps an absent error to other", () => {
  assert.equal(failureClass(undefined), "other")
})

test("failureClass maps quota and exhausted to quota", () => {
  assert.equal(failureClass({ type: "quota_exceeded" }), "quota")
  assert.equal(failureClass({ type: "Exhausted" }), "quota")
})

test("failureClass maps a 429 to rate-limit", () => {
  assert.equal(failureClass({ type: "rate_limit", status: 429 }), "rate-limit")
})

test("failureClass checks quota before rate-limit", () => {
  assert.equal(failureClass({ type: "quota_exceeded", status: 429 }), "quota")
})

test("failureClass maps the host's rate-limit type to rate-limit with or without a 429", () => {
  assert.equal(failureClass({ type: "provider.rate-limit" }), "rate-limit")
  assert.equal(failureClass({ type: "provider.rate-limit", status: 429 }), "rate-limit")
  assert.equal(failureClass({ type: "provider.rate-limit", status: 503 }), "rate-limit")
})

test("failureClass maps the host's quota and -limit types to quota", () => {
  assert.equal(failureClass({ type: "provider.quota" }), "quota")
  assert.equal(failureClass({ type: "provider.free-limit" }), "quota")
  assert.equal(failureClass({ type: "provider.budget-limit" }), "quota")
  assert.equal(failureClass({ type: "provider.model-budget-limit" }), "quota")
  assert.equal(failureClass({ type: "provider.go-limit" }), "quota")
  assert.equal(failureClass({ type: "provider.chatgpt-limit" }), "quota")
  assert.equal(failureClass({ type: "provider.chatgpt-workspace-limit" }), "quota")
})

test("failureClass maps interrupt and abort to interrupted", () => {
  assert.equal(failureClass({ type: "interrupted" }), "interrupted")
  assert.equal(failureClass({ type: "aborted" }), "interrupted")
})

test("failureClass maps provider/API types and 4xx/5xx statuses to provider", () => {
  assert.equal(failureClass({ type: "provider_error" }), "provider")
  assert.equal(failureClass({ type: "APIError" }), "provider")
  assert.equal(failureClass({ type: "unknown", status: 400 }), "provider")
  assert.equal(failureClass({ type: "unknown", status: 500 }), "provider")
  assert.equal(failureClass({ type: "unknown", status: 599 }), "provider")
})

test("failureClass maps a missing error type to other", () => {
  assert.equal(failureClass({ type: "mystery" }), "other")
  assert.equal(failureClass({ type: "mystery", status: 200 }), "other")
})

// ---- classify -----------------------------------------------------------------------------------------------

test("classify: a done child with a usable interval", () => {
  const dispatch = classify(childInfo({ outcome: "succeeded", busy: 100, idle: 200 }), "DONE: finished")
  assert.ok(dispatch)
  assert.equal(dispatch.outcome, "done")
  assert.equal(dispatch.running, false)
  assert.equal(dispatch.start, 100)
  assert.equal(dispatch.end, 200)
  assert.equal("failure" in dispatch, false)
  assert.equal("escalatesTo" in dispatch, false)
})

test("classify: an escalated reply carries the target tier", () => {
  const dispatch = classify(childInfo({ outcome: "succeeded" }), "ESCALATE: high - too hard")
  assert.ok(dispatch)
  assert.equal(dispatch.outcome, "escalated")
  assert.equal(dispatch.escalatesTo, "high")
  assert.equal("failure" in dispatch, false)
})

test("classify: an escalated reply without a tier omits escalatesTo", () => {
  const dispatch = classify(childInfo({ outcome: "succeeded" }), "ESCALATE:")
  assert.ok(dispatch)
  assert.equal(dispatch.outcome, "escalated")
  assert.equal("escalatesTo" in dispatch, false)
})

test("classify: a blocked reply", () => {
  const dispatch = classify(childInfo({ outcome: "succeeded" }), "BLOCKED: need path - src/thing.ts")
  assert.ok(dispatch)
  assert.equal(dispatch.outcome, "blocked")
})

test("classify: a failed child maps its error to a failure class", () => {
  const dispatch = classify(childInfo({ outcome: "failed", error: { type: "rate_limit", status: 429 } }), undefined)
  assert.ok(dispatch)
  assert.equal(dispatch.outcome, "failed")
  assert.equal(dispatch.failure, "rate-limit")
})

test("classify: an interrupted child becomes failed/interrupted", () => {
  const dispatch = classify(childInfo({ outcome: "interrupted" }), undefined)
  assert.ok(dispatch)
  assert.equal(dispatch.outcome, "failed")
  assert.equal(dispatch.failure, "interrupted")
})

test("classify: a running child has no interval and is marked running", () => {
  const dispatch = classify(childInfo({ busy: 100 }), undefined)
  assert.ok(dispatch)
  assert.equal(dispatch.outcome, "done")
  assert.equal(dispatch.running, true)
  assert.equal("start" in dispatch, false)
  assert.equal("end" in dispatch, false)
})

test("classify: a finished child whose busy exceeds idle is treated as running", () => {
  const dispatch = classify(childInfo({ outcome: "succeeded", busy: 200, idle: 100 }), undefined)
  assert.ok(dispatch)
  assert.equal(dispatch.outcome, "done")
  assert.equal(dispatch.running, true)
  assert.equal("start" in dispatch, false)
  assert.equal("end" in dispatch, false)
})

test("classify: a non-tier agent yields no dispatch", () => {
  assert.equal(classify(childInfo({ agent: "build", outcome: "succeeded" }), "DONE"), undefined)
})

test("classify: an escalation beats a failed outcome", () => {
  const dispatch = classify(
    childInfo({ outcome: "failed", error: { type: "provider_error", status: 500 } }),
    "ESCALATE: low - retry at a lower tier",
  )
  assert.ok(dispatch)
  assert.equal(dispatch.outcome, "escalated")
  assert.equal(dispatch.escalatesTo, "low")
  assert.equal("failure" in dispatch, false)
})

test("classify: copies the identifying fields from the child info", () => {
  const info = childInfo({ id: "kid", parentID: "mom", created: 42, cost: 0.5, model: { providerID: "p", id: "m" } })
  const dispatch = classify(info, "DONE")
  assert.ok(dispatch)
  assert.equal(dispatch.childID, "kid")
  assert.equal(dispatch.parentID, "mom")
  assert.equal(dispatch.tier, "medium")
  assert.deepEqual(dispatch.model, { providerID: "p", id: "m" })
  assert.equal(dispatch.created, 42)
  assert.deepEqual(dispatch.tokens, tokens)
  assert.equal(dispatch.cost, 0.5)
  assert.equal(dispatch.price, "priced")
})
