import { test } from "node:test"
import assert from "node:assert/strict"
import {
  combineCost,
  jobReport,
  orchStats,
  orchestratorUsage,
  sessionReport,
  sumTokens,
  tierStats,
  zeroTokens,
} from "../../../src/metrics/aggregate.ts"
import type {
  Cost,
  Dispatch,
  JobMarker,
  JobReport,
  OrchestratorStep,
  OrchestratorUsage,
  Tier,
  Tokens,
} from "../../../src/metrics/types.ts"

function tok(input: number, cacheRead = 0, cacheWrite = 0, output = 0, reasoning = 0): Tokens {
  return { input, cacheRead, cacheWrite, output, reasoning }
}

function dispatch(over: Partial<Dispatch> = {}): Dispatch {
  return {
    childID: "c1",
    parentID: "p",
    tier: "low",
    outcome: "done",
    created: 1000,
    running: false,
    tokens: zeroTokens,
    cost: undefined,
    price: "priced",
    ...over,
  }
}

function step(over: Partial<OrchestratorStep> = {}): OrchestratorStep {
  return { created: 0, tokens: zeroTokens, cost: undefined, price: "priced", ...over }
}

function marker(over: Partial<JobMarker> = {}): JobMarker {
  return { job: 1, sessionID: "s", start: 0, status: "closed", children: [], ...over }
}

function usage(over: Partial<OrchestratorUsage> = {}): OrchestratorUsage {
  return { steps: 0, durationMs: 0, tokens: zeroTokens, cost: undefined, unpricedSteps: 0, freeSteps: 0, ...over }
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const key of Object.keys(value as object)) {
      deepFreeze((value as Record<string, unknown>)[key])
    }
  }
  return value
}

// ---- empty inputs --------------------------------------------------------------------------------------------

test("empty inputs produce neutral stats", () => {
  assert.deepEqual(tierStats([]), {
    n: 0,
    esc: 0,
    fail: 0,
    blocked: 0,
    running: 0,
    busyMs: 0,
    tokens: zeroTokens,
    cost: { usd: 0, state: "exact" },
  })
  assert.deepEqual(orchestratorUsage([]), {
    steps: 0,
    durationMs: 0,
    tokens: zeroTokens,
    cost: undefined,
    unpricedSteps: 0,
    freeSteps: 0,
  })
  assert.deepEqual(orchStats(usage()), {
    n: 0,
    esc: 0,
    fail: 0,
    blocked: 0,
    running: 0,
    busyMs: 0,
    tokens: zeroTokens,
    cost: { usd: 0, state: "exact" },
  })
})

// ---- tiers and outcomes --------------------------------------------------------------------------------------

test("one tier: counts, tokens and cost of its dispatches", () => {
  const stats = tierStats([
    dispatch({ tokens: tok(1, 2, 3, 4, 5), cost: 1.5, price: "priced", start: 0, end: 100 }),
  ])
  assert.equal(stats.n, 1)
  assert.deepEqual(stats.tokens, tok(1, 2, 3, 4, 5))
  assert.equal(stats.busyMs, 100)
  assert.deepEqual(stats.cost, { usd: 1.5, state: "exact" })
})

test("all four outcomes are counted", () => {
  const stats = tierStats([
    dispatch({ outcome: "done" }),
    dispatch({ outcome: "escalated" }),
    dispatch({ outcome: "failed" }),
    dispatch({ outcome: "blocked" }),
  ])
  assert.equal(stats.n, 4)
  assert.equal(stats.esc, 1)
  assert.equal(stats.fail, 1)
  assert.equal(stats.blocked, 1)
})

test("blocked is a subset of n", () => {
  const stats = tierStats([dispatch({ outcome: "blocked" }), dispatch({ outcome: "blocked" })])
  assert.equal(stats.n, 2)
  assert.equal(stats.blocked, 2)
})

test("running is counted in n and running, but contributes no busy time", () => {
  const stats = tierStats([dispatch({ running: true, start: undefined, end: undefined })])
  assert.equal(stats.n, 1)
  assert.equal(stats.running, 1)
  assert.equal(stats.busyMs, 0)
})

// ---- busy time -----------------------------------------------------------------------------------------------

test("busy time is the sum of disjoint durations", () => {
  const ds = [
    dispatch({ start: 0, end: 100 }),
    dispatch({ start: 200, end: 300 }),
  ]
  assert.equal(tierStats(ds).busyMs, 200)
})

test("busy time sums overlapping durations", () => {
  const ds = [
    dispatch({ start: 0, end: 100 }),
    dispatch({ start: 50, end: 150 }),
  ]
  assert.equal(tierStats(ds).busyMs, 200)
})

// ---- tokens --------------------------------------------------------------------------------------------------

test("tokens are summed field by field", () => {
  const stats = tierStats([dispatch({ tokens: tok(1, 2, 3, 4, 5) }), dispatch({ tokens: tok(10, 20, 30, 40, 50) })])
  assert.deepEqual(stats.tokens, tok(11, 22, 33, 44, 55))
  assert.deepEqual(sumTokens(tok(1, 2, 3, 4, 5), tok(6, 7, 8, 9, 10)), tok(7, 9, 11, 13, 15))
})

// ---- cost branches -------------------------------------------------------------------------------------------

test("cost: all unknown prices give na with usd 0", () => {
  assert.deepEqual(tierStats([dispatch({ price: "unknown" }), dispatch({ price: "unknown" })]).cost, { usd: 0, state: "na" })
})

test("cost: all free prices give free with usd 0", () => {
  assert.deepEqual(tierStats([dispatch({ price: "free" }), dispatch({ price: "free", cost: 0 })]).cost, { usd: 0, state: "free" })
})

test("cost: all priced gives exact and sums the costs", () => {
  assert.deepEqual(tierStats([dispatch({ price: "priced", cost: 2 }), dispatch({ price: "priced", cost: 3 })]).cost, {
    usd: 5,
    state: "exact",
  })
})

test("cost: an undefined cost on a priced dispatch counts as 0", () => {
  assert.deepEqual(tierStats([dispatch({ price: "priced", cost: undefined })]).cost, { usd: 0, state: "exact" })
})

test("cost: some unknown and some priced give partial with the known sum", () => {
  assert.deepEqual(
    tierStats([dispatch({ price: "unknown" }), dispatch({ price: "priced", cost: 7 })]).cost,
    { usd: 7, state: "partial" },
  )
})

test("cost: mixed free and priced give exact with the recorded sum", () => {
  assert.deepEqual(
    tierStats([dispatch({ price: "free", cost: undefined }), dispatch({ price: "priced", cost: 4 })]).cost,
    { usd: 4, state: "exact" },
  )
})

test("combineCost: state lattice and money addition", () => {
  const exact: Cost = { usd: 2, state: "exact" }
  const free: Cost = { usd: 0, state: "free" }
  const na: Cost = { usd: 0, state: "na" }
  const partial: Cost = { usd: 5, state: "partial" }
  assert.deepEqual(combineCost(na, na), { usd: 0, state: "na" })
  assert.deepEqual(combineCost(na, exact), { usd: 2, state: "partial" })
  assert.deepEqual(combineCost(partial, exact), { usd: 7, state: "partial" })
  assert.deepEqual(combineCost(free, free), { usd: 0, state: "free" })
  assert.deepEqual(combineCost(free, exact), { usd: 2, state: "exact" })
  assert.deepEqual(combineCost(exact, exact), { usd: 4, state: "exact" })
})

// ---- orchestrator usage --------------------------------------------------------------------------------------

test("orchestratorUsage: durations, tokens, cost sum and price counts", () => {
  const u = orchestratorUsage([
    step({ created: 10, completed: 50, tokens: tok(1), cost: 2, price: "priced" }),
    step({ created: 100, tokens: tok(2), cost: 3, price: "unknown" }),
    step({ created: 200, completed: 400, tokens: tok(4), cost: undefined, price: "free" }),
  ])
  assert.equal(u.steps, 3)
  assert.equal(u.durationMs, 40 + 200)
  assert.deepEqual(u.tokens, tok(7))
  assert.equal(u.cost, 5)
  assert.equal(u.unpricedSteps, 1)
  assert.equal(u.freeSteps, 1)
})

test("orchestratorUsage: cost is undefined when no step records one", () => {
  assert.equal(orchestratorUsage([step({ cost: undefined }), step({ cost: undefined })]).cost, undefined)
})

test("orchStats: all-unknown steps are na", () => {
  const s = orchStats(usage({ steps: 2, unpricedSteps: 2, cost: undefined }))
  assert.deepEqual(s.cost, { usd: 0, state: "na" })
  assert.equal(s.n, 2)
  assert.equal(s.busyMs, 0)
})

test("orchStats: some unpriced steps are partial with the known cost", () => {
  const s = orchStats(usage({ steps: 3, unpricedSteps: 1, cost: 9 }))
  assert.deepEqual(s.cost, { usd: 9, state: "partial" })
})

test("orchStats: all-free steps are free", () => {
  assert.deepEqual(orchStats(usage({ steps: 2, freeSteps: 2 })).cost, { usd: 0, state: "free" })
})

test("orchStats: otherwise exact with cost or 0, and busyMs is the duration", () => {
  const s = orchStats(usage({ steps: 2, durationMs: 123, cost: 4 }))
  assert.deepEqual(s.cost, { usd: 4, state: "exact" })
  assert.equal(s.busyMs, 123)
  assert.deepEqual(orchStats(usage({ steps: 1, cost: undefined })).cost, { usd: 0, state: "exact" })
})

test("orchStats: undefined cost with some unpriced steps falls back to 0 and is partial", () => {
  const s = orchStats(usage({ steps: 2, unpricedSteps: 1, cost: undefined }))
  assert.deepEqual(s.cost, { usd: 0, state: "partial" })
  assert.equal(s.n, 2)
})

// ---- job report ----------------------------------------------------------------------------------------------

test("jobReport: rows are low, medium, high, orch, total", () => {
  const report = jobReport(marker(), [], usage(), { reconciled: 0, orchTruncated: false, now: 0 })
  assert.deepEqual(
    report.rows.map((r) => r.key),
    ["low", "medium", "high", "orch", "total"],
  )
})

test("jobReport: total counts tiers but not orchestrator steps", () => {
  const ds = [dispatch({ tier: "low" }), dispatch({ tier: "medium" }), dispatch({ tier: "medium", outcome: "escalated" })]
  const report = jobReport(marker({ start: 0, end: 1000 }), ds, usage({ steps: 5 }), {
    reconciled: 2,
    orchTruncated: true,
    now: 0,
  })
  const total = report.rows.find((r) => r.key === "total")!.stats
  assert.equal(total.n, 3)
  assert.equal(total.esc, 1)
  assert.equal(total.busyMs, 1000)
  assert.equal(report.reconciled, 2)
  assert.equal(report.orchTruncated, true)
})

test("jobReport: open job uses now for wall time, closed job uses its end", () => {
  const open = jobReport(marker({ start: 1000, status: "open" }), [], usage(), { reconciled: 0, orchTruncated: false, now: 4500 })
  assert.equal(open.rows.find((r) => r.key === "total")!.stats.busyMs, 3500)
  const closed = jobReport(marker({ start: 1000, end: 3000 }), [], usage(), { reconciled: 0, orchTruncated: false, now: 9999 })
  assert.equal(closed.rows.find((r) => r.key === "total")!.stats.busyMs, 2000)
})

test("jobReport: wall time is never negative", () => {
  const report = jobReport(marker({ start: 5000, end: 4000 }), [], usage(), { reconciled: 0, orchTruncated: false, now: 0 })
  assert.equal(report.rows.find((r) => r.key === "total")!.stats.busyMs, 0)
})

test("jobReport: total cost combines content rows, including orch", () => {
  const ds = [
    dispatch({ tier: "low", price: "priced", cost: 2 }),
    dispatch({ tier: "high", price: "priced", cost: 3 }),
  ]
  const report = jobReport(marker(), ds, usage({ steps: 1, cost: 4 }), { reconciled: 0, orchTruncated: false, now: 0 })
  assert.deepEqual(report.rows.find((r) => r.key === "total")!.stats.cost, { usd: 9, state: "exact" })
})

test("jobReport: empty job total cost is exact 0", () => {
  const report = jobReport(marker(), [], usage(), { reconciled: 0, orchTruncated: false, now: 0 })
  assert.deepEqual(report.rows.find((r) => r.key === "total")!.stats.cost, { usd: 0, state: "exact" })
})

test("jobReport: blocked lines are one per blocked dispatch, in input order", () => {
  const ds = [
    dispatch({ tier: "high", outcome: "blocked", childID: "b1" }),
    dispatch({ tier: "low", outcome: "done", childID: "d1" }),
    dispatch({ tier: "medium", outcome: "blocked", childID: "b2" }),
  ]
  const report = jobReport(marker(), ds, usage(), { reconciled: 0, orchTruncated: false, now: 0 })
  assert.deepEqual(report.blocked, [
    { tier: "high", childID: "b1" },
    { tier: "medium", childID: "b2" },
  ])
})

test("jobReport: failures group failed dispatches by tier and class", () => {
  const ds = [
    dispatch({ tier: "medium", outcome: "failed", failure: "rate-limit" }),
    dispatch({ tier: "medium", outcome: "failed", failure: "quota" }),
    dispatch({ tier: "high", outcome: "failed", failure: "provider" }),
    dispatch({ tier: "low", outcome: "done" }),
    dispatch({ tier: "medium", outcome: "blocked" }),
  ]
  const report = jobReport(marker(), ds, usage(), { reconciled: 0, orchTruncated: false, now: 0 })
  assert.deepEqual(report.failures, [
    { tier: "medium", counts: { quota: 1, "rate-limit": 1, provider: 0, interrupted: 0, other: 0 } },
    { tier: "high", counts: { quota: 0, "rate-limit": 0, provider: 1, interrupted: 0, other: 0 } },
  ])
})

test("jobReport: a failed dispatch without a failure class counts as other", () => {
  const ds = [
    dispatch({ tier: "high", outcome: "failed" }),
    dispatch({ tier: "high", outcome: "failed", failure: "interrupted" }),
  ]
  const report = jobReport(marker(), ds, usage(), { reconciled: 0, orchTruncated: false, now: 0 })
  assert.deepEqual(report.failures, [
    { tier: "high", counts: { quota: 0, "rate-limit": 0, provider: 0, interrupted: 1, other: 1 } },
  ])
})

test("jobReport: failures is empty when no dispatch failed", () => {
  const ds = [dispatch({ tier: "low", outcome: "done" }), dispatch({ tier: "high", outcome: "blocked" })]
  const report = jobReport(marker(), ds, usage(), { reconciled: 0, orchTruncated: false, now: 0 })
  assert.deepEqual(report.failures, [])
})

test("jobReport: marker fields are copied", () => {
  const report = jobReport(marker({ job: 7, sessionID: "ses_x", label: "nightly", start: 10, end: 20, status: "closed" }), [], usage(), {
    reconciled: 0,
    orchTruncated: false,
    now: 0,
  })
  assert.equal(report.sessionID, "ses_x")
  assert.equal(report.job, 7)
  assert.equal(report.label, "nightly")
  assert.equal(report.status, "closed")
  assert.equal(report.start, 10)
  assert.equal(report.end, 20)
})

// ---- session report ------------------------------------------------------------------------------------------

function twoJobs(): JobReport[] {
  const job1 = jobReport(
    marker({ job: 1, start: 0, end: 1000 }),
    [dispatch({ tier: "low", price: "priced", cost: 2, tokens: tok(1), start: 0, end: 100 })],
    usage({ steps: 1, cost: 1, tokens: tok(10) }),
    { reconciled: 0, orchTruncated: false, now: 0 },
  )
  const job2 = jobReport(
    marker({ job: 2, start: 2000, end: 3000 }),
    [dispatch({ tier: "high", price: "priced", cost: 3, tokens: tok(2), start: 0, end: 50 })],
    usage(),
    { reconciled: 0, orchTruncated: false, now: 0 },
  )
  return [job1, job2]
}

test("sessionReport: rows sum over jobs by key and total wall time is the sum of job wall times", () => {
  const report = sessionReport("s", twoJobs(), undefined, { orchTruncated: false })
  assert.deepEqual(
    report.rows.map((r) => r.key),
    ["low", "medium", "high", "orch", "total"],
  )
  const byKey = (key: string) => report.rows.find((r) => r.key === key)!.stats
  assert.equal(byKey("low").n, 1)
  assert.equal(byKey("high").n, 1)
  assert.equal(byKey("orch").n, 1)
  assert.equal(byKey("total").n, 2)
  assert.equal(byKey("total").busyMs, 2000)
  assert.deepEqual(byKey("total").tokens, tok(13)) // 1 + 10 + 2
  assert.deepEqual(byKey("total").cost, { usd: 6, state: "exact" }) // low 2 + high 3 + orch 1
})

test("sessionReport: other row is appended before total only when steps > 0", () => {
  const without = sessionReport("s", twoJobs(), usage({ steps: 0 }), { orchTruncated: false })
  assert.equal(without.rows.some((r) => r.key === "other"), false)

  const withOther = sessionReport("s", twoJobs(), usage({ steps: 2, cost: 5, tokens: tok(100) }), { orchTruncated: false })
  assert.deepEqual(
    withOther.rows.map((r) => r.key),
    ["low", "medium", "high", "orch", "other", "total"],
  )
  const total = withOther.rows.find((r) => r.key === "total")!.stats
  // other adds tokens and cost, not n.
  assert.equal(total.n, 2)
  assert.deepEqual(total.tokens, tok(113))
  assert.deepEqual(total.cost, { usd: 11, state: "exact" })
})

test("sessionReport: total cost from other alone when the session is empty", () => {
  const report = sessionReport("s", [], usage({ steps: 1, freeSteps: 1, cost: undefined }), { orchTruncated: false })
  const total = report.rows.find((r) => r.key === "total")!.stats
  assert.equal(total.n, 0)
  assert.deepEqual(total.cost, { usd: 0, state: "free" })
})

test("sessionReport: job lines follow input order with each job's total row", () => {
  const jobs = twoJobs()
  const report = sessionReport("s", jobs, undefined, { orchTruncated: true })
  assert.equal(report.jobs.length, 2)
  assert.equal(report.jobs[0].job, 1)
  assert.equal(report.jobs[1].job, 2)
  assert.deepEqual(report.jobs[0].total, jobs[0].rows.find((r) => r.key === "total")!.stats)
  assert.equal(report.orchTruncated, true)
})

test("sessionReport: a job line for an unlabelled job omits the label field", () => {
  const unlabelled = jobReport(marker({ job: 4, start: 0, end: 1000 }), [], usage(), {
    reconciled: 0,
    orchTruncated: false,
    now: 0,
  })
  const report = sessionReport("s", [unlabelled], undefined, { orchTruncated: false })
  assert.equal("label" in report.jobs[0], false)
  assert.equal(report.jobs[0].job, 4)
})

test("sessionReport: a job line for an open job omits the end field", () => {
  const open = jobReport(marker({ job: 3, start: 1000, status: "open" }), [], usage(), {
    reconciled: 0,
    orchTruncated: false,
    now: 5000,
  })
  const report = sessionReport("s", [open], undefined, { orchTruncated: false })
  assert.equal("end" in report.jobs[0], false)
  assert.equal(report.jobs[0].status, "open")
  assert.equal(report.jobs[0].start, 1000)
})

// ---- inputs are never mutated --------------------------------------------------------------------------------

test("no input is mutated (all inputs deeply frozen)", () => {
  const ds = deepFreeze([
    dispatch({ tier: "low", outcome: "blocked", childID: "b1", price: "priced", cost: 2, start: 0, end: 100, tokens: tok(1) }),
    dispatch({ tier: "medium", outcome: "escalated", running: true, price: "unknown" }),
    dispatch({ tier: "high", outcome: "failed", price: "free", tokens: tok(2) }),
  ])
  const steps = deepFreeze([
    step({ created: 0, completed: 10, price: "priced", cost: 1, tokens: tok(1) }),
  ])
  const m = deepFreeze(marker({ start: 0, end: 1000 }))
  const orch = orchestratorUsage(steps)

  assert.doesNotThrow(() => tierStats(ds))
  assert.doesNotThrow(() => orchestratorUsage(steps))
  assert.doesNotThrow(() => orchStats(orch))

  const report = jobReport(m, ds, orch, { reconciled: 0, orchTruncated: false, now: 0 })
  deepFreeze(report)
  assert.doesNotThrow(() => sessionReport("s", [report], orch, { orchTruncated: false }))
})

test("tier filter accepts only the requested tier", () => {
  const tiers: Tier[] = ["low", "medium", "high"]
  const ds = tiers.map((tier, i) => dispatch({ tier, childID: `c${i}` }))
  for (const tier of tiers) {
    const subset = ds.filter((d) => d.tier === tier)
    assert.equal(tierStats(subset).n, 1)
  }
})
