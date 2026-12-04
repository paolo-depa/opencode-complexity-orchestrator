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

/** The agent domain: records the transform callback, applies it to a simple editor and counts reloads. */
function makeAgentDomain() {
  const agents = new Map<string, Record<string, unknown>>()
  const registrations: Registration[] = []
  let reloads = 0
  let lastTransform: ((editor: AgentEditor) => void) | undefined
  // The host re-runs the transform callback on reload; the fake does the same so a test can inspect the
  // prompts that are actually registered after a re-check.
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
    get reloads(): number {
      return reloads
    },
    async transform(callback: (editor: AgentEditor) => void): Promise<Registration> {
      lastTransform = callback
      callback(editor)
      const registration = makeRegistration()
      registrations.push(registration)
      return registration
    },
    async reload(): Promise<void> {
      reloads += 1
      // The host rebuilds the agent set from the base on reload, so agents a transform stops declaring vanish.
      agents.clear()
      lastTransform?.(editor)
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

/**
 * The event domain: counts subscribe calls, keeps their options and resolves each stream only on abort.
 * `emit` pushes an event to the streams that asked for its type, so a test can drive `evaluate` more than once
 * without waiting on a real host stream.
 */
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
    emit(type: string, event: unknown = {}): void {
      for (const state of states) {
        if (state.types !== undefined && !state.types.includes(type)) continue
        state.items.push(event)
        state.wake?.()
      }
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
  readonly session: ReturnType<typeof makeSessionDomain>
  readonly event: ReturnType<typeof makeEventDomain>
  /** Replace the catalog the next `ctx.model.list()` returns, without recreating the harness. */
  readonly setModels: (models: readonly ModelInfo[]) => void
  /** Every `ctx.model.list()` call made in `manual` mode, in order; the test settles each one itself. */
  readonly pending: PendingList[]
}

/** One in-flight `ctx.model.list()` call that the test resolves or rejects by hand. */
interface PendingList {
  resolve(models: readonly ModelInfo[]): void
  reject(error: unknown): void
}

function buildHarness(options: {
  readonly options?: unknown
  readonly models?: readonly ModelInfo[]
  readonly toolThrows?: boolean
  /** Each `ctx.model.list()` call stays pending (see `Harness.pending`) until the test settles it. */
  readonly manual?: boolean
}): Harness {
  const storage = new FakeStorage()
  const agent = makeAgentDomain()
  const command = makeEditorDomain()
  const tool = makeToolDomain(options.toolThrows === true)
  const session = makeSessionDomain()
  const event = makeEventDomain()
  let modelList: readonly ModelInfo[] = options.models ?? CONFIGURED_MODELS
  const pending: PendingList[] = []
  const list = options.manual === true
    ? () =>
        new Promise<{ data: readonly ModelInfo[] }>((resolve, reject) => {
          pending.push({ resolve: (models) => resolve({ data: models }), reject })
        })
    : async () => ({ data: modelList })
  const ctx = {
    agent,
    command,
    tool,
    session,
    event,
    storage,
    model: { list },
    options: options.options,
  } as unknown as Plugin.Context
  return {
    ctx,
    storage,
    agent,
    command,
    tool,
    session,
    event,
    setModels: (models: readonly ModelInfo[]) => {
      modelList = models
    },
    pending,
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

test("the legacy telemetry object form still turns the log on", async () => {
  for (const telemetry of [{}, { replies: true }, { replies: false }]) {
    const h = buildHarness({ options: { ...VALID_OPTIONS, telemetry }, models: CONFIGURED_MODELS })
    const cleanup = await start(h)
    await wait(50)

    assert.equal(setupRecords(h.storage).length, 1, `setup record for ${JSON.stringify(telemetry)}`)
    assert.equal(h.event.calls.length, 3)

    await cleanup()
  }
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

// ---- Setup-needed prompt freshness (defect B1) --------------------------------------------------------------

test("a changed Setup-needed error list reloads the registered prompt; an unchanged list does not", async () => {
  const previous = process.env.CX_SETTLE_MS
  process.env.CX_SETTLE_MS = "5"
  try {
    // Both catalogs keep the plugin in Setup-needed mode but list a different missing model: the prompt that
    // carries the error list must change from `models.high` to `models.medium`.
    const missingHigh = CONFIGURED_MODELS.filter((model) => model.id !== "strong")
    const missingMedium = CONFIGURED_MODELS.filter((model) => model.id !== "mid")
    const h = buildHarness({ options: VALID_OPTIONS, models: missingHigh })
    const cleanup = await start(h)
    const prompt = (): string => String(h.agent.agents.get(AGENT_IDS.orchestrator)?.system ?? "")

    // First settle: the optimistic tiers are replaced by Setup-needed, which reloads once.
    await wait(60)
    assert.equal(h.agent.reloads, 1, "the shift to Setup-needed reloads once")
    assert.match(prompt(), /models\.high/, "the first registered prompt lists the first problem")

    // A different missing model yields a different error list, hence a different registered prompt.
    h.setModels(missingMedium)
    h.event.emit("model.updated")
    await wait(60)
    assert.equal(h.agent.reloads, 2, "a changed error list must reload so the prompt stops being stale")
    assert.match(prompt(), /models\.medium/, "the reload refreshes the registered prompt")
    assert.doesNotMatch(prompt(), /models\.high/, "the stale problem is gone from the registered prompt")

    // The same catalog again is not a change: no extra reload.
    h.event.emit("model.updated")
    await wait(60)
    assert.equal(h.agent.reloads, 2, "an unchanged error list must not reload")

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

test("a valid config registers one retry hook disposed on cleanup; an invalid config registers none", async () => {
  const valid = buildHarness({ options: VALID_OPTIONS, models: CONFIGURED_MODELS })
  const validCleanup = await start(valid)
  await wait(20)

  const retry = valid.session.hooks.filter((hook) => hook.name === "retry")
  assert.equal(retry.length, 1, "exactly one retry hook for a valid config")
  assert.equal(retry[0].disposed, false)

  await validCleanup()
  assert.equal(retry[0].disposed, true, "cleanup disposes the retry hook")

  const invalid = buildHarness({ options: { telemetry: true }, models: CONFIGURED_MODELS })
  const invalidCleanup = await start(invalid)
  await wait(20)
  assert.equal(invalid.session.hooks.length, 0, "no retry hook without a valid config")
  await invalidCleanup()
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

// ---- Model list unavailable (fail closed after 3 failed reads in a row) -------------------------------------

/** Runs `body` with the injectable timers set to small values and restores the environment afterwards. */
async function withTimers(body: () => Promise<void>, overrides: Record<string, string> = {}): Promise<void> {
  const env = { CX_SETTLE_MS: "5", CX_MODEL_TIMEOUT_MS: "40", CX_BACKOFF_CAP_MS: "20", ...overrides }
  const previous = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]))
  Object.assign(process.env, env)
  try {
    await body()
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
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

async function waitFor(condition: () => boolean, label: string, limitMs = 3000): Promise<void> {
  const start = Date.now()
  while (!condition()) {
    if (Date.now() - start > limitMs) assert.fail(`timed out waiting for: ${label}`)
    await wait(2)
  }
}

/** Waits for the `index`-th (0-based) list call, then fails it. */
async function failRead(h: Harness, index: number, error: unknown = new Error("boom")): Promise<void> {
  await waitFor(() => h.pending.length > index, `list call #${index + 1}`)
  h.pending[index].reject(error)
}

async function okRead(h: Harness, index: number, models: readonly ModelInfo[] = CONFIGURED_MODELS): Promise<void> {
  await waitFor(() => h.pending.length > index, `list call #${index + 1}`)
  h.pending[index].resolve(models)
}

const orchestratorPrompt = (h: Harness): string => String(h.agent.agents.get(AGENT_IDS.orchestrator)?.system ?? "")

test("1 or 2 failed reads keep the registered agents and keep re-checking", async () => {
  await withTimers(async () => {
    await captureErrors(async (lines) => {
      const h = buildHarness({ options: VALID_OPTIONS, manual: true })
      const cleanup = await start(h)

      await failRead(h, 0)
      await failRead(h, 1)
      await waitFor(() => h.pending.length === 3, "a third read is attempted")
      assert.equal(h.agent.agents.size, 4, "the optimistic agents stay registered")
      assert.ok(h.agent.agents.has(AGENT_IDS.high))
      assert.equal(h.agent.reloads, 0)
      assert.equal(lines.length, 1, `one console line when the count first becomes >0, got ${JSON.stringify(lines)}`)
      assert.match(lines[0], /model list/)
      assert.match(lines[0], /boom/)

      await cleanup()
    })
  })
})

test("the 3rd consecutive failed read registers Setup-needed with the unavailable message", async () => {
  await withTimers(async () => {
    await captureErrors(async (lines) => {
      const h = buildHarness({ options: VALID_OPTIONS, manual: true })
      const cleanup = await start(h)

      await failRead(h, 0)
      await failRead(h, 1)
      await failRead(h, 2, new Error("host is down"))
      await waitFor(() => h.agent.reloads === 1, "the reload into Setup-needed")

      // Fail closed: only the tool-less orchestrator, no tier, no fallback model.
      assert.deepEqual([...h.agent.agents.keys()], [AGENT_IDS.orchestrator])
      assert.equal(h.agent.agents.get(AGENT_IDS.orchestrator)?.model, undefined)
      assert.match(String(h.agent.agents.get(AGENT_IDS.orchestrator)?.description), /SETUP NEEDED/)
      assert.match(orchestratorPrompt(h), /model list unavailable after 3 attempts: host is down/)
      assert.equal(lines.length, 2, `one line on the first failure and one on entering Setup-needed: ${JSON.stringify(lines)}`)
      assert.match(lines[1], /model list unavailable after 3 attempts: host is down/)

      // More failures while in this state stay quiet, keep the prompt and do not reload.
      await failRead(h, 3, new Error("another reason"))
      await waitFor(() => h.pending.length === 5, "the loop keeps re-checking in Setup-needed")
      assert.equal(h.agent.reloads, 1)
      assert.equal(lines.length, 2)
      assert.match(orchestratorPrompt(h), /host is down/)

      await cleanup()
    })
  })
})

test("a successful read after Setup-needed re-registers the normal agents", async () => {
  await withTimers(async () => {
    await captureErrors(async (lines) => {
      const h = buildHarness({ options: VALID_OPTIONS, manual: true })
      const cleanup = await start(h)

      for (const index of [0, 1, 2]) await failRead(h, index)
      await waitFor(() => h.agent.reloads === 1, "Setup-needed")
      await okRead(h, 3)
      await waitFor(() => h.agent.reloads === 2, "the reload back to the normal agents")

      assert.equal(h.agent.agents.size, 4)
      assert.ok(h.agent.agents.has(AGENT_IDS.low) && h.agent.agents.has(AGENT_IDS.medium) && h.agent.agents.has(AGENT_IDS.high))
      assert.doesNotMatch(orchestratorPrompt(h), /model list unavailable/)
      assert.equal(lines.length, 3, `first failure, entered, left: ${JSON.stringify(lines)}`)
      assert.match(lines[2], /available again/)

      // The loop is idle after a success: no further read without a catalog event.
      await wait(60)
      assert.equal(h.pending.length, 4)

      await cleanup()
    })
  })
})

test("a successful read after Setup-needed with a bad catalog stays in Setup-needed with the normal errors", async () => {
  await withTimers(async () => {
    await captureErrors(async () => {
      const h = buildHarness({ options: VALID_OPTIONS, manual: true })
      const cleanup = await start(h)

      for (const index of [0, 1, 2]) await failRead(h, index)
      await waitFor(() => h.agent.reloads === 1, "Setup-needed")
      await okRead(h, 3, CONFIGURED_MODELS.filter((model) => model.id !== "strong"))
      await waitFor(() => h.agent.reloads === 2, "the prompt switches to the config errors")

      assert.deepEqual([...h.agent.agents.keys()], [AGENT_IDS.orchestrator])
      assert.match(orchestratorPrompt(h), /models\.high/)
      assert.doesNotMatch(orchestratorPrompt(h), /model list unavailable/)

      await cleanup()
    })
  })
})

test("a successful read resets the failure counter: fail, fail, ok, fail, fail stays normal", async () => {
  await withTimers(async () => {
    await captureErrors(async () => {
      const h = buildHarness({ options: VALID_OPTIONS, manual: true })
      const cleanup = await start(h)

      await failRead(h, 0)
      await failRead(h, 1)
      await okRead(h, 2)
      await wait(40)
      assert.equal(h.pending.length, 3, "idle after the success")

      h.event.emit("model.updated")
      await failRead(h, 3)
      await failRead(h, 4)
      await waitFor(() => h.pending.length === 6, "the sixth read is attempted")

      assert.equal(h.agent.agents.size, 4, "only 2 consecutive failures: still the normal agents")
      assert.equal(h.agent.reloads, 0)

      await cleanup()
    })
  })
})

test("a hanging read counts as a failure through the timeout and cannot wedge the loop", async () => {
  await withTimers(async () => {
    await captureErrors(async () => {
      const h = buildHarness({ options: VALID_OPTIONS, manual: true })
      const cleanup = await start(h)

      // None of the three reads is ever settled by the test.
      await waitFor(() => h.agent.reloads === 1, "three timeouts in a row enter Setup-needed")
      assert.equal(h.pending.length, 3)
      assert.deepEqual([...h.agent.agents.keys()], [AGENT_IDS.orchestrator])
      assert.match(orchestratorPrompt(h), /model list unavailable after 3 attempts: .*timed out/)

      // The loop is not wedged: it keeps reading, and a success recovers.
      await okRead(h, 3)
      await waitFor(() => h.agent.reloads === 2, "recovery")
      assert.equal(h.agent.agents.size, 4)

      await cleanup()
    })
  })
})

test("a synchronous throw from the catalog read counts as a failure", async () => {
  await withTimers(async () => {
    await captureErrors(async () => {
      const h = buildHarness({ options: VALID_OPTIONS })
      let calls = 0
      ;(h.ctx.model as unknown as { list: () => unknown }).list = () => {
        calls += 1
        throw new Error("sync boom")
      }
      const cleanup = await start(h)

      await waitFor(() => h.agent.reloads === 1, "Setup-needed after three sync throws")
      assert.ok(calls >= 3)
      assert.match(orchestratorPrompt(h), /model list unavailable after 3 attempts: sync boom/)

      await cleanup()
    })
  })
})

test("re-checks do not overlap: an event during an in-flight read waits for it", async () => {
  await withTimers(async () => {
    await captureErrors(async () => {
      const h = buildHarness({ options: VALID_OPTIONS, manual: true })
      const cleanup = await start(h)

      await waitFor(() => h.pending.length === 1, "the first read starts")
      h.event.emit("model.updated")
      await wait(60) // several settle intervals (the read timeout is long in this test)
      assert.equal(h.pending.length, 1, "no second read while the first is in flight")

      await okRead(h, 0)
      await waitFor(() => h.pending.length === 2, "the event is served by a read after the first finished")
      await okRead(h, 1)

      await cleanup()
    })
  }, { CX_MODEL_TIMEOUT_MS: "5000" })
})

test("a late result of an older (timed out) read is ignored", async () => {
  await withTimers(async () => {
    await captureErrors(async () => {
      const h = buildHarness({ options: VALID_OPTIONS, manual: true })
      const cleanup = await start(h)

      // Read #1 hangs and times out (failure 1); read #2 starts afterwards.
      await waitFor(() => h.pending.length === 2, "read #2 starts after read #1 timed out")

      // Read #1 now answers late with a catalog that would force Setup-needed: it must not be applied.
      await okRead(h, 0, CONFIGURED_MODELS.filter((model) => model.id !== "strong"))
      await wait(30)
      assert.equal(h.agent.reloads, 0)
      assert.equal(h.agent.agents.size, 4)

      // Read #2 answers normally.
      await okRead(h, 1)
      await wait(20)
      assert.equal(h.agent.reloads, 0)
      assert.equal(h.agent.agents.size, 4)

      await cleanup()
    })
  })
})

test("dispose during an in-flight read: a later result neither reloads agents nor logs", async () => {
  await withTimers(async () => {
    for (const settle of ["ok-missing-model", "reject", "timeout"] as const) {
      await captureErrors(async (lines) => {
        const h = buildHarness({ options: VALID_OPTIONS, manual: true })
        const cleanup = await start(h)
        await waitFor(() => h.pending.length === 1, "the first read starts")
        const reloadsBefore = h.agent.reloads

        await cleanup()
        if (settle === "ok-missing-model") h.pending[0].resolve(CONFIGURED_MODELS.filter((model) => model.id !== "strong"))
        else if (settle === "reject") h.pending[0].reject(new Error("late boom"))
        await wait(150) // longer than the read timeout and any backoff

        assert.equal(h.agent.reloads, reloadsBefore, `no reload after dispose (${settle})`)
        assert.equal(h.pending.length, 1, `no new read after dispose (${settle})`)
        assert.deepEqual(lines, [], `no console output after dispose (${settle})`)
      })
    }
  })
})

test("no timer stays armed after dispose, in the middle of the failure loop", async () => {
  await withTimers(async () => {
    await captureErrors(async () => {
      const h = buildHarness({ options: VALID_OPTIONS, manual: true })
      const cleanup = await start(h)
      await failRead(h, 0)
      await waitFor(() => h.pending.length === 2, "a retry is armed and fires")
      await cleanup()
      const calls = h.pending.length
      await wait(100)
      assert.equal(h.pending.length, calls, "no read fires after dispose")
    })
  })
})

test("the Setup-needed prompt shows a sanitised reason: first line only, bounded, no stack", async () => {
  await withTimers(async () => {
    await captureErrors(async () => {
      const h = buildHarness({ options: VALID_OPTIONS, manual: true })
      const cleanup = await start(h)

      await failRead(h, 0)
      await failRead(h, 1)
      await failRead(h, 2, new Error(`${"x".repeat(300)}\n    at Secret.fn (/home/user/secret.ts:1:1)`))
      await waitFor(() => h.agent.reloads === 1, "Setup-needed")

      const prompt = orchestratorPrompt(h)
      assert.match(prompt, /model list unavailable after 3 attempts: x{20,}/)
      assert.doesNotMatch(prompt, /Secret\.fn|secret\.ts/)
      const line = prompt.split("\n").find((text) => text.includes("model list unavailable")) ?? ""
      assert.ok(line.length < 200, `bounded line, got ${line.length}`)

      await cleanup()
    })
  })
})
