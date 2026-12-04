import { test } from "node:test"
import assert from "node:assert/strict"
import type { Plugin } from "@opencode/plugin"
import {
  collectSetup,
  fromFailure,
  fromPermissionAsked,
  watchTelemetry,
} from "../../../src/telemetry/collect.ts"
import { createRingSink } from "../../../src/telemetry/log.ts"
import { renderDebug } from "../../../src/telemetry/render.ts"
import type { StoragePort, StoredValue } from "../../../src/metrics/types.ts"
import type { NewTelemetryRecord, RecordSink } from "../../../src/telemetry/types.ts"

// ---- Type-level assertion -----------------------------------------------------------------------------------

// `watchTelemetry` must accept the real `ctx.event` port.
const _check: (
  e: Plugin.Context["event"],
  s: RecordSink,
  sig: AbortSignal,
  d?: { sleep?: (ms: number, signal: AbortSignal) => Promise<void> },
) => Promise<void> = watchTelemetry

// ---- Helpers ------------------------------------------------------------------------------------------------

function event(type: string, data: unknown, created = 1): unknown {
  return { id: `evt-${created}-${type}`, created, type, data }
}

function abortPromise(signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve()
  return new Promise<void>((resolve) => {
    signal.addEventListener("abort", () => resolve(), { once: true })
  })
}

interface FakeScript {
  readonly events?: readonly unknown[]
  readonly idle?: boolean
  readonly throwSync?: boolean
  readonly throwAfter?: boolean
}

interface FakePort {
  readonly subscribeCount: number
  subscribe(options?: { readonly types?: readonly string[]; readonly signal?: AbortSignal }): AsyncIterable<unknown>
}

function makeEventPort(scripts: readonly FakeScript[]): FakePort {
  let subscribeCount = 0
  return {
    get subscribeCount(): number {
      return subscribeCount
    },
    subscribe(options?: { readonly types?: readonly string[]; readonly signal?: AbortSignal }): AsyncIterable<unknown> {
      const script = scripts[Math.min(subscribeCount, scripts.length - 1)]
      const signal = options?.signal
      subscribeCount += 1
      if (script?.throwSync === true) throw new Error("subscribe failed")
      async function* iterate(): AsyncGenerator<unknown> {
        for (const ev of script?.events ?? []) {
          if (signal?.aborted === true) return
          yield ev
        }
        if (script?.throwAfter === true) throw new Error("stream failed")
        if (script?.idle === true && signal !== undefined) await abortPromise(signal)
      }
      return iterate()
    },
  }
}

function makeSink(throwOn: (n: number) => boolean = () => false): { sink: RecordSink; records: NewTelemetryRecord[]; writes: number } {
  const records: NewTelemetryRecord[] = []
  let writes = 0
  const sink: RecordSink = {
    write(record) {
      writes += 1
      if (throwOn(writes)) throw new Error("sink write failed")
      records.push(record)
    },
    read() {
      return Promise.resolve([])
    },
  }
  return {
    sink,
    records,
    get writes() {
      return writes
    },
  }
}

function makeDeps(controller: AbortController, sleeps: number[], abortAfter: number) {
  return {
    sleep: async (ms: number): Promise<void> => {
      sleeps.push(ms)
      if (sleeps.length >= abortAfter) controller.abort()
    },
  }
}

// ---- collectSetup -------------------------------------------------------------------------------------------

test("collectSetup keeps only option keys and never their values", () => {
  const record = collectSetup({
    buildId: "build-1",
    version: "1.2.3",
    optionErrors: [
      'models.low: "secret/model" is not in provider/model form',
      'orchestratorRemote.write must be "ask" or "deny" (never "allow": ...)',
      'unknown option "x" (valid options: models, telemetry)',
      'models.high: "SECRET-MODEL/abc" has an empty or malformed #variant',
    ],
    unknownModels: ["acme/known-id"],
    rules: { low: 1, medium: 2, high: 3 },
  })

  assert.equal(record.kind, "setup")
  if (record.kind !== "setup") return
  assert.deepEqual(record.optionErrors, ["models.low", "orchestratorRemote.write", "unknown option", "models.high"])
  assert.deepEqual(record.unknownModels, ["acme/known-id"])
  assert.deepEqual(record.rules, { low: 1, medium: 2, high: 3 })

  const serialized = JSON.stringify(record)
  for (const marker of ["secret/model", "SECRET-MODEL", "valid options", '"x"']) {
    assert.ok(!serialized.includes(marker), `record must not contain ${marker}`)
  }
})

test("collectSetup keeps at most 20 option keys", () => {
  const messages = Array.from({ length: 25 }, (_, i) => `models.slot${i}: "value-${i}" is not valid`)
  const record = collectSetup({
    buildId: "b",
    version: "v",
    optionErrors: messages,
    unknownModels: [],
    rules: { low: 1, medium: 2, high: 3 },
  })
  assert.equal(record.kind, "setup")
  if (record.kind !== "setup") return
  assert.equal(record.optionErrors.length, 20)
  assert.equal(record.optionErrors[0], "models.slot0")
  assert.equal(record.optionErrors[19], "models.slot19")
  const serialized = JSON.stringify(record)
  for (const marker of ["value-0", "value-19", "value-24"]) {
    assert.ok(!serialized.includes(marker), `record must not contain ${marker}`)
  }
})

// ---- fromPermissionAsked ------------------------------------------------------------------------------------

test("fromPermissionAsked maps every built-in action class", () => {
  const mapping: Array<[string, string]> = [
    ["shell", "shell"],
    ["read", "read"],
    ["edit", "edit"],
    ["webfetch", "web"],
    ["websearch", "web"],
    ["subagent", "subagent"],
    ["complexity_job", "job-tool"],
    ["something-else", "other"],
  ]
  for (const [action, expected] of mapping) {
    const record = fromPermissionAsked({ sessionID: "s", action, effect: "ask" })
    assert.equal(record.kind, "permission")
    if (record.kind !== "permission") return
    assert.equal(record.ruleClass, expected, `action ${action}`)
  }
})

test("fromPermissionAsked carries the effect", () => {
  const record = fromPermissionAsked({ sessionID: "s", action: "shell", effect: "deny" })
  assert.equal(record.kind, "permission")
  if (record.kind !== "permission") return
  assert.equal(record.ruleClass, "shell")
  assert.equal(record.effect, "deny")
})

test("fromPermissionAsked never records resources", () => {
  const input = {
    sessionID: "s",
    action: "shell",
    effect: "ask",
    resources: ["/etc/SECRET-RESOURCE"],
  } as unknown as Parameters<typeof fromPermissionAsked>[0]
  const record = fromPermissionAsked(input)
  assert.ok(!("resources" in record))
  assert.ok(!JSON.stringify(record).includes("SECRET-RESOURCE"))
})

test("a shell ask stores only the first word of the command as program", () => {
  const record = fromPermissionAsked({
    sessionID: "s",
    action: "shell",
    effect: "ask",
    resources: ["npm install --token=SECRETMARKER"],
  })
  assert.equal(record.kind, "permission")
  if (record.kind !== "permission") return
  assert.equal(record.program, "npm")
  const serialized = JSON.stringify(record)
  for (const marker of ["SECRETMARKER", "install", "--token"]) {
    assert.ok(!serialized.includes(marker), `must not store ${marker}: ${serialized}`)
  }
})

test("a shell ask normalises a program that is not a plain name to other", () => {
  const cases: Array<[string, string]> = [
    ["/usr/bin/curl x", "other"],
    ["FOO=bar ls", "other"],
    ["we/ird arg", "other"],
    ["a".repeat(33), "other"],
    ["a;b c", "other"],
    ["", "other"],
    ["   ", "other"],
  ]
  for (const [command, expected] of cases) {
    const record = fromPermissionAsked({ sessionID: "s", action: "shell", effect: "ask", resources: [command] })
    assert.equal(record.kind, "permission")
    if (record.kind !== "permission") return
    assert.equal(record.program, expected, `command ${JSON.stringify(command)}`)
  }
})

test("a shell ask with no command stores other", () => {
  const record = fromPermissionAsked({ sessionID: "s", action: "shell", effect: "ask" })
  assert.equal(record.kind, "permission")
  if (record.kind !== "permission") return
  assert.equal(record.program, "other")
})

test("non-shell actions carry neither program nor tier", () => {
  for (const action of ["read", "edit", "webfetch", "websearch", "subagent", "complexity_job", "other"]) {
    const record = fromPermissionAsked({ sessionID: "s", agent: "complexity-high", action, effect: "ask", resources: ["npm install"] })
    assert.equal(record.kind, "permission")
    if (record.kind !== "permission") return
    assert.ok(!("program" in record), `${action} must not have program`)
    assert.ok(!("tier" in record), `${action} must not have tier`)
  }
})

test("a shell ask derives the tier from the agent when known", () => {
  const mapping: Array<[string, "low" | "medium" | "high"]> = [
    ["complexity-low", "low"],
    ["complexity-medium", "medium"],
    ["complexity-high", "high"],
    ["tier-low", "low"],
  ]
  for (const [agent, tier] of mapping) {
    const record = fromPermissionAsked({ sessionID: "s", agent, action: "shell", effect: "ask", resources: ["npm test"] })
    assert.equal(record.kind, "permission")
    if (record.kind !== "permission") return
    assert.equal(record.tier, tier, `agent ${agent}`)
  }
})

test("a shell ask omits the tier when the agent is absent or not a worker", () => {
  for (const agent of [undefined, "build", "complexity-bogus"]) {
    const record = fromPermissionAsked({ sessionID: "s", agent, action: "shell", effect: "ask", resources: ["npm test"] })
    assert.equal(record.kind, "permission")
    if (record.kind !== "permission") return
    assert.ok(!("tier" in record), `agent ${String(agent)} must not have tier`)
  }
})

// ---- fromFailure --------------------------------------------------------------------------------------------

test("fromFailure maps the error type and optional status/attempt", () => {
  const record = fromFailure({
    sessionID: "s",
    phase: "retry",
    error: { type: "ProviderError", status: 429 },
    attempt: 2,
  })
  assert.deepEqual(record, {
    kind: "failure",
    sessionID: "s",
    phase: "retry",
    errorClass: "ProviderError",
    status: 429,
    attempt: 2,
  })
})

test("fromFailure truncates the error class to 60 characters", () => {
  const type = "x".repeat(100)
  const record = fromFailure({ sessionID: "s", phase: "step", error: { type } })
  assert.equal(record.kind, "failure")
  if (record.kind !== "failure") return
  assert.equal(record.errorClass.length, 60)
})

test("fromFailure falls back to unknown and drops odd status/attempt values", () => {
  const cases: Array<{ type?: unknown; status?: unknown } | undefined> = [
    undefined,
    {},
    { type: 42, status: "500" },
    { type: null, status: Number.NaN },
    { type: {}, status: Number.POSITIVE_INFINITY },
  ]
  for (const error of cases) {
    const record = fromFailure({ sessionID: "s", phase: "execution", error, attempt: Number.NaN })
    assert.equal(record.kind, "failure")
    if (record.kind !== "failure") return
    assert.equal(record.errorClass, "unknown")
    assert.ok(!("status" in record))
    assert.ok(!("attempt" in record))
  }
})

// ---- watchTelemetry -----------------------------------------------------------------------------------------

test("watchTelemetry is assignable to the real event port type", () => {
  assert.equal(typeof _check, "function")
})

test("watchTelemetry writes one record of the right kind for each of the four events", async () => {
  const controller = new AbortController()
  const { sink, records } = makeSink()
  const sleeps: number[] = []
  const port = makeEventPort([
    {
      events: [
        event("permission.asked", { sessionID: "s1", action: "shell", resources: ["/x/SECRET"] }, 1),
        event("session.step.failed", { sessionID: "s2", error: { type: "ProviderError", message: "SECRET" } }, 2),
        event("session.retry.scheduled", { sessionID: "s3", attempt: 2, error: { type: "RateLimit", status: 429 } }, 3),
        event("session.execution.failed", { sessionID: "s4", error: { type: "Unknown", status: 500 } }, 4),
      ],
    },
  ])

  await watchTelemetry(
    port as unknown as Plugin.Context["event"],
    sink,
    controller.signal,
    makeDeps(controller, sleeps, 1),
  )

  assert.equal(records.length, 4)
  assert.deepEqual(
    records.map((r) => r.kind),
    ["permission", "failure", "failure", "failure"],
  )
  const [permission, step, retry, execution] = records
  assert.equal(permission.kind, "permission")
  if (permission.kind === "permission") {
    assert.equal(permission.ruleClass, "shell")
    assert.equal(permission.effect, "ask")
  }
  assert.equal(step.kind, "failure")
  if (step.kind === "failure") assert.equal(step.phase, "step")
  assert.equal(retry.kind, "failure")
  if (retry.kind === "failure") {
    assert.equal(retry.phase, "retry")
    assert.equal(retry.attempt, 2)
    assert.equal(retry.status, 429)
  }
  assert.equal(execution.kind, "failure")
  if (execution.kind === "failure") {
    assert.equal(execution.phase, "execution")
    assert.equal(execution.status, 500)
  }
  assert.ok(!JSON.stringify(records).includes("SECRET"))
})

test("watchTelemetry skips malformed and unrelated events", async () => {
  const controller = new AbortController()
  const { sink, records } = makeSink()
  const sleeps: number[] = []
  const port = makeEventPort([
    {
      events: [
        event("permission.asked", null, 1),
        event("permission.asked", "not-an-object", 2),
        event("permission.asked", { action: "shell" }, 3), // no sessionID
        event("permission.asked", { sessionID: "s", action: 5 }, 4), // bad action
        event("session.step.failed", { sessionID: 7, error: { type: "E" } }, 5),
        event("session.created", { sessionID: "s" }, 6), // unrelated type
        event("session.retry.scheduled", { sessionID: "s", attempt: 1, error: { type: "E" } }, 7), // valid
      ],
    },
  ])

  await watchTelemetry(
    port as unknown as Plugin.Context["event"],
    sink,
    controller.signal,
    makeDeps(controller, sleeps, 1),
  )

  assert.equal(records.length, 1)
  assert.equal(records[0].kind, "failure")
})

test("watchTelemetry resubscribes with exponential backoff and stops on abort", async () => {
  const controller = new AbortController()
  const { sink } = makeSink()
  const sleeps: number[] = []
  const scripts: FakeScript[] = Array.from({ length: 8 }, () => ({ events: [] }))
  const port = makeEventPort(scripts)

  await watchTelemetry(
    port as unknown as Plugin.Context["event"],
    sink,
    controller.signal,
    makeDeps(controller, sleeps, 8),
  )

  assert.equal(port.subscribeCount, 8)
  assert.deepEqual(sleeps, [500, 1000, 2000, 4000, 8000, 16000, 30000, 30000])
})

test("watchTelemetry resets the backoff after a productive subscription", async () => {
  const controller = new AbortController()
  const { sink } = makeSink()
  const sleeps: number[] = []
  const port = makeEventPort([
    { events: [] },
    { events: [] },
    { events: [event("session.execution.failed", { sessionID: "s", error: { type: "E" } })] },
    { events: [] },
  ])

  await watchTelemetry(
    port as unknown as Plugin.Context["event"],
    sink,
    controller.signal,
    makeDeps(controller, sleeps, 4),
  )

  assert.equal(port.subscribeCount, 4)
  assert.deepEqual(sleeps, [500, 1000, 500, 1000])
})

test("watchTelemetry stops on abort while the stream is idle and does not sleep", async () => {
  const controller = new AbortController()
  const { sink } = makeSink()
  let idleReached: () => void = () => {}
  const idle = new Promise<void>((resolve) => {
    idleReached = resolve
  })
  const port: FakePort = {
    subscribeCount: 1,
    subscribe(options?: { readonly signal?: AbortSignal }): AsyncIterable<unknown> {
      const signal = options?.signal
      return (async function* (): AsyncGenerator<unknown> {
        idleReached()
        if (signal !== undefined) await abortPromise(signal)
      })()
    },
  }
  let sleepCalls = 0

  const running = watchTelemetry(port as unknown as Plugin.Context["event"], sink, controller.signal, {
    sleep: async () => {
      sleepCalls += 1
    },
  })
  await idle
  await Promise.resolve()
  controller.abort()
  await running

  assert.equal(sleepCalls, 0)
})

test("a throwing sink.write does not stop watchTelemetry", async () => {
  const controller = new AbortController()
  const { sink, records } = makeSink((n) => n === 1)
  const sleeps: number[] = []
  const port = makeEventPort([
    {
      events: [
        event("session.execution.failed", { sessionID: "a", error: { type: "E1" } }, 1),
        event("session.execution.failed", { sessionID: "b", error: { type: "E2" } }, 2),
      ],
    },
  ])

  await watchTelemetry(
    port as unknown as Plugin.Context["event"],
    sink,
    controller.signal,
    makeDeps(controller, sleeps, 1),
  )

  // The first write threw; the second event was still handled and written.
  assert.equal(records.length, 1)
  assert.equal(records[0].kind, "failure")
  if (records[0].kind === "failure") assert.equal(records[0].sessionID, "b")
})

test("a synchronous subscribe throw is retried with backoff", async () => {
  const controller = new AbortController()
  const { sink } = makeSink()
  const sleeps: number[] = []
  const port = makeEventPort([{ throwSync: true }, { throwSync: true }])

  await watchTelemetry(
    port as unknown as Plugin.Context["event"],
    sink,
    controller.signal,
    makeDeps(controller, sleeps, 2),
  )

  assert.equal(port.subscribeCount, 2)
  assert.deepEqual(sleeps, [500, 1000])
})

// ---- Privacy ------------------------------------------------------------------------------------------------

/** Minimal in-memory StoragePort that also exposes everything it stored, for leak scanning. */
function memoryPort(): StoragePort & { dump(): string } {
  const data = new Map<string, StoredValue>()
  return {
    async get(key) {
      return data.get(key)
    },
    async set(key, value) {
      data.set(key, value)
    },
    async remove(key) {
      data.delete(key)
    },
    async scan(options) {
      const keys = [...data.keys()].filter((key) => key.startsWith(options.prefix)).sort()
      return { entries: keys.map((key) => ({ key, value: data.get(key) as StoredValue })) }
    },
    dump() {
      return JSON.stringify([...data.entries()])
    },
  }
}

test("markers in every field of every record kind, and unlisted fields, never reach storage or the rendered log", async () => {
  const markers = [
    "SECRET-PROMPT-TEXT",
    "SECRET-RESOURCE",
    "SECRET-MESSAGE",
    "SECRET-REPLY",
    "SECRET-EXTRA",
    "SECRET-PROTO",
    "SECRET-CTOR",
    "SECRET-COMMAND-ARGS",
    "SECRET-FIRSTWORD",
  ]
  // Fields no record kind lists. They are attached as own properties (a `__proto__` key via JSON.parse, which
  // creates a real own property instead of setting the prototype).
  const unlisted = JSON.parse(
    '{"replyHead":"SECRET-REPLY","resources":["SECRET-RESOURCE"],"message":"SECRET-MESSAGE",' +
      '"prompt":"SECRET-PROMPT-TEXT","extra":{"deep":"SECRET-EXTRA"},' +
      '"__proto__":{"polluted":"SECRET-PROTO"},"constructor":{"prototype":{"polluted":"SECRET-CTOR"}}}',
  ) as object

  // Allowlisted slots (ids, enums, counts) legitimately hold their values, so they carry no markers here; what
  // must vanish is everything the allowlist does not name, including values the builders reduce to a key/class.
  const records: NewTelemetryRecord[] = [
    // Option error values must be dropped to their key.
    collectSetup({
      buildId: "b",
      version: "v",
      optionErrors: [`models.low: "SECRET-PROMPT-TEXT" is not provider/model`, `unknown option "SECRET-EXTRA"`],
      unknownModels: [],
      rules: { low: 1, medium: 2, high: 3 },
    }),
    // A valid first word survives as `program`, but the arguments (and anything after) are dropped.
    fromPermissionAsked({
      sessionID: "s",
      agent: "complexity-low",
      action: "shell",
      effect: "ask",
      ...(unlisted as object),
      resources: ["npm install --token=SECRET-COMMAND-ARGS"],
    } as Parameters<typeof fromPermissionAsked>[0]),
    // A first word that is not a plain program name is normalised away, marker and all.
    fromPermissionAsked({
      sessionID: "s",
      agent: "complexity-high",
      action: "shell",
      effect: "ask",
      resources: ["SECRET-FIRSTWORD/x arg"],
    } as Parameters<typeof fromPermissionAsked>[0]),
    // Error messages and response bodies must not be kept.
    fromFailure({
      sessionID: "s",
      phase: "step",
      error: { type: "ProviderError", ...({ message: "SECRET-MESSAGE", response: { body: "SECRET-MESSAGE" } } as object) },
    }),
    fromFailure({
      sessionID: "s",
      phase: "retry",
      attempt: 2,
      error: { type: "ProviderError", status: 429, ...(unlisted as object) },
    }),
  ]

  // The builders alone already drop the markers.
  for (const record of records) {
    const serialized = JSON.stringify(record)
    for (const marker of markers) {
      assert.ok(!serialized.includes(marker), `${record.kind} record leaked ${marker}: ${serialized}`)
    }
  }

  // Raw records with the unlisted fields bolted on go straight at the sink, which must re-sanitize: this is the
  // last line of defence if a producer ever forwards an unfiltered event.
  const hostile: unknown[] = [
    { kind: "setup", buildId: "b", version: "v", optionErrors: [], unknownModels: [], rules: { low: 1, medium: 2, high: 3 }, ...unlisted },
    { kind: "permission", sessionID: "s", agent: "a", action: "shell", ruleClass: "shell", effect: "ask", program: "SECRET-FIRSTWORD/x", tier: "low", ...unlisted },
    { kind: "failure", sessionID: "s", phase: "step", errorClass: "ProviderError", status: 500, attempt: 1, ...unlisted },
    // Kinds that no longer exist are dropped whole, whatever they carry.
    { kind: "dispatch", parentID: "SECRET-PROMPT-TEXT", childID: "c", tier: "low", ...unlisted },
    { kind: "outcome", childID: "c", tier: "low", outcome: "escalated", replyHead: "SECRET-REPLY", ...unlisted },
    { kind: "__proto__", ...unlisted },
  ]

  const port = memoryPort()
  const sink = createRingSink(port, { now: () => 1000 }, true, 50)
  for (const record of records) sink.write(record)
  for (const record of hostile) sink.write(record as NewTelemetryRecord)

  const read = await sink.read()
  assert.equal(read.length, records.length + 3, "the three removed/unknown kinds are not stored")
  assert.deepEqual(
    read.map((record) => record.kind).filter((kind) => kind !== "setup" && kind !== "permission" && kind !== "failure"),
    [],
  )

  const rendered = renderDebug(read)
  const stored = port.dump()
  const everything = [stored, JSON.stringify(read), rendered]
  for (const text of everything) {
    for (const marker of markers) assert.ok(!text.includes(marker), `leaked ${marker}: ${text}`)
    for (const field of ["replyHead", "resources", "polluted", "prompt", "extra"]) {
      assert.ok(!text.includes(field), `unlisted field ${field} leaked: ${text}`)
    }
  }
  assert.equal(({} as { polluted?: unknown }).polluted, undefined)
})
