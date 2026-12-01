import { test } from "node:test"
import assert from "node:assert/strict"
import { buildAgents, buildSetupNeeded } from "../../src/agents.ts"
import { parseOptions } from "../../src/config.ts"
import { AGENT_IDS, BASE_POLICY, REMOTE_SHELL_PATTERNS } from "../../src/permissions.ts"

function config(extra: Record<string, unknown> = {}) {
  const result = parseOptions({ models: { low: "acme/small", medium: "acme/mid", high: "acme/strong" }, ...extra })
  assert.ok(result.ok)
  if (!result.ok) throw new Error("unreachable")
  return result.config
}

test("registers one primary orchestrator and three subagents bound to the configured models", () => {
  const agents = buildAgents(config(), "abc12345")
  assert.deepEqual(agents.map((a) => a.id), [AGENT_IDS.orchestrator, AGENT_IDS.low, AGENT_IDS.medium, AGENT_IDS.high])
  assert.deepEqual(agents.map((a) => a.mode), ["primary", "subagent", "subagent", "subagent"])
  assert.deepEqual(agents.map((a) => a.model?.id), ["strong", "small", "mid", "strong"])
})

test("orchestrator description carries the build id", () => {
  assert.match(buildAgents(config(), "abc12345")[0].description, /\[build abc12345\]/)
})

test("orchestrator can only launch the three tiers and cannot edit, run shell or use the web", () => {
  const rules = buildAgents(config(), "x")[0].permissions
  const has = (action: string, resource: string, effect: string) => rules.some((r) => r.action === action && r.resource === resource && r.effect === effect)
  for (const action of ["edit", "shell", "webfetch", "websearch"]) assert.ok(has(action, "*", "deny"), action)
  assert.ok(has("subagent", "*", "deny"))
  for (const id of [AGENT_IDS.low, AGENT_IDS.medium, AGENT_IDS.high]) assert.ok(has("subagent", id, "allow"))
  const subagentRules = rules.filter((r) => r.action === "subagent")
  assert.equal(subagentRules[0].effect, "deny", "the broad deny must come first so the specific allows win (last match wins)")
})

test("tiers deny remote commands by default, high asks, and no tier can launch subagents", () => {
  const [, low, medium, high] = buildAgents(config(), "x")
  const effects = (rules: { effect: string; action: string }[]) => new Set(rules.filter((r) => r.action !== "subagent").map((r) => r.effect))
  const own = (rules: { effect: string; action: string }[]) => rules.slice(BASE_POLICY.length)
  assert.deepEqual([...effects(own(low.permissions))], ["deny"])
  assert.deepEqual([...effects(own(medium.permissions))], ["deny"])
  assert.deepEqual([...effects(own(high.permissions))], ["ask"])
  for (const tier of [low, medium, high]) assert.ok(tier.permissions.some((r) => r.action === "subagent" && r.resource === "*" && r.effect === "deny"))
  assert.equal(low.permissions.filter((r) => r.action === "shell").length, REMOTE_SHELL_PATTERNS.length)
})

test("nothing in the permissions ever allows remote access", () => {
  for (const agent of buildAgents(config({ remote: { low: "ask", medium: "ask", high: "ask" } }), "x"))
    for (const rule of agent.permissions) if (["shell", "webfetch", "websearch"].includes(rule.action) && rule.resource !== "*") assert.notEqual(rule.effect, "allow")
})

test("remote option changes the tier policy", () => {
  const [, low, , high] = buildAgents(config({ remote: { low: "ask", high: "deny" } }), "x")
  assert.equal(low.permissions.find((r) => r.action === "webfetch")?.effect, "ask")
  assert.equal(high.permissions.find((r) => r.action === "webfetch")?.effect, "deny")
})

test("tier prompts carry the local-only, escalation, scope and cleanup rules", () => {
  for (const tier of buildAgents(config(), "x").slice(1)) {
    assert.match(tier.system, /Local-only rule/)
    assert.match(tier.system, /Scope \(absolute\)/)
    assert.match(tier.system, /ESCALATE:/)
    assert.match(tier.system, /Leave no leftovers/)
    assert.match(tier.system, /Leftovers removed:/)
  }
})

test("escalation targets only go upward", () => {
  const [, low, medium, high] = buildAgents(config(), "x")
  assert.match(low.system, /ESCALATE: <medium\|high>/)
  assert.match(medium.system, /ESCALATE: high -/)
  assert.doesNotMatch(medium.system, /ESCALATE: <medium/)
  assert.match(high.system, /top tier/)
})

test("user overrides are appended to that tier only", () => {
  const [, low, medium] = buildAgents(config({ overrides: { low: "Use tabs." } }), "x")
  assert.match(low.system, /Use tabs\./)
  assert.doesNotMatch(medium.system, /Use tabs\./)
})

test("orchestrator prompt requires approval, cleanup, and names the bound models", () => {
  const system = buildAgents(config(), "x")[0].system
  assert.match(system, /STOP and ask the user to approve/)
  assert.match(system, /Step 5 - clean up/)
  assert.match(system, /acme\/small/)
  assert.match(system, new RegExp(AGENT_IDS.medium))
})

test("prompts never contain a key or token", () => {
  const text = buildAgents(config(), "x").map((a) => a.system + a.description).join("\n")
  assert.doesNotMatch(text, /sk-[A-Za-z0-9]{8,}|glpat|BEGIN [A-Z ]*PRIVATE KEY/)
})

test("setup-needed mode registers only a tool-less orchestrator that lists the problems", () => {
  const agents = buildSetupNeeded(["missing models.low"], "abc12345")
  assert.equal(agents.length, 1)
  assert.equal(agents[0].id, AGENT_IDS.orchestrator)
  assert.equal(agents[0].model, undefined)
  assert.deepEqual(agents[0].permissions, [{ action: "*", resource: "*", effect: "deny" }])
  assert.match(agents[0].system, /missing models\.low/)
  assert.match(agents[0].description, /SETUP NEEDED/)
})

test("every working agent restates the base policy first, so ordinary reads and edits are not prompted", () => {
  for (const agent of buildAgents(config(), "x")) {
    assert.deepEqual(agent.permissions.slice(0, BASE_POLICY.length), BASE_POLICY, agent.id)
    assert.deepEqual(agent.permissions[0], { action: "*", resource: "*", effect: "allow" })
  }
})

test("an action no rule mentions resolves to allow, using last-match-wins", () => {
  const resolve = (rules: { action: string; resource: string; effect: string }[], action: string) =>
    [...rules].reverse().find((r) => (r.action === "*" || r.action === action) && r.resource === "*")?.effect ?? "ask"
  const [orchestrator, low] = buildAgents(config(), "x")
  for (const action of ["read", "glob", "grep", "question"]) assert.equal(resolve(orchestrator.permissions, action), "allow", action)
  assert.equal(resolve(low.permissions, "edit"), "allow")
  assert.equal(resolve(orchestrator.permissions, "edit"), "deny")
})
