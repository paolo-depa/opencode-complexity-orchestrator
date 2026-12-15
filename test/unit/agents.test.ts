import { test } from "node:test"
import assert from "node:assert/strict"
import { buildAgents, buildSetupNeeded } from "../../src/agents.ts"
import { parseOptions } from "../../src/config.ts"
import { AGENT_IDS, BASE_POLICY, JOB_TOOL, IAMHERE_TOOL } from "../../src/permissions.ts"

function config(extra: Record<string, unknown> = {}) {
  const result = parseOptions({ models: { low: "acme/small", medium: "acme/mid", high: "acme/strong" }, ...extra })
  assert.ok(result.ok)
  if (!result.ok) throw new Error("unreachable")
  return result.config
}

test("registers one primary orchestrator and three subagents; the tiers are bound to the configured models and the orchestrator has no model", () => {
  const agents = buildAgents(config(), "abc12345")
  assert.deepEqual(agents.map((a) => a.id), [AGENT_IDS.orchestrator, AGENT_IDS.low, AGENT_IDS.medium, AGENT_IDS.high])
  assert.deepEqual(agents.map((a) => a.mode), ["primary", "subagent", "subagent", "subagent"])
  assert.deepEqual(agents.map((a) => a.model?.id), [undefined, "small", "mid", "strong"])
})

test("orchestrator description carries the build id", () => {
  assert.match(buildAgents(config(), "abc12345")[0].description, /\[build abc12345\]/)
})

test("BASE_POLICY restates the host's default agent rules", () => {
  assert.deepEqual(BASE_POLICY, [
    { action: "*", resource: "*", effect: "allow" },
    { action: "read", resource: "*.env", effect: "ask" },
    { action: "read", resource: "*.env.*", effect: "ask" },
    { action: "read", resource: "*.env.example", effect: "allow" },
  ])
})

test("orchestrator can only launch the three tiers and cannot edit", () => {
  const rules = buildAgents(config(), "x")[0].permissions
  const has = (action: string, resource: string, effect: string) => rules.some((r) => r.action === action && r.resource === resource && r.effect === effect)
  assert.ok(has("edit", "*", "deny"))
  assert.ok(has("subagent", "*", "deny"))
  for (const id of [AGENT_IDS.low, AGENT_IDS.medium, AGENT_IDS.high]) assert.ok(has("subagent", id, "allow"))
  const subagentRules = rules.filter((r) => r.action === "subagent")
  assert.equal(subagentRules[0].effect, "deny", "the broad deny must come first so the specific allows win (last match wins)")
})

test("the orchestrator denies shell but adds no web, generation or credential rules", () => {
  const rules = buildAgents(config(), "x")[0].permissions
  assert.ok(rules.some((r) => r.action === "shell" && r.resource === "*" && r.effect === "deny"))
  for (const action of ["webfetch", "websearch", "generate_image", "generate_video"]) assert.ok(!rules.some((r) => r.action === action), action)
  assert.ok(!rules.some((r) => r.action === "read" && r.effect === "deny"), "credential reads")
})

test("every tier gets the base policy and the plugin-tool denies, and nothing else", () => {
  const expected = [
    ...BASE_POLICY,
    { action: JOB_TOOL, resource: "*", effect: "deny" },
    { action: IAMHERE_TOOL, resource: "*", effect: "deny" },
  ]
  for (const tier of buildAgents(config(), "x").slice(1)) assert.deepEqual(tier.permissions, expected, tier.id)
})

test("tiers add no shell, web or generation rules: the host defaults apply", () => {
  for (const tier of buildAgents(config(), "x").slice(1)) {
    for (const action of ["shell", "webfetch", "websearch", "generate_image", "generate_video"]) {
      assert.ok(!tier.permissions.some((r) => r.action === action), `${tier.id} ${action}`)
    }
  }
})

test("tiers: the base policy .env read asks still apply", () => {
  for (const tier of buildAgents(config(), "x").slice(1)) {
    assert.deepEqual(tier.permissions.slice(0, BASE_POLICY.length), BASE_POLICY, tier.id)
  }
})

test("tiers do not deny credential reads", () => {
  for (const tier of buildAgents(config(), "x").slice(1)) {
    assert.ok(!tier.permissions.some((r) => r.action === "read" && r.effect === "deny"), tier.id)
  }
})

test("tier prompts carry the escalation, scope and cleanup rules", () => {
  for (const tier of buildAgents(config(), "x").slice(1)) {
    assert.match(tier.system, /## Scope/)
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

test("orchestrator prompt requires approval and names the bound models", () => {
  const system = buildAgents(config(), "x")[0].system
  assert.match(system, /STOP and ask the user to approve/)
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

test("the orchestrator restates the base policy first, so ordinary reads and edits are not prompted", () => {
  const orchestrator = buildAgents(config(), "x")[0]
  assert.deepEqual(orchestrator.permissions.slice(0, BASE_POLICY.length), BASE_POLICY)
  assert.deepEqual(orchestrator.permissions[0], { action: "*", resource: "*", effect: "allow" })
})

test("the orchestrator's rules are base, edit deny, shell deny, then subagent deny and the three allows", () => {
  const rules = buildAgents(config(), "x")[0].permissions
  assert.deepEqual(rules, [
    ...BASE_POLICY,
    { action: "edit", resource: "*", effect: "deny" },
    { action: "shell", resource: "*", effect: "deny" },
    { action: "subagent", resource: "*", effect: "deny" },
    { action: "subagent", resource: AGENT_IDS.low, effect: "allow" },
    { action: "subagent", resource: AGENT_IDS.medium, effect: "allow" },
    { action: "subagent", resource: AGENT_IDS.high, effect: "allow" },
  ])
})

test("the job tool name is stable", () => {
  assert.equal(JOB_TOOL, "complexity_job")
})

test("every worker tier denies the job tool", () => {
  for (const tier of buildAgents(config(), "x").slice(1)) {
    assert.ok(tier.permissions.some((r) => r.action === JOB_TOOL && r.resource === "*" && r.effect === "deny"), tier.id)
  }
})

test("the orchestrator may call the job tool", () => {
  const rules = buildAgents(config(), "x")[0].permissions
  assert.ok(!rules.some((r) => r.action === JOB_TOOL && r.effect === "deny"))
})

test("the iamhere tool name is stable", () => {
  assert.equal(IAMHERE_TOOL, "complexity_iamhere")
})

test("every worker tier denies the iamhere tool", () => {
  for (const tier of buildAgents(config(), "x").slice(1)) {
    assert.ok(tier.permissions.some((r) => r.action === IAMHERE_TOOL && r.resource === "*" && r.effect === "deny"), tier.id)
  }
})

test("the orchestrator may call the iamhere tool", () => {
  const rules = buildAgents(config(), "x")[0].permissions
  assert.ok(!rules.some((r) => r.action === IAMHERE_TOOL && r.effect === "deny"))
})

test("the setup-needed agent denies the job tool", () => {
  const rules = buildSetupNeeded(["missing models.low"], "abc12345")[0].permissions
  assert.ok(rules.some((r) => r.action === "*" && r.resource === "*" && r.effect === "deny"))
})
