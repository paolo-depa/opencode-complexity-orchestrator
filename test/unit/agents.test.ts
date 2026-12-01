import { test } from "node:test"
import assert from "node:assert/strict"
import { buildAgents, buildSetupNeeded } from "../../src/agents.ts"
import { parseOptions } from "../../src/config.ts"
import { AGENT_IDS, BASE_POLICY, JOB_TOOL, REMOTE_SHELL_PATTERNS } from "../../src/permissions.ts"
import { credentialReadRules, credentialShellRules } from "../../src/remote.ts"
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

test("tiers deny remote commands by default, high asks, and no tier can launch subagents", () => {
  const [, low, medium, high] = buildAgents(config(), "x")
  // The tier's own rules end after the subagent rule; the appended credential denies are checked separately.
  const own = (rules: { effect: string; action: string }[]) => rules.slice(BASE_POLICY.length, BASE_POLICY.length + REMOTE_SHELL_PATTERNS.length + 3)
  const effects = (rules: { effect: string; action: string }[]) => new Set(rules.filter((r) => r.action !== "subagent").map((r) => r.effect))
  assert.deepEqual([...effects(own(low.permissions))], ["deny"])
  assert.deepEqual([...effects(own(medium.permissions))], ["deny"])
  assert.deepEqual([...effects(own(high.permissions))], ["ask"])
  for (const tier of [low, medium, high]) assert.ok(tier.permissions.some((r) => r.action === "subagent" && r.resource === "*" && r.effect === "deny"))
  assert.equal(own(low.permissions).filter((r) => r.action === "shell").length, REMOTE_SHELL_PATTERNS.length)
})

test("no worker tier ever allows remote access", () => {
  for (const tier of buildAgents(config({ remote: { low: "ask", medium: "ask", high: "ask" } }), "x").slice(1))
    for (const rule of tier.permissions) if (["shell", "webfetch", "websearch"].includes(rule.action) && rule.resource !== "*") assert.notEqual(rule.effect, "allow")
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
  const last = (rules: { action: string; resource: string; effect: string }[], action: string) =>
    [...rules].reverse().find((r) => (r.action === "*" || r.action === action) && r.resource === "*")?.effect ?? "ask"
  const [orchestrator, low] = buildAgents(config(), "x")
  for (const action of ["read", "glob", "grep", "question"]) assert.equal(last(orchestrator.permissions, action), "allow", action)
  assert.equal(last(low.permissions, "edit"), "allow")
  assert.equal(last(orchestrator.permissions, "edit"), "deny")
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

test("every tier denies credential files while its own remote policy is unchanged", () => {
  const [, low, medium, high] = buildAgents(config(), "x")
  for (const tier of [low, medium, high]) {
    assert.equal(resolve(tier.permissions, "read", "/home/u/.ssh/id_rsa"), "deny", tier.id)
    assert.equal(resolveCommand(tier.permissions, "cat ~/.ssh/id_rsa"), "deny", tier.id)
    assert.equal(resolveCommand(tier.permissions, "rm -rf x"), "allow", tier.id)
  }
  assert.equal(resolveCommand(low.permissions, "git push origin main"), "deny")
  assert.equal(resolveCommand(medium.permissions, "git push origin main"), "deny")
  assert.equal(resolveCommand(high.permissions, "git push origin main"), "ask")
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

test("with the remote allowance enabled the orchestrator rules start with the base policy and end with the credential read rules", () => {
  const rules = buildAgents(config({ orchestratorRemote: true }), "x")[0].permissions
  const credentials = credentialReadRules()
  assert.deepEqual(rules.slice(0, BASE_POLICY.length), BASE_POLICY)
  assert.deepEqual(rules.slice(-credentials.length), credentials)
})

test("the job tool name is stable", () => {
  assert.equal(JOB_TOOL, "complexity_job")
})

test("every worker tier denies the job tool for every remote setting", () => {
  for (const remote of ["deny", "ask"] as const) {
    const [, low, medium, high] = buildAgents(config({ remote: { low: remote, medium: remote, high: remote } }), "x")
    for (const tier of [low, medium, high]) {
      assert.equal(resolve(tier.permissions, JOB_TOOL, "*"), "deny", `${tier.id} (remote: ${remote})`)
    }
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

test("every worker tier keeps the credential denies as its last rules", () => {
  const expected = [...credentialShellRules(), ...credentialReadRules()]
  for (const tier of buildAgents(config(), "x").slice(1)) {
    assert.deepEqual(tier.permissions.slice(-expected.length), expected, tier.id)
  }
})
