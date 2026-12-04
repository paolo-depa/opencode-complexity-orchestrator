import { test } from "node:test"
import assert from "node:assert/strict"
import { buildAgents, buildSetupNeeded } from "../../src/agents.ts"
import { parseOptions } from "../../src/config.ts"
import { AGENT_IDS, BASE_POLICY, JOB_TOOL } from "../../src/permissions.ts"
import { credentialReadRules, credentialShellRules } from "../../src/remote.ts"
import { tierShellRules } from "../../src/tierShell.ts"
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
  const expected = { [AGENT_IDS.low]: "deny", [AGENT_IDS.medium]: "deny", [AGENT_IDS.high]: "ask" } as const
  for (const tier of [low, medium, high]) {
    const remote = expected[tier.id as keyof typeof expected]
    // Content, not positions: every non-shell base rule is present and the shell rules are exactly tierShellRules().
    for (const rule of BASE_POLICY.filter((r) => r.action !== "shell")) assert.ok(tier.permissions.some((r) => r.action === rule.action && r.resource === rule.resource && r.effect === rule.effect), `${tier.id} ${rule.action} ${rule.resource}`)
    assert.deepEqual(tier.permissions.filter((r) => r.action === "shell"), tierShellRules(remote, []), tier.id)
    assert.equal(resolve(tier.permissions, "webfetch", "https://example.com"), remote, tier.id)
    assert.equal(resolve(tier.permissions, "websearch", "x"), remote, tier.id)
    assert.equal(resolveCommand(tier.permissions, "curl https://example.com"), remote, tier.id)
    assert.equal(resolveCommand(tier.permissions, "git push origin main"), remote, tier.id)
    assert.ok(tier.permissions.some((r) => r.action === "subagent" && r.resource === "*" && r.effect === "deny"), tier.id)
  }
})

test("tier shell is an allow-list: read-mostly commands run, everything else asks", () => {
  for (const tier of buildAgents(config(), "x").slice(1)) {
    assert.deepEqual(tier.permissions.find((r) => r.action === "shell"), { action: "shell", resource: "*", effect: "ask" }, tier.id)
    assert.equal(resolveCommand(tier.permissions, "git status"), "allow", tier.id)
    assert.equal(resolveCommand(tier.permissions, "npm test"), "ask", tier.id)
    assert.equal(resolveCommand(tier.permissions, "python -c 'x'"), "ask", tier.id)
  }
})

test("no worker tier ever allows remote access", () => {
  const remotes = ["curl https://example.com", "wget https://example.com", "git push origin main", "git -C . fetch", "gh pr list", "npm install x", "ssh host"]
  for (const tier of buildAgents(config({ remote: { low: "ask", medium: "ask", high: "ask" } }), "x").slice(1)) {
    for (const rule of tier.permissions) if (["webfetch", "websearch"].includes(rule.action) && rule.resource !== "*") assert.notEqual(rule.effect, "allow")
    for (const action of ["webfetch", "websearch"]) assert.notEqual(resolve(tier.permissions, action, "x"), "allow", `${tier.id} ${action}`)
    for (const command of remotes) assert.notEqual(resolveCommand(tier.permissions, command), "allow", `${tier.id}: ${command}`)
  }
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

test("tiers: an action no rule names asks, so a new host action or an MCP tool cannot run silently", () => {
  for (const tier of buildAgents(config(), "x").slice(1)) {
    for (const action of ["mcp-foo_bar", "generate_audio", "some_future_action", "todowrite", "lsp", "task"]) {
      assert.equal(resolve(tier.permissions, action, "*"), "ask", `${tier.id} ${action}`)
    }
  }
})

test("tiers: the catch-all ask follows the base policy, and the .env read asks are restated after the broad read allow", () => {
  for (const tier of buildAgents(config(), "x").slice(1)) {
    const rules = tier.permissions
    assert.deepEqual(rules.slice(0, BASE_POLICY.length), BASE_POLICY, tier.id)
    assert.deepEqual(rules[BASE_POLICY.length], { action: "*", resource: "*", effect: "ask" }, tier.id)
    // no later rule is a wildcard-action rule: every other rule names its action
    assert.ok(!rules.slice(BASE_POLICY.length + 1).some((r) => r.action === "*"), tier.id)
    const readAllow = rules.findIndex((r) => r.action === "read" && r.resource === "*" && r.effect === "allow")
    assert.ok(readAllow > BASE_POLICY.length, tier.id)
    for (const resource of ["*.env", "*.env.*"]) {
      assert.ok(rules.findLastIndex((r) => r.action === "read" && r.resource === resource && r.effect === "ask") > readAllow, `${tier.id} ${resource}`)
    }
    assert.equal(resolve(rules, "read", "/p/.env"), "ask", tier.id)
    assert.equal(resolve(rules, "read", "/p/.env.local"), "ask", tier.id)
    assert.equal(resolve(rules, "read", "/p/.env.example"), "allow", tier.id)
  }
})

test("tiers: protected edit paths, credential reads and the job tool keep their effects after the flip", () => {
  for (const tier of buildAgents(config(), "x").slice(1)) {
    assert.equal(resolve(tier.permissions, "edit", ".git/hooks/pre-push"), "deny", tier.id)
    assert.equal(resolve(tier.permissions, "edit", "/home/u/p/.git/config"), "deny", tier.id)
    assert.equal(resolve(tier.permissions, "edit", ".opencode/plugin.ts"), "ask", tier.id)
    assert.equal(resolve(tier.permissions, "edit", "opencode.json"), "ask", tier.id)
    assert.equal(resolve(tier.permissions, "edit", ".bashrc"), "ask", tier.id)
    assert.equal(resolve(tier.permissions, "edit", "notes.md"), "allow", tier.id)
    assert.equal(resolve(tier.permissions, "read", "/home/u/.ssh/id_rsa"), "deny", tier.id)
    assert.equal(resolve(tier.permissions, "read", "/home/u/.aws/credentials"), "deny", tier.id)
    assert.equal(resolve(tier.permissions, JOB_TOOL, "*"), "deny", tier.id)
    assert.equal(resolve(tier.permissions, "subagent", "complexity-high"), "deny", tier.id)
  }
})

test("tiers: external_directory asks (cd .. and paths outside the project), before the credential denies", () => {
  for (const tier of buildAgents(config(), "x").slice(1)) {
    assert.equal(resolve(tier.permissions, "external_directory", "/tmp/*"), "ask", tier.id)
    assert.equal(resolve(tier.permissions, "external_directory", "/home/u/other/*"), "ask", tier.id)
    const index = tier.permissions.findIndex((r) => r.action === "external_directory")
    const credentialStart = tier.permissions.length - (credentialShellRules().length + credentialReadRules().length)
    assert.ok(index > 0 && index < credentialStart, tier.id)
  }
  // the orchestrator is unchanged
  assert.ok(!buildAgents(config(), "x")[0].permissions.some((r) => r.action === "external_directory"))
})

test("tiers: generate_image and generate_video follow the tier's remote level; the orchestrator and setup agent deny them", () => {
  const [, low, medium, high] = buildAgents(config({ remote: { low: "deny", medium: "deny", high: "ask" } }), "x")
  const expected = { [AGENT_IDS.low]: "deny", [AGENT_IDS.medium]: "deny", [AGENT_IDS.high]: "ask" } as const
  for (const tier of [low, medium, high]) {
    for (const action of ["generate_image", "generate_video"]) {
      assert.equal(resolve(tier.permissions, action, "google-vertex/gemini-image"), expected[tier.id as keyof typeof expected], `${tier.id} ${action}`)
    }
  }
  for (const tier of buildAgents(config({ remote: { low: "ask", medium: "ask", high: "ask" } }), "x").slice(1)) {
    for (const action of ["generate_image", "generate_video"]) assert.equal(resolve(tier.permissions, action, "p/m"), "ask", `${tier.id} ${action}`)
  }
  for (const orchestratorRemote of [true, false] as const) {
    const rules = buildAgents(config({ orchestratorRemote }), "x")[0].permissions
    for (const action of ["generate_image", "generate_video"]) assert.equal(resolve(rules, action, "p/m"), "deny", `orchestrator ${action}`)
  }
  const setup = buildSetupNeeded(["x"], "b")[0].permissions
  for (const action of ["generate_image", "generate_video", "external_directory"]) assert.equal(resolve(setup, action, "p/m"), "deny", `setup ${action}`)
})

test("tiers: remote actions are unchanged by the flip", () => {
  const [, low, medium, high] = buildAgents(config(), "x")
  for (const [tier, remote] of [[low, "deny"], [medium, "deny"], [high, "ask"]] as const) {
    assert.equal(resolve(tier.permissions, "webfetch", "https://example.com"), remote, tier.id)
    assert.equal(resolve(tier.permissions, "websearch", "x"), remote, tier.id)
  }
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

test("allowCommands are passed to every tier's shell rules", () => {
  const allowCommands = ["npm test", "npm run build"]
  const cfg = config({ allowCommands })
  const [, low, medium, high] = buildAgents(cfg, "x")
  const remotes = {
    [AGENT_IDS.low]: cfg.remote.low,
    [AGENT_IDS.medium]: cfg.remote.medium,
    [AGENT_IDS.high]: cfg.remote.high,
  } as const
  for (const tier of [low, medium, high]) {
    const remote = remotes[tier.id as keyof typeof remotes]
    assert.deepEqual(tier.permissions.filter((r) => r.action === "shell"), tierShellRules(remote, allowCommands), tier.id)
  }
})

test("an allowCommands entry resolves to allow while a package install still asks", () => {
  const cfg = config({ allowCommands: ["npm test"] })
  for (const tier of buildAgents(cfg, "x").slice(1)) {
    assert.equal(resolveCommand(tier.permissions, "npm test"), "allow", tier.id)
    assert.notEqual(resolveCommand(tier.permissions, "npm install x"), "allow", tier.id)
  }
})
