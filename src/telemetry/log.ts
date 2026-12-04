// The opt-in debug log: a capped ring of small, allowlisted records kept in the plugin's own storage.
//
// Privacy is the point. Every record is rebuilt from an explicit per-kind allowlist, so only ids, enums,
// counts, error keys and classes (plus, for shell permission asks, a sanitized first-word program name) ever
// reach storage - never prompts, file contents, credentials, command arguments or the full command text.
// Unknown fields on the way in are dropped, every string is truncated, and numbers must be finite.
//
// Storage layout: one entry per record, key `telemetry:<seq zero-padded to 10 digits>`; a meta entry
// `telemetry:meta` = `{ next, oldest }` where `next` is the seq of the next record and `oldest` the seq of
// the oldest kept record. The meta is loaded lazily; when missing or malformed it is recomputed by scanning
// the prefix once, so a fresh sink on the same port continues the sequence.
//
// Writes never throw and never block: each one is appended to a single promise chain and every port failure
// is swallowed, resetting the cached meta so the next write retries from fresh state.

import type { Clock, StoragePort, StoredValue } from "../metrics/types.ts"
import type { NewTelemetryRecord, RecordSink, TelemetryRecord } from "./types.ts"

const PREFIX = "telemetry:"
const META_KEY = "telemetry:meta"
const SCAN_PAGE_LIMIT = 100
const STRING_LIMIT = 200
const LIST_ITEMS = 20
const LIST_STRING_LIMIT = 120
/** Mirrors the producer's program rule: re-validated so a hostile or stale value cannot widen it. */
const PROGRAM_PATTERN = /^[A-Za-z0-9._+-]{1,32}$/
const TIERS: readonly string[] = ["low", "medium", "high"]

type StoredObject = { [key: string]: StoredValue }

interface Meta {
  next: number
  oldest: number
  [key: string]: StoredValue
}

// ---- Keys ---------------------------------------------------------------------------------------------------

/** Record key for a sequence number: the seq zero-padded to 10 digits so keys sort in write order. */
function recordKey(seq: number): string {
  return `${PREFIX}${String(seq).padStart(10, "0")}`
}

/** The seq encoded in a record key, or undefined when the key is not a record key (the meta key included). */
function seqFromKey(key: string): number | undefined {
  if (!key.startsWith(PREFIX)) return undefined
  const rest = key.slice(PREFIX.length)
  if (!/^\d+$/.test(rest)) return undefined
  const seq = Number(rest)
  return Number.isFinite(seq) ? seq : undefined
}

// ---- Sanitizing helpers -------------------------------------------------------------------------------------

function truncate(value: string, limit: number): string {
  return value.length > limit ? value.slice(0, limit) : value
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" ? truncate(value, STRING_LIMIT) : undefined
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined
}

/** At most `LIST_ITEMS` string entries, each truncated to `LIST_STRING_LIMIT`; non-strings are skipped. */
function asStringList(value: unknown): StoredValue[] | undefined {
  if (!Array.isArray(value)) return undefined
  const out: StoredValue[] = []
  for (const item of value) {
    if (out.length >= LIST_ITEMS) break
    if (typeof item !== "string") continue
    out.push(truncate(item, LIST_STRING_LIMIT))
  }
  return out
}

function asRules(value: unknown): StoredObject | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined
  const source = value as { [key: string]: unknown }
  const rules: StoredObject = {}
  const low = asNumber(source.low)
  if (low !== undefined) rules.low = low
  const medium = asNumber(source.medium)
  if (medium !== undefined) rules.medium = medium
  const high = asNumber(source.high)
  if (high !== undefined) rules.high = high
  return rules
}

/**
 * A shell `program`: kept only when it already matches the plain-name rule, otherwise normalised to `other`.
 * An absent value is dropped (undefined) rather than turned into `other`.
 */
function asProgram(value: unknown): string | undefined {
  if (value === undefined) return undefined
  if (typeof value === "string" && PROGRAM_PATTERN.test(value)) return value
  return "other"
}

function asTier(value: unknown): string | undefined {
  return typeof value === "string" && TIERS.includes(value) ? value : undefined
}

// ---- Per-kind allowlists ------------------------------------------------------------------------------------

function sanitizeSetup(source: { [key: string]: unknown }): StoredObject {
  const value: StoredObject = {}
  value.kind = "setup"
  const buildId = asString(source.buildId)
  if (buildId !== undefined) value.buildId = buildId
  const version = asString(source.version)
  if (version !== undefined) value.version = version
  const optionErrors = asStringList(source.optionErrors)
  if (optionErrors !== undefined) value.optionErrors = optionErrors
  const unknownModels = asStringList(source.unknownModels)
  if (unknownModels !== undefined) value.unknownModels = unknownModels
  const rules = asRules(source.rules)
  if (rules !== undefined) value.rules = rules
  return value
}

function sanitizePermission(source: { [key: string]: unknown }): StoredObject {
  const value: StoredObject = {}
  value.kind = "permission"
  const sessionID = asString(source.sessionID)
  if (sessionID !== undefined) value.sessionID = sessionID
  const agent = asString(source.agent)
  if (agent !== undefined) value.agent = agent
  const action = asString(source.action)
  if (action !== undefined) value.action = action
  const ruleClass = asString(source.ruleClass)
  if (ruleClass !== undefined) value.ruleClass = ruleClass
  const effect = asString(source.effect)
  if (effect !== undefined) value.effect = effect
  // The shell-only fields are re-validated here and never stored for any other action.
  if (action === "shell") {
    const program = asProgram(source.program)
    if (program !== undefined) value.program = program
    const tier = asTier(source.tier)
    if (tier !== undefined) value.tier = tier
  }
  return value
}

function sanitizeFailure(source: { [key: string]: unknown }): StoredObject {
  const value: StoredObject = {}
  value.kind = "failure"
  const sessionID = asString(source.sessionID)
  if (sessionID !== undefined) value.sessionID = sessionID
  const phase = asString(source.phase)
  if (phase !== undefined) value.phase = phase
  const errorClass = asString(source.errorClass)
  if (errorClass !== undefined) value.errorClass = errorClass
  const status = asNumber(source.status)
  if (status !== undefined) value.status = status
  const attempt = asNumber(source.attempt)
  if (attempt !== undefined) value.attempt = attempt
  return value
}

/** Rebuilds a record from its kind's allowlist; unknown kinds and non-objects are dropped. */
function sanitize(record: unknown): StoredObject | undefined {
  if (record === null || typeof record !== "object" || Array.isArray(record)) return undefined
  const source = record as { [key: string]: unknown }
  switch (source.kind) {
    case "setup":
      return sanitizeSetup(source)
    case "permission":
      return sanitizePermission(source)
    case "failure":
      return sanitizeFailure(source)
    default:
      return undefined
  }
}

// ---- Reading what was stored --------------------------------------------------------------------------------

function isNonNegativeInteger(value: StoredValue): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0
}

function isMeta(value: StoredValue | undefined): value is Meta {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false
  const source = value as { [key: string]: StoredValue }
  const next = source.next
  const oldest = source.oldest
  if (!isNonNegativeInteger(next) || !isNonNegativeInteger(oldest)) return false
  return next >= oldest
}

/**
 * Re-validates the shell-only fields of a stored permission record on read, so a value seeded or written by an
 * older build (or tampered storage) cannot resurface unvalidated. Other fields are left untouched.
 */
function cleanStoredPermission(source: { [key: string]: StoredValue }): { [key: string]: StoredValue } {
  const copy = { ...source }
  if (copy.action === "shell") {
    if (copy.program !== undefined) {
      const program = asProgram(copy.program)
      if (program === undefined) delete copy.program
      else copy.program = program
    }
    if (copy.tier !== undefined && asTier(copy.tier) === undefined) delete copy.tier
  } else {
    delete copy.program
    delete copy.tier
  }
  return copy
}

/** Validates a stored record just enough to type it: known kind, finite numeric at and seq. */
function parseStored(value: StoredValue | undefined): TelemetryRecord | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined
  const source = value as { [key: string]: StoredValue }
  const kind = source.kind
  if (
    kind !== "setup" &&
    kind !== "permission" &&
    kind !== "failure"
  ) {
    return undefined
  }
  if (typeof source.at !== "number" || !Number.isFinite(source.at)) return undefined
  if (typeof source.seq !== "number" || !Number.isFinite(source.seq)) return undefined
  if (kind === "permission") return cleanStoredPermission(source) as unknown as TelemetryRecord
  return value as unknown as TelemetryRecord
}

// ---- Factory ------------------------------------------------------------------------------------------------

/**
 * Creates the debug-log sink. With `enabled === false` every method is a no-op that never touches the port.
 * Otherwise writes are serialized through one promise chain and the ring keeps the newest `cap` records.
 */
export function createRingSink(port: StoragePort, clock: Clock, enabled: boolean, cap = 500): RecordSink {
  if (!enabled) {
    return {
      write() {
        // Telemetry is off: nothing is recorded and the port is never touched.
      },
      read() {
        return Promise.resolve([] as readonly TelemetryRecord[])
      },
    }
  }

  let meta: Meta | undefined
  let chain: Promise<void> = Promise.resolve()

  /** Reads the meta entry; when missing or malformed, recomputes it from the stored record keys. */
  async function loadMeta(): Promise<Meta> {
    const stored = await port.get(META_KEY)
    if (isMeta(stored)) return { next: stored.next, oldest: stored.oldest }

    let min = Infinity
    let max = -1
    let after: string | undefined
    for (;;) {
      const page = await port.scan(
        after === undefined ? { prefix: PREFIX, limit: SCAN_PAGE_LIMIT } : { prefix: PREFIX, after, limit: SCAN_PAGE_LIMIT },
      )
      for (const entry of page.entries) {
        if (entry.key === META_KEY) continue
        const seq = seqFromKey(entry.key)
        if (seq === undefined) continue
        if (seq < min) min = seq
        if (seq > max) max = seq
      }
      if (page.next === undefined || page.next === after) break
      after = page.next
    }
    if (max < 0) return { next: 0, oldest: 0 }
    return { next: max + 1, oldest: min }
  }

  /** Appends one sanitized record and trims the ring. Runs inside the chain; every failure is swallowed. */
  async function persist(sanitized: StoredObject, at: number): Promise<void> {
    try {
      const start = meta ?? (await loadMeta())
      const seq = start.next
      let next = seq + 1
      let oldest = start.oldest

      const stored: StoredObject = {}
      for (const key of Object.keys(sanitized)) stored[key] = sanitized[key]
      stored.at = at
      stored.seq = seq
      await port.set(recordKey(seq), stored)

      while (next - oldest > cap) {
        await port.remove(recordKey(oldest))
        oldest += 1
      }

      meta = { next, oldest }
      await port.set(META_KEY, { next, oldest })
    } catch {
      // A failed write must not break the chain. Drop the cached meta so the next write retries afresh.
      meta = undefined
    }
  }

  function enqueue(task: () => Promise<void>): void {
    chain = chain.then(task).then(
      () => undefined,
      () => undefined,
    )
  }

  function write(record: NewTelemetryRecord): void {
    try {
      const sanitized = sanitize(record as unknown)
      if (sanitized === undefined) return
      const at = clock.now()
      if (typeof at !== "number" || !Number.isFinite(at)) return
      enqueue(() => persist(sanitized, at))
    } catch {
      // Never throw, even for malformed input.
    }
  }

  async function read(limit?: number): Promise<readonly TelemetryRecord[]> {
    await chain
    const current = meta ?? (await loadMeta())
    meta = current

    let count: number
    if (limit === undefined) count = cap
    else if (!Number.isFinite(limit) || limit <= 0) count = 0
    else count = Math.min(Math.floor(limit), cap)

    const start = Math.max(current.oldest, current.next - count)
    const records: TelemetryRecord[] = []
    for (let seq = start; seq < current.next; seq += 1) {
      const record = parseStored(await port.get(recordKey(seq)))
      if (record !== undefined) records.push(record)
    }
    return records
  }

  return { write, read }
}
