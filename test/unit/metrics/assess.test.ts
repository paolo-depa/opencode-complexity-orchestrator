import { test } from "node:test"
import assert from "node:assert/strict"
import { computeNumbers, renderAssessFacts } from "../../../src/metrics/assess.ts"
import type { AssessFacts, AssessInput, Dispatch, JobReport, ReportRow, RowKey, SessionReport, TierStats, Tokens } from "../../../src/metrics/types.ts"

function tokens(partial: Partial<Tokens> = {}): Tokens {
  return { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, reasoning: 0, ...partial }
}

function stats(partial: Partial<TierStats> = {}): TierStats {
  return { n: 0, esc: 0, fail: 0, blocked: 0, running: 0, busyMs: 0, tokens: tokens(), cost: { usd: 0, state: "exact" }, ...partial }
}

function row(key: RowKey, s: TierStats = stats()): ReportRow {
  return { key, stats: s }
}

function dispatch(over: Partial<Dispatch> = {}): Dispatch {
  return {
    childID: "c1",
    parentID: "p",
    tier: "low",
    outcome: "done",
    created: 1000,
    running: false,
    tokens: tokens(),
    cost: undefined,
    price: "priced",
    ...over,
  }
}

function job(over: Partial<JobReport> = {}): JobReport {
  return {
    sessionID: "s",
    job: 1,
    status: "closed",
    start: 0,
    rows: [row("low"), row("medium"), row("high"), row("orch"), row("total")],
    blocked: [],
    failures: [],
    reconciled: 0,
    orchTruncated: false,
    ...over,
  }
}

function session(over: Partial<SessionReport> = {}): SessionReport {
  return {
    sessionID: "s",
    rows: [row("low"), row("medium"), row("high"), row("orch"), row("total")],
    jobs: [],
    orchTruncated: false,
    ...over,
  }
}

function input(report: JobReport, dispatches: readonly Dispatch[]): AssessInput {
  return { report, dispatches }
}

function jobFacts(report: JobReport, dispatches: readonly Dispatch[]): AssessFacts {
  return { kind: "job", input: input(report, dispatches) }
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const key of Object.keys(value as object)) deepFreeze((value as Record<string, unknown>)[key])
  }
  return value
}

function assertClean(text: string): void {
  assert.ok(!text.includes("\t"), "output contains a tab")
  for (const line of text.split("\n")) assert.equal(line, line.trimEnd(), `trailing space in: ${JSON.stringify(line)}`)
}

const DISPATCH_LINE = /^- \S+ · (?:low|medium|high) · /
function dispatchLines(text: string): string[] {
  return text.split("\n").filter((line) => DISPATCH_LINE.test(line))
}

function many(count: number): Dispatch[] {
  return Array.from({ length: count }, (_, i) => dispatch({ childID: `c${i + 1}`, tokens: tokens({ input: i + 1 }) }))
}

// ---- zero dispatches -----------------------------------------------------------------------------------------

test("a job with no dispatches still has the sections, with n/a and no division by zero", () => {
  const text = renderAssessFacts(jobFacts(job(), []))
  assert.ok(text.includes("**Dispatches**"))
  assert.ok(text.includes("**Computed**"))
  assert.ok(text.includes("- Orchestrator token share: n/a"))
  assert.ok(text.includes("- Orchestrator cost share: n/a"))
  assert.ok(text.includes("- Escalation waste: 0 tokens (n/a of dispatch tokens)"))
  assert.ok(!text.includes("Outliers"))
  assert.ok(!text.includes("more dispatches"))
  assert.ok(!text.includes("NaN"))
  assert.ok(!text.includes("undefined"))
  assert.ok(!text.includes("Infinity"))
  assertClean(text)
})

// ---- dispatch line format ------------------------------------------------------------------------------------

test("dispatch lines carry the id, tier, outcome, run time and in/out tokens only", () => {
  const ds = [
    dispatch({ childID: "d1", outcome: "done", start: 0, end: 1000, tokens: tokens({ input: 10, output: 5 }) }),
    dispatch({ childID: "e1", outcome: "escalated", escalatesTo: "high" }),
    dispatch({ childID: "e2", outcome: "escalated" }),
    dispatch({ childID: "b1", outcome: "blocked" }),
    dispatch({ childID: "f1", outcome: "failed", failure: "quota" }),
    dispatch({ childID: "r1", running: true }),
  ]
  const text = renderAssessFacts(jobFacts(job(), ds))
  assert.ok(text.includes("- d1 · low · done · 0m01s · in 10 / out 5"))
  assert.ok(text.includes("- e1 · low · escalated→high · - · in 0 / out 0"))
  assert.ok(text.includes("- e2 · low · escalated · - · in 0 / out 0"))
  assert.ok(text.includes("- b1 · low · blocked · - · in 0 / out 0"))
  assert.ok(text.includes("- f1 · low · failed (quota) · - · in 0 / out 0"))
  assert.ok(text.includes("- r1 · low · running · - · in 0 / out 0"))

  for (const line of dispatchLines(text)) {
    assert.match(
      line,
      /^- [\w-]+ · (?:low|medium|high) · (?:done|running|escalated|escalated→(?:low|medium|high)|blocked|failed(?: \([a-z-]+\))?) · (?:\d+m\d+s|-) · in [\d.]+[kM]? \/ out [\d.]+[kM]?$/,
    )
  }
  assertClean(text)
})

test("a failed dispatch with no failure class renders plain failed, not failed (…)", () => {
  const text = renderAssessFacts(jobFacts(job(), [dispatch({ childID: "f1", outcome: "failed" })]))
  assert.ok(text.includes("- f1 · low · failed · - · in 0 / out 0"))
  assert.ok(!text.includes("failed ("))
  assertClean(text)
})

test("in counts input+cacheRead+cacheWrite and out counts output+reasoning", () => {
  const text = renderAssessFacts(
    jobFacts(job(), [dispatch({ childID: "c1", tokens: tokens({ input: 10, cacheRead: 20, cacheWrite: 30, output: 40, reasoning: 50 }) })]),
  )
  assert.ok(text.includes("in 60 / out 90"))
})

// ---- job truncation ------------------------------------------------------------------------------------------

test("exactly 30 dispatches are all shown in chronological order, without a truncation note", () => {
  const text = renderAssessFacts(jobFacts(job(), many(30)))
  const lines = dispatchLines(text)
  assert.equal(lines.length, 30)
  assert.ok(lines[0].startsWith("- c1 ·"))
  assert.ok(lines[29].startsWith("- c30 ·"))
  assert.ok(!text.includes("more dispatches"))
  assert.ok(!text.includes("Dispatch list truncated"))
  assertClean(text)
})

test("31 dispatches: top 30 by total tokens descending, the omitted ones summed in +N more", () => {
  const text = renderAssessFacts(jobFacts(job(), many(31)))
  const lines = dispatchLines(text)
  assert.equal(lines.length, 30)
  assert.ok(lines[0].startsWith("- c31 ·"))
  assert.ok(lines[29].startsWith("- c2 ·"))
  assert.ok(!text.includes("- c1 ·"))
  assert.ok(text.includes("+1 more dispatches, 1 in / 0 out"))
  assert.ok(text.includes("Dispatch list truncated: showing 30 of 31."))
  assertClean(text)
})

test("ties keep the original order when more than 30 are truncated", () => {
  const ds = Array.from({ length: 31 }, (_, i) => dispatch({ childID: `c${i + 1}`, tokens: tokens({ input: 5 }) }))
  const text = renderAssessFacts(jobFacts(job(), ds))
  const lines = dispatchLines(text)
  assert.ok(lines[0].startsWith("- c1 ·"))
  assert.ok(lines[29].startsWith("- c30 ·"))
  assert.ok(!text.includes("- c31 ·"))
  assert.ok(text.includes("+1 more dispatches, 5 in / 0 out"))
  assertClean(text)
})

// ---- session scope -------------------------------------------------------------------------------------------

test("session scope: one summary line per job then the 10 most expensive dispatches across the session", () => {
  const j1 = job({
    job: 1,
    label: "alpha",
    rows: [
      row("low"),
      row("medium"),
      row("high"),
      row("orch", stats({ tokens: tokens({ input: 25 }) })),
      row("total", stats({ n: 6, tokens: tokens({ input: 100 }) })),
    ],
  })
  const j2 = job({
    job: 2,
    rows: [row("low"), row("medium"), row("high"), row("orch"), row("total", stats({ n: 6 }))],
  })
  const inputs = [
    input(j1, Array.from({ length: 6 }, (_, i) => dispatch({ childID: `a${i + 1}`, tokens: tokens({ input: i + 1 }) }))),
    input(j2, Array.from({ length: 6 }, (_, i) => dispatch({ childID: `b${i + 7}`, tokens: tokens({ input: i + 7 }) }))),
  ]
  const sessionReport = session({
    rows: [
      row("low"),
      row("medium"),
      row("high"),
      row("orch", stats({ tokens: tokens({ input: 25 }) })),
      row("total", stats({ n: 12, tokens: tokens({ input: 200 }), cost: { usd: 10, state: "exact" } })),
    ],
    jobs: [],
  })

  const text = renderAssessFacts({ kind: "session", session: sessionReport, inputs })
  assert.ok(text.includes('- #1 "alpha" · closed · 6 disp · 0 esc · 100 in / 0 out · orch 25.0%'))
  assert.ok(text.includes("- #2 · closed · 6 disp · 0 esc · 0 in / 0 out · orch -"))

  const lines = dispatchLines(text)
  assert.equal(lines.length, 10)
  assert.ok(lines[0].startsWith("- b12 ·"))
  assert.ok(lines[9].startsWith("- a3 ·"))
  assert.ok(text.includes("+2 more dispatches, 3 in / 0 out"))
  assert.ok(text.includes("Dispatch list truncated: showing 10 of 12."))
  assertClean(text)
})

// ---- computed numbers ----------------------------------------------------------------------------------------

test("session scope: more dispatches than the session limit adds the +N more line", () => {
  const dispatches = Array.from({ length: 11 }, (_, i) => dispatch({ childID: `c${i + 1}`, tokens: tokens({ input: i + 1 }) }))
  const j1 = job({ job: 1, rows: [row("low"), row("medium"), row("high"), row("orch"), row("total", stats({ n: 11 }))] })
  const text = renderAssessFacts({ kind: "session", session: session({ jobs: [] }), inputs: [input(j1, dispatches)] })

  assert.equal(dispatchLines(text).length, 10)
  assert.ok(text.includes("+1 more dispatches, 1 in / 0 out"))
  assert.ok(text.includes("Dispatch list truncated: showing 10 of 11."))
  assertClean(text)
})

test("computeNumbers: orchestrator token and cost shares", () => {
  const report = job({
    rows: [
      row("low"),
      row("medium"),
      row("high"),
      row("orch", stats({ tokens: tokens({ input: 10 }), cost: { usd: 2.5, state: "exact" } })),
      row("total", stats({ tokens: tokens({ input: 40 }), cost: { usd: 10, state: "exact" } })),
    ],
  })
  const numbers = computeNumbers(jobFacts(report, []))
  assert.equal(numbers.tokenShare, 0.25)
  assert.equal(numbers.costShare, 0.25)
})

test("a non-finite orchestrator token share renders n/a rather than a number", () => {
  const report = job({
    rows: [
      row("low"),
      row("medium"),
      row("high"),
      row("orch", stats({ tokens: tokens({ input: Number.POSITIVE_INFINITY }) })),
      row("total", stats({ tokens: tokens({ input: 4 }) })),
    ],
  })
  const text = renderAssessFacts(jobFacts(report, []))
  assert.ok(text.includes("- Orchestrator token share: n/a"))
  assert.ok(!text.includes("- Orchestrator token share: NaN%"))
  assert.ok(!text.includes("- Orchestrator token share: Infinity%"))
  assertClean(text)
})

test("computeNumbers: cost share is n/a unless both costs are exact/partial and total usd > 0", () => {
  const make = (orchUsd: number, orchState: "exact" | "partial" | "na" | "free", totalUsd: number, totalState: "exact" | "partial" | "na" | "free") => {
    const report = job({
      rows: [
        row("low"),
        row("medium"),
        row("high"),
        row("orch", stats({ cost: { usd: orchUsd, state: orchState } })),
        row("total", stats({ cost: { usd: totalUsd, state: totalState } })),
      ],
    })
    return computeNumbers(jobFacts(report, []))
  }
  assert.equal(make(1, "exact", 4, "exact").costShare, 0.25)
  assert.equal(make(1, "partial", 4, "partial").costShare, 0.25)
  assert.equal(make(1, "free", 4, "exact").costShare, undefined)
  assert.equal(make(1, "exact", 4, "na").costShare, undefined)
  assert.equal(make(1, "na", 4, "exact").costShare, undefined)
  assert.equal(make(0, "exact", 0, "exact").costShare, undefined)
})

test("computeNumbers: escalation rate per tier that has at least one dispatch", () => {
  const ds = [
    dispatch({ tier: "low", outcome: "escalated" }),
    dispatch({ tier: "low", outcome: "done" }),
    dispatch({ tier: "low", outcome: "escalated" }),
    dispatch({ tier: "low", outcome: "done" }),
    dispatch({ tier: "medium", outcome: "escalated" }),
    dispatch({ tier: "medium", outcome: "done" }),
  ]
  const numbers = computeNumbers(jobFacts(job(), ds))
  assert.deepEqual(numbers.escalation, [
    { tier: "low", esc: 2, n: 4, rate: 0.5 },
    { tier: "medium", esc: 1, n: 2, rate: 0.5 },
  ])
})

test("computeNumbers: escalation waste tokens and share of all dispatch tokens", () => {
  const ds = [
    dispatch({ outcome: "escalated", tokens: tokens({ input: 10, output: 2 }) }),
    dispatch({ outcome: "done", tokens: tokens({ input: 8 }) }),
    dispatch({ outcome: "escalated", tokens: tokens() }),
  ]
  const numbers = computeNumbers(jobFacts(job(), ds))
  assert.equal(numbers.wasteTokens, 12)
  assert.equal(numbers.wasteShare, 12 / 20)

  const none = computeNumbers(jobFacts(job(), [dispatch({ outcome: "done", tokens: tokens() })]))
  assert.equal(none.wasteTokens, 0)
  assert.equal(none.wasteShare, undefined)
})

test("computeNumbers: outliers need at least three dispatches in the tier", () => {
  const ds = [
    dispatch({ tier: "low", childID: "a", tokens: tokens({ input: 100 }) }),
    dispatch({ tier: "low", childID: "b", tokens: tokens({ input: 1000 }) }),
  ]
  assert.deepEqual(computeNumbers(jobFacts(job(), ds)).outliers, [])
})

test("computeNumbers: exactly 2x the tier median is flagged", () => {
  const ds = [
    dispatch({ tier: "medium", childID: "a", tokens: tokens({ input: 100 }) }),
    dispatch({ tier: "medium", childID: "b", tokens: tokens({ input: 100 }) }),
    dispatch({ tier: "medium", childID: "c", tokens: tokens({ input: 200 }) }),
  ]
  assert.deepEqual(computeNumbers(jobFacts(job(), ds)).outliers, [{ tier: "medium", childID: "c", total: 200, multiple: 2 }])
})

test("computeNumbers: below 2x the tier median is not flagged", () => {
  const ds = [
    dispatch({ tier: "high", childID: "a", tokens: tokens({ input: 100 }) }),
    dispatch({ tier: "high", childID: "b", tokens: tokens({ input: 100 }) }),
    dispatch({ tier: "high", childID: "c", tokens: tokens({ input: 199 }) }),
  ]
  assert.deepEqual(computeNumbers(jobFacts(job(), ds)).outliers, [])
})

test("computeNumbers: a zero median does not divide by zero", () => {
  const ds = [
    dispatch({ tier: "low", childID: "a", tokens: tokens() }),
    dispatch({ tier: "low", childID: "b", tokens: tokens() }),
    dispatch({ tier: "low", childID: "c", tokens: tokens() }),
  ]
  assert.deepEqual(computeNumbers(jobFacts(job(), ds)).outliers, [])
})

test("the computed block prints outliers only when some are flagged", () => {
  const flagged = [
    dispatch({ tier: "medium", childID: "a", tokens: tokens({ input: 100 }) }),
    dispatch({ tier: "medium", childID: "b", tokens: tokens({ input: 100 }) }),
    dispatch({ tier: "medium", childID: "c", tokens: tokens({ input: 200 }) }),
  ]
  const withOutlier = renderAssessFacts(jobFacts(job(), flagged))
  assert.ok(withOutlier.includes("- Outliers medium: c 2.0x"))

  const plain = renderAssessFacts(jobFacts(job(), [dispatch({ childID: "a" })]))
  assert.ok(!plain.includes("Outliers"))
})

// ---- notes ---------------------------------------------------------------------------------------------------

test("the open-job note appears only for an open job", () => {
  const open = renderAssessFacts(jobFacts(job({ status: "open" }), []))
  assert.ok(open.includes("Job still open: tasks may be pending."))
  const closed = renderAssessFacts(jobFacts(job({ status: "closed" }), []))
  assert.ok(!closed.includes("Job still open: tasks may be pending."))
})

test("the orchestrator lower-bound note appears when any report is truncated", () => {
  const truncated = renderAssessFacts(jobFacts(job({ orchTruncated: true }), []))
  assert.ok(truncated.includes("Orchestrator numbers are lower bounds (older steps hidden)."))
  const plain = renderAssessFacts(jobFacts(job({ orchTruncated: false }), []))
  assert.ok(!plain.includes("Orchestrator numbers are lower bounds (older steps hidden)."))
})

// ---- purity and safety ---------------------------------------------------------------------------------------

test("no dispatch text can appear: dispatch lines only hold ids, tiers, outcomes and numbers", () => {
  const ds = [dispatch({ childID: "c1", outcome: "failed", failure: "rate-limit" })]
  const text = renderAssessFacts(jobFacts(job(), ds))
  for (const line of dispatchLines(text)) {
    assert.match(line, /^- [\w-]+ · (?:low|medium|high) · /)
    assert.ok(!line.includes("prompt"))
    assert.ok(!line.includes("reply"))
  }
  assertClean(text)
})

test("the inputs are never mutated", () => {
  const facts = deepFreeze(
    jobFacts(
      job({ status: "open", label: "frozen" }),
      [
        dispatch({ childID: "c1", outcome: "escalated", escalatesTo: "high", start: 0, end: 10, tokens: tokens({ input: 5 }) }),
        dispatch({ childID: "c2", outcome: "done" }),
      ],
    ),
  )
  assert.doesNotThrow(() => renderAssessFacts(facts))
  assert.doesNotThrow(() => computeNumbers(facts))
})
