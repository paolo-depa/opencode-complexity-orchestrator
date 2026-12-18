import { test } from "node:test"
import assert from "node:assert/strict"
import type { Plugin } from "@opencode/plugin"
import plugin from "../../src/index.ts"
import { AGENT_IDS } from "../../src/permissions.ts"

// ---- Fakes --------------------------------------------------------------------------------------------------

const VALID_OPTIONS = { models: { low: "acme/small", medium: "acme/mid", high: "acme/strong" } }

type Ops = { get: number; set: number; remove: number; scan: number }

const zeroOps = (): Ops => ({ get: 0, set: 0, remove: 0, scan: 0 })

/** In-memory storage that counts every call, plus a second counter for telemetry-keyed calls. */
class FakeStorage {
  readonly data = new Map<string, unknown>()
  readonly ops: Ops = zeroOps()
  readonly telemetryOps: Ops = zeroOps()

  async get(key: string): Promise<unknown> {
    this.ops.get += 1
    if (key.startsWith("telemetry:")) this.telemetryOps.get += 1
    await Promise.resolve()
    return this.data.get(key)
  }

  async set(key: string, value: unknown): Promise<void> {
    this.ops.set += 1
    if (key.startsWith("telemetry:")) this.telemetryOps.set += 1
    await Promise.resolve()
    this.data.set(key, value)
  }

  async remove(key: string): Promise<void> {
    this.ops.remove += 1
    if (key.startsWith("telemetry:")) this.telemetryOps.remove += 1
    await Promise.resolve()
    this.data.delete(key)
  }

  async scan(options: { readonly prefix: string; readonly after?: string; readonly limit?: number }): Promise<{
    readonly entries: ReadonlyArray<{ readonly key: string; readonly value: unknown }>
    readonly next?: string
  }> {
    this.ops.scan += 1
    if (options.prefix.startsWith("telemetry:")) this.telemetryOps.scan += 1
    await Promise.resolve()
    const keys = [...this.data.keys()]
      .filter((key) => key.startsWith(options.prefix))
      .filter((key) => options.after === undefined || key > options.after)
      .sort()
    const limit = options.limit ?? keys.length
    const page = keys.slice(0, limit)
    const entries = page.map((key) => ({ key, value: this.data.get(key) }))
    if (keys.length > page.length && page.length > 0) return { entries, next: page[page.length - 1] }
    return { entries }
  }
}

interface Registration {
  disposed: boolean
  dispose(): Promise<void>
}

/** A session hook registration, tracked so a test can assert the retry hook was disposed. */
interface FakeHookRegistration {
  readonly name: string
  disposed: boolean
  dispose(): Promise<void>
}

function makeRegistration(): Registration {
  const registration: Registration = {
    disposed: false,
    async dispose() {
      registration.disposed = true
    },
  }
  return registration
}

type AgentEditor = { update: (id: string, update: (agent: Record<string, unknown>) => void) => void }

/** The agent domain: records the transform callback, applies it to a simple editor and tracks registrations. */
function makeAgentDomain() {
  const agents = new Map<string, Record<string, unknown>>()
  const registrations: Registration[] = []
  const editor: AgentEditor = {
    update(id, update) {
      const next = { ...(agents.get(id) ?? {}) }
      update(next)
      agents.set(id, next)
    },
  }
  return {
    agents,
    registrations,
    async transform(callback: (editor: AgentEditor) => void): Promise<Registration> {
      callback(editor)
      const registration = makeRegistration()
      registrations.push(registration)
      return registration
    },
  }
}

/** A tool/command editor domain: records the `add` calls from a transform callback. */
function makeEditorDomain() {
  const added: Array<Record<string, any>> = []
  const registrations: Registration[] = []
  return {
    added,
    registrations,
    async transform(callback: (editor: { add: (definition: unknown) => void }) => void): Promise<Registration> {
      callback({ add: (definition) => added.push(definition as Record<string, any>) })
      const registration = makeRegistration()
      registrations.push(registration)
      return registration
    },
  }
}

/** A transform registration that remembers which tool ids its callback touched (add, get or update). */
interface TouchingRegistration extends Registration {
  readonly touched: string[]
}

/** Records a hook registration in `hooks`; `dispose` marks it disposed. */
function recordHook(hooks: FakeHookRegistration[], name: string): FakeHookRegistration {
  const registration: FakeHookRegistration = {
    name,
    disposed: false,
    async dispose() {
      registration.disposed = true
    },
  }
  hooks.push(registration)
  return registration
}

/**
 * The tool domain: an editor with `add`, `get` and `update` over a host `subagent` tool (so the parallel gate can
 * wrap it), plus the `tool.hook` registrations that the enforcement hooks use.
 */
function makeToolDomain(throwOnTransform: boolean) {
  const added: Array<Record<string, any>> = []
  const registrations: TouchingRegistration[] = []
  const hooks: FakeHookRegistration[] = []
  const tools = new Map<string, Record<string, any>>([["subagent", { execute: async () => ({}) }]])
  return {
    added,
    registrations,
    hooks,
    async transform(callback: (editor: Record<string, any>) => void): Promise<Registration> {
      if (throwOnTransform) throw new Error("tool transform failed")
      const touched: string[] = []
      const editor = {
        add(definition: Record<string, any>) {
          added.push(definition)
          touched.push(definition.name)
        },
        get(id: string) {
          touched.push(id)
          return tools.get(id)
        },
        update(id: string, update: (tool: Record<string, any>) => void) {
          touched.push(id)
          const tool = tools.get(id)
          if (tool !== undefined) update(tool)
        },
      }
      callback(editor)
      const registration: TouchingRegistration = {
        touched,
        disposed: false,
        async dispose() {
          registration.disposed = true
        },
      }
      registrations.push(registration)
      return registration
    },
    async hook(name: string, _callback: (event: unknown) => void): Promise<FakeHookRegistration> {
      return recordHook(hooks, name)
    },
  }
}

/** The permission domain: `hook` records each registration; with `throwOnHook` it fails like a broken host. */
function makePermissionDomain(throwOnHook: boolean) {
  const hooks: FakeHookRegistration[] = []
  return {
    hooks,
    async hook(name: string, _callback: (evaluation: unknown) => void): Promise<FakeHookRegistration> {
      if (throwOnHook) throw new Error("permission hook failed")
      return recordHook(hooks, name)
    },
  }
}

interface SubscribeCall {
  readonly types: readonly string[] | undefined
  readonly signal: AbortSignal | undefined
}

interface SubscriptionState {
  readonly types: readonly string[] | undefined
  readonly items: unknown[]
  done: boolean
  wake?: () => void
}

/** The event domain: counts subscribe calls, keeps their options and resolves each stream only on abort. */
function makeEventDomain() {
  const calls: SubscribeCall[] = []
  const states: SubscriptionState[] = []
  let resolved = 0
  return {
    calls,
    get resolved(): number {
      return resolved
    },
    subscribe(options?: { readonly types?: readonly string[]; readonly signal?: AbortSignal }): AsyncIterable<unknown> {
      const signal = options?.signal
      const state: SubscriptionState = { types: options?.types, items: [], done: signal?.aborted === true }
      states.push(state)
      calls.push({ types: options?.types, signal })
      if (signal !== undefined) {
        signal.addEventListener(
          "abort",
          () => {
            state.done = true
            state.wake?.()
          },
          { once: true },
        )
      }
      async function* iterate(): AsyncGenerator<unknown> {
        try {
          while (true) {
            if (state.items.length > 0) {
              yield state.items.shift()
              continue
            }
            if (state.done) return
            await new Promise<void>((resolve) => {
              state.wake = resolve
            })
            state.wake = undefined
          }
        } finally {
          resolved += 1
        }
      }
      return iterate()
    },
  }
}

interface SyntheticInput {
  readonly sessionID: string
  readonly text: string
  readonly description?: string
  readonly resume?: boolean
  readonly delivery?: "steer" | "queue"
}

function makeSessionDomain() {
  const recorded: SyntheticInput[] = []
  const hooks: FakeHookRegistration[] = []
  return {
    recorded,
    hooks,
    async hook(name: string, _callback: (event: unknown) => void): Promise<FakeHookRegistration> {
      const registration: FakeHookRegistration = {
        name,
        disposed: false,
        async dispose() {
          registration.disposed = true
        },
      }
      hooks.push(registration)
      return registration
    },
    async list(): Promise<{ data: unknown[]; cursor: Record<string, unknown> }> {
      return { data: [], cursor: {} }
    },
    async get(input: { sessionID: string }): Promise<Record<string, unknown>> {
      return { id: input.sessionID, time: { created: 0 } }
    },
    async context(): Promise<unknown[]> {
      return []
    },
    async synthetic(input: SyntheticInput): Promise<Record<string, unknown>> {
      recorded.push(input)
      return {}
    },
  }
}

interface Harness {
  readonly ctx: Plugin.Context
  readonly storage: FakeStorage
  readonly agent: ReturnType<typeof makeAgentDomain>
  readonly command: ReturnType<typeof makeEditorDomain>
  readonly tool: ReturnType<typeof makeToolDomain>
  readonly permission: ReturnType<typeof makePermissionDomain>
  readonly session: ReturnType<typeof makeSessionDomain>
  readonly event: ReturnType<typeof makeEventDomain>
  /** How many times the plugin asked the host for the model catalog; no code path may call it in setup. */
  readonly modelListCalls: number
}

function buildHarness(options: {
  readonly options?: unknown
  readonly toolThrows?: boolean
  readonly permissionThrows?: boolean
}): Harness {
  const storage = new FakeStorage()
  const agent = makeAgentDomain()
  const command = makeEditorDomain()
  const tool = makeToolDomain(options.toolThrows === true)
  const permission = makePermissionDomain(options.permissionThrows === true)
  const session = makeSessionDomain()
  const event = makeEventDomain()
  let modelListCalls = 0
  const ctx = {
    agent,
    command,
    tool,
    permission,
    session,
    event,
    storage,
    model: {
      list: async () => {
        modelListCalls += 1
        return { data: [] }
      },
    },
    options: options.options,
  } as unknown as Plugin.Context
  return {
    ctx,
    storage,
    agent,
    command,
    tool,
    permission,
    session,
    event,
    get modelListCalls(): number {
      return modelListCalls
    },
  }
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

async function start(h: Harness): Promise<() => Promise<void>> {
  return plugin.setup(h.ctx)
}

function telemetryEntries(storage: FakeStorage): Array<[string, Record<string, any>]> {
  return [...storage.data.entries()]
    .filter(([key]) => key.startsWith("telemetry:") && key !== "telemetry:meta")
    .map(([key, value]) => [key, value as Record<string, any>])
}

function subscriptionTypes(h: Harness): Array<readonly string[]> {
  return h.event.calls.map((call) => call.types ?? [])
}

/** Records `console.error` lines for the duration of `body`. */
async function captureErrors(body: (lines: string[]) => Promise<void>): Promise<void> {
  const lines: string[] = []
  const original = console.error
  console.error = (...args: unknown[]) => void lines.push(args.map(String).join(" "))
  try {
    await body(lines)
  } finally {
    console.error = original
  }
}

// ---- Telemetry off ------------------------------------------------------------------------------------------

for (const [label, options] of [
  ["absent", VALID_OPTIONS],
  ["explicitly false", { ...VALID_OPTIONS, telemetry: false }],
] as const) {
  test(`telemetry off (${label}) with valid models: no telemetry work and only the metrics subscription`, async () => {
    const h = buildHarness({ options })
    const cleanup = await start(h)
    await wait(50)
    await cleanup()

    // Nothing telemetry-related may touch storage. (The one `job:` scan is the pre-existing metrics prune.)
    assert.deepEqual(h.storage.telemetryOps, zeroOps())
    assert.equal(telemetryEntries(h.storage).length, 0)
    assert.equal(h.storage.ops.get, 0)
    assert.equal(h.storage.ops.set, 0)
    assert.equal(h.storage.ops.remove, 0)

    // Only the metrics `session.created` watcher; no model watcher and no telemetry watcher.
    assert.equal(h.event.calls.length, 1)
    const types = subscriptionTypes(h)
    assert.ok(types[0].includes("session.created"))
    for (const list of types) {
      for (const type of list) {
        assert.ok(!type.includes("permission") && !type.includes("failure"), `unexpected telemetry type ${type}`)
      }
    }

    // The four agents (orchestrator + three tiers) were registered.
    assert.equal(h.agent.agents.size, 4)
    assert.ok(h.agent.agents.has(AGENT_IDS.orchestrator))
    assert.ok(h.agent.agents.has(AGENT_IDS.low))

    // Setup never reads the model catalog.
    assert.equal(h.modelListCalls, 0)
  })
}

// ---- Telemetry on -------------------------------------------------------------------------------------------

test("telemetry on wires the telemetry watcher and writes nothing at startup", async () => {
  const h = buildHarness({ options: { ...VALID_OPTIONS, telemetry: true } })
  const cleanup = await start(h)
  await wait(50)

  // Only failure records are collected, and only when an event fires: nothing at startup.
  assert.equal(telemetryEntries(h.storage).length, 0)

  // Metrics watcher + telemetry watcher.
  assert.equal(h.event.calls.length, 2)
  assert.ok(
    subscriptionTypes(h).some(
      (list) =>
        list.includes("session.step.failed") &&
        list.includes("session.retry.scheduled") &&
        list.includes("session.execution.failed") &&
        !list.includes("permission.asked"),
    ),
    "the telemetry watcher subscribes to the failure events only",
  )

  // /metrics debug still answers through the telemetry sink even with an empty log.
  const command = h.command.added.find((definition) => definition.name === "metrics")
  assert.ok(command !== undefined, "the metrics command was registered")
  await command.execute({ sessionID: "ses_x", prompt: { text: "debug" }, delivery: "queue" })
  assert.equal(h.session.recorded.length, 1)

  await cleanup()
})

test("the legacy telemetry object form still turns the log on", async () => {
  for (const telemetry of [{}, { replies: true }, { replies: false }]) {
    const h = buildHarness({ options: { ...VALID_OPTIONS, telemetry } })
    const cleanup = await start(h)
    await wait(50)

    assert.equal(h.event.calls.length, 2, `telemetry watcher for ${JSON.stringify(telemetry)}`)
    assert.equal(telemetryEntries(h.storage).length, 0, `no startup record for ${JSON.stringify(telemetry)}`)

    await cleanup()
  }
})

// ---- Bad options --------------------------------------------------------------------------------------------

test("bad options ignore the telemetry key: no storage writes, one subscription and a console error", async () => {
  await captureErrors(async (lines) => {
    const h = buildHarness({ options: { telemetry: true } })
    const cleanup = await start(h)
    await wait(20)
    await cleanup()

    assert.equal(h.event.calls.length, 1)
    assert.deepEqual(h.storage.telemetryOps, zeroOps())
    assert.equal(telemetryEntries(h.storage).length, 0)
    assert.equal(h.storage.ops.set, 0)
    assert.equal(h.storage.ops.remove, 0)

    // Fail closed: only the SETUP NEEDED orchestrator is registered.
    assert.equal(h.agent.agents.size, 1)
    assert.ok(h.agent.agents.has(AGENT_IDS.orchestrator))

    // The one console line names the mode and lists the parse errors.
    assert.equal(lines.length, 1, `one config-error line, got ${JSON.stringify(lines)}`)
    assert.match(lines[0], /not configured, no tiers registered:/)
    assert.match(lines[0], /missing option "models"/)
  })
})

// ---- Model ids are not checked against the catalog ----------------------------------------------------------

test("a mistyped model id still registers the four normal agents and never reads the catalog", async () => {
  const h = buildHarness({
    options: { models: { low: "acme/nope-low", medium: "acme/nope-mid", high: "acme/nope-high" } },
  })
  const cleanup = await start(h)
  await wait(20)

  assert.equal(h.modelListCalls, 0, "the plugin does not read the model catalog")
  assert.equal(h.agent.agents.size, 4, "a mistyped id is a host dispatch failure, not a startup check")
  assert.ok(h.agent.agents.has(AGENT_IDS.orchestrator))
  assert.ok(h.agent.agents.has(AGENT_IDS.low) && h.agent.agents.has(AGENT_IDS.medium) && h.agent.agents.has(AGENT_IDS.high))

  await cleanup()
})

// ---- Cleanup and resilience ---------------------------------------------------------------------------------

test("cleanup aborts every subscription and every stream resolves", async () => {
  const h = buildHarness({ options: { ...VALID_OPTIONS, telemetry: true } })
  const cleanup = await start(h)
  await wait(10)

  assert.equal(h.event.calls.length, 2)
  assert.ok(h.event.calls.every((call) => call.signal !== undefined && call.signal.aborted === false))

  await cleanup()
  await wait(10)

  assert.ok(h.event.calls.every((call) => call.signal?.aborted === true))
  assert.equal(h.event.resolved, h.event.calls.length, "every pending stream resolved on abort")
  for (const registration of [...h.agent.registrations, ...h.command.registrations]) {
    assert.equal(registration.disposed, true)
  }
})

test("a valid config registers one retry hook disposed on cleanup; an invalid config registers none", async () => {
  const valid = buildHarness({ options: VALID_OPTIONS })
  const validCleanup = await start(valid)
  await wait(20)

  const retry = valid.session.hooks.filter((hook) => hook.name === "retry")
  assert.equal(retry.length, 1, "exactly one retry hook for a valid config")
  assert.equal(retry[0].disposed, false)

  await validCleanup()
  assert.equal(retry[0].disposed, true, "cleanup disposes the retry hook")

  const invalid = buildHarness({ options: { telemetry: true } })
  const invalidCleanup = await start(invalid)
  await wait(20)
  assert.equal(invalid.session.hooks.length, 0, "no retry hook without a valid config")
  await invalidCleanup()
})

test("a failing registerMetrics does not stop agent registration or throw out of setup", async () => {
  const h = buildHarness({ options: VALID_OPTIONS, toolThrows: true })
  const cleanup = await start(h)
  await wait(10)

  assert.equal(h.agent.agents.size, 4)
  assert.ok(h.agent.agents.has(AGENT_IDS.low))
  // registerMetrics threw before it could start its watcher: no subscription at all.
  assert.equal(h.event.calls.length, 0)

  await cleanup()
})

// ---- Enforcement and the parallel gate ----------------------------------------------------------------------

const PLUGIN_PREFIX = "[opencode-complexity-orchestrator]"
const CAPPED = { ...VALID_OPTIONS, maxParallel: 3 }

/** The transform registration that wrapped the host `subagent` tool, or undefined when no gate was registered. */
function gateRegistration(h: Harness): TouchingRegistration | undefined {
  return h.tool.registrations.find((registration) => registration.touched.includes("subagent"))
}

function enforcementHooks(h: Harness): FakeHookRegistration[] {
  return [...h.tool.hooks, ...h.permission.hooks]
}

function idleHook(h: Harness): FakeHookRegistration | undefined {
  return h.session.hooks.find((hook) => hook.name === "experimental.idle")
}

test("a good parse without caps registers enforcement and no parallel gate", async () => {
  const h = buildHarness({ options: VALID_OPTIONS })
  const cleanup = await start(h)
  await wait(20)

  assert.deepEqual(
    h.permission.hooks.map((hook) => hook.name),
    ["evaluate"],
    "the permission hook is always on",
  )
  assert.deepEqual(h.tool.hooks.map((hook) => hook.name).sort(), ["execute.after", "execute.before"])
  assert.equal(gateRegistration(h), undefined, "no subagent wrap without caps")
  assert.equal(idleHook(h), undefined, "no experimental.idle reconciliation without caps")

  await cleanup()
})

for (const [label, maxParallel] of [
  ["an integer", 3],
  ["an object", { high: 1 }],
] as const) {
  test(`caps as ${label} register enforcement and the parallel gate`, async () => {
    const h = buildHarness({ options: { ...VALID_OPTIONS, maxParallel } })
    const cleanup = await start(h)
    await wait(20)

    assert.equal(h.permission.hooks.length, 1)
    assert.equal(h.tool.hooks.length, 2)
    assert.ok(gateRegistration(h), "the subagent tool is wrapped by the gate")
    assert.ok(idleHook(h), "the gate reconciles on experimental.idle")

    await cleanup()
  })
}

test("empty caps (maxParallel {}) register enforcement and no gate", async () => {
  const h = buildHarness({ options: { ...VALID_OPTIONS, maxParallel: {} } })
  const cleanup = await start(h)
  await wait(20)

  assert.equal(h.permission.hooks.length, 1)
  assert.equal(gateRegistration(h), undefined)
  assert.equal(idleHook(h), undefined)

  await cleanup()
})

test("a bad parse registers neither enforcement nor the gate", async () => {
  await captureErrors(async () => {
    const h = buildHarness({ options: { telemetry: true, maxParallel: 3 } })
    const cleanup = await start(h)
    await wait(20)

    assert.equal(h.permission.hooks.length, 0)
    assert.equal(h.tool.hooks.length, 0)
    assert.equal(gateRegistration(h), undefined)
    assert.equal(idleHook(h), undefined)
    assert.equal(h.event.calls.length, 1, "no gate event subscription either")

    await cleanup()
  })
})

test("a failing enforcement registration is logged and the parallel gate still registers", async () => {
  await captureErrors(async (lines) => {
    const h = buildHarness({ options: CAPPED, permissionThrows: true })
    const cleanup = await start(h)
    await wait(20)

    assert.ok(
      lines.some((line) => line.includes(PLUGIN_PREFIX) && line.includes("enforcement")),
      `an enforcement line with the prefix, got ${JSON.stringify(lines)}`,
    )
    assert.ok(gateRegistration(h), "the gate is registered despite the enforcement failure")

    await assert.doesNotReject(cleanup())
  })
})

test("a failing parallel gate registration is logged and enforcement still registers", async () => {
  await captureErrors(async (lines) => {
    const h = buildHarness({ options: CAPPED, toolThrows: true })
    const cleanup = await start(h)
    await wait(20)

    assert.ok(
      lines.some((line) => line.includes(PLUGIN_PREFIX) && line.includes("parallel gate")),
      `a parallel gate line with the prefix, got ${JSON.stringify(lines)}`,
    )
    assert.equal(h.permission.hooks.length, 1, "enforcement is registered despite the gate failure")
    assert.equal(h.tool.hooks.length, 2)

    await assert.doesNotReject(cleanup())
  })
})

test("cleanup disposes the gate, enforcement and existing registrations, and is idempotent", async () => {
  const h = buildHarness({ options: { ...CAPPED, telemetry: true } })
  const cleanup = await start(h)
  await wait(10)

  const gate = gateRegistration(h)
  const idle = idleHook(h)
  assert.ok(gate !== undefined && idle !== undefined)
  assert.ok(enforcementHooks(h).length === 3)
  assert.ok(h.event.calls.length >= 2)

  await cleanup()
  await wait(10)

  assert.equal(gate.disposed, true, "the gate's tool wrapper is disposed")
  assert.equal(idle.disposed, true, "the gate's idle hook is disposed")
  for (const hook of enforcementHooks(h)) assert.equal(hook.disposed, true, `enforcement ${hook.name} disposed`)
  for (const hook of h.session.hooks) assert.equal(hook.disposed, true, `session hook ${hook.name} disposed`)
  for (const registration of [...h.agent.registrations, ...h.command.registrations, ...h.tool.registrations]) {
    assert.equal(registration.disposed, true)
  }
  assert.ok(h.event.calls.every((call) => call.signal?.aborted === true), "every subscription aborted")

  await assert.doesNotReject(cleanup(), "a second cleanup does not throw")
})
