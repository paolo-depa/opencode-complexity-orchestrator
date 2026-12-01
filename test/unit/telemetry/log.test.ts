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

// ---- Record builders ----------------------------------------------------------------------------------------

function dispatch(overrides: Partial<NewTelemetryRecord> = {}): NewTelemetryRecord {
  return { kind: "dispatch", parentID: "ses_parent", childID: "ses_child", tier: "low", ...overrides } as NewTelemetryRecord
}

function outcome(overrides: Partial<NewTelemetryRecord> = {}): NewTelemetryRecord {
  return { kind: "outcome", childID: "ses_child", tier: "medium", outcome: "done", ...overrides } as NewTelemetryRecord
}

function setupRecord(overrides: Record<string, unknown> = {}): NewTelemetryRecord {
  return {
    kind: "setup",
    buildId: "build-1",
    version: "1.2.3",
    optionErrors: [],
    unknownModels: [],
    rules: { low: 1, medium: 2, high: 3 },
    ...overrides,
  } as NewTelemetryRecord
}

function permission(overrides: Record<string, unknown> = {}): NewTelemetryRecord {
  return {
    kind: "permission",
    sessionID: "ses_parent",
    action: "shell",
    ruleClass: "default",
    effect: "ask",
    ...overrides,
  } as NewTelemetryRecord
}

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

// ---- Off means off ------------------------------------------------------------------------------------------

test("options === false: write and read never touch the port", async () => {
  const port = new FakePort()
  const sink = createRingSink(port, fakeClock(), false, 5)

  sink.write(dispatch())
  const records = await sink.read()

  assert.deepEqual(records, [])
  assert.equal(port.totalCalls(), 0)
})

// ---- Basic ordering -----------------------------------------------------------------------------------------

test("records are stored in order with at from the clock and increasing seq", async () => {
  const port = new FakePort()
  const clock = fakeClock(1000)
  const sink = createRingSink(port, clock, { replies: false }, 10)

  clock.set(1000)
  sink.write(dispatch())
  clock.set(2500)
  sink.write(dispatch())
  clock.set(4000)
  sink.write(dispatch())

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
  const sink = createRingSink(port, fakeClock(), { replies: false }, 5)

  for (let i = 0; i < 7; i += 1) sink.write(dispatch())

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
  const sink = createRingSink(port, fakeClock(), { replies: false }, 3)
  for (let i = 0; i < 5; i += 1) sink.write(dispatch())

  const records = await sink.read()
  assert.deepEqual(
    records.map((record) => record.seq),
    [2, 3, 4],
  )
})

// ---- read limit ---------------------------------------------------------------------------------------------

test("read(limit) returns the newest limit records, oldest first", async () => {
  const port = new FakePort()
  const sink = createRingSink(port, fakeClock(), { replies: false }, 10)
  for (let i = 0; i < 5; i += 1) sink.write(dispatch())

  const records = await sink.read(2)
  assert.deepEqual(
    records.map((record) => record.seq),
    [3, 4],
  )
})

// ---- replyHead and the replies option -----------------------------------------------------------------------

test("replyHead is dropped when replies is false", async () => {
  const port = new FakePort()
  const sink = createRingSink(port, fakeClock(), { replies: false }, 10)
  sink.write(outcome({ replyHead: "the child answer" }))
  await sink.read()

  const stored = storedObject(port.raw(recordKey(0)))
  assert.equal("replyHead" in stored, false)
})

test("replyHead is kept and truncated to 200 chars when replies is true", async () => {
  const port = new FakePort()
  const sink = createRingSink(port, fakeClock(), { replies: true }, 10)
  sink.write(outcome({ replyHead: "r".repeat(300) }))
  await sink.read()

  const stored = storedObject(port.raw(recordKey(0)))
  assert.equal(typeof stored.replyHead, "string")
  assert.equal((stored.replyHead as string).length, 200)
})

// ---- Unknown fields are dropped -----------------------------------------------------------------------------

test("unknown fields such as prompt and command never reach storage", async () => {
  const port = new FakePort()
  const sink = createRingSink(port, fakeClock(), { replies: true }, 10)
  const leaky = {
    kind: "dispatch",
    parentID: "p",
    childID: "c",
    tier: "low",
    prompt: "SECRET PROMPT",
    command: "rm -rf /",
  } as unknown as NewTelemetryRecord
  sink.write(leaky)
  await sink.read()

  const stored = storedObject(port.raw(recordKey(0)))
  assert.equal("prompt" in stored, false)
  assert.equal("command" in stored, false)
  assert.equal(stored.parentID, "p")
  assert.equal(stored.childID, "c")
  assert.equal(stored.tier, "low")
})

// ---- Truncation ---------------------------------------------------------------------------------------------

test("long strings are truncated to 200 characters", async () => {
  const port = new FakePort()
  const sink = createRingSink(port, fakeClock(), { replies: false }, 10)
  sink.write(dispatch({ parentID: "p".repeat(500) } as Partial<NewTelemetryRecord>))
  await sink.read()

  const stored = storedObject(port.raw(recordKey(0)))
  assert.equal((stored.parentID as string).length, 200)
})

test("long lists keep at most 20 entries of at most 120 characters", async () => {
  const port = new FakePort()
  const sink = createRingSink(port, fakeClock(), { replies: false }, 10)
  const optionErrors = Array.from({ length: 25 }, () => "e".repeat(300))
  sink.write(setupRecord({ optionErrors }))
  await sink.read()

  const stored = storedObject(port.raw(recordKey(0)))
  const kept = stored.optionErrors as StoredValue[]
  assert.equal(Array.isArray(kept), true)
  assert.equal(kept.length, 20)
  for (const entry of kept) {
    assert.equal(typeof entry, "string")
    assert.equal((entry as string).length, 120)
  }
})

// ---- Non-finite numbers -------------------------------------------------------------------------------------

test("non-finite numbers are dropped, finite ones kept", async () => {
  const port = new FakePort()
  const sink = createRingSink(port, fakeClock(), { replies: false }, 10)
  sink.write(outcome({ status: Number.POSITIVE_INFINITY }))
  sink.write(outcome({ status: 500 }))
  await sink.read()

  const dropped = storedObject(port.raw(recordKey(0)))
  assert.equal("status" in dropped, false)

  const kept = storedObject(port.raw(recordKey(1)))
  assert.equal(kept.status, 500)
})

test("non-finite rule values are dropped", async () => {
  const port = new FakePort()
  const sink = createRingSink(port, fakeClock(), { replies: false }, 10)
  sink.write(setupRecord({ rules: { low: Number.NaN, medium: 2, high: Number.POSITIVE_INFINITY } }))
  await sink.read()

  const stored = storedObject(port.raw(recordKey(0)))
  const rules = storedObject(stored.rules)
  assert.equal("low" in rules, false)
  assert.equal("high" in rules, false)
  assert.equal(rules.medium, 2)
})

// ---- Malformed input ----------------------------------------------------------------------------------------

test("unknown kinds and non-objects are ignored silently", async () => {
  const port = new FakePort()
  const sink = createRingSink(port, fakeClock(), { replies: false }, 10)
  const junk = [{ kind: "bogus" }, "a string", 42, null, [1, 2, 3]] as unknown as NewTelemetryRecord[]
  for (const item of junk) assert.doesNotThrow(() => sink.write(item))

  const records = await sink.read()
  assert.deepEqual(records, [])
  assert.equal(port.has(recordKey(0)), false)
  assert.equal(port.has(META_KEY), false)
})

// ---- Robustness ---------------------------------------------------------------------------------------------

test("write never throws when the port fails, and writes work again after it recovers", async () => {
  const port = new FakePort()
  const clock = fakeClock(1000)
  const sink = createRingSink(port, clock, { replies: false }, 5)

  port.fail = true
  assert.doesNotThrow(() => {
    sink.write(dispatch())
    sink.write(outcome())
  })
  await flush() // let the failing writes run and be swallowed

  port.fail = false
  clock.set(2000)
  sink.write(dispatch())

  const records = await sink.read()
  assert.equal(records.length, 1)
  assert.equal(records[0].kind, "dispatch")
  assert.equal(records[0].at, 2000)
})

// ---- Sequence -----------------------------------------------------------------------------------------------

test("fifty synchronous writes get fifty distinct increasing seqs", async () => {
  const port = new FakePort()
  const sink = createRingSink(port, fakeClock(), { replies: false }, 100)
  for (let i = 0; i < 50; i += 1) sink.write(dispatch())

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
  const first = createRingSink(port, clock, { replies: false }, 100)
  first.write(dispatch())
  first.write(dispatch())
  first.write(dispatch())
  assert.equal((await first.read()).length, 3)

  const second = createRingSink(port, clock, { replies: false }, 100)
  second.write(dispatch())

  const records = await second.read()
  assert.deepEqual(
    records.map((record) => record.seq),
    [0, 1, 2, 3],
  )
})

test("malformed meta is recovered by scanning the stored record keys", async () => {
  const port = new FakePort()
  // Two records exist, with a gap, and the meta is garbage.
  port.seed(recordKey(3), { kind: "dispatch", parentID: "p", childID: "c", tier: "low", at: 1, seq: 3 })
  port.seed(recordKey(5), { kind: "dispatch", parentID: "p", childID: "c", tier: "low", at: 2, seq: 5 })
  port.seed(META_KEY, { next: "not a number", oldest: -1 })

  const sink = createRingSink(port, fakeClock(), { replies: false }, 100)
  sink.write(dispatch())

  const records = await sink.read()
  assert.deepEqual(
    records.map((record) => record.seq),
    [3, 5, 6],
  )
})

// ---- read waits for pending writes --------------------------------------------------------------------------

test("read waits for pending writes", async () => {
  const port = new FakePort()
  const sink = createRingSink(port, fakeClock(), { replies: false }, 10)
  sink.write(dispatch()) // not awaited
  const records = await sink.read()
  assert.equal(records.length, 1)
  assert.equal(records[0].kind, "dispatch")
})

// ---- Permissions and failures keep only allowlisted fields --------------------------------------------------

test("permission and failure records keep only their allowlisted fields", async () => {
  const port = new FakePort()
  const sink = createRingSink(port, fakeClock(), { replies: false }, 10)
  sink.write(permission({ resource: "/etc/shadow" }))
  sink.write(failure({ message: "secret message" }))
  await sink.read()

  const perm = storedObject(port.raw(recordKey(0)))
  assert.equal("resource" in perm, false)
  assert.equal(perm.kind, "permission")
  assert.equal(perm.ruleClass, "default")
  assert.equal(perm.effect, "ask")

  const fail = storedObject(port.raw(recordKey(1)))
  assert.equal("message" in fail, false)
  assert.equal(fail.kind, "failure")
  assert.equal(fail.phase, "retry")
  assert.equal(fail.errorClass, "quota")
})
