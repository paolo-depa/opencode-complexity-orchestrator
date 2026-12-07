// Pure construction of the `/self-assessment` facts text. No I/O and no side effects; the inputs are never
// mutated and no prompt or reply text is read (only dispatch metadata). The runtime imports are the number
// formatters, the token helpers and the report renderers of render.ts. Numbers are deterministic; every line
// is free of tabs and trailing whitespace.

import type {
  AssessFacts,
  AssessInput,
  Cost,
  Dispatch,
  JobReport,
  ReportRow,
  RowKey,
  SessionReport,
  Tier,
  TierStats,
  Tokens,
} from "./types.ts"
import { fmtCount, fmtDuration, renderJob, renderSession, tokenIn, tokenOut } from "./render.ts"
import { zeroTokens } from "./aggregate.ts"

const TIERS: readonly Tier[] = ["low", "medium", "high"]
// Why: ADR 0010 (self-assessment).
/** At most this many dispatch lines in a job-scope block. */
const JOB_DISPATCH_LIMIT = 30
/** At most this many dispatch lines in a session-scope block. */
const SESSION_DISPATCH_LIMIT = 10

/** One tier's escalation rate: escalated dispatches over all dispatches of the tier. */
export interface EscalationRate {
  readonly tier: Tier
  readonly esc: number
  readonly n: number
  readonly rate: number
}

/** A dispatch whose total tokens are at least twice its tier's median total tokens. */
export interface Outlier {
  readonly tier: Tier
  readonly childID: string
  /** Total tokens (input + cache read + cache write + output + reasoning) of the dispatch. */
  readonly total: number
  /** `total / median`; always >= 2. */
  readonly multiple: number
}

/** The deterministic numbers of the `**Computed**` block. Undefined shares render as `n/a`. */
export interface AssessNumbers {
  /** Orchestrator tokens over total tokens of the scope; undefined when the scope has no tokens. */
  readonly tokenShare: number | undefined
  /** Orchestrator cost over total cost; undefined unless both are exact/partial and total usd > 0. */
  readonly costShare: number | undefined
  /** One entry per tier with at least one dispatch, in low, medium, high order. */
  readonly escalation: readonly EscalationRate[]
  /** Total tokens (in + out) of the escalated dispatches. */
  readonly wasteTokens: number
  /** Waste over all dispatch tokens; undefined when the scope has no dispatch tokens. */
  readonly wasteShare: number | undefined
  /** Flagged dispatches, in low, medium, high order and then input order within a tier. */
  readonly outliers: readonly Outlier[]
}

const EMPTY_STATS: TierStats = {
  n: 0,
  esc: 0,
  fail: 0,
  blocked: 0,
  running: 0,
  busyMs: 0,
  tokens: zeroTokens,
  cost: { usd: 0, state: "exact" },
}

function tokenTotal(t: Tokens): number {
  return tokenIn(t) + tokenOut(t)
}

function rowStats(rows: readonly ReportRow[], key: RowKey): TierStats {
  const found = rows.find((r) => r.key === key)
  return found === undefined ? EMPTY_STATS : found.stats
}

function scopeDispatches(facts: AssessFacts): readonly Dispatch[] {
  if (facts.kind === "job") return facts.input.dispatches
  const all: Dispatch[] = []
  for (const input of facts.inputs) all.push(...input.dispatches)
  return all
}

function scopeRows(facts: AssessFacts): readonly ReportRow[] {
  return facts.kind === "job" ? facts.input.report.rows : facts.session.rows
}

function scopeReports(facts: AssessFacts): readonly JobReport[] {
  return facts.kind === "job" ? [facts.input.report] : facts.inputs.map((input) => input.report)
}

/** Strictly descending stable sort by total tokens; ties keep the original order. */
function byTotalDesc(ds: readonly Dispatch[]): Dispatch[] {
  return [...ds].sort((a, b) => tokenTotal(b.tokens) - tokenTotal(a.tokens))
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  if (sorted.length % 2 === 1) return sorted[mid]
  return (sorted[mid - 1] + sorted[mid]) / 2
}

function costShareOf(orch: TierStats, total: TierStats): number | undefined {
  const pricedState = (state: Cost["state"]): boolean => state === "exact" || state === "partial"
  if (!pricedState(orch.cost.state) || !pricedState(total.cost.state)) return undefined
  if (!(total.cost.usd > 0)) return undefined
  return orch.cost.usd / total.cost.usd
}

function tokenShareOf(orch: TierStats, total: TierStats): number | undefined {
  const totalTokens = tokenTotal(total.tokens)
  if (totalTokens <= 0) return undefined
  return tokenTotal(orch.tokens) / totalTokens
}

/** Computes every deterministic number of the facts text from a job or a session scope. */
export function computeNumbers(facts: AssessFacts): AssessNumbers {
  const dispatches = scopeDispatches(facts)
  const rows = scopeRows(facts)
  const orch = rowStats(rows, "orch")
  const total = rowStats(rows, "total")

  const escalation: EscalationRate[] = []
  for (const tier of TIERS) {
    const ofTier = dispatches.filter((d) => d.tier === tier)
    if (ofTier.length === 0) continue
    const esc = ofTier.filter((d) => d.outcome === "escalated").length
    escalation.push({ tier, esc, n: ofTier.length, rate: esc / ofTier.length })
  }

  let wasteTokens = 0
  let allTokens = 0
  for (const d of dispatches) {
    const tokens = tokenTotal(d.tokens)
    allTokens += tokens
    if (d.outcome === "escalated") wasteTokens += tokens
  }
  const wasteShare = allTokens > 0 ? wasteTokens / allTokens : undefined

  const outliers: Outlier[] = []
  for (const tier of TIERS) {
    const ofTier = dispatches.filter((d) => d.tier === tier)
    if (ofTier.length < 3) continue
    const med = median(ofTier.map((d) => tokenTotal(d.tokens)))
    if (med <= 0) continue
    for (const d of ofTier) {
      const tokens = tokenTotal(d.tokens)
      if (tokens >= 2 * med) outliers.push({ tier, childID: d.childID, total: tokens, multiple: tokens / med })
    }
  }

  return {
    tokenShare: tokenShareOf(orch, total),
    costShare: costShareOf(orch, total),
    escalation,
    wasteTokens,
    wasteShare,
    outliers,
  }
}

function pct(fraction: number): string {
  if (!Number.isFinite(fraction)) return "n/a"
  return `${(fraction * 100).toFixed(1)}%`
}

function outcomeLabel(d: Dispatch): string {
  if (d.running) return "running"
  switch (d.outcome) {
    case "done":
      return "done"
    case "escalated":
      return d.escalatesTo === undefined ? "escalated" : `escalated→${d.escalatesTo}`
    case "blocked":
      return "blocked"
    case "failed":
      return d.failure === undefined ? "failed" : `failed (${d.failure})`
  }
}

function runTime(d: Dispatch): string {
  if (d.start !== undefined && d.end !== undefined && d.end >= d.start) return fmtDuration(d.end - d.start)
  return "-"
}

function dispatchLine(d: Dispatch): string {
  const outcome = outcomeLabel(d)
  return `- ${d.childID} · ${d.tier} · ${outcome} · ${runTime(d)} · in ${fmtCount(tokenIn(d.tokens))} / out ${fmtCount(tokenOut(d.tokens))}`
}

function moreLine(omitted: readonly Dispatch[]): string {
  let inTokens = 0
  let outTokens = 0
  for (const d of omitted) {
    inTokens += tokenIn(d.tokens)
    outTokens += tokenOut(d.tokens)
  }
  return `+${omitted.length} more dispatches, ${fmtCount(inTokens)} in / ${fmtCount(outTokens)} out`
}

function labelSuffix(label: string | undefined): string {
  return label !== undefined && label.length > 0 ? ` "${label}"` : ""
}

function jobDispatchLines(input: AssessInput): string[] {
  if (input.dispatches.length <= JOB_DISPATCH_LIMIT) return input.dispatches.map(dispatchLine)
  const sorted = byTotalDesc(input.dispatches)
  const lines = sorted.slice(0, JOB_DISPATCH_LIMIT).map(dispatchLine)
  lines.push(moreLine(sorted.slice(JOB_DISPATCH_LIMIT)))
  return lines
}

function jobSummaryLine(report: JobReport): string {
  const total = rowStats(report.rows, "total")
  const orch = rowStats(report.rows, "orch")
  const share = tokenShareOf(orch, total)
  const shareText = share === undefined ? "-" : pct(share)
  return `- #${report.job}${labelSuffix(report.label)} · ${report.status} · ${total.n} disp · ${total.esc} esc · ${fmtCount(tokenIn(total.tokens))} in / ${fmtCount(tokenOut(total.tokens))} out · orch ${shareText}`
}

function sessionDispatchLines(session: SessionReport, inputs: readonly AssessInput[]): string[] {
  const lines = inputs.map((input) => jobSummaryLine(input.report))
  const all = scopeDispatches({ kind: "session", session, inputs })
  const sorted = byTotalDesc(all)
  for (const d of sorted.slice(0, SESSION_DISPATCH_LIMIT)) lines.push(dispatchLine(d))
  if (sorted.length > SESSION_DISPATCH_LIMIT) lines.push(moreLine(sorted.slice(SESSION_DISPATCH_LIMIT)))
  return lines
}

function computedSection(numbers: AssessNumbers): string {
  const lines = ["**Computed**"]
  lines.push(`- Orchestrator token share: ${numbers.tokenShare === undefined ? "n/a" : pct(numbers.tokenShare)}`)
  lines.push(`- Orchestrator cost share: ${numbers.costShare === undefined ? "n/a" : pct(numbers.costShare)}`)
  for (const e of numbers.escalation) {
    lines.push(`- Escalation rate ${e.tier}: ${pct(e.rate)} (${e.esc}/${e.n})`)
  }
  const wasteShare = numbers.wasteShare === undefined ? "n/a" : pct(numbers.wasteShare)
  lines.push(`- Escalation waste: ${fmtCount(numbers.wasteTokens)} tokens (${wasteShare} of dispatch tokens)`)
  for (const tier of TIERS) {
    const flagged = numbers.outliers.filter((o) => o.tier === tier)
    if (flagged.length === 0) continue
    const listed = flagged.map((o) => `${o.childID} ${o.multiple.toFixed(1)}x`).join(", ")
    lines.push(`- Outliers ${tier}: ${listed}`)
  }
  return lines.join("\n")
}

function anyTruncated(facts: AssessFacts): boolean {
  if (facts.kind === "job") return facts.input.report.orchTruncated
  return facts.session.orchTruncated || facts.inputs.some((input) => input.report.orchTruncated)
}

function shownCounts(facts: AssessFacts): { readonly shown: number; readonly total: number } {
  if (facts.kind === "job") {
    const total = facts.input.dispatches.length
    return { shown: Math.min(total, JOB_DISPATCH_LIMIT), total }
  }
  let total = 0
  for (const input of facts.inputs) total += input.dispatches.length
  return { shown: Math.min(total, SESSION_DISPATCH_LIMIT), total }
}

function notesFor(facts: AssessFacts): string[] {
  const notes: string[] = []
  if (scopeReports(facts).some((report) => report.status === "open")) {
    notes.push("Job still open: tasks may be pending.")
  }
  const counts = shownCounts(facts)
  if (counts.shown < counts.total) {
    notes.push(`Dispatch list truncated: showing ${counts.shown} of ${counts.total}.`)
  }
  if (anyTruncated(facts)) {
    notes.push("Orchestrator numbers are lower bounds (older steps hidden).")
  }
  return notes
}

/**
 * Builds the facts text of `/self-assessment`: the ordinary report, the dispatch list, deterministic numbers,
 * and any notes, separated by blank lines. Pure: the input is only read.
 */
export function renderAssessFacts(facts: AssessFacts): string {
  const reportText = facts.kind === "job" ? renderJob(facts.input.report) : renderSession(facts.session)
  const dispatchLines = facts.kind === "job" ? jobDispatchLines(facts.input) : sessionDispatchLines(facts.session, facts.inputs)

  const sections = [reportText, ["**Dispatches**", ...dispatchLines].join("\n"), computedSection(computeNumbers(facts))]
  const notes = notesFor(facts)
  if (notes.length > 0) sections.push(notes.join("\n"))
  return sections.join("\n\n")
}
