import { test } from "node:test"
import assert from "node:assert/strict"
import type { Plugin } from "@opencode/plugin"
import plugin from "../../src/index.ts"
import { AGENT_IDS } from "../../src/permissions.ts"

// ---- Fakes --------------------------------------------------------------------------------------------------

const VALID_OPTIONS = { models: { low: "acme/small", medium: "acme/mid", high: "acme/strong" } }

interface ModelInfo {
  readonly providerID: string
  readonly id: string
  readonly variants?: ReadonlyArray<{ readonly id: string }>
  readonly enabled?: boolean
}

const CONFIGURED_MODELS: readonly ModelInfo[] = [
  { providerID: "acme", id: "small", variants: [] },
  { providerID: "acme", id: "mid", variants: [] },
  { providerID: "acme", id: "strong", variants: [] },
]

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

function makeRegistration(): Registration {
  const registration: Registration = {
    disposed: false,
    async dispose() {
      registration.disposed = true
    },
  }
  return registration
}

/** The agent domain: records the transform callback, applies it to a simple editor and counts reloads. */
function makeAgentDomain() {
  const agents = new Map<string, Record<string, unknown>>()
  const registrations: Registration[] = []
  let reloads = 0
  return {
    agents,
    registrations,
    get reloads(): number {
      return reloads
    },
    async transform(callback: (editor: { update: (id: string, update: (agent: Record<string, unknown>) => void) => void }) => void): Promise<Registration> {
      callback({
        update(id, update) {
          const next = { ...(agents.get(id) ?? {}) }
          update(next)
          agents.set(id, next)
        },
      })
      const registration = makeRegistration()
      registrations.push(registration)
      return registration
    },
    async reload(): Promise<void> {
      reloads += 1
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

function makeToolDomain(throwOnTransform: boolean) {
  if (throwOnTransform) {
    return {
      added: [] as Array<Record<string, any>>,
      registrations: [] as Registration[],
      async transform(): Promise<Registration> {
        throw new Error("tool transform failed")
      },
    }
  }
  return makeEditorDomain()
}

function abortPromise(signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve()
  return new Promise<void>((resolve) => {
    signal.addEventListener("abort", () => resolve(), { once: true })
  })
}

interface SubscribeCall {
  readonly types: readonly string[] | undefined
  readonly signal: AbortSignal | undefined
}

/** The event domain: counts subscribe calls, keeps their options and resolves each stream only on abort. */
function makeEventDomain() {
  const calls: SubscribeCall[] = []
  let resolved = 0
  return {
    calls,
    get resolved(): number {
      return resolved
    },
    subscribe(options?: { readonly types?: readonly string[]; readonly signal?: AbortSignal }): AsyncIterable<unknown> {
      const signal = options?.signal
      calls.push({ types: options?.types, signal })
      async function* iterate(): AsyncGenerator<unknown> {
        try {
          if (signal !== undefined) await abortPromise(signal)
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
  return {
    recorded,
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
  readonly session: ReturnType<typeof makeSessionDomain>
  readonly event: ReturnType<typeof makeEventDomain>
}

function buildHarness(options: {
  readonly options?: unknown
  readonly models?: readonly ModelInfo[]
  readonly toolThrows?: boolean
}): Harness {
  const storage = new FakeStorage()
  const agent = makeAgentDomain()
  const command = makeEditorDomain()
  const tool = makeToolDomain(options.toolThrows === true)
  const session = makeSessionDomain()
  const event = makeEventDomain()
  const modelList = options.models ?? CONFIGURED_MODELS
  const ctx = {
    agent,
    command,
    tool,
    session,
    event,
    storage,
    model: { list: async () => ({ data: modelList }) },
    options: options.options,
  } as unknown as Plugin.Context
  return { ctx, storage, agent, command, tool, session, event }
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

function setupRecords(storage: FakeStorage): Array<Record<string, any>> {
  return telemetryEntries(storage)
    .map(([, value]) => value)
    .filter((value) => value.kind === "setup")
    .sort((a, b) => (a.seq as number) - (b.seq as number))
}

function subscriptionTypes(h: Harness): Array<readonly string[]> {
  return h.event.calls.map((call) => call.types ?? [])
}

// ---- Telemetry off ------------------------------------------------------------------------------------------

for (const [label, options] of [
  ["absent", VALID_OPTIONS],
  ["explicitly false", { ...VALID_OPTIONS, telemetry: false }],
] as const) {
  test(`telemetry off (${label}) with valid models: no telemetry work and exactly two subscriptions`, async () => {
    const h = buildHarness({ options, models: CONFIGURED_MODELS })
    const cleanup = await start(h)
    await wait(50)
    await cleanup()

    // Nothing telemetry-related may touch storage. (The one `job:` scan is the pre-existing metrics prune.)
    assert.deepEqual(h.storage.telemetryOps, zeroOps())
    assert.equal(telemetryEntries(h.storage).length, 0)
    assert.equal(h.storage.ops.get, 0)
    assert.equal(h.storage.ops.set, 0)
    assert.equal(h.storage.ops.remove, 0)

    // The model watcher and the metrics `session.created` watcher only; no telemetry watcher.
    assert.equal(h.event.calls.length, 2)
    const types = subscriptionTypes(h)
    assert.ok(types.some((list) => list.includes("provider.updated") && list.includes("model.updated")))
    assert.ok(types.some((list) => list.includes("session.created")))
    for (const list of types) {
      for (const type of list) {
        assert.ok(!type.includes("permission") && !type.includes("failure"), `unexpected telemetry type ${type}`)
      }
    }

    // The four agents (orchestrator + three tiers) were registered.
    assert.equal(h.agent.agents.size, 4)
    assert.ok(h.agent.agents.has(AGENT_IDS.orchestrator))
    assert.ok(h.agent.agents.has(AGENT_IDS.low))
  })
}

// ---- Telemetry on -------------------------------------------------------------------------------------------

test("telemetry on writes a working setup record and wires the telemetry watcher", async () => {
  const h = buildHarness({ options: { ...VALID_OPTIONS, telemetry: true }, models: CONFIGURED_MODELS })
  const cleanup = await start(h)
  await wait(50)

  const records = setupRecords(h.storage)
  assert.equal(records.length, 1, "one startup setup record")
  const record = records[0]
  assert.equal(record.kind, "setup")
  assert.ok(typeof record.buildId === "string" && record.buildId.length > 0)
  assert.deepEqual(record.optionErrors, [])
  assert.ok((record.rules.low as number) > 0)
  assert.ok((record.rules.medium as number) > 0)
  assert.ok((record.rules.high as number) > 0)

  // Model watcher + metrics watcher + telemetry watcher.
  assert.equal(h.event.calls.length, 3)
  assert.ok(subscriptionTypes(h).some((list) => list.includes("permission.asked") && list.includes("session.step.failed")))

  // /metrics debug renders the setup record through the telemetry sink.
  const command = h.command.added.find((definition) => definition.name === "metrics")
  assert.ok(command !== undefined, "the metrics command was registered")
  await command.execute({ sessionID: "ses_x", prompt: { text: "debug" }, delivery: "queue" })
  assert.equal(h.session.recorded.length, 1)
  assert.ok(h.session.recorded[0].text.includes("setup"), h.session.recorded[0].text)

  await cleanup()
})

test("telemetry on flags a model the catalog does not know, with keys only", async () => {
  const previous = process.env.CX_SETTLE_MS
  process.env.CX_SETTLE_MS = "10"
  try {
    // The catalog is missing `acme/strong`, so the settled decision becomes setup-needed.
    const known = CONFIGURED_MODELS.filter((model) => model.id !== "strong")
    const h = buildHarness({ options: { ...VALID_OPTIONS, telemetry: true }, models: known })
    const cleanup = await start(h)

    // Wait for the settle timer to run `evaluate`, then flush the sink through the debug reader.
    await wait(100)
    const command = h.command.added.find((definition) => definition.name === "metrics")
    assert.ok(command !== undefined)
    await command.execute({ sessionID: "ses_x", prompt: { text: "debug" }, delivery: "queue" })

    const records = setupRecords(h.storage)
    assert.ok(records.length >= 2, `expected a second setup record, got ${records.length}`)
    const last = records[records.length - 1]
    assert.deepEqual(last.rules, { low: 0, medium: 0, high: 0 })
    assert.ok(last.optionErrors.includes("models.high"), JSON.stringify(last.optionErrors))
    for (const key of last.optionErrors as string[]) {
      assert.ok(!key.includes("acme/strong"), `optionErrors must hold keys, not model ids: ${key}`)
    }
    assert.ok((last.unknownModels as string[]).includes("acme/strong"))

    await cleanup()
  } finally {
    if (previous === undefined) delete process.env.CX_SETTLE_MS
    else process.env.CX_SETTLE_MS = previous
  }
})

// ---- Bad options --------------------------------------------------------------------------------------------

test("bad options ignore the telemetry key: no storage writes and exactly two subscriptions", async () => {
  const h = buildHarness({ options: { telemetry: true }, models: CONFIGURED_MODELS })
  const cleanup = await start(h)
  await wait(20)
  await cleanup()

  assert.equal(h.event.calls.length, 2)
  assert.deepEqual(h.storage.telemetryOps, zeroOps())
  assert.equal(telemetryEntries(h.storage).length, 0)
  assert.equal(h.storage.ops.set, 0)
  assert.equal(h.storage.ops.remove, 0)

  // Fail closed: only the SETUP NEEDED orchestrator is registered.
  assert.equal(h.agent.agents.size, 1)
  assert.ok(h.agent.agents.has(AGENT_IDS.orchestrator))
})

// ---- Cleanup and resilience ---------------------------------------------------------------------------------

test("cleanup aborts every subscription and every stream resolves", async () => {
  const h = buildHarness({ options: { ...VALID_OPTIONS, telemetry: true }, models: CONFIGURED_MODELS })
  const cleanup = await start(h)
  await wait(10)

  assert.equal(h.event.calls.length, 3)
  assert.ok(h.event.calls.every((call) => call.signal !== undefined && call.signal.aborted === false))

  await cleanup()
  await wait(10)

  assert.ok(h.event.calls.every((call) => call.signal?.aborted === true))
  assert.equal(h.event.resolved, h.event.calls.length, "every pending stream resolved on abort")
  for (const registration of [...h.agent.registrations, ...h.command.registrations]) {
    assert.equal(registration.disposed, true)
  }
})

test("a failing registerMetrics does not stop agent registration or throw out of setup", async () => {
  const h = buildHarness({ options: VALID_OPTIONS, models: CONFIGURED_MODELS, toolThrows: true })
  const cleanup = await start(h)
  await wait(10)

  assert.equal(h.agent.agents.size, 4)
  assert.ok(h.agent.agents.has(AGENT_IDS.low))
  // registerMetrics threw before it could start its watcher, so only the model watcher subscribed.
  assert.equal(h.event.calls.length, 1)
  assert.ok(subscriptionTypes(h)[0].includes("provider.updated"))

  await cleanup()
})
