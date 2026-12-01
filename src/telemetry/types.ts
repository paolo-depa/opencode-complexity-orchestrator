// Types only. Every record field is allowlisted: ids, enums, counts, error KEYS and classes. Never prompts, file
// contents, credentials or command text. `replyHead` exists only when the `replies` option is on.

import type { DispatchOutcome, FailureClass, Tier } from "../metrics/types.ts"

/** Off by default (`false`). `replies: true` also records the first 200 characters of a child's reply. */
export type TelemetryOptions = false | { readonly replies: boolean }

interface RecordBase {
  /** Epoch ms, set by the sink from its clock. */
  readonly at: number
  /** Monotonic per-ring sequence number, set by the sink. */
  readonly seq: number
}

export interface SetupRecord extends RecordBase {
  readonly kind: "setup"
  readonly buildId: string
  readonly version: string
  /** Names of options that failed validation, never their values. */
  readonly optionErrors: readonly string[]
  /** Configured model ids the catalog does not know. These are ids, not secrets. */
  readonly unknownModels: readonly string[]
  readonly rules: { readonly low: number; readonly medium: number; readonly high: number }
}

export interface DispatchRecord extends RecordBase {
  readonly kind: "dispatch"
  readonly parentID: string
  readonly childID: string
  readonly tier: Tier
  readonly model?: string
  readonly job?: number
}

export interface OutcomeRecord extends RecordBase {
  readonly kind: "outcome"
  readonly childID: string
  readonly tier: Tier
  readonly outcome: DispatchOutcome
  readonly failure?: FailureClass
  readonly status?: number
  readonly replyHead?: string
}

export interface PermissionRecord extends RecordBase {
  readonly kind: "permission"
  readonly sessionID: string
  readonly agent?: string
  readonly action: string
  /** Coarse class of the matched rule (e.g. "remote-shell", "env-file", "default"), never the resource itself. */
  readonly ruleClass: string
  readonly effect: "allow" | "deny" | "ask"
}

export interface FailureRecord extends RecordBase {
  readonly kind: "failure"
  readonly sessionID: string
  readonly phase: "retry" | "step" | "execution"
  /** SessionStructuredError.type, never its message or response body. */
  readonly errorClass: string
  readonly status?: number
  readonly attempt?: number
}

export type TelemetryRecord = SetupRecord | DispatchRecord | OutcomeRecord | PermissionRecord | FailureRecord

/** What producers hand over; the sink adds `at` and `seq`. */
export type NewTelemetryRecord = TelemetryRecord extends infer R ? (R extends RecordBase ? Omit<R, "at" | "seq"> : never) : never

export interface RecordSink {
  /** Never throws and never blocks the caller; a no-op when telemetry is off. */
  write(record: NewTelemetryRecord): void
  /** Oldest first. */
  read(limit?: number): Promise<readonly TelemetryRecord[]>
}
