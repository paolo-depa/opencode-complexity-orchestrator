// Pure aggregation: dispatches and orchestrator steps -> the numbers of a report. No I/O, no side effects,
// and the inputs are never mutated.
import type {
  BlockedLine,
  Cost,
  Dispatch,
  FailureClass,
  FailureLine,
  JobLine,
  JobMarker,
  JobReport,
  OrchestratorStep,
  OrchestratorUsage,
  ReportRow,
  RowKey,
  SessionReport,
  Tier,
  TierStats,
  Tokens,
} from "./types.ts"

/** The additive identity of a token sum. */
export const zeroTokens: Tokens = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, reasoning: 0 }

const emptyCost: Cost = { usd: 0, state: "exact" }

/** Adds two token bundles field by field. */
export function sumTokens(a: Tokens, b: Tokens): Tokens {
  return {
    input: a.input + b.input,
    cacheRead: a.cacheRead + b.cacheRead,
    cacheWrite: a.cacheWrite + b.cacheWrite,
    output: a.output + b.output,
    reasoning: a.reasoning + b.reasoning,
  }
}

/**
 * Combines the costs of two rows that both have content. Money adds. Both "na" stays "na";
 * any "na"/"partial" mix (that is not both "na") becomes "partial"; both "free" stays "free";
 * everything else is "exact".
 */
export function combineCost(a: Cost, b: Cost): Cost {
  const usd = a.usd + b.usd
  let state: Cost["state"]
  if (a.state === "na" && b.state === "na") state = "na"
  else if (a.state === "na" || b.state === "na" || a.state === "partial" || b.state === "partial") state = "partial"
  else if (a.state === "free" && b.state === "free") state = "free"
  else state = "exact"
  return { usd, state }
}

function tokensTotal(t: Tokens): number {
  return t.input + t.cacheRead + t.cacheWrite + t.output + t.reasoning
}

/** True when a row carries activity: dispatches/steps, or tokens recorded. */
function hasContent(stats: TierStats): boolean {
  return stats.n > 0 || tokensTotal(stats.tokens) > 0
}

/** Cost of a set of dispatches, following the na/free/exact/partial rules. */
function dispatchCost(ds: readonly Dispatch[]): Cost {
  if (ds.length === 0) return emptyCost
  let unknown = 0
  let free = 0
  let usd = 0
  for (const d of ds) {
    if (d.price === "unknown") unknown += 1
    else {
      if (d.price === "free") free += 1
      usd += d.cost ?? 0
    }
  }
  if (unknown === ds.length) return { usd: 0, state: "na" }
  if (unknown > 0) return { usd, state: "partial" }
  // No unknown prices remain: every dispatch is free or priced.
  if (free === ds.length) return { usd: 0, state: "free" }
  return { usd, state: "exact" }
}

/** Aggregates the dispatches of one tier. */
export function tierStats(ds: readonly Dispatch[]): TierStats {
  let esc = 0
  let fail = 0
  let blocked = 0
  let running = 0
  let busyMs = 0
  let tokens = zeroTokens
  for (const d of ds) {
    if (d.outcome === "escalated") esc += 1
    else if (d.outcome === "failed") fail += 1
    else if (d.outcome === "blocked") blocked += 1
    if (d.running) running += 1
    if (d.start !== undefined && d.end !== undefined) busyMs += d.end - d.start
    tokens = sumTokens(tokens, d.tokens)
  }
  return { n: ds.length, esc, fail, blocked, running, busyMs, tokens, cost: dispatchCost(ds) }
}

/** Sums the orchestrator's own assistant steps. */
export function orchestratorUsage(steps: readonly OrchestratorStep[]): OrchestratorUsage {
  let durationMs = 0
  let tokens = zeroTokens
  let cost: number | undefined
  let unpricedSteps = 0
  let freeSteps = 0
  for (const step of steps) {
    if (step.completed !== undefined) durationMs += step.completed - step.created
    tokens = sumTokens(tokens, step.tokens)
    if (step.cost !== undefined) cost = (cost ?? 0) + step.cost
    if (step.price === "unknown") unpricedSteps += 1
    else if (step.price === "free") freeSteps += 1
  }
  return { steps: steps.length, durationMs, tokens, cost, unpricedSteps, freeSteps }
}

/** Presents orchestrator usage as a report row. */
export function orchStats(u: OrchestratorUsage): TierStats {
  let cost: Cost
  if (u.steps === 0) cost = emptyCost
  else if (u.unpricedSteps === u.steps) cost = { usd: 0, state: "na" }
  else if (u.unpricedSteps > 0) cost = { usd: u.cost ?? 0, state: "partial" }
  else if (u.freeSteps === u.steps) cost = { usd: 0, state: "free" }
  else cost = { usd: u.cost ?? 0, state: "exact" }
  return { n: u.steps, esc: 0, fail: 0, blocked: 0, running: 0, busyMs: u.durationMs, tokens: u.tokens, cost }
}

/** Length of the union of the usable run intervals; overlaps count once. */
export function unionBusy(ds: readonly Dispatch[]): number {
  const intervals: { start: number; end: number }[] = []
  for (const d of ds) {
    if (d.start !== undefined && d.end !== undefined && d.end >= d.start) {
      intervals.push({ start: d.start, end: d.end })
    }
  }
  intervals.sort((a, b) => a.start - b.start)
  let total = 0
  let curStart: number | undefined
  let curEnd: number | undefined
  for (const iv of intervals) {
    if (curStart === undefined || curEnd === undefined) {
      curStart = iv.start
      curEnd = iv.end
    } else if (iv.start <= curEnd) {
      if (iv.end > curEnd) curEnd = iv.end
    } else {
      total += curEnd - curStart
      curStart = iv.start
      curEnd = iv.end
    }
  }
  if (curStart !== undefined && curEnd !== undefined) total += curEnd - curStart
  return total
}

function dispatchesOf(ds: readonly Dispatch[], tier: Tier): readonly Dispatch[] {
  return ds.filter((d) => d.tier === tier)
}

const failureClasses: readonly FailureClass[] = ["quota", "rate-limit", "provider", "interrupted", "other"]

/** Failure counts of one tier's failed dispatches; a failed dispatch without a class counts as "other". */
function failureCounts(ds: readonly Dispatch[]): Record<FailureClass, number> {
  const counts: Record<FailureClass, number> = { quota: 0, "rate-limit": 0, provider: 0, interrupted: 0, other: 0 }
  for (const d of ds) {
    if (d.outcome !== "failed") continue
    counts[d.failure ?? "other"] += 1
  }
  return counts
}

/** One entry per tier with at least one failed dispatch, in low, medium, high order. */
function failureLines(ds: readonly Dispatch[]): FailureLine[] {
  const lines: FailureLine[] = []
  for (const tier of ["low", "medium", "high"] as const) {
    const counts = failureCounts(dispatchesOf(ds, tier))
    let total = 0
    for (const fc of failureClasses) total += counts[fc]
    if (total > 0) lines.push({ tier, counts })
  }
  return lines
}

/** Combines the costs of the rows that carry content; empty when none do. */
function combineRows(costs: readonly Cost[]): Cost {
  if (costs.length === 0) return emptyCost
  let acc = costs[0]
  for (let i = 1; i < costs.length; i += 1) acc = combineCost(acc, costs[i])
  return acc
}

/** Builds a job report from its marker, dispatches and orchestrator usage. */
export function jobReport(
  m: JobMarker,
  ds: readonly Dispatch[],
  orch: OrchestratorUsage,
  opts: { reconciled: number; orchTruncated: boolean; now: number },
): JobReport {
  const low = tierStats(dispatchesOf(ds, "low"))
  const medium = tierStats(dispatchesOf(ds, "medium"))
  const high = tierStats(dispatchesOf(ds, "high"))
  const orchRow = orchStats(orch)

  const tierRows: readonly TierStats[] = [low, medium, high]
  let n = 0
  let esc = 0
  let fail = 0
  let blocked = 0
  let running = 0
  let tokens = zeroTokens
  const costs: Cost[] = []
  for (const row of tierRows) {
    n += row.n
    esc += row.esc
    fail += row.fail
    blocked += row.blocked
    running += row.running
    tokens = sumTokens(tokens, row.tokens)
    if (row.n > 0) costs.push(row.cost)
  }
  tokens = sumTokens(tokens, orchRow.tokens)
  if (orchRow.n > 0) costs.push(orchRow.cost)

  const busyMs = Math.max(0, (m.end ?? opts.now) - m.start)
  const total: TierStats = { n, esc, fail, blocked, running, busyMs, tokens, cost: combineRows(costs) }

  const rows: readonly ReportRow[] = [
    { key: "low", stats: low },
    { key: "medium", stats: medium },
    { key: "high", stats: high },
    { key: "orch", stats: orchRow },
    { key: "total", stats: total },
  ]

  const blockedLines: BlockedLine[] = []
  for (const d of ds) {
    if (d.outcome === "blocked") blockedLines.push({ tier: d.tier, childID: d.childID })
  }

  return {
    sessionID: m.sessionID,
    job: m.job,
    ...(m.label !== undefined ? { label: m.label } : {}),
    status: m.status,
    start: m.start,
    ...(m.end !== undefined ? { end: m.end } : {}),
    rows,
    blocked: blockedLines,
    failures: failureLines(ds),
    reconciled: opts.reconciled,
    orchTruncated: opts.orchTruncated,
  }
}

/** Adds rows with the same key field by field; costs combine only across rows with content. */
function sumStats(list: readonly TierStats[]): TierStats {
  let n = 0
  let esc = 0
  let fail = 0
  let blocked = 0
  let running = 0
  let busyMs = 0
  let tokens = zeroTokens
  const costs: Cost[] = []
  for (const r of list) {
    n += r.n
    esc += r.esc
    fail += r.fail
    blocked += r.blocked
    running += r.running
    busyMs += r.busyMs
    tokens = sumTokens(tokens, r.tokens)
    if (hasContent(r)) costs.push(r.cost)
  }
  return { n, esc, fail, blocked, running, busyMs, tokens, cost: combineRows(costs) }
}

function rowOf(job: JobReport, key: RowKey): TierStats {
  const found = job.rows.find((r) => r.key === key)
  if (found === undefined) throw new Error(`missing row ${key}`)
  return found.stats
}

/** Builds a session report by summing the job reports of a session. */
export function sessionReport(
  sessionID: string,
  jobs: readonly JobReport[],
  other: OrchestratorUsage | undefined,
  opts: { orchTruncated: boolean },
): SessionReport {
  const rows: ReportRow[] = []
  for (const key of ["low", "medium", "high", "orch"] as const) {
    rows.push({ key, stats: sumStats(jobs.map((j) => rowOf(j, key))) })
  }

  const totalRows = jobs.map((j) => rowOf(j, "total"))
  let total = sumStats(totalRows)

  if (other !== undefined && other.steps > 0) {
    const otherRow = orchStats(other)
    rows.push({ key: "other", stats: otherRow })
    const totalHadContent = totalRows.some(hasContent)
    total = {
      ...total,
      tokens: sumTokens(total.tokens, otherRow.tokens),
      cost: totalHadContent ? combineCost(total.cost, otherRow.cost) : otherRow.cost,
    }
  }
  rows.push({ key: "total", stats: total })

  const lines: JobLine[] = jobs.map((j) => ({
    job: j.job,
    ...(j.label !== undefined ? { label: j.label } : {}),
    status: j.status,
    start: j.start,
    ...(j.end !== undefined ? { end: j.end } : {}),
    total: rowOf(j, "total"),
  }))

  return { sessionID, rows, jobs: lines, orchTruncated: opts.orchTruncated }
}
