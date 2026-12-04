// Pure orchestration of the metrics reports over ports. No `ctx` here: the caller supplies a `Jobs` store,
// a `SessionSource` and a `Clock`, so the whole module is testable without OpenCode. `report` never swallows
// errors (the caller decides what to show); `parseScope` is a total parser that never throws.

import type {
  AssessInput,
  ChildInfo,
  ChildRef,
  Clock,
  Dispatch,
  JobMarker,
  MetricsScope,
  ScopeParse,
  SessionReport,
  SessionSource,
} from "./types.ts"
import type { Jobs } from "./jobs.ts"
import { reconcile } from "./jobs.ts"
import { classify } from "./classify.ts"
import { jobReport, orchestratorUsage, sessionReport } from "./aggregate.ts"
import { renderJob, renderNotFound, renderSession } from "./render.ts"
import { renderAssessFacts } from "./assess.ts"

/** The one-line help printed for any `/metrics` argument that does not parse. */
const USAGE = "Usage: /metrics | /metrics job <n> | /metrics session [id] | /metrics debug [n]"

/** The one-line help printed for any `/self-assessment` argument that does not parse. */
const ASSESS_USAGE = "Usage: /self-assessment | /self-assessment job <n> | /self-assessment session [id]"

/** How many child sessions are classified at the same time. */
const CHILD_CONCURRENCY = 4

/** Everything the service needs. `debug` is the optional `/metrics debug` reader (limit -> text). */
export interface MetricsDeps {
  readonly jobs: Jobs
  readonly source: SessionSource
  readonly clock: Clock
  /** Returns the debug text, or undefined when there is nothing to show. Absent = debug is not available yet. */
  readonly debug?: (limit: number) => Promise<string | undefined>
}

export interface Metrics {
  /** The Markdown body of the report for `scope`, in `sessionID`. Never wrapped with the metrics marker. */
  report(scope: MetricsScope, sessionID: string): Promise<string>
  /** The `/self-assessment` facts text for `scope`, in `sessionID`. */
  assess(scope: MetricsScope, sessionID: string): Promise<string>
}

// ---- Argument parsing ---------------------------------------------------------------------------------------

function usage(message: string): ScopeParse {
  return { ok: false, message }
}

/** A positive decimal integer token, or undefined. */
function positiveInt(token: string): number | undefined {
  if (!/^[0-9]+$/.test(token)) return undefined
  const value = Number(token)
  return value >= 1 ? value : undefined
}

/** Strips ONE optional leading command word (case-insensitive, followed by whitespace or end). */
function stripCommand(text: string, command: string): string {
  const trimmed = text.trim()
  if (!trimmed.toLowerCase().startsWith(command)) return trimmed
  const rest = trimmed.slice(command.length)
  if (rest.length === 0) return ""
  return /^\s/.test(rest) ? rest.trim() : trimmed
}

/** Parses the keyword body shared by both commands; `debug` is accepted only when `allowDebug` is set. */
function parseBody(body: string, allowDebug: boolean, usageText: string): ScopeParse {
  if (body.length === 0) return { ok: true, scope: { kind: "latest" } }

  const tokens = body.split(/\s+/)
  const head = tokens[0].toLowerCase()

  if (head === "job") {
    if (tokens.length === 2) {
      const job = positiveInt(tokens[1])
      if (job !== undefined) return { ok: true, scope: { kind: "job", job } }
    }
    return usage(usageText)
  }

  if (head === "session") {
    if (tokens.length === 1) return { ok: true, scope: { kind: "session" } }
    if (tokens.length === 2) return { ok: true, scope: { kind: "session", sessionID: tokens[1] } }
    return usage(usageText)
  }

  if (allowDebug && head === "debug") {
    if (tokens.length === 1) return { ok: true, scope: { kind: "debug" } }
    if (tokens.length === 2) {
      const job = positiveInt(tokens[1])
      if (job !== undefined) return { ok: true, scope: { kind: "debug", job } }
    }
    return usage(usageText)
  }

  return usage(usageText)
}

/**
 * Parses the `/metrics` argument text. Keywords are case-insensitive and extra spaces are tolerated.
 * For a debug scope, `job` is reused to carry the record count: `{ kind: "debug", job: n }` means
 * "the last n records" (default 20 is applied by the reader).
 */
export function parseScope(text: string): ScopeParse {
  return parseBody(stripCommand(text, "/metrics"), true, USAGE)
}

/**
 * Parses the `/self-assessment` argument text. Same forms and rules as `parseScope`, except the command
 * word is `/self-assessment` and the `debug` form is not accepted.
 */
export function parseAssessScope(text: string): ScopeParse {
  return parseBody(stripCommand(text, "/self-assessment"), false, ASSESS_USAGE)
}

// ---- Helpers ------------------------------------------------------------------------------------------------

/** True when a child has no usable run interval yet (mirrors the rule `classify` uses for `running`). */
function isChildRunning(info: ChildInfo): boolean {
  return !(info.outcome !== undefined && typeof info.busy === "number" && typeof info.idle === "number" && info.idle >= info.busy)
}

/** Runs `fn` over `items` with at most `limit` calls in flight; the results keep the input order. */
async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  if (items.length === 0) return []
  const results = new Array<R>(items.length)
  const workers = Math.min(Math.max(1, limit), items.length)
  let next = 0
  async function worker(): Promise<void> {
    for (;;) {
      const index = next
      next += 1
      if (index >= items.length) return
      results[index] = await fn(items[index], index)
    }
  }
  await Promise.all(Array.from({ length: workers }, () => worker()))
  return results
}

/** The start time of the job numbered one above `marker`, if it exists. */
function nextStartOf(markers: readonly JobMarker[], marker: JobMarker): number | undefined {
  for (const candidate of markers) {
    if (candidate.job === marker.job + 1) return candidate.start
  }
  return undefined
}

// ---- Service ------------------------------------------------------------------------------------------------

export function createMetrics(deps: MetricsDeps): Metrics {
  const { jobs, source, clock } = deps

  /**
   * Builds one job report and the dispatches it was built from, from its marker. `refs` are the direct
   * children of `sessionID`, read once by the caller and shared by every job. Children are classified at
   * most `CHILD_CONCURRENCY` at a time.
   */
  async function buildJobReport(
    sessionID: string,
    marker: JobMarker,
    nextStart: number | undefined,
    refs: readonly ChildRef[],
  ): Promise<AssessInput> {
    const now = clock.now()
    const reconciledIDs = reconcile(marker, nextStart, refs)

    const seen = new Set<string>()
    const ids: string[] = []
    for (const id of [...marker.children, ...reconciledIDs]) {
      if (seen.has(id)) continue
      seen.add(id)
      ids.push(id)
    }

    const classified = await mapLimit(ids, CHILD_CONCURRENCY, async (id): Promise<Dispatch | undefined> => {
      const info = await source.child(id)
      // A session that no longer exists (deleted) is skipped, not counted.
      if (info === undefined) return undefined
      const text = isChildRunning(info) ? undefined : await source.finalText(id)
      return classify(info, text)
    })
    const dispatches: Dispatch[] = []
    for (const dispatch of classified) if (dispatch !== undefined) dispatches.push(dispatch)

    const read = await source.steps(sessionID, marker.start, marker.end ?? now)
    const usage = orchestratorUsage(read.steps)
    const report = jobReport(marker, dispatches, usage, {
      reconciled: reconciledIDs.length,
      orchTruncated: !read.complete,
      now,
    })
    return { report, dispatches }
  }

  /** Reads the session's markers and children, then builds the job input for `marker`. */
  async function jobInput(sessionID: string, marker: JobMarker): Promise<AssessInput> {
    const markers = await jobs.list(sessionID)
    const refs = await source.children(sessionID)
    return buildJobReport(sessionID, marker, nextStartOf(markers, marker), refs)
  }

  /** Builds a session report plus its per-job inputs, or undefined when the session has no jobs. */
  async function buildSession(
    sessionID: string,
    scope: MetricsScope & { readonly kind: "session" },
  ): Promise<{ readonly session: SessionReport; readonly inputs: readonly AssessInput[] } | undefined> {
    const target = scope.sessionID ?? sessionID
    const markers = await jobs.list(target)
    if (markers.length === 0) return undefined

    const now = clock.now()
    const refs = await source.children(target)

    // Jobs are built one at a time so that the child concurrency limit (4) is global, not per job.
    const inputs: AssessInput[] = []
    for (const marker of markers) {
      inputs.push(await buildJobReport(target, marker, nextStartOf(markers, marker), refs))
    }

    // Orchestrator steps outside every job window form the `other` row. A step falls in a window when its
    // created time is within [start, end ?? now] (inclusive).
    const whole = await source.steps(target, 0, now)
    const outside = whole.steps.filter(
      (step) => !markers.some((marker) => step.created >= marker.start && step.created <= (marker.end ?? now)),
    )
    const other = outside.length > 0 ? orchestratorUsage(outside) : undefined
    const orchTruncated = !whole.complete || inputs.some((input) => input.report.orchTruncated)

    const reports = inputs.map((input) => input.report)
    return { session: sessionReport(target, reports, other, { orchTruncated }), inputs }
  }

  async function reportLatest(sessionID: string, scope: MetricsScope): Promise<string> {
    const marker = await jobs.latest(sessionID)
    if (marker === undefined) return renderNotFound(scope)
    return renderJob((await jobInput(sessionID, marker)).report)
  }

  async function reportJob(sessionID: string, scope: MetricsScope & { readonly kind: "job"; readonly job: number }): Promise<string> {
    const marker = await jobs.get(sessionID, scope.job)
    if (marker === undefined) return renderNotFound(scope)
    return renderJob((await jobInput(sessionID, marker)).report)
  }

  async function reportSession(sessionID: string, scope: MetricsScope & { readonly kind: "session" }): Promise<string> {
    const built = await buildSession(sessionID, scope)
    if (built === undefined) return renderNotFound(scope)
    return renderSession(built.session)
  }

  async function report(scope: MetricsScope, sessionID: string): Promise<string> {
    switch (scope.kind) {
      case "latest":
        return reportLatest(sessionID, scope)
      case "job":
        return reportJob(sessionID, scope)
      case "session":
        return reportSession(sessionID, scope)
      case "debug": {
        if (deps.debug === undefined) return renderNotFound(scope)
        const text = await deps.debug(scope.job ?? 20)
        return text ?? renderNotFound(scope)
      }
    }
  }

  /** Renders the facts text for one job, or not-found when `marker` is missing. */
  async function assessJob(sessionID: string, scope: MetricsScope, marker: JobMarker | undefined): Promise<string> {
    if (marker === undefined) return renderNotFound(scope)
    const input = await jobInput(sessionID, marker)
    return renderAssessFacts({ kind: "job", input })
  }

  async function assess(scope: MetricsScope, sessionID: string): Promise<string> {
    switch (scope.kind) {
      case "latest":
        return assessJob(sessionID, scope, await jobs.latest(sessionID))
      case "job":
        return assessJob(sessionID, scope, await jobs.get(sessionID, scope.job))
      case "session": {
        const built = await buildSession(sessionID, scope)
        if (built === undefined) return renderNotFound(scope)
        return renderAssessFacts({ kind: "session", session: built.session, inputs: built.inputs })
      }
      case "debug":
        return renderNotFound(scope)
    }
  }

  return { report, assess }
}
