import { test } from "node:test"
import assert from "node:assert/strict"
import { createJobs } from "../../../src/metrics/jobs.ts"
import type { Jobs } from "../../../src/metrics/jobs.ts"
import { createMetrics, parseAssessScope, parseScope } from "../../../src/metrics/service.ts"
import type {
  ChildInfo,
  ChildRef,
  ModelKey,
  OrchestratorStep,
  Price,
  ScopeParse,
  SessionSource,
  StepsRead,
  StorageEntry,
  StoragePort,
  StoredValue,
  Tokens,
} from "../../../src/metrics/types.ts"

const SESSION = "ses_a"
const USAGE = "Usage: /metrics | /metrics job <n> | /metrics session [id] | /metrics debug [n]"

// ---- Fakes --------------------------------------------------------------------------------------------------

class FakePort implements StoragePort {
  private readonly data = new Map<string, StoredValue>()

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

function fakeClock(start = 1000) {
  let now = start
  return {
    now: (): number => now,
    set: (value: number): void => {
      now = value
    },
  }
}

function tokens(partial: Partial<Tokens> = {}): Tokens {
  return { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, reasoning: 0, ...partial }
}

function childInfo(id: string, overrides: Partial<ChildInfo> = {}): ChildInfo {
  return {
    id,
    parentID: SESSION,
    agent: "complexity-low",
    created: 0,
    tokens: tokens(),
    cost: undefined,
    price: "priced",
    ...overrides,
  }
}

function orchestratorStep(created: number, overrides: Partial<OrchestratorStep> = {}): OrchestratorStep {
  return {
    created,
    completed: created + 10,
    model: { providerID: "acme", id: "m" },
    tokens: tokens({ input: 1 }),
    cost: 0,
    price: "priced",
    ...overrides,
  }
}

interface SourceOptions {
  readonly refs?: readonly ChildRef[]
  readonly children?: (parentID: string) => Promise<readonly ChildRef[]>
  readonly childMap?: ReadonlyMap<string, ChildInfo | undefined>
  readonly child?: (childID: string) => Promise<ChildInfo | undefined>
  readonly texts?: ReadonlyMap<string, string | undefined>
  readonly finalText?: (childID: string) => Promise<string | undefined>
  readonly steps?: (sessionID: string, from: number, to: number) => Promise<StepsRead>
  readonly allSteps?: readonly OrchestratorStep[]
  readonly complete?: boolean
  readonly priceOf?: (model: ModelKey) => Promise<Price>
}

function makeSource(opts: SourceOptions = {}): SessionSource {
  const refs = opts.refs ?? []
  return {
    children: opts.children ?? (async () => refs),
    child: opts.child ?? (async (id) => (opts.childMap === undefined ? undefined : opts.childMap.get(id))),
    finalText: opts.finalText ?? (async (id) => (opts.texts === undefined ? undefined : opts.texts.get(id))),
    steps:
      opts.steps ??
      (async (_sessionID, from, to) => {
        const all = opts.allSteps ?? []
        return { steps: all.filter((step) => step.created >= from && step.created <= to), complete: opts.complete ?? true }
      }),
    priceOf: opts.priceOf ?? (async () => "unknown"),
    exists: async () => true,
  }
}

interface Fixture {
  readonly jobs: Jobs
  readonly clock: ReturnType<typeof fakeClock>
}

function fixture(start = 1000): Fixture {
  const clock = fakeClock(start)
  return { jobs: createJobs(new FakePort(), clock), clock }
}

/** Starts a job at `start`, attaches `children`, and closes it at `end`. */
async function closedJob(
  { jobs, clock }: Fixture,
  sessionID: string,
  start: number,
  end: number,
  children: readonly string[] = [],
  label?: string,
): Promise<void> {
  clock.set(start)
  await jobs.start(sessionID, label)
  for (const child of children) await jobs.attach(sessionID, child)
  clock.set(end)
  await jobs.end(sessionID)
}

const metrics = (f: Fixture, source: SessionSource, debug?: (limit: number) => Promise<string | undefined>) =>
  createMetrics(debug === undefined ? { jobs: f.jobs, source, clock: f.clock } : { jobs: f.jobs, source, clock: f.clock, debug })

// ---- parseScope ---------------------------------------------------------------------------------------------

test("parseScope accepts every documented form", () => {
  const cases: ReadonlyArray<readonly [string, ScopeParse]> = [
    ["", { ok: true, scope: { kind: "latest" } }],
    ["   ", { ok: true, scope: { kind: "latest" } }],
    ["/metrics", { ok: true, scope: { kind: "latest" } }],
    ["/metrics   ", { ok: true, scope: { kind: "latest" } }],
    ["job 3", { ok: true, scope: { kind: "job", job: 3 } }],
    ["/metrics job 3", { ok: true, scope: { kind: "job", job: 3 } }],
    ["JOB 4", { ok: true, scope: { kind: "job", job: 4 } }],
    ["  /Metrics   job   5  ", { ok: true, scope: { kind: "job", job: 5 } }],
    ["session", { ok: true, scope: { kind: "session" } }],
    ["SESSION", { ok: true, scope: { kind: "session" } }],
    ["session ses_abc", { ok: true, scope: { kind: "session", sessionID: "ses_abc" } }],
    ["/metrics session ses_abc", { ok: true, scope: { kind: "session", sessionID: "ses_abc" } }],
    ["debug", { ok: true, scope: { kind: "debug" } }],
    ["debug 5", { ok: true, scope: { kind: "debug", job: 5 } }],
    ["/metrics debug 7", { ok: true, scope: { kind: "debug", job: 7 } }],
  ]
  for (const [input, expected] of cases) {
    assert.deepEqual(parseScope(input), expected, `input: ${JSON.stringify(input)}`)
  }
})

test("parseScope rejects bad input with the exact usage message", () => {
  const bad = [
    "job 0",
    "job -1",
    "job x",
    "job 1 2",
    "job",
    "session a b",
    "bogus",
    "/metrics bogus",
    "/metricsfoo",
    "debug x",
    "debug 0",
    "debug 1 2",
  ]
  for (const input of bad) {
    const parsed = parseScope(input)
    assert.deepEqual(parsed, { ok: false, message: USAGE }, `input: ${JSON.stringify(input)}`)
    assert.equal(parsed.ok === false && parsed.message, USAGE)
  }
})

// ---- latest / not found -------------------------------------------------------------------------------------

test("latest with no job renders the not-found text", async () => {
  const f = fixture()
  const text = await metrics(f, makeSource()).report({ kind: "latest" }, SESSION)
  assert.equal(text, "No jobs recorded for this session yet. Metrics appear once the orchestrator has started a job.")
})

test("latest renders the table header, every tier row and the legend", async () => {
  const f = fixture()
  await closedJob(f, SESSION, 100, 200)
  const text = await metrics(f, makeSource()).report({ kind: "latest" }, SESSION)
  assert.ok(text.includes("| tier | n | esc | fail | busy | in | cache | out | in/n | out/n | $ |"))
  assert.ok(text.includes("| low |"))
  assert.ok(text.includes("| medium |"))
  assert.ok(text.includes("| high |"))
  assert.ok(text.includes("| orch |"))
  assert.ok(text.includes("| **total** |"))
  assert.ok(text.includes("**Legend**"))
  assert.ok(text.includes("- **n** dispatches; **esc** escalated; **fail** errored with no reply"))
})

// ---- job reports --------------------------------------------------------------------------------------------

test("a job with done, escalated and failed children yields the right n/esc/fail", async () => {
  const f = fixture()
  await closedJob(f, SESSION, 100, 200, ["c1", "c2", "c3"])
  const source = makeSource({
    childMap: new Map<string, ChildInfo | undefined>([
      [
        "c1",
        childInfo("c1", { agent: "complexity-low", outcome: "succeeded", busy: 110, idle: 140, created: 105, tokens: tokens({ input: 10 }) }),
      ],
      [
        "c2",
        childInfo("c2", { agent: "complexity-medium", outcome: "succeeded", busy: 120, idle: 150, created: 106, tokens: tokens({ input: 20 }) }),
      ],
      [
        "c3",
        childInfo("c3", {
          agent: "complexity-high",
          outcome: "failed",
          busy: 130,
          idle: 160,
          created: 107,
          error: { type: "provider", status: 500 },
        }),
      ],
    ]),
    texts: new Map<string, string | undefined>([
      ["c1", "DONE: ok"],
      ["c2", "ESCALATE: high - too hard"],
    ]),
  })

  const text = await metrics(f, source).report({ kind: "latest" }, SESSION)

  assert.ok(text.includes("| low | 1 | 0 | 0 |"), text)
  assert.ok(text.includes("| medium | 1 | 1 | 0 |"), text)
  assert.ok(text.includes("| high | 1 | 0 | 1 |"), text)
  assert.ok(text.includes("| **total** | 3 | 1 | 1 |"), text)
})

test("a deleted child is skipped", async () => {
  const f = fixture()
  await closedJob(f, SESSION, 100, 200, ["c1", "c2"])
  const source = makeSource({
    childMap: new Map<string, ChildInfo | undefined>([
      ["c1", childInfo("c1", { agent: "complexity-low", outcome: "succeeded", busy: 110, idle: 140, created: 105 })],
      ["c2", undefined],
    ]),
  })

  const text = await metrics(f, source).report({ kind: "latest" }, SESSION)
  assert.ok(text.includes("| **total** | 1 | 0 | 0 |"), text)
})

test("reconcile attributes a child that was not attached", async () => {
  const f = fixture()
  await closedJob(f, SESSION, 100, 200)
  const source = makeSource({
    refs: [{ id: "rx", created: 150 }],
    childMap: new Map<string, ChildInfo | undefined>([
      ["rx", childInfo("rx", { agent: "complexity-low", outcome: "succeeded", busy: 160, idle: 180, created: 150 })],
    ]),
  })

  const text = await metrics(f, source).report({ kind: "latest" }, SESSION)
  assert.ok(text.includes("| **total** | 1 | 0 | 0 |"), text)
  assert.ok(text.includes("1 dispatch(es) were found by reconciliation rather than recorded live."), text)
})

test("an open job reads orchestrator steps up to clock.now()", async () => {
  const f = fixture()
  f.clock.set(100)
  await f.jobs.start(SESSION)
  f.clock.set(500)

  const windows: Array<{ readonly from: number; readonly to: number }> = []
  const source = makeSource({
    steps: async (_sessionID, from, to) => {
      windows.push({ from, to })
      return { steps: [orchestratorStep(200)], complete: true }
    },
  })

  await metrics(f, source).report({ kind: "latest" }, SESSION)
  assert.deepEqual(windows, [{ from: 100, to: 500 }])
})

test("an incomplete step read marks the report as truncated", async () => {
  const f = fixture()
  await closedJob(f, SESSION, 100, 200)
  const source = makeSource({ allSteps: [orchestratorStep(150)], complete: false })

  const text = await metrics(f, source).report({ kind: "latest" }, SESSION)
  assert.ok(text.includes("older orchestrator steps are no longer visible"), text)
  assert.ok(text.includes("| orch | - | - | - | ≥"), text)
})

// ---- session reports ----------------------------------------------------------------------------------------

test("a session report sums two jobs and shows the other row for steps outside them", async () => {
  const f = fixture(500)
  await closedJob(f, SESSION, 100, 200, ["c1"])
  await closedJob(f, SESSION, 300, 400, ["c2"])

  const source = makeSource({
    allSteps: [
      orchestratorStep(50, { tokens: tokens({ input: 10 }) }),
      orchestratorStep(150, { tokens: tokens({ input: 100 }) }),
      orchestratorStep(250, { tokens: tokens({ input: 20 }) }),
      orchestratorStep(350, { tokens: tokens({ input: 200 }) }),
    ],
    childMap: new Map<string, ChildInfo | undefined>([
      ["c1", childInfo("c1", { agent: "complexity-low", outcome: "succeeded", busy: 110, idle: 140, created: 105 })],
      ["c2", childInfo("c2", { agent: "complexity-medium", outcome: "succeeded", busy: 310, idle: 340, created: 305 })],
    ]),
  })

  const text = await metrics(f, source).report({ kind: "session" }, SESSION)

  assert.ok(text.includes("**session ses_a** · 2 job(s)"), text)
  assert.ok(text.includes("| low | 1 | 0 | 0 |"), text)
  assert.ok(text.includes("| medium | 1 | 0 | 0 |"), text)
  assert.ok(text.includes("| other | 2 | 0 | 0 |"), text)
  // Two jobs plus the "other" row.
  assert.ok(text.includes("Jobs:\n- **#1**"), text)
  assert.ok(text.includes("- **#2**"), text)
})

test("a session scope with an explicit id reports that session", async () => {
  const f = fixture()
  await closedJob(f, "ses_other", 100, 200)

  const text = await metrics(f, makeSource()).report({ kind: "session", sessionID: "ses_other" }, SESSION)
  assert.ok(text.includes("**session ses_other** · 1 job(s)"), text)
})

test("a session with no jobs renders the not-found text", async () => {
  const f = fixture()
  const text = await metrics(f, makeSource()).report({ kind: "session" }, SESSION)
  assert.equal(text, "No jobs recorded for this session yet. Metrics appear once the orchestrator has started a job.")
})

// ---- debug --------------------------------------------------------------------------------------------------

test("a debug scope without a reader renders not-found", async () => {
  const f = fixture()
  const text = await metrics(f, makeSource()).report({ kind: "debug" }, SESSION)
  assert.equal(text, "No debug records. Enable the telemetry option to collect them.")
})

test("a debug scope delegates to the optional reader with the default and explicit limits", async () => {
  const f = fixture()
  const seen: number[] = []
  const debug = async (limit: number): Promise<string | undefined> => {
    seen.push(limit)
    return `debug ${limit}`
  }
  const report = metrics(f, makeSource(), debug)

  assert.equal(await report.report({ kind: "debug" }, SESSION), "debug 20")
  assert.equal(await report.report({ kind: "debug", job: 3 }, SESSION), "debug 3")
  assert.deepEqual(seen, [20, 3])
})

test("a debug reader that returns undefined falls back to not-found", async () => {
  const f = fixture()
  const text = await metrics(f, makeSource(), async () => undefined).report({ kind: "debug" }, SESSION)
  assert.equal(text, "No debug records. Enable the telemetry option to collect them.")
})

// ---- error propagation and concurrency ----------------------------------------------------------------------

test("a source whose child lookup throws makes report reject", async () => {
  const f = fixture()
  await closedJob(f, SESSION, 100, 200, ["c1"])
  const source = makeSource({
    child: async () => {
      throw new Error("boom")
    },
  })
  await assert.rejects(
    () => metrics(f, source).report({ kind: "latest" }, SESSION),
    (error) => error instanceof Error && error.message === "boom",
  )
})

test("no more than four children are classified at the same time", async () => {
  const f = fixture()
  const ids = Array.from({ length: 10 }, (_, index) => `c${index}`)
  await closedJob(f, SESSION, 100, 200, ids)

  let active = 0
  let maxActive = 0
  const source = makeSource({
    child: async (id) => {
      active += 1
      maxActive = Math.max(maxActive, active)
      await Promise.resolve()
      active -= 1
      return childInfo(id, { agent: "complexity-low", outcome: "succeeded", busy: 110, idle: 140, created: 105 })
    },
  })

  const text = await metrics(f, source).report({ kind: "latest" }, SESSION)
  assert.ok(maxActive <= 4, `max concurrency was ${maxActive}`)
  assert.ok(maxActive >= 2, `max concurrency was ${maxActive}`)
  assert.ok(text.includes("| **total** | 10 |"), text)
})

// ---- parseAssessScope ---------------------------------------------------------------------------------------

const ASSESS_USAGE = "Usage: /self-assessment | /self-assessment job <n> | /self-assessment session [id]"

test("parseAssessScope accepts every documented form, tolerating case and spaces", () => {
  const cases: ReadonlyArray<readonly [string, ScopeParse]> = [
    ["", { ok: true, scope: { kind: "latest" } }],
    ["   ", { ok: true, scope: { kind: "latest" } }],
    ["/self-assessment", { ok: true, scope: { kind: "latest" } }],
    ["/self-assessment   ", { ok: true, scope: { kind: "latest" } }],
    ["job 3", { ok: true, scope: { kind: "job", job: 3 } }],
    ["/self-assessment job 3", { ok: true, scope: { kind: "job", job: 3 } }],
    ["JOB 4", { ok: true, scope: { kind: "job", job: 4 } }],
    ["  /Self-Assessment   job   5  ", { ok: true, scope: { kind: "job", job: 5 } }],
    ["session", { ok: true, scope: { kind: "session" } }],
    ["SESSION", { ok: true, scope: { kind: "session" } }],
    ["session ses_abc", { ok: true, scope: { kind: "session", sessionID: "ses_abc" } }],
    ["/self-assessment session ses_abc", { ok: true, scope: { kind: "session", sessionID: "ses_abc" } }],
  ]
  for (const [input, expected] of cases) {
    assert.deepEqual(parseAssessScope(input), expected, `input: ${JSON.stringify(input)}`)
  }
})

test("parseAssessScope rejects debug and malformed input with the exact usage message", () => {
  const bad = [
    "debug",
    "debug 5",
    "/self-assessment debug",
    "/metrics",
    "/metrics job 3",
    "job 0",
    "job -1",
    "job x",
    "job 1 2",
    "job",
    "session a b",
    "bogus",
    "/self-assessment bogus",
    "/self-assessmentfoo",
  ]
  for (const input of bad) {
    assert.deepEqual(parseAssessScope(input), { ok: false, message: ASSESS_USAGE }, `input: ${JSON.stringify(input)}`)
  }
})

// ---- assess -------------------------------------------------------------------------------------------------

/** A source with a done low dispatch and an escalated medium→high dispatch. */
function assessSource(): SessionSource {
  return makeSource({
    childMap: new Map<string, ChildInfo | undefined>([
      [
        "c1",
        childInfo("c1", { agent: "complexity-low", outcome: "succeeded", busy: 110, idle: 140, created: 105, tokens: tokens({ input: 10, output: 5 }) }),
      ],
      [
        "c2",
        childInfo("c2", { agent: "complexity-medium", outcome: "succeeded", busy: 120, idle: 150, created: 106, tokens: tokens({ input: 20, output: 8 }) }),
      ],
    ]),
    texts: new Map<string, string | undefined>([
      ["c1", "DONE: ok"],
      ["c2", "ESCALATE: high - too hard"],
    ]),
  })
}

test("assess latest renders the facts text with the per-dispatch lines", async () => {
  const f = fixture()
  await closedJob(f, SESSION, 100, 200, ["c1", "c2"])
  const text = await metrics(f, assessSource()).assess({ kind: "latest" }, SESSION)
  assert.ok(text.includes("**Dispatches**"), text)
  assert.ok(text.includes("**Computed**"), text)
  assert.ok(text.includes("- c1 · low · done · 0m00s · in 10 / out 5"), text)
  assert.ok(text.includes("- c2 · medium · escalated→high · 0m00s · in 20 / out 8"), text)
})

test("assess job <n> renders only that job", async () => {
  const f = fixture()
  await closedJob(f, SESSION, 100, 200, ["c1"], "first")
  await closedJob(f, SESSION, 300, 400, ["c2"], "second")
  const text = await metrics(f, assessSource()).assess({ kind: "job", job: 1 }, SESSION)
  assert.ok(text.includes("**job 1**"), text)
  assert.ok(text.includes("- c1 · low · done"), text)
  assert.ok(!text.includes("in 20 / out 8"), text)
})

test("assess job <n> with no such job renders the not-found text", async () => {
  const f = fixture()
  await closedJob(f, SESSION, 100, 200)
  const text = await metrics(f, makeSource()).assess({ kind: "job", job: 9 }, SESSION)
  assert.equal(text, "Job 9 was not found in this session.")
})

test("assess session renders a session facts text with the per-dispatch lines", async () => {
  const f = fixture(500)
  await closedJob(f, SESSION, 100, 200, ["c1"])
  await closedJob(f, SESSION, 300, 400, ["c2"])
  const text = await metrics(f, assessSource()).assess({ kind: "session" }, SESSION)
  assert.ok(text.includes("**Dispatches**"), text)
  assert.ok(text.includes("**Computed**"), text)
  assert.ok(text.includes("- #1"), text)
  assert.ok(text.includes("- c1 · low · done · 0m00s · in 10 / out 5"), text)
  assert.ok(text.includes("- c2 · medium · escalated→high · 0m00s · in 20 / out 8"), text)
})

test("assess on an open job includes the open-job note", async () => {
  const f = fixture()
  f.clock.set(100)
  await f.jobs.start(SESSION)
  await f.jobs.attach(SESSION, "c1")
  f.clock.set(500)

  const source = makeSource({
    childMap: new Map<string, ChildInfo | undefined>([
      ["c1", childInfo("c1", { agent: "complexity-low", outcome: "succeeded", busy: 110, idle: 140, created: 105 })],
    ]),
    allSteps: [orchestratorStep(200)],
  })

  const text = await metrics(f, source).assess({ kind: "latest" }, SESSION)
  assert.ok(text.includes("Job still open: tasks may be pending."), text)
})
