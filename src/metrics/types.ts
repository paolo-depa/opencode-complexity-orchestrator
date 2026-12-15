// Types only: no runtime code. Shared by the pure metrics modules and by source.ts, which adapts
// ctx.session / ctx.model to SessionSource. All times are epoch milliseconds, all money is USD.
import type { Complexity } from "../tiers.ts"

/** The three complexity tiers. Kept as `Tier` so the metrics code reads naturally. */
export type Tier = Complexity
/** Dispatch outcomes. blocked = final reply starts with `BLOCKED:`, escalated = starts with `ESCALATE:`. */
export type DispatchOutcome = "done" | "escalated" | "blocked" | "failed"
/** unknown = the model's catalog price list is empty; free = it holds only zero prices; priced = a non-zero price exists. */
export type Price = "unknown" | "free" | "priced"
/** Why a dispatch failed (no reply). Coarse on purpose: it is also what the debug log may record. */
export type FailureClass = "quota" | "rate-limit" | "provider" | "interrupted" | "other"

export interface ModelKey {
  readonly providerID: string
  readonly id: string
}

export interface Tokens {
  readonly input: number
  readonly cacheRead: number
  readonly cacheWrite: number
  readonly output: number
  readonly reasoning: number
}

/** One task sent to one tier = one child session. Normalized by classify from a ChildInfo plus its final reply. */
export interface Dispatch {
  readonly childID: string
  readonly parentID: string
  readonly tier: Tier
  readonly model?: ModelKey
  readonly outcome: DispatchOutcome
  /** Tier named after `ESCALATE:`, when the reply names one. */
  readonly escalatesTo?: Tier
  readonly failure?: FailureClass
  readonly created: number
  /** Run interval (child time.busy .. time.idle). Absent while running or when the interval is not usable. */
  readonly start?: number
  readonly end?: number
  /** True when the child has not finished (no usable idle time after busy): counted in n, not in busy time. */
  readonly running: boolean
  readonly tokens: Tokens
  /** Cost recorded by OpenCode; undefined when none was recorded. */
  readonly cost: number | undefined
  readonly price: Price
}

/** The orchestrator's own assistant messages inside a job window, summed. */
export interface OrchestratorUsage {
  readonly steps: number
  /** Sum of (completed - created) over the steps. */
  readonly durationMs: number
  readonly tokens: Tokens
  readonly cost: number | undefined
  /** Steps whose model has no price list; with steps > unpricedSteps > 0 the cost is partial. */
  readonly unpricedSteps: number
  /** Steps whose model price list is all zero. */
  readonly freeSteps: number
}

export type JobStatus = "open" | "closed" | "abandoned"

/** The only thing the plugin persists about a job. No tokens, no money. */
export interface JobMarker {
  /** Per-session job number, starting at 1. */
  readonly job: number
  readonly label?: string
  readonly sessionID: string
  readonly start: number
  readonly end?: number
  readonly status: JobStatus
  /** Child session ids attributed to this job when they were created (or reconciled later). */
  readonly children: readonly string[]
}

// ---- Ports ---------------------------------------------------------------------------------------------------

/** JSON value, same shape as ctx.storage accepts (mutable arrays/objects so the real storage is assignable). */
export type StoredValue = null | boolean | number | string | StoredValue[] | { [key: string]: StoredValue }

export interface StorageEntry {
  readonly key: string
  readonly value: StoredValue
}

export interface StoragePort {
  get(key: string): Promise<StoredValue | undefined>
  set(key: string, value: StoredValue): Promise<void>
  remove(key: string): Promise<void>
  scan(options: { readonly prefix: string; readonly after?: string; readonly limit?: number }): Promise<{ readonly entries: readonly StorageEntry[]; readonly next?: string }>
}

export interface Clock {
  now(): number
}

/** A direct child of a session, as listed (cheap: no message reads). */
export interface ChildRef {
  readonly id: string
  readonly created: number
  readonly agent?: string
}

export interface ChildError {
  readonly type: string
  readonly status?: number
}

/** Raw facts about a child session; classify turns it into a Dispatch. */
export interface ChildInfo {
  readonly id: string
  readonly parentID: string
  readonly agent?: string
  readonly model?: ModelKey
  readonly created: number
  /** Info.time.busy / Info.time.idle as read; the interval is usable only when idle >= busy and outcome is set. */
  readonly busy?: number
  readonly idle?: number
  readonly outcome?: "succeeded" | "failed" | "interrupted"
  readonly tokens: Tokens
  readonly cost: number | undefined
  /** Error of the last failed step or idle message, when there is one. */
  readonly error?: ChildError
  readonly price: Price
}

/** One assistant message of the orchestrator. */
export interface OrchestratorStep {
  readonly created: number
  readonly completed?: number
  readonly model?: ModelKey
  readonly tokens: Tokens
  readonly cost: number | undefined
  readonly price: Price
}

/**
 * The orchestrator's assistant messages in a window. `complete` is false when the oldest message that
 * ctx.session.context can still see is newer than the window start (an earlier compaction hid older steps),
 * so `steps` is a lower bound.
 */
export interface StepsRead {
  readonly steps: readonly OrchestratorStep[]
  readonly complete: boolean
}

/** What the pure code needs from OpenCode. Implemented by src/metrics/source.ts, faked in tests. */
export interface SessionSource {
  /** Direct children of a session (session.list with parentID, following cursors). */
  children(parentID: string): Promise<readonly ChildRef[]>
  /** Undefined when the session is gone (deleted). */
  child(childID: string): Promise<ChildInfo | undefined>
  /** Text of the child's last assistant message; undefined when it produced none. */
  finalText(childID: string): Promise<string | undefined>
  /** Assistant messages of the session created in [from, to] (to = now for an open job); the result says whether the window was read completely. */
  steps(sessionID: string, from: number, to: number): Promise<StepsRead>
  priceOf(model: ModelKey): Promise<Price>
  /** False when the session no longer exists (marker pruning). */
  exists(sessionID: string): Promise<boolean>
}

// ---- Aggregates and reports ---------------------------------------------------------------------------------

/** n counts every dispatch of the tier, including blocked, refused and failed ones; `blocked` is a subset of n. */
export interface TierStats {
  readonly n: number
  readonly esc: number
  readonly fail: number
  readonly blocked: number
  readonly running: number
  /** Sum of dispatch durations; on the total row: wall time (union of intervals). */
  readonly busyMs: number
  readonly tokens: Tokens
  readonly cost: Cost
}

/** na = nothing priced (n > 0, all unknown); free = all prices zero; exact = all known; partial = some dispatches unpriced. */
export interface Cost {
  readonly usd: number
  readonly state: "na" | "free" | "exact" | "partial"
}

/** `orch` carries steps in `n`; `other` is orchestrator activity outside any job (session report only, when non-zero). */
export type RowKey = Tier | "orch" | "other" | "total"

export interface ReportRow {
  readonly key: RowKey
  readonly stats: TierStats
}

/** A blocked dispatch, listed under the table. */
export interface BlockedLine {
  readonly tier: Tier
  readonly childID: string
}

/** Failed dispatches of one tier, by failure class. A failed dispatch without a class counts as "other". */
export interface FailureLine {
  readonly tier: Tier
  readonly counts: Readonly<Record<FailureClass, number>>
}

export interface JobReport {
  readonly sessionID: string
  readonly job: number
  readonly label?: string
  readonly status: JobStatus
  readonly start: number
  readonly end?: number
  /** low, medium, high, orch, total, in that order. */
  readonly rows: readonly ReportRow[]
  readonly blocked: readonly BlockedLine[]
  /** One entry per tier with at least one failed dispatch, in low, medium, high order; empty when there are none. */
  readonly failures: readonly FailureLine[]
  /** Children found by reconciliation rather than recorded from events. */
  readonly reconciled: number
  /** True when the orchestrator's steps could not be read completely (see StepsRead): `orch` is a lower bound and is shown with a leading ≥. */
  readonly orchTruncated: boolean
}

export interface JobLine {
  readonly job: number
  readonly label?: string
  readonly status: JobStatus
  readonly start: number
  readonly end?: number
  readonly total: TierStats
}

export interface SessionReport {
  readonly sessionID: string
  /** Rows summed over all jobs; `other` appended only when its stats are non-zero. */
  readonly rows: readonly ReportRow[]
  readonly jobs: readonly JobLine[]
  /** True when the orchestrator's steps could not be read completely (see StepsRead): `orch` is a lower bound and is shown with a leading ≥. */
  readonly orchTruncated: boolean
}

// ---- /metrics arguments -------------------------------------------------------------------------------------

/** The scopes that read job markers: `/metrics` and `/self-assessment` both take these. */
export type ReportScope =
  | { readonly kind: "latest" }
  | { readonly kind: "job"; readonly job: number }
  | { readonly kind: "session"; readonly sessionID?: string }

/** `/metrics` also has `debug [n]`: the last `limit` debug records. */
export type MetricsScope = ReportScope | { readonly kind: "debug"; readonly limit?: number }

export type ReportScopeParse =
  | { readonly ok: true; readonly scope: ReportScope }
  | { readonly ok: false; readonly message: string }

export type ScopeParse =
  | { readonly ok: true; readonly scope: MetricsScope }
  | { readonly ok: true; readonly save: { readonly scope: ReportScope; readonly path: string } }
  | { readonly ok: false; readonly message: string }

// ---- /self-assessment facts ---------------------------------------------------------------------------------

/** One job's report plus the dispatches it was built from; the facts text lists dispatch metadata only, no text. */
export interface AssessInput {
  readonly report: JobReport
  readonly dispatches: readonly Dispatch[]
}

/** What the `/self-assessment` facts text is built from: one job, or a whole session and its job inputs. */
export type AssessFacts =
  | { readonly kind: "job"; readonly input: AssessInput }
  | { readonly kind: "session"; readonly session: SessionReport; readonly inputs: readonly AssessInput[] }
