import { test } from "node:test"
import assert from "node:assert/strict"
import type { Plugin } from "@opencode/plugin"
import { createJobs } from "../../../src/metrics/jobs.ts"
import { registerMetrics, type RegisterOptions } from "../../../src/metrics/register.ts"
import type { StorageEntry, StoragePort, StoredValue } from "../../../src/metrics/types.ts"
import type { RecordSink, TelemetryRecord } from "../../../src/telemetry/types.ts"
import { JOB_TOOL } from "../../../src/permissions.ts"
import { ASSESS_MARKER, assessmentRubric, METRICS_MARKER, metricsRelay } from "../../../src/metrics/messages.ts"

type Context = Pick<Plugin.Context, "tool" | "command" | "session" | "model" | "storage" | "event">

const USAGE = "Usage: /metrics | /metrics job <n> | /metrics session [id] | /metrics debug [n]"

const RELAY_PREFIX = `${METRICS_MARKER}\n${metricsRelay()}\n\n`
const ASSESS_USAGE = "Usage: /self-assessment | /self-assessment job <n> | /self-assessment session [id]"

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

// ---- Fakes --------------------------------------------------------------------------------------------------

/** In-memory storage with operation counters, optionally failing every operation. */
class FakeStorage {
  readonly data = new Map<string, StoredValue>()
  throwAll = false
  ops = { get: 0, set: 0, remove: 0, scan: 0 }

  resetOps(): void {
    this.ops = { get: 0, set: 0, remove: 0, scan: 0 }
  }

  async get(key: string): Promise<StoredValue | undefined> {
    this.ops.get += 1
    if (this.throwAll) throw new Error("storage get failed")
    await Promise.resolve()
    return this.data.get(key)
  }

  async set(key: string, value: StoredValue): Promise<void> {
    this.ops.set += 1
    if (this.throwAll) throw new Error("storage set failed")
    await Promise.resolve()
    this.data.set(key, value)
  }

  async remove(key: string): Promise<void> {
    this.ops.remove += 1
    if (this.throwAll) throw new Error("storage remove failed")
    await Promise.resolve()
    this.data.delete(key)
  }

  async scan(options: {
    readonly prefix: string
    readonly after?: string
    readonly limit?: number
  }): Promise<{ readonly entries: readonly StorageEntry[]; readonly next?: string }> {
    this.ops.scan += 1
    if (this.throwAll) throw new Error("storage scan failed")
    await Promise.resolve()
    const keys = [...this.data.keys()]
      .filter((key) => key.startsWith(options.prefix))
      .filter((key) => options.after === undefined || key > options.after)
      .sort()
    const limit = options.limit ?? keys.length
    const page = keys.slice(0, limit)
    const entries = page.map((key) => ({ key, value: this.data.get(key) as StoredValue }))
    if (keys.length > page.length && page.length > 0) return { entries, next: page[page.length - 1] }
    return { entries }
  }
}

/** A real job store over the same map, used to read back what the plugin wrote. */
function portOver(storage: FakeStorage): StoragePort {
  return {
    get: (key) => storage.get(key),
    set: (key, value) => storage.set(key, value),
    remove: (key) => storage.remove(key),
    scan: (options) => storage.scan(options),
  }
}

interface Registration {
  disposed: boolean
  dispose(): Promise<void>
}

interface EditorDomain {
  readonly transform: (callback: (editor: { add: (definition: unknown) => void }) => void) => Promise<Registration>
  readonly added: unknown[]
  readonly registrations: readonly Registration[]
}

function makeEditorDomain(): EditorDomain {
  const added: unknown[] = []
  const registrations: Registration[] = []
  return {
    added,
    registrations,
    async transform(callback) {
      callback({ add: (definition) => added.push(definition) })
      const registration: Registration = {
        disposed: false,
        async dispose() {
          registration.disposed = true
        },
      }
      registrations.push(registration)
      return registration
    },
  }
}

function abortPromise(signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve()
  return new Promise<void>((resolve) => {
    signal.addEventListener("abort", () => resolve(), { once: true })
  })
}

interface FakeEvent {
  readonly subscribeCount: number
  readonly signals: readonly AbortSignal[]
  subscribe(options?: { readonly types?: readonly string[]; readonly signal?: AbortSignal }): AsyncIterable<unknown>
}

function makeEvent(): FakeEvent {
  const signals: AbortSignal[] = []
  let subscribeCount = 0
  return {
    get subscribeCount(): number {
      return subscribeCount
    },
    signals,
    subscribe(options) {
      subscribeCount += 1
      const signal = options?.signal
      if (signal !== undefined) signals.push(signal)
      async function* iterate(): AsyncGenerator<unknown> {
        if (signal !== undefined) await abortPromise(signal)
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

interface FakeSession {
  readonly recorded: SyntheticInput[]
  synthetic: (input: SyntheticInput) => Promise<unknown>
  list: (input: unknown) => Promise<unknown>
  context: (input: unknown) => Promise<unknown>
  get: (input: { sessionID: string }) => Promise<unknown>
}

function makeSession(): FakeSession {
  const recorded: SyntheticInput[] = []
  return {
    recorded,
    synthetic: async (input) => {
      recorded.push(input)
      return {}
    },
    list: async () => ({ data: [], cursor: {} }),
    context: async () => [],
    get: async (input) => ({ id: input.sessionID, time: { created: 0 } }),
  }
}

interface Harness {
  readonly storage: FakeStorage
  readonly tool: EditorDomain
  readonly command: EditorDomain
  readonly session: FakeSession
  readonly event: FakeEvent
  readonly ctx: Context
}

function buildHarness(options: { readonly storage?: FakeStorage; readonly session?: FakeSession; readonly event?: FakeEvent } = {}): Harness {
  const storage = options.storage ?? new FakeStorage()
  const tool = makeEditorDomain()
  const command = makeEditorDomain()
  const session = options.session ?? makeSession()
  const event = options.event ?? makeEvent()
  const ctx = {
    tool: { transform: tool.transform },
    command: { transform: command.transform },
    session,
    model: { list: async () => ({ data: [] }) },
    storage,
    event,
  } as unknown as Context
  return { storage, tool, command, session, event, ctx }
}

async function setup(options: {
  readonly storage?: FakeStorage
  readonly session?: FakeSession
  readonly event?: FakeEvent
  readonly register?: RegisterOptions
} = {}): Promise<Harness & { readonly dispose: () => Promise<void> }> {
  const harness = buildHarness(options)
  const registration = await registerMetrics(harness.ctx, options.register)
  await flush()
  return { ...harness, dispose: registration.dispose }
}

function addedTool(domain: EditorDomain): Record<string, any> {
  const tool = domain.added.find((definition) => (definition as { name?: unknown }).name === JOB_TOOL)
  assert.ok(tool !== undefined, `tool ${JOB_TOOL} was not registered`)
  return tool as Record<string, any>
}

function addedCommand(domain: EditorDomain): Record<string, any> {
  const command = domain.added.find((definition) => (definition as { name?: unknown }).name === "metrics")
  assert.ok(command !== undefined, "command metrics was not registered")
  return command as Record<string, any>
}

function addedAssessCommand(domain: EditorDomain): Record<string, any> {
  const command = domain.added.find((definition) => (definition as { name?: unknown }).name === "self-assessment")
  assert.ok(command !== undefined, "command self-assessment was not registered")
  return command as Record<string, any>
}

// ---- Tool registration --------------------------------------------------------------------------------------

test("the job tool is registered with the expected name, permission and JSON schema", async () => {
  const h = await setup()
  try {
    const tool = addedTool(h.tool)
    assert.equal(tool.name, JOB_TOOL)
    assert.equal(tool.options.permission, JOB_TOOL)
    assert.equal(tool.input.type, "object")
    assert.deepEqual(tool.input.required, ["action"])
    assert.deepEqual(tool.input.properties.action.enum, ["start", "end"])
    assert.equal(tool.input.additionalProperties, false)
    assert.equal(typeof tool.execute, "function")
  } finally {
    await h.dispose()
  }
})

test("the tool start and end create and close a job, silently", async () => {
  const h = await setup()
  try {
    const tool = addedTool(h.tool)
    const started = await tool.execute({ action: "start", label: "alpha" }, { sessionID: "ses_a" })
    assert.equal(started.content, "")

    const probe = createJobs(portOver(h.storage), { now: () => Date.now() })
    const open = await probe.latest("ses_a")
    assert.ok(open !== undefined)
    assert.equal(open.status, "open")
    assert.equal(open.label, "alpha")

    const ended = await tool.execute({ action: "end" }, { sessionID: "ses_a" })
    assert.equal(ended.content, "")
    const closed = await probe.latest("ses_a")
    assert.equal(closed?.status, "closed")
  } finally {
    await h.dispose()
  }
})

test("an invalid action does not touch storage and never throws", async () => {
  const h = await setup()
  try {
    const tool = addedTool(h.tool)
    h.storage.resetOps()
    const result = await tool.execute({ action: "nope" }, { sessionID: "ses_a" })
    assert.equal(result.content, "invalid action")
    await assert.doesNotReject(() => tool.execute(null, { sessionID: "ses_a" }))
    assert.deepEqual(h.storage.ops, { get: 0, set: 0, remove: 0, scan: 0 })
  } finally {
    await h.dispose()
  }
})

test("a throwing storage never throws out of the tool", async () => {
  const storage = new FakeStorage()
  storage.throwAll = true
  const h = await setup({ storage })
  try {
    const tool = addedTool(h.tool)
    const result = await tool.execute({ action: "start" }, { sessionID: "ses_a" })
    assert.equal(result.content, "")
  } finally {
    await h.dispose()
  }
})

// ---- Command registration -----------------------------------------------------------------------------------

test("the metrics command is registered", async () => {
  const h = await setup()
  try {
    const command = addedCommand(h.command)
    assert.equal(command.name, "metrics")
    assert.match(command.description, /\/metrics job <n>/)
    assert.equal(typeof command.execute, "function")
  } finally {
    await h.dispose()
  }
})

test("the self-assessment command is registered", async () => {
  const h = await setup()
  try {
    const command = addedAssessCommand(h.command)
    assert.equal(command.name, "self-assessment")
    assert.match(command.description, /\/self-assessment job <n>/)
    assert.equal(typeof command.execute, "function")
  } finally {
    await h.dispose()
  }
})

test("self-assessment delivers the marker, rubric and facts for an accepted argument", async () => {
  const h = await setup()
  try {
    await createJobs(portOver(h.storage), { now: () => Date.now() }).start("ses_a")
    const command = addedAssessCommand(h.command)
    await command.execute({ sessionID: "ses_a", prompt: { text: "" }, delivery: "steer" })
    assert.equal(h.session.recorded.length, 1)
    const message = h.session.recorded[0]
    assert.ok(message.text.startsWith(`${ASSESS_MARKER}\n`), message.text)
    assert.ok(message.text.includes(assessmentRubric()), message.text)
    assert.ok(message.text.includes("**Dispatches**"), message.text)
    assert.equal(message.description, "self-assessment")
    assert.equal(message.resume, true)
    assert.equal(message.delivery, "steer")
    assert.equal(message.sessionID, "ses_a")
  } finally {
    await h.dispose()
  }
})

test("a bad self-assessment argument delivers the usage message through the relay, without the assessment marker", async () => {
  const h = await setup()
  try {
    const command = addedAssessCommand(h.command)
    await command.execute({ sessionID: "ses_a", prompt: { text: "bogus" }, delivery: "queue" })
    assert.equal(h.session.recorded.length, 1)
    const text = h.session.recorded[0].text
    assert.equal(text, `${RELAY_PREFIX}${ASSESS_USAGE}`)
    assert.ok(!text.startsWith(ASSESS_MARKER), text)
  } finally {
    await h.dispose()
  }
})

test("a throwing synthetic delivery does not throw out of self-assessment", async () => {
  const base = makeSession()
  const throwing = {
    ...base,
    synthetic: async () => {
      throw new Error("delivery failed")
    },
  } as unknown as FakeSession
  const h = await setup({ session: throwing })
  try {
    const command = addedAssessCommand(h.command)
    await assert.doesNotReject(() => command.execute({ sessionID: "ses_a", prompt: { text: "" }, delivery: "queue" }))
  } finally {
    await h.dispose()
  }
})

test("the command delivers one marked message for every accepted argument", async () => {
  for (const text of ["", "/metrics job 1", "session"]) {
    const h = await setup()
    try {
      if (text === "/metrics job 1") {
        await createJobs(portOver(h.storage), { now: () => Date.now() }).start("ses_a")
      }
      const command = addedCommand(h.command)
      await command.execute({ sessionID: "ses_a", prompt: { text }, delivery: "steer" })
      assert.equal(h.session.recorded.length, 1, `text: ${JSON.stringify(text)}`)
      const message = h.session.recorded[0]
      assert.ok(message.text.startsWith(`${METRICS_MARKER}\n${metricsRelay()}\n\n`), message.text)
      assert.equal(message.description, "metrics")
      assert.equal(message.resume, true)
      assert.equal(message.delivery, "steer")
      assert.equal(message.sessionID, "ses_a")
    } finally {
      await h.dispose()
    }
  }
})

test("a bad argument delivers the usage message through the relay", async () => {
  const h = await setup()
  try {
    const command = addedCommand(h.command)
    await command.execute({ sessionID: "ses_a", prompt: { text: "bogus" }, delivery: "queue" })
    assert.equal(h.session.recorded.length, 1)
    assert.equal(h.session.recorded[0].text, `${RELAY_PREFIX}${USAGE}`)
  } finally {
    await h.dispose()
  }
})

test("an undefined delivery becomes queue", async () => {
  const h = await setup()
  try {
    const command = addedCommand(h.command)
    await command.execute({ sessionID: "ses_a", prompt: { text: "" }, delivery: undefined })
    assert.equal(h.session.recorded.length, 1)
    assert.equal(h.session.recorded[0].delivery, "queue")
  } finally {
    await h.dispose()
  }
})

test("a throwing synthetic delivery does not throw out of execute", async () => {
  const base = makeSession()
  const throwing = {
    ...base,
    synthetic: async () => {
      throw new Error("delivery failed")
    },
  } as unknown as FakeSession
  const h = await setup({ session: throwing })
  try {
    const command = addedCommand(h.command)
    await assert.doesNotReject(() => command.execute({ sessionID: "ses_a", prompt: { text: "" }, delivery: "queue" }))
  } finally {
    await h.dispose()
  }
})

test("a report error becomes a single Metrics could not be computed line", async () => {
  const session = makeSession()
  session.list = async () => {
    throw new Error("boom\nsecond line")
  }
  const h = await setup({ session })
  try {
    await createJobs(portOver(h.storage), { now: () => Date.now() }).start("ses_a")
    const command = addedCommand(h.command)
    await command.execute({ sessionID: "ses_a", prompt: { text: "/metrics job 1" }, delivery: "queue" })
    assert.equal(h.session.recorded.length, 1)
    const text = h.session.recorded[0].text
    assert.ok(text.startsWith(RELAY_PREFIX), text)
    const body = text.slice(RELAY_PREFIX.length)
    assert.ok(body.startsWith("Metrics could not be computed: "), body)
    assert.ok(body.includes("boom second line"), body)
    assert.equal(body.split("\n").length, 1)
  } finally {
    await h.dispose()
  }
})

// ---- Debug telemetry wiring ---------------------------------------------------------------------------------

const DEBUG_EMPTY = "No debug records. Enable the telemetry option to collect them."

const failureRecord: TelemetryRecord = {
  kind: "failure",
  at: 0,
  seq: 0,
  sessionID: "s",
  phase: "execution",
  errorClass: "provider",
}

/** A fake sink over fixed records that records the limits it was asked for. */
function makeSink(records: readonly TelemetryRecord[], options: { readonly reject?: boolean } = {}) {
  const calls: Array<number | undefined> = []
  const sink: RecordSink = {
    write() {
      // Records come from the test, not the plugin.
    },
    async read(limit?: number): Promise<readonly TelemetryRecord[]> {
      calls.push(limit)
      if (options.reject === true) throw new Error("sink read failed")
      return records
    },
  }
  return { sink, calls }
}

test("/metrics debug renders the records supplied by the telemetry sink", async () => {
  const { sink, calls } = makeSink([failureRecord])
  const h = await setup({ register: { telemetry: { sink } } })
  try {
    const command = addedCommand(h.command)
    await command.execute({ sessionID: "ses_a", prompt: { text: "/metrics debug" }, delivery: "queue" })
    assert.equal(h.session.recorded.length, 1)
    const text = h.session.recorded[0].text
    assert.ok(text.startsWith(`${METRICS_MARKER}\n${metricsRelay()}\n\n`), text)
    assert.ok(text.includes("**debug log** · 1 record(s)"), text)
    assert.ok(text.includes("00:00:00 #0 failure sessionID=s phase=execution errorClass=provider"), text)
    assert.deepEqual(calls, [20])
  } finally {
    await h.dispose()
  }
})

test("/metrics debug N asks the sink for N records", async () => {
  const { sink, calls } = makeSink([])
  const h = await setup({ register: { telemetry: { sink } } })
  try {
    const command = addedCommand(h.command)
    await command.execute({ sessionID: "ses_a", prompt: { text: "/metrics debug 2" }, delivery: "queue" })
    assert.deepEqual(calls, [2])
  } finally {
    await h.dispose()
  }
})

test("an empty telemetry sink yields the debug empty-state text", async () => {
  const { sink } = makeSink([])
  const h = await setup({ register: { telemetry: { sink } } })
  try {
    const command = addedCommand(h.command)
    await command.execute({ sessionID: "ses_a", prompt: { text: "/metrics debug" }, delivery: "queue" })
    assert.equal(h.session.recorded[0].text, `${METRICS_MARKER}\n${metricsRelay()}\n\n${DEBUG_EMPTY}`)
  } finally {
    await h.dispose()
  }
})

test("without the telemetry option /metrics debug shows the empty-state text", async () => {
  const h = await setup()
  try {
    const command = addedCommand(h.command)
    await command.execute({ sessionID: "ses_a", prompt: { text: "/metrics debug" }, delivery: "queue" })
    assert.equal(h.session.recorded[0].text, `${METRICS_MARKER}\n${metricsRelay()}\n\n${DEBUG_EMPTY}`)
  } finally {
    await h.dispose()
  }
})

test("opts.debug wins over the telemetry sink", async () => {
  const { sink, calls } = makeSink([failureRecord])
  const h = await setup({ register: { debug: async () => "from debug", telemetry: { sink } } })
  try {
    const command = addedCommand(h.command)
    await command.execute({ sessionID: "ses_a", prompt: { text: "/metrics debug" }, delivery: "queue" })
    assert.equal(h.session.recorded[0].text, `${METRICS_MARKER}\n${metricsRelay()}\n\nfrom debug`)
    assert.deepEqual(calls, [])
  } finally {
    await h.dispose()
  }
})

test("a telemetry sink whose read rejects becomes the one-line error message", async () => {
  const { sink } = makeSink([], { reject: true })
  const h = await setup({ register: { telemetry: { sink } } })
  try {
    const command = addedCommand(h.command)
    await assert.doesNotReject(() =>
      command.execute({ sessionID: "ses_a", prompt: { text: "/metrics debug" }, delivery: "queue" }),
    )
    assert.equal(h.session.recorded.length, 1)
    const text = h.session.recorded[0].text
    assert.ok(text.startsWith(RELAY_PREFIX), text)
    const body = text.slice(RELAY_PREFIX.length)
    assert.ok(body.startsWith("Metrics could not be computed: "), body)
    assert.ok(body.includes("sink read failed"), body)
    assert.equal(body.split("\n").length, 1)
  } finally {
    await h.dispose()
  }
})

// ---- Background work and disposal ---------------------------------------------------------------------------
test("dispose aborts the watcher and disposes every registration", async () => {
  const h = await setup()
  // Both commands (metrics and self-assessment) have their own transform registration.
  assert.equal(h.command.registrations.length, 2)
  const command = addedCommand(h.command)
  await command.execute({ sessionID: "ses_a", prompt: { text: "" }, delivery: "queue" })

  assert.equal(h.event.subscribeCount, 1)
  const signal = h.event.signals[0]
  assert.equal(signal.aborted, false)

  await h.dispose()

  assert.equal(signal.aborted, true)
  for (const registration of [...h.tool.registrations, ...h.command.registrations]) {
    assert.equal(registration.disposed, true)
  }
  // Idempotent.
  await h.dispose()
})

test("prune runs at start and removes markers of missing sessions", async () => {
  const storage = new FakeStorage()
  const seeded = createJobs(portOver(storage), { now: () => 1000 })
  await seeded.start("ses_gone")

  const session = makeSession()
  session.get = async (input) => {
    if (input.sessionID === "ses_gone") {
      throw Object.assign(new Error("session not found"), { code: "not_found" })
    }
    return { id: input.sessionID, time: { created: 0 } }
  }

  const h = await setup({ storage, session })
  try {
    assert.deepEqual(await seeded.list("ses_gone"), [])
  } finally {
    await h.dispose()
  }
})
