// Types only. Every record field is allowlisted: ids, enums, counts, error KEYS and classes, plus (for shell
// permission asks) a sanitized program name. Never prompts, file contents, credentials, command arguments or the
// full command text.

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

export interface PermissionRecord extends RecordBase {
  readonly kind: "permission"
  readonly sessionID: string
  readonly agent?: string
  readonly action: string
  /** Coarse class of the matched rule (e.g. "remote-shell", "env-file", "default"), never the resource itself. */
  readonly ruleClass: string
  readonly effect: "allow" | "deny" | "ask"
  /**
   * For `shell` actions only: the FIRST word of the command, kept only when it is a plain program name
   * (`^[A-Za-z0-9._+-]{1,32}$`, no `/` or `\`), otherwise `"other"`. Never the arguments or full command.
   */
  readonly program?: string
  /** For `shell` actions only: the worker tier, derived from the session agent id when known. */
  readonly tier?: "low" | "medium" | "high"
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

export type TelemetryRecord = SetupRecord | PermissionRecord | FailureRecord

/** What producers hand over; the sink adds `at` and `seq`. */
export type NewTelemetryRecord = TelemetryRecord extends infer R ? (R extends RecordBase ? Omit<R, "at" | "seq"> : never) : never

export interface RecordSink {
  /** Never throws and never blocks the caller; a no-op when telemetry is off. */
  write(record: NewTelemetryRecord): void
  /** Oldest first. */
  read(limit?: number): Promise<readonly TelemetryRecord[]>
}
