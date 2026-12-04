// Types only. The opt-in debug log holds FAILURE records only. Every record field is allowlisted: ids, enums,
// counts, error KEYS and classes. Never prompts, file contents, credentials, command arguments or the full
// command text.

interface RecordBase {
  /** Epoch ms, set by the sink from its clock. */
  readonly at: number
  /** Monotonic per-ring sequence number, set by the sink. */
  readonly seq: number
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

export type TelemetryRecord = FailureRecord

/** What producers hand over; the sink adds `at` and `seq`. */
export type NewTelemetryRecord = Omit<FailureRecord, "at" | "seq">

export interface RecordSink {
  /** Never throws and never blocks the caller; a no-op when telemetry is off. */
  write(record: NewTelemetryRecord): void
  /** Oldest first. */
  read(limit?: number): Promise<readonly TelemetryRecord[]>
}
