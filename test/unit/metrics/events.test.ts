import { test } from "node:test"
import assert from "node:assert/strict"
import type { Plugin } from "@opencode/plugin"
import { watchEvents } from "../../../src/metrics/events.ts"
import type { ChildCreated, WatchDeps } from "../../../src/metrics/events.ts"
import type { Jobs } from "../../../src/metrics/jobs.ts"
import type { JobMarker } from "../../../src/metrics/types.ts"

// The real event port, used only in type positions.
type EventPort = Pick<Plugin.Context, "event">["event"]

// A type-level assertion: `watchEvents` must accept the real `ctx.event` port.
const _check: (e: Plugin.Context["event"], d: WatchDeps) => Promise<void> = watchEvents

// ---- Fakes --------------------------------------------------------------------------------------------------

interface FakeScript {
  /** Events yielded for this subscription, in order. */
  readonly events?: readonly unknown[]
  /** After the events, keep the stream open until the signal aborts. */
  readonly idle?: boolean
  /** Throw synchronously from `subscribe`. */
  readonly throwSync?: boolean
  /** Throw from the iterator after the events are yielded. */
  readonly throwAfter?: boolean
}

/** Resolves when `signal` aborts (immediately when already aborted). */
function abortPromise(signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve()
  return new Promise<void>((resolve) => {
    signal.addEventListener("abort", () => resolve(), { once: true })
  })
}

interface FakePort {
  readonly subscribeCount: number
  subscribe(options?: { readonly types?: readonly string[]; readonly signal?: AbortSignal }): AsyncIterable<unknown>
}

/** A fake event port: the n-th subscribe call replays the n-th script (the last one repeats). */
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

interface AttachRecord {
  readonly parentID: string
  readonly childID: string
}

interface FakeJobs {
  readonly jobs: Jobs
  readonly attempts: readonly AttachRecord[]
}

/** A fake `Jobs` that records `attach` calls; the first `failCalls` of them reject. */
function makeJobs(failCalls = 0): FakeJobs {
  const attempts: AttachRecord[] = []
  let calls = 0
  const marker: JobMarker = { job: 1, sessionID: "parent", start: 0, status: "open", children: [] }
  const attach = async (sessionID: string, childID: string): Promise<JobMarker> => {
    calls += 1
    attempts.push({ parentID: sessionID, childID })
    if (calls <= failCalls) throw new Error("attach failed")
    return marker
  }
  return { jobs: { attach } as unknown as Jobs, attempts }
}

function event(type: string, data: unknown, created: number): unknown {
  return { id: `evt-${created}-${type}`, created, type, data }
}

function sessionCreated(childID: string, parentID: string, agent: string | undefined, created: number): unknown {
  const data = agent === undefined ? { sessionID: childID, parentID } : { sessionID: childID, parentID, agent }
  return event("session.created", data, created)
}

/** Deps whose sleep records the delay and aborts after `abortAfter` recorded delays. */
function makeDeps(
  controller: AbortController,
  jobs: Jobs,
  onChild: (c: ChildCreated) => void,
  sleeps: number[],
  abortAfter: number,
): WatchDeps {
  return {
    jobs,
    signal: controller.signal,
    onChild,
    sleep: async (ms: number): Promise<void> => {
      sleeps.push(ms)
      if (sleeps.length >= abortAfter) controller.abort()
    },
  }
}

// ---- Tests --------------------------------------------------------------------------------------------------

test("watchEvents is assignable to the real event port type", () => {
  assert.equal(typeof _check, "function")
})

test("attaches a child created by a tier agent and reports it", async () => {
  const controller = new AbortController()
  const { jobs, attempts } = makeJobs()
  const children: ChildCreated[] = []
  const sleeps: number[] = []
  const port = makeEventPort([{ events: [sessionCreated("child-1", "parent-1", "complexity-low", 1234)] }])

  await watchEvents(
    port as unknown as EventPort,
    makeDeps(controller, jobs, (c) => children.push(c), sleeps, 1),
  )

  assert.equal(port.subscribeCount, 1)
  assert.deepEqual(attempts, [{ parentID: "parent-1", childID: "child-1" }])
  assert.deepEqual(children, [
    { parentID: "parent-1", childID: "child-1", agent: "complexity-low", tier: "low", created: 1234 },
  ])
})

test("ignores children whose agent is not a tier", async () => {
  const controller = new AbortController()
  const { jobs, attempts } = makeJobs()
  const children: ChildCreated[] = []
  const sleeps: number[] = []
  const port = makeEventPort([
    {
      events: [
        sessionCreated("c1", "p1", "general", 1),
        sessionCreated("c2", "p1", "complexity-orchestrator", 2),
        sessionCreated("c3", "p1", undefined, 3),
      ],
    },
  ])

  await watchEvents(port as unknown as EventPort, makeDeps(controller, jobs, (c) => children.push(c), sleeps, 1))

  assert.deepEqual(attempts, [])
  assert.deepEqual(children, [])
})

test("ignores events without parentID and malformed data, then handles a valid one", async () => {
  const controller = new AbortController()
  const { jobs, attempts } = makeJobs()
  const children: ChildCreated[] = []
  const sleeps: number[] = []
  const port = makeEventPort([
    {
      events: [
        event("session.created", { sessionID: "c1", agent: "complexity-low" }, 1), // no parentID
        event("session.created", null, 2), // null data
        event("session.created", "not-an-object", 3), // non-object data
        event("session.created", { sessionID: 5, parentID: 6 }, 4), // wrong types
        sessionCreated("c2", "p1", "complexity-medium", 5), // valid
      ],
    },
  ])

  await watchEvents(port as unknown as EventPort, makeDeps(controller, jobs, (c) => children.push(c), sleeps, 1))

  assert.deepEqual(attempts, [{ parentID: "p1", childID: "c2" }])
  assert.deepEqual(children, [
    { parentID: "p1", childID: "c2", agent: "complexity-medium", tier: "medium", created: 5 },
  ])
})

test("ignores event types other than session.created", async () => {
  const controller = new AbortController()
  const { jobs, attempts } = makeJobs()
  const children: ChildCreated[] = []
  const sleeps: number[] = []
  const port = makeEventPort([
    {
      events: [
        event("session.deleted", { sessionID: "x" }, 1),
        event("session.idle", { sessionID: "x" }, 2),
        sessionCreated("c1", "p1", "complexity-high", 3),
      ],
    },
  ])

  await watchEvents(port as unknown as EventPort, makeDeps(controller, jobs, (c) => children.push(c), sleeps, 1))

  assert.deepEqual(attempts, [{ parentID: "p1", childID: "c1" }])
  assert.equal(children.length, 1)
  assert.equal(children[0].tier, "high")
})

test("an attach rejection does not stop the loop: the next event is still handled", async () => {
  const controller = new AbortController()
  const { jobs, attempts } = makeJobs(1)
  const children: ChildCreated[] = []
  const sleeps: number[] = []
  const port = makeEventPort([
    {
      events: [sessionCreated("c1", "p1", "complexity-low", 1), sessionCreated("c2", "p1", "complexity-medium", 2)],
    },
  ])

  await watchEvents(port as unknown as EventPort, makeDeps(controller, jobs, (c) => children.push(c), sleeps, 1))

  assert.deepEqual(attempts, [
    { parentID: "p1", childID: "c1" },
    { parentID: "p1", childID: "c2" },
  ])
  // The first attach threw before onChild; the second one reported.
  assert.deepEqual(children, [
    { parentID: "p1", childID: "c2", agent: "complexity-medium", tier: "medium", created: 2 },
  ])
})

test("an onChild throw does not stop the loop: the next event is still handled", async () => {
  const controller = new AbortController()
  const { jobs, attempts } = makeJobs()
  const reported: string[] = []
  const sleeps: number[] = []
  const port = makeEventPort([
    {
      events: [sessionCreated("c1", "p1", "complexity-low", 1), sessionCreated("c2", "p1", "complexity-high", 2)],
    },
  ])

  const deps = makeDeps(
    controller,
    jobs,
    (c) => {
      reported.push(c.childID)
      if (c.childID === "c1") throw new Error("onChild failed")
    },
    sleeps,
    1,
  )
  await watchEvents(port as unknown as EventPort, deps)

  assert.deepEqual(attempts, [
    { parentID: "p1", childID: "c1" },
    { parentID: "p1", childID: "c2" },
  ])
  assert.deepEqual(reported, ["c1", "c2"])
})

test("resubscribes with exponential backoff capped at the maximum", async () => {
  const controller = new AbortController()
  const { jobs } = makeJobs()
  const sleeps: number[] = []
  const scripts: FakeScript[] = Array.from({ length: 8 }, () => ({ events: [] }))
  const port = makeEventPort(scripts)

  await watchEvents(port as unknown as EventPort, makeDeps(controller, jobs, () => {}, sleeps, 8))

  assert.equal(port.subscribeCount, 8)
  assert.deepEqual(sleeps, [500, 1000, 2000, 4000, 8000, 16000, 30000, 30000])
})

test("backoff resets to the initial delay after a productive subscription", async () => {
  const controller = new AbortController()
  const { jobs } = makeJobs()
  const sleeps: number[] = []
  const port = makeEventPort([
    { events: [] },
    { events: [] },
    { events: [sessionCreated("c1", "p1", "complexity-low", 1)] },
    { events: [] },
  ])

  await watchEvents(port as unknown as EventPort, makeDeps(controller, jobs, () => {}, sleeps, 4))

  assert.equal(port.subscribeCount, 4)
  assert.deepEqual(sleeps, [500, 1000, 500, 1000])
})

test("stops when aborted while waiting in sleep", async () => {
  const controller = new AbortController()
  const { jobs } = makeJobs()
  const sleeps: number[] = []
  const port = makeEventPort([{ events: [] }])
  const deps: WatchDeps = {
    jobs,
    signal: controller.signal,
    sleep: async (ms: number): Promise<void> => {
      sleeps.push(ms)
      controller.abort()
    },
  }

  await watchEvents(port as unknown as EventPort, deps)

  assert.equal(port.subscribeCount, 1)
  assert.deepEqual(sleeps, [500])
})

test("stops when aborted while the stream is idle and does not sleep", async () => {
  const controller = new AbortController()
  const { jobs } = makeJobs()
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
  const deps: WatchDeps = {
    jobs,
    signal: controller.signal,
    sleep: async (): Promise<void> => {
      sleepCalls += 1
    },
  }

  const running = watchEvents(port as unknown as EventPort, deps)
  await idle
  await Promise.resolve()
  controller.abort()
  await running

  assert.equal(sleepCalls, 0)
})

test("a synchronous subscribe throw is treated like a stream failure", async () => {
  const controller = new AbortController()
  const { jobs } = makeJobs()
  const sleeps: number[] = []
  const port = makeEventPort([{ throwSync: true }, { throwSync: true }])

  await watchEvents(port as unknown as EventPort, makeDeps(controller, jobs, () => {}, sleeps, 2))

  assert.equal(port.subscribeCount, 2)
  assert.deepEqual(sleeps, [500, 1000])
})

test("a stream that throws after delivering an event is resubscribed", async () => {
  const controller = new AbortController()
  const { jobs, attempts } = makeJobs()
  const sleeps: number[] = []
  const port = makeEventPort([
    { events: [sessionCreated("c1", "p1", "complexity-low", 1)], throwAfter: true },
    { throwAfter: true },
  ])

  await watchEvents(port as unknown as EventPort, makeDeps(controller, jobs, () => {}, sleeps, 2))

  assert.deepEqual(attempts, [{ parentID: "p1", childID: "c1" }])
  assert.equal(port.subscribeCount, 2)
  assert.deepEqual(sleeps, [500, 1000])
})
