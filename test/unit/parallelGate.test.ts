import { test, type TestContext } from "node:test"
import assert from "node:assert/strict"
import { CAPACITY_RETRIES, capacityWait } from "../../src/backoff.ts"
import type { Config } from "../../src/config.ts"
import { AGENT_IDS } from "../../src/tiers.ts"
import {
  CAPACITY_STOP_MARKER,
  createParallelGate,
  registerParallelGate,
  type GateContext,
  type Sleep,
} from "../../src/parallelGate.ts"

// ---- Fakes --------------------------------------------------------------------------------------------------

/** Lets every queued promise continuation run, without any timer delay. */
const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

const constantRandom = (): number => 0.5

interface PendingSleep {
  readonly ms: number
  readonly signal: AbortSignal
  resolve(): void
}

/** An injected sleep that never waits: each call parks until the test resolves it or its signal aborts. */
function makeParkedSleep(): { sleep: Sleep; waits: number[]; parked: PendingSleep[] } {
  const waits: number[] = []
  const parked: PendingSleep[] = []
  const sleep: Sleep = (ms, signal) => {
    waits.push(ms)
    return new Promise<void>((resolve) => {
      const entry: PendingSleep = { ms, signal, resolve: () => resolve() }
      parked.push(entry)
      if (signal.aborted) resolve()
      else signal.addEventListener("abort", () => resolve(), { once: true })
    })
  }
  return { sleep, waits, parked }
}

/** An injected sleep that returns at once, recording the waits. */
function makeInstantSleep(): { sleep: Sleep; waits: number[] } {
  const waits: number[] = []
  return {
    waits,
    sleep: async (ms) => {
      waits.push(ms)
    },
  }
}

interface FakeEvent {
  readonly type: string
  readonly data: unknown
}

/** The event domain: each subscribe call is a stream the test feeds with `emit` and closes with `end`. */
function makeEventDomain() {
  interface Stream {
    readonly types: readonly string[] | undefined
    readonly signal: AbortSignal | undefined
    readonly items: FakeEvent[]
    done: boolean
    wake?: () => void
  }
  const streams: Stream[] = []
  const current = (): Stream => {
    const stream = streams[streams.length - 1]
    assert.ok(stream, "no active subscription")
    return stream
  }
  return {
    streams,
    subscribe(options?: { readonly types?: readonly string[]; readonly signal?: AbortSignal }): AsyncIterable<FakeEvent> {
      const stream: Stream = { types: options?.types, signal: options?.signal, items: [], done: options?.signal?.aborted === true }
      streams.push(stream)
      options?.signal?.addEventListener(
        "abort",
        () => {
          stream.done = true
          stream.wake?.()
        },
        { once: true },
      )
      async function* iterate(): AsyncGenerator<FakeEvent> {
        while (true) {
          const next = stream.items.shift()
          if (next !== undefined) {
            yield next
            continue
          }
          if (stream.done) return
          await new Promise<void>((resolve) => {
            stream.wake = resolve
          })
        }
      }
      return iterate()
    },
    emit(type: string, data: unknown): void {
      const stream = current()
      stream.items.push({ type, data })
      stream.wake?.()
    },
    end(): void {
      const stream = current()
      stream.done = true
      stream.wake?.()
    },
  }
}

type Tool = Record<string, unknown> & { execute?: unknown }

interface HarnessOptions {
  readonly maxParallel?: unknown
  readonly backoff?: Partial<Record<"low" | "medium" | "high", number>>
  /** `absent`: the tool is not registered. `noExecute`: it has no execute function. */
  readonly tool?: "absent" | "noExecute"
  /** `throws`: `session.hook` rejects, as on an older host. */
  readonly hook?: "throws"
  readonly sleep?: Sleep
}

interface Call {
  readonly input: Record<string, unknown>
  readonly context: Record<string, unknown>
}

async function makeHarness(options: HarnessOptions = {}) {
  const parked = makeParkedSleep()
  const sleep = options.sleep ?? parked.sleep
  const events = makeEventDomain()

  // The host's original `subagent`: every call is recorded; `impl` decides what it returns.
  const calls: Call[] = []
  const original = {
    impl: async (_input: Record<string, unknown>, _context: Record<string, unknown>): Promise<unknown> => ({ metadata: { sessionID: `child-${calls.length - 1}` } }),
  }
  const tool: Tool = {
    name: "subagent",
    description: "Run a subagent",
    input: { schema: true },
    options: { codemode: true },
    execute: async (input: Record<string, unknown>, context: Record<string, unknown>) => {
      calls.push({ input, context })
      return original.impl(input, context)
    },
  }
  const originalExecute = tool.execute
  if (options.tool === "noExecute") delete tool.execute

  let transforms = 0
  let transformDisposals = 0
  let hookDisposals = 0
  let idleHook: ((input: unknown) => void) | undefined
  const ctx = {
    tool: {
      async transform(callback: (editor: unknown) => void) {
        transforms += 1
        callback({
          get: (id: string) => (id === "subagent" && options.tool !== "absent" ? tool : undefined),
          update: (id: string, update: (draft: Tool) => void) => {
            if (id === "subagent") update(tool)
          },
        })
        return { dispose: async () => void (transformDisposals += 1) }
      },
    },
    event: { subscribe: (opts?: Parameters<typeof events.subscribe>[0]) => events.subscribe(opts) },
    session: {
      async hook(name: string, callback: (input: unknown) => void) {
        if (options.hook === "throws") throw new Error("no such hook")
        assert.equal(name, "experimental.idle")
        idleHook = callback
        return { dispose: async () => void (hookDisposals += 1) }
      },
    },
  } as unknown as GateContext

  const config = {
    maxParallel: options.maxParallel,
    backoff: { low: undefined, medium: undefined, high: undefined, ...options.backoff },
  } as unknown as Config
  const registration = await registerParallelGate(ctx, config, { sleep, random: constantRandom })

  return {
    tool,
    originalExecute,
    original,
    calls,
    events,
    registration,
    sleeps: parked,
    get transforms(): number {
      return transforms
    },
    get transformDisposals(): number {
      return transformDisposals
    },
    get hookDisposals(): number {
      return hookDisposals
    },
    get idleHook() {
      return idleHook
    },
    /** Calls the (wrapped) `subagent` tool as the orchestrator unless `context` says otherwise. */
    dispatch(input: Record<string, unknown>, context: Record<string, unknown> = {}): Promise<unknown> {
      const execute = tool.execute as (input: unknown, context: unknown) => Promise<unknown>
      return execute(input, { agent: AGENT_IDS.orchestrator, sessionID: "orch", signal: new AbortController().signal, ...context })
    },
  }
}

type Harness = Awaited<ReturnType<typeof makeHarness>>

const to = (tier: "low" | "medium" | "high", extra: Record<string, unknown> = {}) => ({ agent: AGENT_IDS[tier], prompt: "work", ...extra })

/** Disposes the gate and checks that every still-waiting dispatch rejects. The handlers are attached first. */
async function disposeExpectingRejections(h: Harness, ...waiting: Promise<unknown>[]): Promise<void> {
  const outcomes = waiting.map((promise) => assert.rejects(promise))
  await h.registration.dispose()
  await Promise.all(outcomes)
}

function silenceErrors(t: TestContext) {
  return t.mock.method(console, "error", () => {})
}

// ---- Setup --------------------------------------------------------------------------------------------------

test("no caps: nothing is wrapped and dispose is a no-op", async () => {
  for (const maxParallel of [undefined, {}]) {
    const h = await makeHarness({ maxParallel })
    assert.equal(h.transforms, 0)
    assert.equal(h.events.streams.length, 0)
    assert.equal(h.idleHook, undefined)
    await h.registration.dispose()
  }
})

test("a missing subagent tool logs once, wraps nothing and registers no gate", async (t) => {
  const errors = silenceErrors(t)
  for (const tool of ["absent", "noExecute"] as const) {
    const h = await makeHarness({ maxParallel: 1, tool })
    assert.equal(h.transforms, 1)
    assert.equal(h.transformDisposals, 1)
    assert.equal(h.events.streams.length, 0)
    assert.equal(h.idleHook, undefined)
    assert.equal(h.tool.execute, tool === "absent" ? h.originalExecute : undefined)
    await h.registration.dispose()
    assert.equal(h.transformDisposals, 1)
  }
  assert.equal(errors.mock.callCount(), 2)
  for (const call of errors.mock.calls) assert.match(String(call.arguments[0]), /subagent/)
})

test("the wrap replaces only execute and keeps every other field", async () => {
  const h = await makeHarness({ maxParallel: 1 })
  assert.notEqual(h.tool.execute, h.originalExecute)
  assert.equal(h.tool.name, "subagent")
  assert.equal(h.tool.description, "Run a subagent")
  assert.deepEqual(h.tool.input, { schema: true })
  assert.deepEqual(h.tool.options, { codemode: true })
  await h.registration.dispose()
})

test("subscribes to the four release events only", async () => {
  const h = await makeHarness({ maxParallel: 1 })
  await flush()
  assert.equal(h.events.streams.length, 1)
  assert.deepEqual(h.events.streams[0]?.types, ["session.idle", "session.status", "session.deleted", "experimental.job.updated"])
  await h.registration.dispose()
})

// ---- Admission ----------------------------------------------------------------------------------------------

test("a global cap admits up to the cap and holds the next dispatch until a slot is released", async () => {
  const h = await makeHarness({ maxParallel: 2 })
  await h.dispatch(to("low"))
  await h.dispatch(to("high"))
  assert.equal(h.sleeps.waits.length, 0)

  const third = h.dispatch(to("medium"))
  await flush()
  assert.equal(h.calls.length, 2)
  assert.equal(h.sleeps.waits.length, 1)

  h.events.emit("session.idle", { sessionID: "child-0" })
  await flush()
  h.sleeps.parked[0]?.resolve()
  await third
  assert.equal(h.calls.length, 3)
  await h.registration.dispose()
})

test("a tier cap holds that tier only, and an unset tier has no limit", async () => {
  const h = await makeHarness({ maxParallel: { high: 1 } })
  await h.dispatch(to("high"))
  await h.dispatch(to("low"))
  await h.dispatch(to("low"))
  await h.dispatch(to("medium"))

  const second = h.dispatch(to("high"))
  await flush()
  assert.equal(h.calls.length, 4)
  assert.equal(h.sleeps.waits.length, 1)
  await disposeExpectingRejections(h, second)
})

test("a tier grows into free global slots only up to its own cap, and the global cap still binds", async () => {
  const h = await makeHarness({ maxParallel: { global: 3, high: 2, low: 2 } })
  await h.dispatch(to("high"))
  await h.dispatch(to("high"))
  const thirdHigh = h.dispatch(to("high"))
  await flush()
  assert.equal(h.calls.length, 2, "the third high waits although a global slot is free")
  assert.equal(h.sleeps.waits.length, 1)

  await h.dispatch(to("low"))
  assert.equal(h.calls.length, 3, "the free global slot goes to low")
  const secondLow = h.dispatch(to("low"))
  await flush()
  assert.equal(h.calls.length, 3, "global is full although low is under its cap")
  assert.equal(h.sleeps.waits.length, 2)

  await disposeExpectingRejections(h, thirdHigh, secondLow)
})

test("tiers never borrow: a free slot on another tier does not raise a full tier's cap", async () => {
  const h = await makeHarness({ maxParallel: { low: 1, high: 3 } })
  await h.dispatch(to("low"))
  const secondLow = h.dispatch(to("low"))
  await flush()
  assert.equal(h.calls.length, 1)
  assert.equal(h.sleeps.waits.length, 1)
  await disposeExpectingRejections(h, secondLow)
})

test("check and reserve are atomic: two dispatches race for the last slot and one waits", async () => {
  const h = await makeHarness({ maxParallel: 1 })
  let finish: (() => void) | undefined
  h.original.impl = () =>
    new Promise((resolve) => {
      finish = () => resolve({ metadata: { sessionID: "child-a" } })
    })
  const first = h.dispatch(to("low"))
  const second = h.dispatch(to("low"))
  await flush()
  assert.equal(h.calls.length, 1, "the original started once")
  assert.equal(h.sleeps.waits.length, 1, "the other dispatch waits while the first is still pending")
  finish?.()
  await first
  await disposeExpectingRejections(h, second)
})

// ---- Binding and release ------------------------------------------------------------------------------------

test("the slot binds to metadata.sessionID, else output.sessionID", async () => {
  for (const result of [{ metadata: { sessionID: "kid" } }, { output: { sessionID: "kid" } }]) {
    const h = await makeHarness({ maxParallel: 1 })
    h.original.impl = async () => result
    await h.dispatch(to("low"))
    const next = h.dispatch(to("low"))
    await flush()
    assert.equal(h.calls.length, 1, "the bound child holds the slot")

    h.events.emit("session.idle", { sessionID: "kid" })
    await flush()
    h.sleeps.parked[0]?.resolve()
    await next
    assert.equal(h.calls.length, 2)
    await h.registration.dispose()
  }
})

test("a result with no child id frees the slot, is not counted and logs once", async (t) => {
  const errors = silenceErrors(t)
  const h = await makeHarness({ maxParallel: 1 })
  h.original.impl = async () => ({ metadata: { sessionID: 7 }, output: { sessionID: null } })
  const result = await h.dispatch(to("low"))
  assert.deepEqual(result, { metadata: { sessionID: 7 }, output: { sessionID: null } })
  await h.dispatch(to("low"))
  await h.dispatch(to("low"))
  assert.equal(h.calls.length, 3)
  assert.equal(h.sleeps.waits.length, 0)
  assert.equal(errors.mock.callCount(), 1)
  assert.match(String(errors.mock.calls[0]?.arguments[0]), /child session id/)
  await h.registration.dispose()
})

test("a follow-up to a child that holds a slot joins its run without a second slot", async () => {
  const h = await makeHarness({ maxParallel: 1 })
  await h.dispatch(to("low"))
  await h.dispatch(to("low", { sessionID: "child-0" }))
  assert.equal(h.calls.length, 2)
  assert.equal(h.sleeps.waits.length, 0)

  // One release frees the one slot: a follow-up never counted twice.
  h.events.emit("session.idle", { sessionID: "child-0" })
  await flush()
  await h.dispatch(to("low"))
  assert.equal(h.calls.length, 3)
  assert.equal(h.sleeps.waits.length, 0)
  await h.registration.dispose()
})

test("a follow-up to an idle child takes a new slot", async () => {
  const h = await makeHarness({ maxParallel: 1 })
  h.original.impl = async () => ({ metadata: { sessionID: "kid" } })
  await h.dispatch(to("low"))
  h.events.emit("session.idle", { sessionID: "kid" })
  await flush()

  await h.dispatch(to("low", { sessionID: "kid" }))
  const other = h.dispatch(to("low"))
  await flush()
  assert.equal(h.calls.length, 2, "the follow-up holds the only slot again")
  assert.equal(h.sleeps.waits.length, 1)
  await disposeExpectingRejections(h, other)
})

const RELEASING_EVENTS: ReadonlyArray<readonly [string, string, unknown]> = [
  ["session.idle", "session.idle", { sessionID: "kid" }],
  ["session.status idle", "session.status", { sessionID: "kid", status: { type: "idle" } }],
  ["session.deleted", "session.deleted", { sessionID: "kid" }],
  ["job completed", "experimental.job.updated", { info: { kind: "subagent", status: "completed", childSessionID: "kid", sessionID: "orch" } }],
  ["job error", "experimental.job.updated", { info: { kind: "subagent", status: "error", childSessionID: "kid", sessionID: "orch" } }],
  ["job cancelled", "experimental.job.updated", { info: { kind: "subagent", status: "cancelled", childSessionID: "kid", sessionID: "orch" } }],
]

const KEEPING_EVENTS: ReadonlyArray<readonly [string, string, unknown]> = [
  ["session.status busy", "session.status", { sessionID: "kid", status: { type: "busy" } }],
  ["job running", "experimental.job.updated", { info: { kind: "subagent", status: "running", childSessionID: "kid", sessionID: "orch" } }],
  ["shell job completed", "experimental.job.updated", { info: { kind: "shell", status: "completed", sessionID: "kid" } }],
  ["another child idle", "session.idle", { sessionID: "other" }],
]

test("each release event frees the slot of its child", async () => {
  for (const [name, type, data] of RELEASING_EVENTS) {
    const h = await makeHarness({ maxParallel: 1 })
    h.original.impl = async () => ({ metadata: { sessionID: "kid" } })
    await h.dispatch(to("low"))
    h.events.emit(type, data)
    await flush()
    await h.dispatch(to("low"))
    assert.equal(h.sleeps.waits.length, 0, name)
    await h.registration.dispose()
  }
})

test("events that do not end the child keep its slot", async () => {
  for (const [name, type, data] of KEEPING_EVENTS) {
    const h = await makeHarness({ maxParallel: 1 })
    h.original.impl = async () => ({ metadata: { sessionID: "kid" } })
    await h.dispatch(to("low"))
    h.events.emit(type, data)
    await flush()
    const next = h.dispatch(to("low"))
    await flush()
    assert.equal(h.sleeps.waits.length, 1, name)
    await disposeExpectingRejections(h, next)
  }
})

test("release is idempotent and never frees another child's slot", async () => {
  const h = await makeHarness({ maxParallel: 2 })
  await h.dispatch(to("low"))
  await h.dispatch(to("low"))
  for (let i = 0; i < 3; i += 1) h.events.emit("session.idle", { sessionID: "child-0" })
  await flush()

  await h.dispatch(to("low"))
  assert.equal(h.sleeps.waits.length, 0, "one slot was free")
  const next = h.dispatch(to("low"))
  await flush()
  assert.equal(h.sleeps.waits.length, 1, "child-1 still holds its slot")
  await disposeExpectingRejections(h, next)
})

test("a throwing original frees its reservation and rethrows", async () => {
  const h = await makeHarness({ maxParallel: 1 })
  h.original.impl = async () => {
    throw new Error("boom")
  }
  await assert.rejects(h.dispatch(to("low")), /boom/)
  h.original.impl = async () => ({ metadata: { sessionID: "kid" } })
  await h.dispatch(to("low"))
  assert.equal(h.sleeps.waits.length, 0)
  await h.registration.dispose()
})

// ---- Waiting, abort and dispose -----------------------------------------------------------------------------

test("an aborted wait rejects without starting a child and leaves no reservation", async () => {
  const h = await makeHarness({ maxParallel: 1 })
  await h.dispatch(to("low"))
  const stop = new AbortController()
  const waiting = h.dispatch(to("low"), { signal: stop.signal })
  await flush()
  assert.equal(h.sleeps.waits.length, 1)
  stop.abort()
  await assert.rejects(waiting, (error: Error) => !error.message.startsWith(CAPACITY_STOP_MARKER))
  assert.equal(h.calls.length, 1)

  h.events.emit("session.idle", { sessionID: "child-0" })
  await flush()
  await h.dispatch(to("low"))
  assert.equal(h.sleeps.waits.length, 1, "the freed slot was not held by the aborted dispatch")
  await h.registration.dispose()
})

test("an already aborted call is rejected before it reserves anything", async () => {
  const h = await makeHarness({ maxParallel: 1 })
  const stop = new AbortController()
  stop.abort()
  await assert.rejects(h.dispatch(to("low"), { signal: stop.signal }))
  assert.equal(h.calls.length, 0)
  await h.dispatch(to("low"))
  assert.equal(h.sleeps.waits.length, 0)
  await h.registration.dispose()
})

test("dispose unblocks a waiter, which rejects without starting a child", async () => {
  const h = await makeHarness({ maxParallel: 1 })
  await h.dispatch(to("low"))
  const waiting = h.dispatch(to("low"))
  await flush()
  const rejected = assert.rejects(waiting, (error: Error) => !error.message.startsWith(CAPACITY_STOP_MARKER))
  await h.registration.dispose()
  await rejected
  assert.equal(h.calls.length, 1)
})

test("dispose is idempotent, aborts the subscription and disposes the transform and the hook", async () => {
  const h = await makeHarness({ maxParallel: 1 })
  await flush()
  await h.registration.dispose()
  await h.registration.dispose()
  assert.equal(h.transformDisposals, 1)
  assert.equal(h.hookDisposals, 1)
  assert.equal(h.events.streams[0]?.signal?.aborted, true)
  await flush()
  assert.equal(h.events.streams.length, 1, "no resubscription after dispose")
})

test("the waits follow capacityWait(1..), at most CAPACITY_RETRIES, then a tier Capacity stop", async () => {
  const instant = makeInstantSleep()
  const h = await makeHarness({ maxParallel: { high: 1 }, backoff: { high: 3 }, sleep: instant.sleep })
  await h.dispatch(to("high"))

  await assert.rejects(h.dispatch(to("high")), (error: unknown) => {
    assert.ok(error instanceof Error)
    assert.ok(error.message.startsWith(`${CAPACITY_STOP_MARKER}: `))
    assert.equal(error.message, "CAPACITY STOP: high is at its parallel cap")
    return true
  })
  const expected = Array.from({ length: CAPACITY_RETRIES }, (_, i) => capacityWait(i + 1, 3, constantRandom))
  assert.deepEqual(instant.waits, expected)
  assert.equal(h.calls.length, 1)
  await h.registration.dispose()
})

test("an unset backoff waits on OpenCode's schedule", async () => {
  const instant = makeInstantSleep()
  const h = await makeHarness({ maxParallel: { low: 1 }, sleep: instant.sleep })
  await h.dispatch(to("low"))
  await assert.rejects(h.dispatch(to("low")), /^Error: CAPACITY STOP: low is at its parallel cap/)
  assert.deepEqual(instant.waits, Array.from({ length: CAPACITY_RETRIES }, (_, i) => capacityWait(i + 1, undefined, constantRandom)))
  await h.registration.dispose()
})

test("exhausting the global cap names global, and the tier cap is checked first", async () => {
  const instant = makeInstantSleep()
  const h = await makeHarness({ maxParallel: { global: 2, low: 1 }, sleep: instant.sleep })
  await h.dispatch(to("low"))
  await h.dispatch(to("high"))

  await assert.rejects(h.dispatch(to("medium")), /^Error: CAPACITY STOP: global is at its parallel cap/)
  await assert.rejects(h.dispatch(to("low")), /^Error: CAPACITY STOP: low is at its parallel cap/)
  assert.equal(h.calls.length, 2)
  await h.registration.dispose()
})

test("a dispatch that finds a free slot after some waits runs once and stops waiting", async () => {
  const h = await makeHarness({ maxParallel: 1 })
  await h.dispatch(to("low"))
  const waiting = h.dispatch(to("low"))
  await flush()
  h.sleeps.parked[0]?.resolve()
  await flush()
  h.sleeps.parked[1]?.resolve()
  await flush()
  assert.deepEqual(h.sleeps.waits, [1, 2, 3].map((retry) => capacityWait(retry, undefined, constantRandom)))

  h.events.emit("session.idle", { sessionID: "child-0" })
  await flush()
  h.sleeps.parked[2]?.resolve()
  await waiting
  assert.equal(h.calls.length, 2)
  assert.equal(h.sleeps.waits.length, 3)
  await h.registration.dispose()
})

// ---- Pass-through -------------------------------------------------------------------------------------------

test("non-tier targets and non-orchestrator callers pass through unchanged and uncounted", async () => {
  const h = await makeHarness({ maxParallel: 1 })
  await h.dispatch(to("low"))
  const seen: Array<[Record<string, unknown>, Record<string, unknown>]> = []
  h.original.impl = async (input, context) => {
    seen.push([input, context])
    return { metadata: { sessionID: "x" } }
  }

  const other = { agent: "explore", prompt: "look" }
  const plainContext = { agent: AGENT_IDS.orchestrator, sessionID: "orch", signal: new AbortController().signal }
  const execute = h.tool.execute as (input: unknown, context: unknown) => Promise<unknown>
  const viaNonTier = await execute(other, plainContext)
  const viaOtherCaller = await h.dispatch(to("low"), { agent: "build" })
  assert.deepEqual(viaNonTier, { metadata: { sessionID: "x" } })
  assert.deepEqual(viaOtherCaller, { metadata: { sessionID: "x" } })
  assert.equal(seen.length, 2)
  assert.equal(seen[0]?.[0], other)
  assert.equal(seen[0]?.[1], plainContext)
  assert.equal(h.sleeps.waits.length, 0)
  await h.registration.dispose()
})

test("a tier caller dispatching a tier is rejected without starting a child", async () => {
  const h = await makeHarness({ maxParallel: 5 })
  await assert.rejects(h.dispatch(to("low"), { agent: AGENT_IDS.high }), /nesting/)
  assert.equal(h.calls.length, 0)
  await h.registration.dispose()
})

// ---- Reconciliation and reconnect ---------------------------------------------------------------------------

const listing = (childSessionID: string, agent: string, owner = "orch", kind = "subagent") => ({
  kind,
  sessionID: owner,
  childSessionID,
  agent,
  description: "task",
})

async function reconcile(h: Harness, background: unknown, sessionID = "orch"): Promise<void> {
  assert.ok(h.idleHook, "the experimental.idle hook is registered")
  h.idleHook({ sessionID, background })
  await flush()
}

test("experimental.idle frees held children that are no longer listed", async () => {
  const h = await makeHarness({ maxParallel: 2 })
  await h.dispatch(to("low"))
  await h.dispatch(to("low"))
  await reconcile(h, [listing("child-1", AGENT_IDS.low)])

  await h.dispatch(to("low"))
  assert.equal(h.sleeps.waits.length, 0, "child-0 was freed")
  const next = h.dispatch(to("low"))
  await flush()
  assert.equal(h.sleeps.waits.length, 1, "child-1 is still listed and held")
  await disposeExpectingRejections(h, next)
})

test("experimental.idle adopts listed tier children and ignores everything else", async () => {
  const h = await makeHarness({ maxParallel: 1 })
  await reconcile(h, [
    listing("shell-1", AGENT_IDS.low, "orch", "shell"),
    listing("explore-1", "explore"),
    listing("nested-1", AGENT_IDS.low, "someone-else"),
  ])
  await h.dispatch(to("low"))
  assert.equal(h.sleeps.waits.length, 0, "nothing was adopted")
  await h.registration.dispose()

  const g = await makeHarness({ maxParallel: 1 })
  await reconcile(g, [listing("adopted-1", AGENT_IDS.medium)])
  const next = g.dispatch(to("low"))
  await flush()
  assert.equal(g.sleeps.waits.length, 1, "the adopted child holds the global slot")
  g.events.emit("session.idle", { sessionID: "adopted-1" })
  await flush()
  g.sleeps.parked[0]?.resolve()
  await next
  await g.registration.dispose()
})

test("reconciling one parent leaves the children of another parent alone", async () => {
  const h = await makeHarness({ maxParallel: 2 })
  await h.dispatch(to("low"), { sessionID: "orch-a" })
  await h.dispatch(to("low"), { sessionID: "orch-b" })
  await reconcile(h, [], "orch-a")

  await h.dispatch(to("low"))
  const next = h.dispatch(to("low"))
  await flush()
  assert.equal(h.sleeps.waits.length, 1, "only orch-a's child was freed")
  await disposeExpectingRejections(h, next)
})

test("a child adopted by a reconcile before its dispatch binds is counted once", async () => {
  const h = await makeHarness({ maxParallel: 2 })
  let finish: (() => void) | undefined
  h.original.impl = () =>
    new Promise((resolve) => {
      finish = () => resolve({ metadata: { sessionID: "kid" } })
    })
  const first = h.dispatch(to("low"))
  await flush()
  await reconcile(h, [listing("kid", AGENT_IDS.low)])
  finish?.()
  await first

  h.original.impl = async () => ({ metadata: { sessionID: "other" } })
  await h.dispatch(to("low"))
  assert.equal(h.sleeps.waits.length, 0, "kid took one slot, not two")
  await h.registration.dispose()
})

test("a failing idle hook input is swallowed and a missing hook leaves the gate working", async () => {
  const h = await makeHarness({ maxParallel: 1 })
  assert.ok(h.idleHook)
  assert.doesNotThrow(() => h.idleHook?.(undefined))
  assert.doesNotThrow(() => h.idleHook?.({ sessionID: "orch", background: undefined }))
  await h.registration.dispose()

  const older = await makeHarness({ maxParallel: 1, hook: "throws" })
  await older.dispatch(to("low"))
  const next = older.dispatch(to("low"))
  await flush()
  assert.equal(older.sleeps.waits.length, 1)
  await disposeExpectingRejections(older, next)
})

test("a stream that delivered events and ended clears bound slots, keeps pending ones and resubscribes", async (t) => {
  const errors = silenceErrors(t)
  const h = await makeHarness({ maxParallel: 1 })
  await h.dispatch(to("low"))
  await flush()

  h.events.emit("session.idle", { sessionID: "unrelated" })
  h.events.end()
  await flush()
  await h.dispatch(to("low"))
  assert.equal(h.calls.length, 2, "the stale bound slot was cleared")

  const reconnect = h.sleeps.parked.find((entry) => entry.ms === 500)
  assert.ok(reconnect, "reconnect waits 500 ms")
  reconnect.resolve()
  await flush()
  assert.equal(h.events.streams.length, 2)
  assert.equal(errors.mock.callCount(), 0, "an expected reconnect logs nothing")
  await h.registration.dispose()
})

test("the reconnect clear keeps a pending reservation of an in-flight dispatch", async () => {
  const h = await makeHarness({ maxParallel: 1 })
  let finish: (() => void) | undefined
  h.original.impl = () =>
    new Promise((resolve) => {
      finish = () => resolve({ metadata: { sessionID: "kid" } })
    })
  const inFlight = h.dispatch(to("low"))
  await flush()

  h.events.emit("session.idle", { sessionID: "unrelated" })
  h.events.end()
  await flush()
  const other = h.dispatch(to("low"))
  await flush()
  assert.equal(h.calls.length, 1, "the pending slot still counts")
  finish?.()
  await inFlight
  await disposeExpectingRejections(h, other)
})

test("a stream that delivered nothing does not clear bound slots", async () => {
  const h = await makeHarness({ maxParallel: 1 })
  await h.dispatch(to("low"))
  await flush()
  h.events.end()
  await flush()
  const next = h.dispatch(to("low"))
  await flush()
  assert.equal(h.calls.length, 1)
  await disposeExpectingRejections(h, next)
})

// ---- Core ---------------------------------------------------------------------------------------------------

test("createParallelGate: reserve, bind, release and clear are exact", async () => {
  const gate = createParallelGate({
    caps: { global: 2, tiers: { high: 1 } },
    backoff: { low: undefined, medium: undefined, high: undefined },
    sleep: async () => {},
    random: constantRandom,
  })
  const a = await gate.acquire({ tier: "high", parent: "p" })
  await assert.rejects(gate.acquire({ tier: "high", parent: "p" }), /high is at its parallel cap/)
  a.bind("a")
  a.bind("a")
  assert.equal(gate.holds("a"), true)

  const b = await gate.acquire({ tier: "low", parent: "p" })
  b.release()
  b.release()
  b.bind("b")
  assert.equal(gate.holds("b"), false, "a released reservation cannot bind")
  const c = await gate.acquire({ tier: "low", parent: "p" })
  await assert.rejects(gate.acquire({ tier: "low", parent: "p" }), /global is at its parallel cap/)

  gate.clearBound()
  assert.equal(gate.holds("a"), false)
  const d = await gate.acquire({ tier: "low", parent: "p" })
  await assert.rejects(gate.acquire({ tier: "low", parent: "p" }), /global/, "the pending reservation c is kept")
  c.release()
  d.release()
  gate.dispose()
  gate.dispose()
  assert.equal(gate.signal.aborted, true)
  await assert.rejects(gate.acquire({ tier: "low", parent: "p" }), /stopped/)
})
