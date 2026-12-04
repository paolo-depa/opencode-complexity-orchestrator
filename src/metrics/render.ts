// Pure Markdown rendering of job and session reports for a chat client. No I/O and no side effects; the only
// runtime import is `printable`, so a stored label, session id or child id cannot carry a terminal control
// sequence or bidi override into the report. Numbers are formatted for humans and every line is free of tabs
// and trailing whitespace.

import type { Cost, FailureClass, FailureLine, JobLine, JobReport, MetricsScope, ReportRow, SessionReport, TierStats, Tokens } from "./types.ts"
import { printable } from "../text.ts"

const TABLE_HEADER = "| tier | n | esc | fail | busy | in | cache | out | in/n | out/n | $ |"
const TABLE_SEPARATOR = "|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|"

/** Fixed order of the failure classes in the `Failed:` note. */
const FAILURE_CLASSES: readonly FailureClass[] = ["quota", "rate-limit", "provider", "interrupted", "other"]

const LATEST_NOT_FOUND = "No jobs recorded for this session yet. Metrics appear once the orchestrator has started a job."
const DEBUG_NOT_FOUND = "No debug records. Enable the telemetry option to collect them."

/** Counts and token totals: an integer below 1000, then one decimal with k, then one decimal with M. */
export function fmtCount(n: number): string {
  if (!Number.isFinite(n)) return "0"
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`
  return String(Math.round(n))
}

/**
 * Averages per dispatch (in/n, out/n) are always shown in thousands (or millions) with one decimal, so a
 * sub-thousand average still reads as e.g. `0.4k` rather than a misleading bare integer.
 */
function fmtAverage(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`
  return `${(value / 1000).toFixed(1)}k`
}

/** `XmYYs` under an hour, `XhYYm` from one hour; negative or non-finite becomes `0m00s`. */
export function fmtDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0m00s"
  const seconds = Math.floor(ms / 1000)
  if (seconds >= 3600) {
    const hours = Math.floor(seconds / 3600)
    const minutes = Math.floor((seconds % 3600) / 60)
    return `${hours}h${String(minutes).padStart(2, "0")}m`
  }
  const minutes = Math.floor(seconds / 60)
  const rest = seconds % 60
  return `${minutes}m${String(rest).padStart(2, "0")}s`
}

/** `n/a` when nothing is priced, `$0` when free, `$X.XX` exact, `≥$X.XX` partial. */
export function fmtCost(c: Cost): string {
  switch (c.state) {
    case "na":
      return "n/a"
    case "free":
      return "$0"
    case "exact":
      return `$${c.usd.toFixed(2)}`
    case "partial":
      return `≥$${c.usd.toFixed(2)}`
  }
}

/** The Markdown legend; `truncated` adds the note about lower-bound orchestrator numbers. */
export function legend(truncated = false): string {
  const lines = [
    "**Legend**",
    "- **n** dispatches; **esc** escalated; **fail** errored with no reply",
    "- **busy** summed time of the tier's dispatches; the total row shows wall-clock time",
    "- **in** all prompt tokens, cache included; **cache** share of `in` served from cache",
    "- **out** output plus reasoning tokens; **in/n**, **out/n** averages per dispatch",
    "- **$** cost recorded by OpenCode; `n/a` = the model has no known price; `≥` = partial total",
  ]
  if (truncated) {
    lines.push("- **≥** on orch and total: older orchestrator steps are no longer visible, so these are lower bounds")
  }
  return lines.join("\n")
}

function tokenIn(tokens: Tokens): number {
  return tokens.input + tokens.cacheRead + tokens.cacheWrite
}

function tokenOut(tokens: Tokens): number {
  return tokens.output + tokens.reasoning
}

function cacheShare(tokens: Tokens, inTokens: number): string {
  if (inTokens === 0) return "-"
  return `${Math.round((tokens.cacheRead / inTokens) * 100)}%`
}

function costCell(cost: Cost, truncated: boolean): string {
  const base = fmtCost(cost)
  return truncated && !base.startsWith("≥") ? `≥${base}` : base
}

function tierLine(name: string, stats: TierStats): string {
  const safeName = printable(name)
  if (stats.n === 0) return `| ${safeName} | - | - | - | - | - | - | - | - | - | - |`
  const inTokens = tokenIn(stats.tokens)
  const outTokens = tokenOut(stats.tokens)
  return `| ${safeName} | ${stats.n} | ${stats.esc} | ${stats.fail} | ${fmtDuration(stats.busyMs)} | ${fmtCount(inTokens)} | ${cacheShare(stats.tokens, inTokens)} | ${fmtCount(outTokens)} | ${fmtAverage(inTokens / stats.n)} | ${fmtAverage(outTokens / stats.n)} | ${fmtCost(stats.cost)} |`
}

function otherLine(stats: TierStats): string {
  if (stats.n === 0) return "| other | - | - | - | - | - | - | - | - | - | - |"
  const inTokens = tokenIn(stats.tokens)
  const outTokens = tokenOut(stats.tokens)
  return `| other | ${stats.n} | ${stats.esc} | ${stats.fail} | ${fmtDuration(stats.busyMs)} | ${fmtCount(inTokens)} | ${cacheShare(stats.tokens, inTokens)} | ${fmtCount(outTokens)} | - | - | ${fmtCost(stats.cost)} |`
}

function orchLine(stats: TierStats, truncated: boolean): string {
  const inTokens = tokenIn(stats.tokens)
  const outTokens = tokenOut(stats.tokens)
  const mark = truncated ? "≥" : ""
  return `| orch | - | - | - | ${mark}${fmtDuration(stats.busyMs)} | ${mark}${fmtCount(inTokens)} | ${cacheShare(stats.tokens, inTokens)} | ${mark}${fmtCount(outTokens)} | - | - | ${costCell(stats.cost, truncated)} |`
}

function totalLine(stats: TierStats, truncated: boolean, label: "wall" | "busy"): string {
  const inTokens = tokenIn(stats.tokens)
  const outTokens = tokenOut(stats.tokens)
  const mark = truncated ? "≥" : ""
  return `| **total** | ${stats.n} | ${stats.esc} | ${stats.fail} | **${mark}${fmtDuration(stats.busyMs)} ${label}** | ${mark}${fmtCount(inTokens)} | - | ${mark}${fmtCount(outTokens)} | - | - | ${costCell(stats.cost, truncated)} |`
}

function rowLine(row: ReportRow, truncated: boolean, totalLabel: "wall" | "busy"): string {
  switch (row.key) {
    case "low":
    case "medium":
    case "high":
      return tierLine(row.key, row.stats)
    case "other":
      return otherLine(row.stats)
    case "orch":
      return orchLine(row.stats, truncated)
    case "total":
      return totalLine(row.stats, truncated, totalLabel)
  }
}

function tableLines(rows: readonly ReportRow[], truncated: boolean, totalLabel: "wall" | "busy"): string {
  const lines = [TABLE_HEADER, TABLE_SEPARATOR]
  for (const row of rows) lines.push(rowLine(row, truncated, totalLabel))
  return lines.join("\n")
}

function totalRow(rows: readonly ReportRow[]): ReportRow | undefined {
  return rows.find((row) => row.key === "total")
}

function runningCount(rows: readonly ReportRow[]): number {
  const total = totalRow(rows)
  if (total !== undefined) return total.stats.running
  let running = 0
  for (const row of rows) {
    if (row.key !== "total") running += row.stats.running
  }
  return running
}

function jobHeader(r: JobReport): string {
  const total = totalRow(r.rows)
  const wall = fmtDuration(total === undefined ? 0 : total.stats.busyMs)
  const label = r.label !== undefined && r.label.length > 0 ? ` "${printable(r.label)}"` : ""
  return `**job ${r.job}**${label} · ${r.status} · wall ${wall}`
}

function failureNote(line: FailureLine): string | undefined {
  let total = 0
  const parts: string[] = []
  for (const fc of FAILURE_CLASSES) {
    const count = line.counts[fc]
    total += count
    if (count > 0) parts.push(`${fc} ${count}`)
  }
  if (total === 0) return undefined
  return `Failed: ${printable(line.tier)} ${total} (${parts.join(", ")})`
}

function jobNotes(r: JobReport): string[] {
  const notes: string[] = []
  if (r.blocked.length > 0) {
    notes.push(`Blocked: ${r.blocked.map((line) => `${printable(line.tier)} ${printable(line.childID)}`).join(", ")}`)
  }
  for (const line of r.failures) {
    const note = failureNote(line)
    if (note !== undefined) notes.push(note)
  }
  const running = runningCount(r.rows)
  if (running > 0) notes.push(`${running} dispatch(es) still running: counted in n, not in busy.`)
  if (r.reconciled > 0) {
    notes.push(`${r.reconciled} dispatch(es) were found by reconciliation rather than recorded live.`)
  }
  return notes
}

function jobBullet(line: JobLine): string {
  const label = line.label !== undefined && line.label.length > 0 ? ` "${printable(line.label)}"` : ""
  const total = line.total
  return `- **#${line.job}**${label} · ${line.status} · ${total.n} disp · ${total.esc} esc · ${total.fail} fail · ${fmtDuration(total.busyMs)} · ${fmtCost(total.cost)}`
}

/** Renders one job report: header, table, any notes, then the legend. */
export function renderJob(r: JobReport): string {
  const sections = [jobHeader(r), tableLines(r.rows, r.orchTruncated, "wall")]
  const notes = jobNotes(r)
  if (notes.length > 0) sections.push(notes.join("\n"))
  sections.push(legend(r.orchTruncated))
  return sections.join("\n\n")
}

/** Renders one session report: header, summed table, open-dispatch note, job list, then the legend. */
export function renderSession(r: SessionReport): string {
  const sections = [`**session ${printable(r.sessionID)}** · ${r.jobs.length} job(s)`, tableLines(r.rows, r.orchTruncated, "busy")]
  const running = runningCount(r.rows)
  if (running > 0) sections.push(`${running} dispatch(es) still running: counted in n, not in busy.`)
  const jobs = r.jobs.length === 0 ? "Jobs:" : `Jobs:\n${r.jobs.map(jobBullet).join("\n")}`
  sections.push(jobs)
  sections.push(legend(r.orchTruncated))
  return sections.join("\n\n")
}

/** The message shown when a scope resolves to nothing. */
export function renderNotFound(scope: MetricsScope): string {
  switch (scope.kind) {
    case "latest":
      return LATEST_NOT_FOUND
    case "job":
      return `Job ${scope.job} was not found in this session.`
    case "session":
      return scope.sessionID === undefined ? LATEST_NOT_FOUND : `No jobs recorded for session ${printable(scope.sessionID)}.`
    case "debug":
      return DEBUG_NOT_FOUND
  }
}
