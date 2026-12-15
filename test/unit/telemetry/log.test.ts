import { test } from "node:test"
import assert from "node:assert/strict"
import { createRingSink } from "../../../src/telemetry/log.ts"
import type { StorageEntry, StoragePort, StoredValue } from "../../../src/metrics/types.ts"
import type { NewTelemetryRecord } from "../../../src/telemetry/types.ts"

// ---- Fakes --------------------------------------------------------------------------------------------------

/** In-memory StoragePort. Every operation yields a microtask; `fail` makes every call throw. */
class FakePort implements StoragePort {
  private readonly data = new Map<string, StoredValue>()
  fail = false
  readonly calls = { get: 0, set: 0, remove: 0, scan: 0 }

  private guard(): void {
    if (this.fail) throw new Error("storage unavailable")
  }

  async get(key: string): Promise<StoredValue | undefined> {
    await Promise.resolve()
    this.guard()
    this.calls.get += 1
    return this.data.get(key)
  }

  async set(key: string, value: StoredValue): Promise<void> {
    await Promise.resolve()
    this.guard()
    this.calls.set += 1
    this.data.set(key, value)
  }

  async remove(key: string): Promise<void> {
    await Promise.resolve()
    this.guard()
    this.calls.remove += 1
    this.data.delete(key)
  }

  async scan(options: {
    readonly prefix: string
    readonly after?: string
    readonly limit?: number
  }): Promise<{ readonly entries: readonly StorageEntry[]; readonly next?: string }> {
    await Promise.resolve()
    this.guard()
    this.calls.scan += 1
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

  has(key: string): boolean {
    return this.data.has(key)
  }

  raw(key: string): StoredValue | undefined {
    return this.data.get(key)
  }

  seed(key: string, value: StoredValue): void {
    this.data.set(key, value)
  }

  totalCalls(): number {
    return this.calls.get + this.calls.set + this.calls.remove + this.calls.scan
  }
}

function fakeClock(start = 1000) {
  let now = start
  return {
    now: () => now,
    set: (value: number) => {
      now = value
    },
  }
}

/** Mirrors the sink's key layout so tests can inspect storage directly. */
function recordKey(seq: number): string {
  return `telemetry:${String(seq).padStart(10, "0")}`
}

const META_KEY = "telemetry:meta"

// ---- Record builder -----------------------------------------------------------------------------------------

function failure(overrides: Record<string, unknown> = {}): NewTelemetryRecord {
  return { kind: "failure", sessionID: "ses_child", phase: "retry", errorClass: "quota", ...overrides } as NewTelemetryRecord
}

function storedObject(value: StoredValue | undefined): { [key: string]: StoredValue } {
  assert.ok(value !== null && typeof value === "object" && !Array.isArray(value), "expected a stored object")
  return value as { [key: string]: StoredValue }
}

/** Lets every queued microtask (the write chain) run. */
function flush(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve))
}

// ---- Basic ordering -----------------------------------------------------------------------------------------

test("records are stored in order with at from the clock and increasing seq", async () => {
  const port = new FakePort()
  const clock = fakeClock(1000)
  const sink = createRingSink(port, clock, 10)

  clock.set(1000)
  sink.write(failure())
  clock.set(2500)
  sink.write(failure())
  clock.set(4000)
  sink.write(failure())

  const records = await sink.read()
  assert.equal(records.length, 3)
  assert.deepEqual(
    records.map((record) => record.seq),
    [0, 1, 2],
  )
  assert.deepEqual(
    records.map((record) => record.at),
    [1000, 2500, 4000],
  )
})

// ---- Cap ----------------------------------------------------------------------------------------------------

test("the cap keeps the newest records and removes the oldest keys", async () => {
  const port = new FakePort()
  const sink = createRingSink(port, fakeClock(), 5)

  for (let i = 0; i < 7; i += 1) sink.write(failure())

  const records = await sink.read()
  assert.deepEqual(
    records.map((record) => record.seq),
    [2, 3, 4, 5, 6],
  )
  assert.equal(port.has(recordKey(0)), false)
  assert.equal(port.has(recordKey(1)), false)
  assert.equal(port.has(recordKey(2)), true)
  assert.equal(port.has(recordKey(6)), true)
})

test("read without a limit returns at most cap records", async () => {
  const port = new FakePort()
  const sink = createRingSink(port, fakeClock(), 3)
  for (let i = 0; i < 5; i += 1) sink.write(failure())

  const records = await sink.read()
  assert.deepEqual(
    records.map((record) => record.seq),
    [2, 3, 4],
  )
})

// ---- read limit ---------------------------------------------------------------------------------------------

test("read(limit) returns the newest limit records, oldest first", async () => {
  const port = new FakePort()
  const sink = createRingSink(port, fakeClock(), 10)
  for (let i = 0; i < 5; i += 1) sink.write(failure())

  const records = await sink.read(2)
  assert.deepEqual(
    records.map((record) => record.seq),
    [3, 4],
  )
})

// ---- Unknown fields are dropped -----------------------------------------------------------------------------

test("unknown fields such as prompt and command never reach storage", async () => {
  const port = new FakePort()
  const sink = createRingSink(port, fakeClock(), 10)
  const leaky = {
    kind: "failure",
    sessionID: "p",
    phase: "retry",
    errorClass: "quota",
    prompt: "SECRET PROMPT",
    command: "rm -rf /",
    replyHead: "SECRET REPLY",
  } as unknown as NewTelemetryRecord
  sink.write(leaky)
  await sink.read()

  const stored = storedObject(port.raw(recordKey(0)))
  assert.equal("prompt" in stored, false)
  assert.equal("command" in stored, false)
  assert.equal("replyHead" in stored, false)
  assert.equal(stored.sessionID, "p")
  assert.equal(stored.errorClass, "quota")
})

// ---- Truncation ---------------------------------------------------------------------------------------------

test("long strings are truncated to 200 characters", async () => {
  const port = new FakePort()
  const sink = createRingSink(port, fakeClock(), 10)
  sink.write(failure({ sessionID: "p".repeat(500) }))
  await sink.read()

  const stored = storedObject(port.raw(recordKey(0)))
  assert.equal((stored.sessionID as string).length, 200)
})

// ---- Non-finite numbers -------------------------------------------------------------------------------------

test("non-finite numbers are dropped, finite ones kept", async () => {
  const port = new FakePort()
  const sink = createRingSink(port, fakeClock(), 10)
  sink.write(failure({ status: Number.POSITIVE_INFINITY }))
  sink.write(failure({ status: 500 }))
  await sink.read()

  const dropped = storedObject(port.raw(recordKey(0)))
  assert.equal("status" in dropped, false)

  const kept = storedObject(port.raw(recordKey(1)))
  assert.equal(kept.status, 500)
})

// ---- Malformed input ----------------------------------------------------------------------------------------

test("unknown kinds and non-objects are ignored silently", async () => {
  const port = new FakePort()
  const sink = createRingSink(port, fakeClock(), 10)
  const junk = [{ kind: "bogus" }, "a string", 42, null, [1, 2, 3]] as unknown as NewTelemetryRecord[]
  for (const item of junk) assert.doesNotThrow(() => sink.write(item))

  const records = await sink.read()
  assert.deepEqual(records, [])
  assert.equal(port.has(recordKey(0)), false)
  assert.equal(port.has(META_KEY), false)
})

test("the removed dispatch and outcome kinds are ignored on write and on read", async () => {
  const port = new FakePort()
  // A log written by an older build may still hold such records; they are skipped, not rendered.
  port.seed(recordKey(0), { kind: "dispatch", parentID: "p", childID: "c", tier: "low", at: 1, seq: 0 })
  port.seed(recordKey(1), { kind: "outcome", childID: "c", tier: "low", outcome: "done", replyHead: "SECRET", at: 2, seq: 1 })
  const sink = createRingSink(port, fakeClock(), 10)
  sink.write({ kind: "dispatch", parentID: "p", childID: "c", tier: "low" } as unknown as NewTelemetryRecord)
  sink.write({ kind: "outcome", childID: "c", tier: "low", outcome: "done" } as unknown as NewTelemetryRecord)
  sink.write(failure())

  const records = await sink.read()
  assert.deepEqual(
    records.map((record) => record.kind),
    ["failure"],
  )
  assert.equal(port.has(recordKey(2)), true)
  assert.equal(port.has(recordKey(3)), false)
})

// ---- Robustness ---------------------------------------------------------------------------------------------

test("write never throws when the port fails, and writes work again after it recovers", async () => {
  const port = new FakePort()
  const clock = fakeClock(1000)
  const sink = createRingSink(port, clock, 5)

  port.fail = true
  assert.doesNotThrow(() => {
    sink.write(failure())
    sink.write(failure())
  })
  await flush() // let the failing writes run and be swallowed

  port.fail = false
  clock.set(2000)
  sink.write(failure())

  const records = await sink.read()
  assert.equal(records.length, 1)
  assert.equal(records[0].kind, "failure")
  assert.equal(records[0].at, 2000)
})

// ---- Sequence -----------------------------------------------------------------------------------------------

test("fifty synchronous writes get fifty distinct increasing seqs", async () => {
  const port = new FakePort()
  const sink = createRingSink(port, fakeClock(), 100)
  for (let i = 0; i < 50; i += 1) sink.write(failure())

  const records = await sink.read()
  assert.equal(records.length, 50)
  const seqs = records.map((record) => record.seq)
  assert.deepEqual(seqs, Array.from({ length: 50 }, (_, i) => i))
  assert.equal(new Set(seqs).size, 50)
  for (let i = 1; i < seqs.length; i += 1) assert.ok(seqs[i] > seqs[i - 1])
})

test("a second sink on the same port continues the sequence", async () => {
  const port = new FakePort()
  const clock = fakeClock()
  const first = createRingSink(port, clock, 100)
  first.write(failure())
  first.write(failure())
  first.write(failure())
  assert.equal((await first.read()).length, 3)

  const second = createRingSink(port, clock, 100)
  second.write(failure())

  const records = await second.read()
  assert.deepEqual(
    records.map((record) => record.seq),
    [0, 1, 2, 3],
  )
})

test("malformed meta is recovered by scanning the stored record keys", async () => {
  const port = new FakePort()
  // Two records exist, with a gap, and the meta is garbage.
  port.seed(recordKey(3), { kind: "failure", sessionID: "s", phase: "step", errorClass: "E", at: 1, seq: 3 })
  port.seed(recordKey(5), { kind: "failure", sessionID: "s", phase: "step", errorClass: "E", at: 2, seq: 5 })
  port.seed(META_KEY, { next: "not a number", oldest: -1 })

  const sink = createRingSink(port, fakeClock(), 100)
  sink.write(failure())

  const records = await sink.read()
  assert.deepEqual(
    records.map((record) => record.seq),
    [3, 5, 6],
  )
})

// ---- Multi-page meta scan -----------------------------------------------------------------------------------

test("a meta scan that spans two pages follows the next cursor", async () => {
  class PagedPort extends FakePort {
    readonly afterArgs: Array<string | undefined> = []
    override async scan(options: {
      readonly prefix: string
      readonly after?: string
      readonly limit?: number
    }): Promise<{ readonly entries: readonly StorageEntry[]; readonly next?: string }> {
      this.afterArgs.push(options.after)
      if (options.after === undefined) {
        return {
          entries: [
            { key: recordKey(0), value: null },
            { key: recordKey(1), value: null },
          ],
          next: recordKey(1),
        }
      }
      return { entries: [{ key: recordKey(2), value: null }] }
    }
  }

  const port = new PagedPort()
  for (const seq of [0, 1, 2]) {
    port.seed(recordKey(seq), { kind: "failure", sessionID: "s", phase: "step", errorClass: "E", at: seq, seq })
  }
  const sink = createRingSink(port, fakeClock(), 10)

  const records = await sink.read()

  assert.deepEqual(port.afterArgs, [undefined, recordKey(1)])
  assert.deepEqual(
    records.map((record) => record.seq),
    [0, 1, 2],
  )
})

// ---- read waits for pending writes --------------------------------------------------------------------------

test("read waits for pending writes", async () => {
  const port = new FakePort()
  const sink = createRingSink(port, fakeClock(), 10)
  sink.write(failure()) // not awaited
  const records = await sink.read()
  assert.equal(records.length, 1)
  assert.equal(records[0].kind, "failure")
})

// ---- Failures keep only allowlisted fields -----------------------------------------------------------------

test("failure records keep only their allowlisted fields", async () => {
  const port = new FakePort()
  const sink = createRingSink(port, fakeClock(), 10)
  sink.write(failure({ message: "secret message" }))
  await sink.read()

  const fail = storedObject(port.raw(recordKey(0)))
  assert.equal("message" in fail, false)
  assert.equal(fail.kind, "failure")
  assert.equal(fail.phase, "retry")
  assert.equal(fail.errorClass, "quota")
})
