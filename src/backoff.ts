// Pure retry/backoff policy for rate-limit failures. No I/O, no environment, no side effects.
// Only retries that OpenCode already decided to make are re-paced; quota, timeouts and unreachable-network
// failures are left to OpenCode. The ladder, the jitter and the Retry-After rules follow ADR 0018 (docs/adr/0018-integer-backoff-base-opencode-retries-and-no-quota-retries.md);
// the AWS Architecture Blog post "Exponential Backoff and Jitter" (https://aws.amazon.com/blogs/architecture/exponential-backoff-and-jitter/) is background for ADR 0009.
// A decision of undefined means "not ours": leave OpenCode's own retry handling untouched.
import { failureClass } from "./failure.ts"

/**
 * Deprecated named levels. They are accepted as aliases of their integer base (in seconds): short is 3,
 * standard is 5, long is 15. Use an integer base instead.
 * @deprecated Use a positive integer base in seconds.
 */
export const BACKOFF_LEVELS = ["short", "standard", "long"] as const

/** @deprecated Use a positive integer base in seconds. */
export type DeprecatedBackoffLevel = (typeof BACKOFF_LEVELS)[number]

/** A backoff level: a positive integer base in seconds, or one of the deprecated names. */
export type BackoffLevel = number | DeprecatedBackoffLevel

const DEPRECATED_BASE_SECONDS: Record<DeprecatedBackoffLevel, number> = { short: 3, standard: 5, long: 15 }

/** A level's base is in seconds. */
const BASE_UNIT_MS = 1_000

/** Upper bound on the plugin's nominal wait for one retry. */
const MAX_WAIT_MS = 30_000

/** OpenCode's own nominal gap is min(2 s × 2^(k−1), 10 s), with k = 1 for the first retry. */
const OPENCODE_BASE_MS = 2_000
const OPENCODE_CAP_MS = 10_000

/** Multiplicative jitter range, [0.8, 1.2], with a small tolerance for OpenCode's rounding. */
const FACTOR_MIN = 0.8
const FACTOR_MAX = 1.2
const FACTOR_TOLERANCE = 0.001

/** Retry-After is a minimum: it grows by up to 20% and never shrinks. */
const RETRY_AFTER_JITTER = 0.2

export interface RetryError {
  readonly type: string
  readonly message?: string
  readonly status?: number
  readonly retryAfterMs?: number
}

export interface RetryInput {
  readonly error: RetryError
  /** The attempt under consideration: the initial request is 1, so the first retry is attempt 2. */
  readonly attempt: number
  /** OpenCode's decision for this retry. Only `retry: true` is re-paced; `delay` is OpenCode's own gap, if any. */
  readonly decision: { readonly retry: boolean; readonly delay?: number }
}

export type RetryDecision = { readonly retry: true; readonly delay: number } | { readonly retry: false }

/** The integer base in seconds for a level, or undefined when the value is not a valid level. */
export function backoffBase(level: unknown): number | undefined {
  if (typeof level === "number") return Number.isInteger(level) && level > 0 ? level : undefined
  if (typeof level === "string" && (BACKOFF_LEVELS as readonly string[]).includes(level)) {
    return DEPRECATED_BASE_SECONDS[level as DeprecatedBackoffLevel]
  }
  return undefined
}

export function isBackoffLevel(value: unknown): value is BackoffLevel {
  return backoffBase(value) !== undefined
}

/** Draws one uniform value in [0, 1) from the platform CSPRNG. */
function defaultRandom(): number {
  const crypto = globalThis.crypto as Crypto | undefined
  if (typeof crypto?.getRandomValues !== "function") return Math.random()
  return crypto.getRandomValues(new Uint32Array(1))[0] / 2 ** 32
}

/** Draws a clamped value in [0, 1]. A misbehaving source falls back to the 0.5 midpoint. */
function draw(random: () => number): number {
  const value = random()
  return Number.isFinite(value) ? Math.min(Math.max(value, 0), 1) : 0.5
}

/**
 * The jitter factor OpenCode applied to its own gap for this retry, recovered from the delay it decided on.
 * Returns undefined when the delay is missing or its ratio to the nominal gap is outside [0.8, 1.2].
 */
function derivedFactor(delay: unknown, k: number): number | undefined {
  if (typeof delay !== "number" || !Number.isFinite(delay) || delay <= 0) return undefined
  const ratio = delay / Math.min(OPENCODE_BASE_MS * 2 ** (k - 1), OPENCODE_CAP_MS)
  return ratio >= FACTOR_MIN - FACTOR_TOLERANCE && ratio <= FACTOR_MAX + FACTOR_TOLERANCE ? ratio : undefined
}

/**
 * Decides how long a rate-limited retry should wait, given OpenCode already decided to retry it.
 *
 * Returns undefined for anything the plugin does not pace: not a rate-limit failure, OpenCode's decision is
 * not a retry (`retry: false` stays as OpenCode decided), or the input or level is invalid. The retry count
 * is not limited here; OpenCode decides when to stop.
 */
export function retryDecision(
  input: RetryInput,
  level: BackoffLevel,
  random: () => number = defaultRandom,
): RetryDecision | undefined {
  try {
    const candidate: unknown = input
    if (typeof candidate !== "object" || candidate === null) return undefined
    const { error, attempt, decision } = candidate as {
      readonly error?: unknown
      readonly attempt?: unknown
      readonly decision?: unknown
    }

    if (typeof attempt !== "number" || !Number.isInteger(attempt) || attempt < 2) return undefined
    if (typeof error !== "object" || error === null) return undefined
    const raw = error as { readonly type?: unknown; readonly status?: unknown; readonly retryAfterMs?: unknown }
    if (typeof raw.type !== "string") return undefined
    const base = backoffBase(level)
    if (base === undefined) return undefined
    if (typeof decision !== "object" || decision === null) return undefined
    const opencode = decision as { readonly retry?: unknown; readonly delay?: unknown }
    if (opencode.retry !== true) return undefined

    const failure = failureClass({
      type: raw.type,
      ...(typeof raw.status === "number" ? { status: raw.status } : {}),
    })
    if (failure !== "rate-limit") return undefined

    const k = attempt - 1
    const nominal = Math.min(base * BASE_UNIT_MS * 2 ** (k - 1), MAX_WAIT_MS)
    const retryAfter =
      typeof raw.retryAfterMs === "number" && Number.isFinite(raw.retryAfterMs) ? raw.retryAfterMs : undefined

    // OpenCode's delay carries its own jitter factor only when it did not come from Retry-After.
    let factor = retryAfter === undefined ? derivedFactor(opencode.delay, k) : undefined
    if (factor === undefined) factor = FACTOR_MIN + (FACTOR_MAX - FACTOR_MIN) * draw(random)
    const wait = Math.round(nominal * factor)

    if (retryAfter === undefined || retryAfter <= wait) return { retry: true, delay: wait }
    // Why: ADR 0018 (integer backoff base, OpenCode's retries and jitter, and no quota retries).
    return { retry: true, delay: Math.round(retryAfter * (1 + RETRY_AFTER_JITTER * draw(random))) }
  } catch {
    return undefined
  }
}
