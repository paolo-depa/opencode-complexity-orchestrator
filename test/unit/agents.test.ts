import { test } from "node:test"
import assert from "node:assert/strict"
import { buildAgents, buildSetupNeeded } from "../../src/agents.ts"
import { parseOptions } from "../../src/config.ts"
import { AGENT_IDS, BASE_POLICY, JOB_TOOL } from "../../src/permissions.ts"
import { resolve, resolveCommand } from "../helpers/resolve.ts"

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

test("tiers register the base policy plus exactly the two structural denies", () => {
  for (const tier of buildAgents(config(), "x").slice(1)) {
    assert.deepEqual(tier.permissions, [
      ...BASE_POLICY,
      { action: "subagent", resource: "*", effect: "deny" },
      { action: JOB_TOOL, resource: "*", effect: "deny" },
    ], tier.id)
  }
})

test("tiers rely on the host defaults: shell, web and unknown actions resolve to allow", () => {
  for (const tier of buildAgents(config(), "x").slice(1)) {
    assert.equal(resolveCommand(tier.permissions, "git status"), "allow", tier.id)
    assert.equal(resolveCommand(tier.permissions, "npm test"), "allow", tier.id)
    assert.equal(resolveCommand(tier.permissions, "curl https://example.com"), "allow", tier.id)
    assert.equal(resolveCommand(tier.permissions, "git push origin main"), "allow", tier.id)
    assert.equal(resolve(tier.permissions, "webfetch", "https://example.com"), "allow", tier.id)
    assert.equal(resolve(tier.permissions, "websearch", "x"), "allow", tier.id)
    assert.equal(resolve(tier.permissions, "mcp-foo_bar", "*"), "allow", tier.id)
  }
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

test("the orchestrator restates the base policy first, so ordinary reads and edits are not prompted", () => {
  const orchestrator = buildAgents(config(), "x")[0]
  assert.deepEqual(orchestrator.permissions.slice(0, BASE_POLICY.length), BASE_POLICY)
  assert.deepEqual(orchestrator.permissions[0], { action: "*", resource: "*", effect: "allow" })
})

/** Local actions verified on the real host path (live findings 2026-12-03): a tier may run these silently. */
const TIER_LOCAL_ACTIONS = ["read", "edit", "glob", "grep", "skill", "question", "execute"] as const

test("tiers: every verified local action resolves to allow", () => {
  for (const tier of buildAgents(config(), "x").slice(1)) {
    for (const action of TIER_LOCAL_ACTIONS) assert.equal(resolve(tier.permissions, action, "anything"), "allow", `${tier.id} ${action}`)
    assert.equal(resolve(tier.permissions, "read", "/home/u/project/README.md"), "allow", tier.id)
    assert.equal(resolve(tier.permissions, "edit", "src/index.ts"), "allow", tier.id)
    assert.equal(resolve(tier.permissions, "skill", "tdd"), "allow", tier.id)
  }
})

test("tiers: the .env read asks of the base policy still apply", () => {
  for (const tier of buildAgents(config(), "x").slice(1)) {
    assert.equal(resolve(tier.permissions, "read", "/p/.env"), "ask", tier.id)
    assert.equal(resolve(tier.permissions, "read", "/p/.env.local"), "ask", tier.id)
    assert.equal(resolve(tier.permissions, "read", "/p/.env.example"), "allow", tier.id)
  }
})

test("tiers: credential files and protected paths resolve to the host default (allow)", () => {
  for (const tier of buildAgents(config(), "x").slice(1)) {
    assert.equal(resolve(tier.permissions, "read", "/home/u/.ssh/id_rsa"), "allow", tier.id)
    assert.equal(resolve(tier.permissions, "edit", ".git/hooks/pre-push"), "allow", tier.id)
    assert.equal(resolve(tier.permissions, "edit", "opencode.json"), "allow", tier.id)
    assert.equal(resolve(tier.permissions, "external_directory", "/tmp/*"), "allow", tier.id)
  }
})

test("tiers: generate_image and generate_video follow the host default (allow); the orchestrator and setup agent deny them", () => {
  for (const tier of buildAgents(config(), "x").slice(1)) {
    for (const action of ["generate_image", "generate_video"]) assert.equal(resolve(tier.permissions, action, "p/m"), "allow", `${tier.id} ${action}`)
  }
  for (const orchestratorRemote of [true, false] as const) {
    const rules = buildAgents(config({ orchestratorRemote }), "x")[0].permissions
    for (const action of ["generate_image", "generate_video"]) assert.equal(resolve(rules, action, "p/m"), "deny", `orchestrator ${action}`)
  }
  const setup = buildSetupNeeded(["x"], "b")[0].permissions
  for (const action of ["generate_image", "generate_video", "external_directory"]) assert.equal(resolve(setup, action, "p/m"), "deny", `setup ${action}`)
})

test("the orchestrator catch-all is unchanged: an action no rule mentions resolves to allow", () => {
  const [orchestrator, low] = buildAgents(config(), "x")
  for (const action of ["read", "glob", "grep", "question", "some_other_action"]) assert.equal(resolve(orchestrator.permissions, action, "*"), "allow", action)
  assert.equal(resolve(orchestrator.permissions, "edit", "*"), "deny")
  assert.equal(resolve(low.permissions, "edit", "notes.md"), "allow")
})

test("orchestrator with the default remote allowance opens remote reads and asks for remote writes", () => {
  const rules = buildAgents(config(), "x")[0].permissions
  assert.equal(resolveCommand(rules, "git fetch origin"), "allow")
  assert.equal(resolveCommand(rules, "git push origin main"), "ask")
  assert.equal(resolveCommand(rules, "git push --force origin main"), "deny")
  assert.equal(resolveCommand(rules, "cat README.md"), "deny")
  assert.equal(resolveCommand(rules, "rm -rf x"), "deny")
  assert.equal(resolve(rules, "edit", "*"), "deny")
  assert.equal(resolve(rules, "read", "/home/u/.ssh/id_rsa"), "deny")
  assert.equal(resolve(rules, "read", "/home/u/project/README.md"), "allow")
})

test("orchestrator with orchestratorRemote: false denies all remote access", () => {
  const rules = buildAgents(config({ orchestratorRemote: false }), "x")[0].permissions
  assert.equal(resolveCommand(rules, "git fetch origin"), "deny")
  assert.equal(resolveCommand(rules, "git push origin main"), "deny")
  assert.equal(resolve(rules, "edit", "*"), "deny")
  assert.equal(resolve(rules, "read", "/home/u/.ssh/id_rsa"), "deny")
})

test("orchestratorRemote.write: deny turns remote writes into denies", () => {
  const rules = buildAgents(config({ orchestratorRemote: { write: "deny" } }), "x")[0].permissions
  assert.equal(resolveCommand(rules, "git push origin main"), "deny")
})

test("tiers allow everything except the two structural denies", () => {
  for (const tier of buildAgents(config(), "x").slice(1)) {
    assert.equal(resolveCommand(tier.permissions, "cat ~/.ssh/id_rsa"), "allow", tier.id)
    assert.equal(resolveCommand(tier.permissions, "rm -rf x"), "allow", tier.id)
    assert.equal(resolveCommand(tier.permissions, "git push origin main"), "allow", tier.id)
    assert.equal(resolve(tier.permissions, JOB_TOOL, "*"), "deny", tier.id)
    assert.equal(resolve(tier.permissions, "subagent", AGENT_IDS.high), "deny", tier.id)
  }
})

test("worker permissions do not depend on orchestratorRemote", () => {
  const on = buildAgents(config({ orchestratorRemote: true }), "x")
  const off = buildAgents(config({ orchestratorRemote: false }), "x")
  for (const index of [1, 2, 3]) assert.deepEqual(on[index].permissions, off[index].permissions, on[index].id)
})

test("the orchestrator can only ever launch the three tiers", () => {
  const expected = [
    { action: "subagent", resource: "*", effect: "deny" },
    { action: "subagent", resource: AGENT_IDS.low, effect: "allow" },
    { action: "subagent", resource: AGENT_IDS.medium, effect: "allow" },
    { action: "subagent", resource: AGENT_IDS.high, effect: "allow" },
  ]
  for (const remote of [true, false] as const) {
    const rules = buildAgents(config({ orchestratorRemote: remote }), "x")[0].permissions
    assert.deepEqual(rules.filter((r) => r.action === "subagent"), expected)
  }
})

test("with the remote allowance enabled the orchestrator rules start with the base policy", () => {
  const rules = buildAgents(config({ orchestratorRemote: true }), "x")[0].permissions
  assert.deepEqual(rules.slice(0, BASE_POLICY.length), BASE_POLICY)
})

test("the job tool name is stable", () => {
  assert.equal(JOB_TOOL, "complexity_job")
})

test("every worker tier denies the job tool", () => {
  for (const tier of buildAgents(config(), "x").slice(1)) {
    assert.equal(resolve(tier.permissions, JOB_TOOL, "*"), "deny", tier.id)
  }
})

test("the orchestrator may call the job tool with the remote allowance enabled or disabled", () => {
  for (const orchestratorRemote of [true, false] as const) {
    const rules = buildAgents(config({ orchestratorRemote }), "x")[0].permissions
    assert.equal(resolve(rules, JOB_TOOL, "*"), "allow", `orchestratorRemote: ${orchestratorRemote}`)
  }
})

test("the setup-needed agent denies the job tool", () => {
  const rules = buildSetupNeeded(["missing models.low"], "abc12345")[0].permissions
  assert.equal(resolve(rules, JOB_TOOL, "*"), "deny")
})


