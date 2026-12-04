// Producers for the opt-in debug log. Every function here only BUILDS an allowlisted record; the sink does the
// writing (and re-sanitizes). These builders must never carry prompts, file contents, credentials, command text
// or permission resources: only ids, enums, counts, error KEYS/classes and (for shell asks) a sanitized program
// name. Keeping the allowlist here means a future event shape cannot accidentally leak through.

import type { Plugin } from "@opencode/plugin"
import { tierOfAgent } from "../metrics/classify.ts"
import type { NewTelemetryRecord, RecordSink } from "./types.ts"

const MAX_OPTION_ERRORS = 20
const ERROR_CLASS_LIMIT = 60

/** A plain program name: at most 32 characters from this set, and no path separator. */
const PROGRAM_PATTERN = /^[A-Za-z0-9._+-]{1,32}$/

// ---- Small helpers ------------------------------------------------------------------------------------------

function truncate(value: string, limit: number): string {
  return value.length > limit ? value.slice(0, limit) : value
}

function asRecord(value: unknown): { readonly [key: string]: unknown } | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined
  return value as { readonly [key: string]: unknown }
}

function finite(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined
}

/**
 * Reduces a raw `parseOptions` error message to the option KEY it refers to.
 *
 * The option path is the leading run of non-space, non-colon characters, e.g. `models.low` from
 * `models.low: "secret/model" is not ...` or `orchestratorRemote.write` from `orchestratorRemote.write must be ...`.
 * The text after the key (which may embed a value or a model id) is deliberately dropped.
 *
 * `unknown option "x" ...` has no option key; its leading phrase `unknown option` is kept so the value in quotes
 * never leaks.
 */
function optionKeyOf(message: string): string | undefined {
  const trimmed = message.trim()
  if (trimmed === "") return undefined
  if (trimmed.startsWith("unknown option")) return "unknown option"
  const match = /^[^\s:]+/.exec(trimmed)
  return match?.[0]
}

// ---- Record builders ----------------------------------------------------------------------------------------

export interface SetupInfo {
  readonly buildId: string
  readonly version: string
  /** Raw `parseOptions` error messages; only their option keys are kept. */
  readonly optionErrors: readonly string[]
  readonly unknownModels: readonly string[]
  readonly rules: { readonly low: number; readonly medium: number; readonly high: number }
}

/** Builds a `setup` record, converting each option error to its key only (never its value). */
export function collectSetup(info: SetupInfo): NewTelemetryRecord {
  const optionErrors: string[] = []
  for (const message of info.optionErrors) {
    if (optionErrors.length >= MAX_OPTION_ERRORS) break
    const key = optionKeyOf(message)
    if (key !== undefined) optionErrors.push(key)
  }
  return {
    kind: "setup",
    buildId: info.buildId,
    version: info.version,
    optionErrors,
    unknownModels: [...info.unknownModels],
    rules: { low: info.rules.low, medium: info.rules.medium, high: info.rules.high },
  }
}

/** Coarse rule class derived from the permission ACTION only; never the resources or command text. */
function builtinRuleClass(action: string): string {
  switch (action) {
    case "shell":
      return "shell"
    case "read":
      return "read"
    case "edit":
      return "edit"
    case "webfetch":
    case "websearch":
      return "web"
    case "subagent":
      return "subagent"
    case "complexity_job":
      return "job-tool"
    default:
      return "other"
  }
}

export interface PermissionAskedInput {
  readonly sessionID: string
  readonly agent?: string
  readonly action: string
  readonly effect: "allow" | "deny" | "ask"
  /** The event's resources. For `shell` this is the command text; only its first word is ever kept. */
  readonly resources?: readonly string[]
}

/**
 * Reduces the command text (the first resource) to a bare program name.
 *
 * Only the FIRST word is looked at and the rest is dropped immediately, so arguments, flags or secrets in the
 * command can never reach the record. Path-qualified programs (`/usr/bin/gh`), env-assignment prefixes
 * (`FOO=1 cmd`) and anything else that is not a plain name are reported as the literal `other`.
 */
function programOf(resources: readonly string[] | undefined): string {
  if (resources === undefined || resources.length === 0) return "other"
  const command = resources[0]
  if (typeof command !== "string") return "other"
  const first = command.trimStart().split(/\s+/)[0]
  if (first === undefined || first === "") return "other"
  if (first.includes("/") || first.includes("\\")) return "other"
  return PROGRAM_PATTERN.test(first) ? first : "other"
}

/**
 * Builds a `permission` record. The action class is recorded, never the resources; for `shell` asks the first
 * word of the command (`program`) and the tier (when derivable from the agent) are added.
 */
export function fromPermissionAsked(ev: PermissionAskedInput): NewTelemetryRecord {
  const shell = ev.action === "shell"
  const tier = shell ? tierOfAgent(ev.agent) : undefined
  return {
    kind: "permission",
    sessionID: ev.sessionID,
    ...(ev.agent !== undefined ? { agent: ev.agent } : {}),
    action: ev.action,
    ruleClass: builtinRuleClass(ev.action),
    effect: ev.effect,
    ...(shell ? { program: programOf(ev.resources) } : {}),
    ...(tier !== undefined ? { tier } : {}),
  }
}

export interface FailureInput {
  readonly sessionID: string
  readonly phase: "retry" | "step" | "execution"
  readonly error?: { readonly type?: unknown; readonly status?: unknown }
  readonly attempt?: number
}

/** Builds a `failure` record. The error is reduced to its type string (truncated) plus optional status/attempt. */
export function fromFailure(ev: FailureInput): NewTelemetryRecord {
  const typeRaw = ev.error?.type
  const errorClass = typeof typeRaw === "string" ? truncate(typeRaw, ERROR_CLASS_LIMIT) : "unknown"
  const statusRaw = ev.error?.status
  const status = finite(statusRaw)
  const attempt = finite(ev.attempt)
  return {
    kind: "failure",
    sessionID: ev.sessionID,
    phase: ev.phase,
    errorClass,
    ...(status !== undefined ? { status } : {}),
    ...(attempt !== undefined ? { attempt } : {}),
  }
}

// ---- Event watcher ------------------------------------------------------------------------------------------

const WATCHED_TYPES = [
  "permission.asked",
  "session.step.failed",
  "session.retry.scheduled",
  "session.execution.failed",
] as const

type WatchedType = (typeof WATCHED_TYPES)[number]

function isWatched(type: string): type is WatchedType {
  return (WATCHED_TYPES as readonly string[]).includes(type)
}

/** The error object of an event, reduced to the two allowlisted fields; undefined when it is not an object. */
function errorOf(value: unknown): { readonly type?: unknown; readonly status?: unknown } | undefined {
  const record = asRecord(value)
  if (record === undefined) return undefined
  return { type: record.type, status: record.status }
}

/**
 * Turns one event into a record, or undefined when the shape is not usable. Tolerant on purpose: unknown
 * `data` shapes are skipped rather than throwing.
 *
 * `permission.asked` does not carry the effect, so it is recorded as "ask" by definition (this event IS the ask).
 */
function recordFor(type: WatchedType, data: unknown): NewTelemetryRecord | undefined {
  const record = asRecord(data)
  if (record === undefined) return undefined
  const sessionID = record.sessionID
  if (typeof sessionID !== "string") return undefined

  switch (type) {
    case "permission.asked": {
      const action = record.action
      if (typeof action !== "string") return undefined
      const agent = typeof record.agent === "string" ? record.agent : undefined
      const resources = Array.isArray(record.resources) ? (record.resources as readonly string[]) : undefined
      return fromPermissionAsked({
        sessionID,
        ...(agent !== undefined ? { agent } : {}),
        action,
        effect: "ask",
        ...(resources !== undefined ? { resources } : {}),
      })
    }
    case "session.step.failed":
      return fromFailure({ sessionID, phase: "step", error: errorOf(record.error) })
    case "session.retry.scheduled":
      return fromFailure({
        sessionID,
        phase: "retry",
        error: errorOf(record.error),
        attempt: finite(record.attempt),
      })
    case "session.execution.failed":
      return fromFailure({ sessionID, phase: "execution", error: errorOf(record.error) })
    default:
      return undefined
  }
}

/** A sleep that resolves after `ms`, or early (without throwing) when `signal` aborts. Never leaves a timer armed. */
function defaultSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve) => {
    if (signal.aborted) {
      resolve()
      return
    }
    let settled = false
    const finish = (): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal.removeEventListener("abort", finish)
      resolve()
    }
    const timer = setTimeout(finish, ms)
    signal.addEventListener("abort", finish, { once: true })
  })
}

export interface WatchTelemetryDeps {
  /** Test seam. Defaults to a setTimeout-based sleep that resolves early when the signal aborts. */
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>
}

const INITIAL_MS = 500
const MAX_MS = 30_000

/**
 * Subscribes to the telemetry-relevant events and writes one record per usable event. Mirrors `watchEvents`:
 * a stream that ends or throws triggers an exponential backoff (500 ms doubling to 30 s, reset after a
 * subscription that delivered events) and a resubscribe; aborting stops the loop and leaves no timer armed.
 * Handler failures (including a throwing `sink.write`) are swallowed so the next event is still handled.
 */
export async function watchTelemetry(
  event: Plugin.Context["event"],
  sink: RecordSink,
  signal: AbortSignal,
  deps?: WatchTelemetryDeps,
): Promise<void> {
  const sleep = deps?.sleep ?? defaultSleep
  let delay = INITIAL_MS

  while (!signal.aborted) {
    let handled = 0
    try {
      const subscription = event.subscribe<WatchedType>({ types: WATCHED_TYPES, signal })
      for await (const ev of subscription) {
        if (signal.aborted) break
        const type = ev.type
        if (!isWatched(type)) continue
        handled += 1
        try {
          const record = recordFor(type, ev.data)
          if (record !== undefined) sink.write(record)
        } catch {
          // A handler or sink failure must not tear down the subscription; keep going.
        }
      }
    } catch {
      // A stream that ends abnormally is treated like a normal end: back off and resubscribe.
    }

    if (signal.aborted) return

    if (handled > 0) delay = INITIAL_MS
    await sleep(delay, signal)
    if (signal.aborted) return
    delay = Math.min(delay * 2, MAX_MS)
  }
}
