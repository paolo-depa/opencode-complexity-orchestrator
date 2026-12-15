import { test } from "node:test"
import assert from "node:assert/strict"
import { buildAgents, buildSetupNeeded } from "../../src/agents.ts"
import { parseOptions } from "../../src/config.ts"
import { AGENT_IDS, BASE_POLICY, JOB_TOOL, IAMHERE_TOOL, type Rule } from "../../src/permissions.ts"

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
  for (const id of [AGENT_IDS.low, AGENT_IDS.medium, AGENT_IDS.high]) assert.ok(has("subagent", id, "allow"))
  const catchAll = rules.findIndex((r) => r.action === "*" && r.resource === "*" && r.effect === "deny")
  assert.notEqual(catchAll, -1, "the catch-all deny must exist")
  for (const [i, r] of rules.entries()) {
    if (r.action === "subagent" && r.effect === "allow") assert.ok(catchAll < i, "the catch-all deny must come before the tier allows (last match wins)")
  }
})

test("the orchestrator denies shell but allows webfetch and adds no search, generation or credential rules", () => {
  const rules = buildAgents(config(), "x")[0].permissions
  assert.ok(rules.some((r) => r.action === "shell" && r.resource === "*" && r.effect === "deny"))
  assert.ok(rules.some((r) => r.action === "webfetch" && r.resource === "*" && r.effect === "allow"))
  for (const action of ["websearch", "generate_image", "generate_video"]) assert.ok(!rules.some((r) => r.action === action), action)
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

test("the orchestrator's rules are the base policy, edit and shell denies, the catch-all deny, the tier allows and the tool allowlist", () => {
  const rules = buildAgents(config(), "x")[0].permissions
  const toolAllowlist = ["glob", "grep", "webfetch", "skill", "question", "execute"]
  assert.deepEqual(rules, [
    ...BASE_POLICY,
    { action: "edit", resource: "*", effect: "deny" },
    { action: "shell", resource: "*", effect: "deny" },
    { action: "*", resource: "*", effect: "deny" },
    { action: "subagent", resource: AGENT_IDS.low, effect: "allow" },
    { action: "subagent", resource: AGENT_IDS.medium, effect: "allow" },
    { action: "subagent", resource: AGENT_IDS.high, effect: "allow" },
    { action: "read", resource: "*", effect: "allow" },
    { action: "read", resource: "*.env", effect: "ask" },
    { action: "read", resource: "*.env.*", effect: "ask" },
    { action: "read", resource: "*.env.example", effect: "allow" },
    ...toolAllowlist.map((action): Rule => ({ action, resource: "*", effect: "allow" })),
    { action: JOB_TOOL, resource: "*", effect: "allow" },
    { action: IAMHERE_TOOL, resource: "*", effect: "allow" },
  ])
})

test("the orchestrator's catch-all deny appears exactly once and precedes the allowlist", () => {
  const rules = buildAgents(config(), "x")[0].permissions
  const catchAlls = rules.flatMap((r, i) => (r.action === "*" && r.resource === "*" && r.effect === "deny" ? [i] : []))
  assert.equal(catchAlls.length, 1, "exactly one catch-all deny")
  const catchAll = catchAlls[0]
  // Everything before the catch-all is BASE_POLICY plus the edit and shell denies; the base policy's
  // allows are shadowed by it, so every allow that takes effect comes after the catch-all.
  assert.deepEqual(rules.slice(0, BASE_POLICY.length), BASE_POLICY)
  assert.deepEqual(rules.slice(BASE_POLICY.length, catchAll), [
    { action: "edit", resource: "*", effect: "deny" },
    { action: "shell", resource: "*", effect: "deny" },
  ])
  for (const r of rules.slice(catchAll + 1)) assert.ok(r.effect === "allow" || r.effect === "ask", `nothing after the catch-all may deny: ${r.action} ${r.resource}`)
})

test("the orchestrator's .env read asks and .env.example allow come after the broad read allow", () => {
  const rules = buildAgents(config(), "x")[0].permissions
  const broadRead = rules.findIndex((r) => r.action === "read" && r.resource === "*" && r.effect === "allow")
  assert.notEqual(broadRead, -1, "the broad read allow must exist")
  for (const [resource, effect] of [["*.env", "ask"], ["*.env.*", "ask"], ["*.env.example", "allow"]] as const) {
    const i = rules.findLastIndex((r) => r.action === "read" && r.resource === resource && r.effect === effect)
    assert.notEqual(i, -1, `${resource} ${effect} must exist`)
    assert.ok(broadRead < i, `${resource} ${effect} must come after the broad read allow (last match wins)`)
  }
})

test("the orchestrator allows exactly the tier subagents, read, glob, grep, webfetch, skill, question, execute and the two plugin tools", () => {
  const rules = buildAgents(config(), "x")[0].permissions
  const catchAll = rules.findIndex((r) => r.action === "*" && r.resource === "*" && r.effect === "deny")
  const allowed = [...new Set(rules.slice(catchAll + 1).filter((r) => r.effect === "allow").map((r) => r.action))].sort()
  const expected = ["execute", "glob", "grep", JOB_TOOL, IAMHERE_TOOL, "question", "read", "skill", "subagent", "webfetch"].sort()
  assert.deepEqual(allowed, expected)
  const subagentResources = rules.filter((r) => r.action === "subagent" && r.effect === "allow").map((r) => r.resource).sort()
  assert.deepEqual(subagentResources, [AGENT_IDS.low, AGENT_IDS.medium, AGENT_IDS.high].sort())
})

test("no tier carries the catch-all deny; each tier's rules are still exactly the base policy plus the two plugin-tool denies", () => {
  const expected = [
    ...BASE_POLICY,
    { action: JOB_TOOL, resource: "*", effect: "deny" },
    { action: IAMHERE_TOOL, resource: "*", effect: "deny" },
  ]
  for (const tier of buildAgents(config(), "x").slice(1)) {
    assert.ok(!tier.permissions.some((r) => r.action === "*" && r.resource === "*" && r.effect === "deny"), `${tier.id} must not carry the catch-all deny`)
    assert.deepEqual(tier.permissions, expected, tier.id)
  }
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
