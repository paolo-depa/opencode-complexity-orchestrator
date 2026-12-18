import { test } from "node:test"
import assert from "node:assert/strict"
import type { Config } from "../../src/config.ts"
import { registerEnforcement, type EnforcementContext } from "../../src/enforcement.ts"
import { AGENT_IDS } from "../../src/tiers.ts"

// ---- Fakes --------------------------------------------------------------------------------------------------

type Callback = (event: any) => void

interface FakeRegistration {
  readonly name: string
  disposeCalls: number
  dispose(): Promise<void>
}

/** A fake plugin context that captures the tool and permission hook callbacks by name. */
function makeCtx() {
  const callbacks = new Map<string, Callback>()
  const registrations: FakeRegistration[] = []
  const hook = async (name: string, callback: Callback): Promise<FakeRegistration> => {
    callbacks.set(name, callback)
    const registration: FakeRegistration = {
      name,
      disposeCalls: 0,
      async dispose() {
        registration.disposeCalls += 1
      },
    }
    registrations.push(registration)
    return registration
  }
  const ctx = { tool: { hook }, permission: { hook } } as unknown as EnforcementContext
  return { ctx, callbacks, registrations }
}

const NO_CAPS = {} as unknown as Config
const GLOBAL_CAP = { maxParallel: 2 } as unknown as Config
const TIER_CAP = { maxParallel: { high: 1 } } as unknown as Config

async function setup(config: Config) {
  const { ctx, callbacks, registrations } = makeCtx()
  const enforcement = await registerEnforcement(ctx, config)
  const evaluateHook = callbacks.get("evaluate")!
  const before = callbacks.get("execute.before")!
  const after = callbacks.get("execute.after")!
  return {
    enforcement,
    registrations,
    before,
    after,
    evaluateRaw: evaluateHook,
    /** Runs the evaluate hook on a fresh mutable evaluation and returns it. */
    evaluate(fields: Record<string, unknown>) {
      const evaluation: any = { sessionID: "ses_1", action: "subagent", resources: [AGENT_IDS.low], effect: "allow", ...fields }
      evaluateHook(evaluation)
      return evaluation
    },
    /** A direct `subagent` tool call by `agent`, as the host raises it before the permission assertion. */
    directCall(id: string, agent?: string) {
      before({ tool: "subagent", codemode: false, sessionID: "ses_1", agent, id, input: {} })
    },
  }
}

const TIERS = [AGENT_IDS.low, AGENT_IDS.medium, AGENT_IDS.high]

// ---- Tier workers never start subagents ---------------------------------------------------------------------

test("a tier caller is denied for action subagent whatever the source, with and without caps", async () => {
  for (const config of [NO_CAPS, GLOBAL_CAP, TIER_CAP]) {
    const hooks = await setup(config)
    hooks.directCall("call_direct", AGENT_IDS.orchestrator)
    for (const caller of TIERS) {
      for (const source of [undefined, { type: "tool", messageID: "msg_1", id: "call_direct" }, { type: "tool", messageID: "msg_1", id: "call_exec" }]) {
        for (const resources of [[AGENT_IDS.high], ["general"], []]) {
          const evaluation = hooks.evaluate({ agent: caller, source, resources })
          assert.equal(evaluation.effect, "deny", `${caller} is denied`)
          assert.match(evaluation.message, /Tier workers must not start subagents/)
        }
      }
    }
  }
})

test("a tier caller recognised through the recorded agent is denied", async () => {
  const hooks = await setup(NO_CAPS)
  hooks.directCall("call_1", AGENT_IDS.medium)
  const evaluation = hooks.evaluate({ source: { id: "call_1" }, resources: ["general"] })
  assert.equal(evaluation.effect, "deny")
  assert.match(evaluation.message, /Tier workers must not start subagents/)
})

test("only the subagent action is acted on", async () => {
  const hooks = await setup(GLOBAL_CAP)
  for (const action of ["read", "execute", "shell"]) {
    const evaluation = hooks.evaluate({ action, agent: AGENT_IDS.low, source: { id: "call_exec" } })
    assert.equal(evaluation.effect, "allow")
    assert.equal(evaluation.message, undefined)
  }
})

// ---- The orchestrator dispatches through the subagent tool --------------------------------------------------

test("an orchestrator direct subagent call (recorded id) is not denied, with caps", async () => {
  for (const config of [GLOBAL_CAP, TIER_CAP]) {
    const hooks = await setup(config)
    hooks.directCall("call_direct", AGENT_IDS.orchestrator)
    for (const tier of TIERS) {
      const evaluation = hooks.evaluate({ agent: AGENT_IDS.orchestrator, source: { id: "call_direct" }, resources: [tier] })
      assert.equal(evaluation.effect, "allow", `${tier} dispatch passes`)
    }
  }
})

test("an orchestrator agent() path (unrecorded source id) is denied when caps are set", async () => {
  for (const config of [GLOBAL_CAP, TIER_CAP]) {
    const hooks = await setup(config)
    hooks.directCall("call_direct", AGENT_IDS.orchestrator)
    for (const tier of TIERS) {
      const evaluation = hooks.evaluate({ agent: AGENT_IDS.orchestrator, source: { id: "call_exec" }, resources: [tier] })
      assert.equal(evaluation.effect, "deny", `${tier} via agent() is denied`)
      assert.match(evaluation.message, /Dispatch tier agents through the subagent tool/)
    }
  }
})

test("a Code Mode subagent call is not recorded, so its id takes the agent() branch", async () => {
  const hooks = await setup(GLOBAL_CAP)
  hooks.before({ tool: "subagent", codemode: true, agent: AGENT_IDS.orchestrator, id: "call_cm" })
  hooks.before({ tool: "execute", codemode: false, agent: AGENT_IDS.orchestrator, id: "call_exec" })
  for (const id of ["call_cm", "call_exec"]) {
    const evaluation = hooks.evaluate({ agent: AGENT_IDS.orchestrator, source: { id }, resources: [AGENT_IDS.high] })
    assert.equal(evaluation.effect, "deny", `${id} is not a direct call`)
  }
})

test("the agent() path is not denied when no caps are configured", async () => {
  const hooks = await setup(NO_CAPS)
  const evaluation = hooks.evaluate({ agent: AGENT_IDS.orchestrator, source: { id: "call_exec" }, resources: [AGENT_IDS.high] })
  assert.equal(evaluation.effect, "allow")
  assert.equal(evaluation.message, undefined)
})

test("a request with several resources is denied when any one is a tier", async () => {
  const hooks = await setup(GLOBAL_CAP)
  const evaluation = hooks.evaluate({ agent: AGENT_IDS.orchestrator, source: { id: "call_exec" }, resources: ["general", AGENT_IDS.low] })
  assert.equal(evaluation.effect, "deny")
})

// ---- Callers and targets outside the rules ------------------------------------------------------------------

test("a non-tier target is not denied, from the orchestrator or anyone else", async () => {
  const hooks = await setup(GLOBAL_CAP)
  for (const target of ["general", "explore", "my-custom-agent"]) {
    for (const agent of [AGENT_IDS.orchestrator, "build", undefined]) {
      const evaluation = hooks.evaluate({ agent, source: { id: "call_exec" }, resources: [target] })
      assert.equal(evaluation.effect, "allow", `${target} from ${agent}`)
    }
  }
})

test("a non-tier, non-orchestrator caller is not denied, even for a tier target", async () => {
  const hooks = await setup(GLOBAL_CAP)
  for (const agent of ["build", "general", "explore", "my-custom-agent"]) {
    const evaluation = hooks.evaluate({ agent, source: { id: "call_exec" }, resources: [AGENT_IDS.high] })
    assert.equal(evaluation.effect, "allow", `${agent} is outside the rules`)
  }
})

test("a rule that already set ask or deny is kept for a request the hook leaves alone", async () => {
  const hooks = await setup(GLOBAL_CAP)
  assert.equal(hooks.evaluate({ agent: "build", resources: ["general"], effect: "ask" }).effect, "ask")
  assert.equal(hooks.evaluate({ agent: "build", resources: ["general"], effect: "deny" }).effect, "deny")
})

// ---- The recorded agent fallback ----------------------------------------------------------------------------

test("the recorded agent is the caller when evaluation.agent is absent", async () => {
  const hooks = await setup(GLOBAL_CAP)
  hooks.directCall("call_orch", AGENT_IDS.orchestrator)
  hooks.directCall("call_build", "build")

  // The orchestrator's direct call passes; its sibling id (not recorded) is the agent() path.
  assert.equal(hooks.evaluate({ source: { id: "call_orch" }, resources: [AGENT_IDS.low] }).effect, "allow")
  assert.equal(hooks.evaluate({ source: { id: "call_other" }, resources: [AGENT_IDS.low] }).effect, "deny")
  // A recorded non-orchestrator caller stays outside the rules.
  assert.equal(hooks.evaluate({ source: { id: "call_build" }, resources: [AGENT_IDS.low] }).effect, "allow")
})

test("evaluation.agent wins over the recorded agent", async () => {
  const hooks = await setup(NO_CAPS)
  hooks.directCall("call_1", AGENT_IDS.orchestrator)
  assert.equal(hooks.evaluate({ agent: AGENT_IDS.high, source: { id: "call_1" } }).effect, "deny")
  hooks.directCall("call_2", AGENT_IDS.high)
  assert.equal(hooks.evaluate({ agent: "build", source: { id: "call_2" } }).effect, "allow")
})

test("an unknown caller fails closed for a tier request without a direct call id, when caps are set", async () => {
  const hooks = await setup(GLOBAL_CAP)
  assert.equal(hooks.evaluate({ source: { id: "call_exec" }, resources: [AGENT_IDS.medium] }).effect, "deny")
  assert.equal(hooks.evaluate({ resources: [AGENT_IDS.medium] }).effect, "deny", "no source at all")
})

test("an unknown caller passes when the call id is a recorded direct call with no agent", async () => {
  const hooks = await setup(GLOBAL_CAP)
  hooks.directCall("call_direct")
  assert.equal(hooks.evaluate({ source: { id: "call_direct" }, resources: [AGENT_IDS.medium] }).effect, "allow")
})

test("an unknown caller is not denied without caps or for a non-tier target", async () => {
  const noCaps = await setup(NO_CAPS)
  assert.equal(noCaps.evaluate({ source: { id: "call_exec" }, resources: [AGENT_IDS.medium] }).effect, "allow")
  const caps = await setup(GLOBAL_CAP)
  assert.equal(caps.evaluate({ source: { id: "call_exec" }, resources: ["general"] }).effect, "allow")
})

// ---- Lifecycle of the recorded ids --------------------------------------------------------------------------

test("execute.after drops the id, so a later evaluate takes the agent() branch", async () => {
  for (const after of [
    { status: "completed", result: {} },
    { status: "error", error: new Error("boom") },
  ]) {
    const hooks = await setup(GLOBAL_CAP)
    hooks.directCall("call_1", AGENT_IDS.orchestrator)
    const request = { agent: AGENT_IDS.orchestrator, source: { id: "call_1" }, resources: [AGENT_IDS.low] }
    assert.equal(hooks.evaluate(request).effect, "allow")

    hooks.after({ tool: "subagent", codemode: false, agent: AGENT_IDS.orchestrator, id: "call_1", input: {}, ...after })
    assert.equal(hooks.evaluate(request).effect, "deny", `after ${after.status}`)
  }
})

test("execute.after also forgets the recorded agent", async () => {
  const hooks = await setup(NO_CAPS)
  hooks.directCall("call_1", AGENT_IDS.low)
  hooks.after({ tool: "subagent", codemode: false, id: "call_1", status: "completed" })
  assert.equal(hooks.evaluate({ source: { id: "call_1" }, resources: ["general"] }).effect, "allow")
})

test("calls of other tools are not recorded", async () => {
  const hooks = await setup(GLOBAL_CAP)
  hooks.before({ tool: "read", codemode: false, agent: AGENT_IDS.orchestrator, id: "call_read" })
  const evaluation = hooks.evaluate({ agent: AGENT_IDS.orchestrator, source: { id: "call_read" }, resources: [AGENT_IDS.low] })
  assert.equal(evaluation.effect, "deny")
})

// ---- Malformed input ----------------------------------------------------------------------------------------

test("a malformed evaluation does not throw and leaves a non-tier, non-orchestrator effect unchanged", async () => {
  const hooks = await setup(GLOBAL_CAP)
  const cases: Array<Record<string, unknown>> = [
    { agent: "build", source: undefined },
    { agent: "build", resources: undefined },
    { agent: "build", resources: null },
    { agent: "build", resources: [42, null, undefined] },
    { agent: "build", source: null },
    { agent: "build", source: { id: 7 } },
    { agent: 7, resources: ["general"] },
    { resources: ["general"] },
    { resources: [] },
  ]
  for (const fields of cases) {
    const evaluation = hooks.evaluate({ source: { id: "call_exec" }, ...fields })
    assert.equal(evaluation.effect, "allow", JSON.stringify(fields))
  }
})

test("a missing or odd evaluation or event never throws", async () => {
  const { ctx, callbacks } = makeCtx()
  await registerEnforcement(ctx, GLOBAL_CAP)
  for (const name of ["evaluate", "execute.before", "execute.after"]) {
    for (const input of [undefined, null, 42, "text", {}]) {
      assert.doesNotThrow(() => callbacks.get(name)!(input), `${name} with ${String(input)}`)
    }
  }
})

test("a throwing evaluation leaves the effect unchanged", async () => {
  const hooks = await setup(GLOBAL_CAP)
  const evaluation = {
    action: "subagent",
    effect: "allow",
    get agent(): string {
      throw new Error("boom")
    },
  }
  assert.doesNotThrow(() => hooks.evaluateRaw(evaluation))
  assert.equal(evaluation.effect, "allow")
})

// ---- Registration -------------------------------------------------------------------------------------------

test("registers the two tool hooks and the evaluate hook", async () => {
  const { registrations } = await setup(NO_CAPS)
  assert.deepEqual(registrations.map((registration) => registration.name).sort(), ["evaluate", "execute.after", "execute.before"])
})

test("dispose disposes every hook and is idempotent", async () => {
  const { enforcement, registrations } = await setup(GLOBAL_CAP)
  await enforcement.dispose()
  await enforcement.dispose()
  assert.equal(registrations.length, 3)
  for (const registration of registrations) assert.equal(registration.disposeCalls, 1, `${registration.name} disposed once`)
})

test("a failing permission registration disposes the tool hooks already obtained and rethrows the original error", async () => {
  const { ctx, registrations } = makeCtx()
  const error = new Error("permission.hook unavailable")
  const failing = { tool: ctx.tool, permission: { hook: async () => Promise.reject(error) } } as unknown as EnforcementContext
  await assert.rejects(registerEnforcement(failing, GLOBAL_CAP), (caught) => caught === error)
  assert.equal(registrations.length, 2)
  for (const registration of registrations) assert.equal(registration.disposeCalls, 1, `${registration.name} disposed on failure`)
})

test("a failing second tool registration disposes the first and rethrows the original error", async () => {
  const base = makeCtx()
  const error = new Error("second tool.hook rejected")
  let calls = 0
  const tool = {
    hook: async (name: Parameters<EnforcementContext["tool"]["hook"]>[0], callback: Callback) => {
      calls += 1
      if (calls === 2) throw error
      return base.ctx.tool.hook(name, callback)
    },
  }
  const failing = { tool, permission: base.ctx.permission } as unknown as EnforcementContext
  await assert.rejects(registerEnforcement(failing, GLOBAL_CAP), (caught) => caught === error)
  assert.equal(base.registrations.length, 1)
  assert.equal(base.registrations[0]!.name, "execute.before")
  assert.equal(base.registrations[0]!.disposeCalls, 1)
})
