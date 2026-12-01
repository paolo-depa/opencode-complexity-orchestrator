import { test } from "node:test"
import assert from "node:assert/strict"
import { createJobs, reconcile } from "../../../src/metrics/jobs.ts"
import type { ChildRef, JobMarker, StorageEntry, StoragePort, StoredValue } from "../../../src/metrics/types.ts"

// ---- Fakes --------------------------------------------------------------------------------------------------

/**
 * In-memory StoragePort. Every operation yields a microtask before doing its work, so a store that failed to
 * serialize concurrent operations would interleave reads and writes and lose updates.
 */
class FakePort implements StoragePort {
  private readonly data = new Map<string, StoredValue>()
  scanCalls = 0

  async get(key: string): Promise<StoredValue | undefined> {
    await Promise.resolve()
    return this.data.get(key)
  }

  async set(key: string, value: StoredValue): Promise<void> {
    await Promise.resolve()
    this.data.set(key, value)
  }

  async remove(key: string): Promise<void> {
    await Promise.resolve()
    this.data.delete(key)
  }

  async scan(options: {
    readonly prefix: string
    readonly after?: string
    readonly limit?: number
  }): Promise<{ readonly entries: readonly StorageEntry[]; readonly next?: string }> {
    await Promise.resolve()
    this.scanCalls += 1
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

  /** Seeds an entry directly (used for malformed-input and prune tests). */
  seed(key: string, value: StoredValue): void {
    this.data.set(key, value)
  }
}

function fakeClock(start = 1000) {
  let now = start
  return {
    now: () => now,
    set: (value: number) => {
      now = value
    },
    advance: (ms: number) => {
      now += ms
    },
  }
}

const SESSION = "ses_a"

// ---- Numbering and start ------------------------------------------------------------------------------------

test("job numbers start at 1 and increase per session", async () => {
  const jobs = createJobs(new FakePort(), fakeClock())
  const first = await jobs.start(SESSION)
  assert.equal(first.job, 1)
  assert.equal(first.status, "open")
  assert.deepEqual(first.children, [])

  const closed = await jobs.end(SESSION)
  assert.equal(closed?.job, 1)

  const second = await jobs.start(SESSION)
  assert.equal(second.job, 2)
})

test("start abandons an open job, keeping its children, number and label", async () => {
  const port = new FakePort()
  const clock = fakeClock(1000)
  const jobs = createJobs(port, clock)

  await jobs.start(SESSION, "first")
  await jobs.attach(SESSION, "child-1")
  clock.set(2000)
  const second = await jobs.start(SESSION, "second")

  const abandoned = await jobs.get(SESSION, 1)
  assert.equal(abandoned?.status, "abandoned")
  assert.equal(abandoned?.end, 2000)
  assert.equal(abandoned?.label, "first")
  assert.deepEqual(abandoned?.children, ["child-1"])

  assert.equal(second.job, 2)
  assert.equal(second.status, "open")
  // The new job is the open one.
  assert.equal((await jobs.ensureOpen(SESSION)).job, 2)
  assert.equal((await jobs.list(SESSION)).filter((m) => m.status === "open").length, 1)
})

// ---- End ----------------------------------------------------------------------------------------------------

test("end closes the open job with end = now", async () => {
  const port = new FakePort()
  const clock = fakeClock(1000)
  const jobs = createJobs(port, clock)

  await jobs.start(SESSION)
  clock.set(5000)
  const ended = await jobs.end(SESSION)

  assert.equal(ended?.status, "closed")
  assert.equal(ended?.end, 5000)
  assert.equal((await jobs.get(SESSION, 1))?.status, "closed")
})

test("end returns undefined when nothing is open", async () => {
  const jobs = createJobs(new FakePort(), fakeClock())
  assert.equal(await jobs.end(SESSION), undefined)

  await jobs.start(SESSION)
  await jobs.end(SESSION)
  assert.equal(await jobs.end(SESSION), undefined)
})

// ---- ensureOpen and attach ----------------------------------------------------------------------------------

test("ensureOpen creates an unlabelled open job exactly once", async () => {
  const jobs = createJobs(new FakePort(), fakeClock())
  const first = await jobs.ensureOpen(SESSION)
  const second = await jobs.ensureOpen(SESSION)

  assert.equal(first.job, 1)
  assert.equal(first.label, undefined)
  assert.equal(second.job, 1)
  assert.equal((await jobs.list(SESSION)).length, 1)
})

test("attach opens a job when none is open and is idempotent", async () => {
  const jobs = createJobs(new FakePort(), fakeClock())

  const first = await jobs.attach(SESSION, "c1")
  assert.equal(first.job, 1)
  assert.deepEqual(first.children, ["c1"])

  const again = await jobs.attach(SESSION, "c1")
  assert.deepEqual(again.children, ["c1"])

  const more = await jobs.attach(SESSION, "c2")
  assert.deepEqual(more.children, ["c1", "c2"])

  assert.equal((await jobs.list(SESSION)).length, 1)
})

test("two sessions are independent", async () => {
  const jobs = createJobs(new FakePort(), fakeClock())

  assert.equal((await jobs.start("ses_a")).job, 1)
  assert.equal((await jobs.start("ses_b")).job, 1)

  await jobs.attach("ses_a", "child-a")
  assert.equal((await jobs.start("ses_a")).job, 2)
  assert.equal((await jobs.start("ses_b")).job, 2)

  assert.deepEqual((await jobs.get("ses_b", 1))?.children, [])
  assert.deepEqual((await jobs.get("ses_a", 1))?.children, ["child-a"])
})

// ---- Reading ------------------------------------------------------------------------------------------------

test("list is ordered by job number, get looks a job up, latest is the highest", async () => {
  const jobs = createJobs(new FakePort(), fakeClock())

  await jobs.start(SESSION, "one")
  await jobs.end(SESSION)
  await jobs.start(SESSION, "two")
  await jobs.end(SESSION)
  await jobs.start(SESSION, "three")

  const list = await jobs.list(SESSION)
  assert.deepEqual(list.map((m) => m.job), [1, 2, 3])
  assert.equal((await jobs.get(SESSION, 2))?.label, "two")
  assert.equal(await jobs.get(SESSION, 99), undefined)
  assert.equal((await jobs.latest(SESSION))?.job, 3)
  assert.equal(await jobs.latest("ses_none"), undefined)
})

test("labels are trimmed and blank labels are ignored", async () => {
  const jobs = createJobs(new FakePort(), fakeClock())

  assert.equal((await jobs.start(SESSION, "  hello  ")).label, "hello")
  assert.equal((await jobs.start(SESSION, "   ")).label, undefined)
  assert.equal((await jobs.start(SESSION, "")).label, undefined)
})

test("malformed stored entries are ignored", async () => {
  const port = new FakePort()
  const jobs = createJobs(port, fakeClock())

  port.seed("job:ses_m:000009", { job: 9, sessionID: "ses_m", start: 1, status: "bogus", children: [] })
  port.seed("job:ses_m:000010", { job: 10, sessionID: "ses_m", start: 1, status: "open", children: [1] })
  port.seed("job:ses_m:000011", null)
  port.seed("job:ses_m:000012", { job: "12", sessionID: "ses_m", start: 1, status: "open", children: [] })
  port.seed("job:ses_m:000013", { job: 13, sessionID: "someone_else", start: 1, status: "open", children: [] })

  assert.deepEqual(await jobs.list("ses_m"), [])
  assert.equal(await jobs.get("ses_m", 9), undefined)

  // The malformed job numbers do not advance numbering.
  assert.equal((await jobs.start("ses_m")).job, 1)
})

// ---- Concurrency --------------------------------------------------------------------------------------------

test("20 concurrent attaches keep every child without losing updates", async () => {
  const jobs = createJobs(new FakePort(), fakeClock())
  const ids = Array.from({ length: 20 }, (_, i) => `child-${i}`)

  await Promise.all(ids.map((id) => jobs.attach(SESSION, id)))

  const list = await jobs.list(SESSION)
  assert.equal(list.length, 1)
  assert.equal(list[0].status, "open")
  assert.deepEqual([...list[0].children].sort(), [...ids].sort())
  assert.equal(new Set(list[0].children).size, 20)
})

test("concurrent starts allocate distinct job numbers and leave one job open", async () => {
  const jobs = createJobs(new FakePort(), fakeClock())

  await Promise.all([jobs.start(SESSION), jobs.start(SESSION), jobs.start(SESSION)])

  const list = await jobs.list(SESSION)
  assert.deepEqual(list.map((m) => m.job), [1, 2, 3])
  assert.equal(list.filter((m) => m.status === "open").length, 1)
})

// ---- Prune --------------------------------------------------------------------------------------------------

test("prune removes only markers of vanished sessions, counts them, and follows scan cursors", async () => {
  const port = new FakePort()
  const jobs = createJobs(port, fakeClock())

  // 120 gone + 5 kept markers -> more than one 100-entry page.
  for (let i = 1; i <= 120; i++) {
    port.seed(`job:ses_gone:${String(i).padStart(6, "0")}`, {
      job: i,
      sessionID: "ses_gone",
      start: i,
      end: i + 1,
      status: "closed",
      children: [],
    })
  }
  for (let i = 1; i <= 5; i++) {
    port.seed(`job:ses_kept:${String(i).padStart(6, "0")}`, {
      job: i,
      sessionID: "ses_kept",
      start: i,
      end: i + 1,
      status: "closed",
      children: [],
    })
  }

  const seen: string[] = []
  const before = port.scanCalls
  const removed = await jobs.prune({
    exists: async (sessionID) => {
      seen.push(sessionID)
      return sessionID === "ses_kept"
    },
  })

  assert.equal(removed, 120)
  assert.deepEqual([...seen].sort(), ["ses_gone", "ses_kept"])
  assert.ok(port.scanCalls - before >= 2, "prune must follow `next` cursors across pages")
  assert.equal((await jobs.list("ses_kept")).length, 5)
  assert.equal((await jobs.list("ses_gone")).length, 0)
})

// ---- reconcile ----------------------------------------------------------------------------------------------

function marker(overrides: Partial<JobMarker> = {}): JobMarker {
  return { job: 1, sessionID: "s", start: 100, status: "open", children: [], ...overrides }
}

test("reconcile selects unattached children inside [start, end)", () => {
  const m = marker({ start: 100, end: 200, children: ["kept"] })
  const refs: ChildRef[] = [
    { id: "before", created: 50 },
    { id: "atStart", created: 100 },
    { id: "inside", created: 150 },
    { id: "atEnd", created: 200 },
    { id: "after", created: 250 },
    { id: "kept", created: 150 },
  ]
  assert.deepEqual(reconcile(m, undefined, refs), ["atStart", "inside"])
})

test("reconcile uses nextStart as the exclusive upper bound of an open job", () => {
  const m = marker({ start: 100, end: undefined })
  const refs: ChildRef[] = [
    { id: "a", created: 150 },
    { id: "b", created: 300 },
  ]
  assert.deepEqual(reconcile(m, 300, refs), ["a"])
})

test("reconcile with an open job and no nextStart has no upper bound", () => {
  const m = marker({ start: 100, end: undefined })
  assert.deepEqual(reconcile(m, undefined, [{ id: "late", created: 99999 }]), ["late"])
})

test("reconcile orders by created then id", () => {
  const m = marker({ start: 0 })
  const refs: ChildRef[] = [
    { id: "z", created: 10 },
    { id: "a", created: 10 },
    { id: "m", created: 5 },
  ]
  assert.deepEqual(reconcile(m, undefined, refs), ["m", "a", "z"])
})

test("reconcile returns nothing for an empty window", () => {
  const m = marker({ start: 100, end: 100 })
  assert.deepEqual(reconcile(m, undefined, [{ id: "x", created: 100 }]), [])
})
