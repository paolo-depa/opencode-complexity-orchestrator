// Pure retry/backoff policy for rate-limit and quota failures. No I/O, no environment, no side effects.
// A decision of undefined means "not ours": leave OpenCode's own retry handling untouched.
import { failureClass } from "./failure.ts"

export const BACKOFF_LEVELS = ["short", "standard", "long"] as const

export type BackoffLevel = (typeof BACKOFF_LEVELS)[number]

/** Waits in ms per level. The last wait is the level's ask threshold. */
const WAITS: Record<BackoffLevel, readonly number[]> = {
  short: [2_000, 5_000, 10_000],
  standard: [5_000, 30_000, 60_000],
  long: [15_000, 45_000, 90_000, 180_000],
}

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
}

export type RetryDecision = { readonly retry: true; readonly delay: number } | { readonly retry: false }

export function isBackoffLevel(value: unknown): value is BackoffLevel {
  return typeof value === "string" && (BACKOFF_LEVELS as readonly string[]).includes(value)
}

/** ±20% jitter around 1. A random source that misbehaves falls back to no jitter. */
function jitterFactor(random: () => number): number {
  const value = random()
  const clamped = Number.isFinite(value) ? Math.min(Math.max(value, 0), 1) : 0.5
  return 0.8 + 0.4 * clamped
}

/**
 * Decides whether a failed attempt should be retried and after how long.
 *
 * Only rate-limit and quota failures are ours (classified with the metrics failureClass); anything else
 * returns undefined so OpenCode keeps its own decision. Once the level's waits are exhausted the answer is
 * `{ retry: false }`, as it is when the server asks for a wait beyond the level's ask threshold: the failure
 * must surface so the user can be asked.
 */
export function retryDecision(
  input: RetryInput,
  level: BackoffLevel,
  random: () => number = Math.random,
): RetryDecision | undefined {
  try {
    const candidate: unknown = input
    if (typeof candidate !== "object" || candidate === null) return undefined
    const { error, attempt } = candidate as { readonly error?: unknown; readonly attempt?: unknown }

    if (typeof attempt !== "number" || !Number.isInteger(attempt) || attempt < 2) return undefined
    if (typeof error !== "object" || error === null) return undefined
    const raw = error as { readonly type?: unknown; readonly status?: unknown; readonly retryAfterMs?: unknown }
    if (typeof raw.type !== "string") return undefined
    if (!isBackoffLevel(level)) return undefined

    const failure = failureClass({
      type: raw.type,
      ...(typeof raw.status === "number" ? { status: raw.status } : {}),
    })
    // Why: ADR 0009 (reactive quota backoff).
    if (failure !== "rate-limit" && failure !== "quota") return undefined

    const waits = WAITS[level]
    const index = attempt - 2
    if (index >= waits.length) return { retry: false }

    const retryAfter =
      typeof raw.retryAfterMs === "number" && Number.isFinite(raw.retryAfterMs) ? raw.retryAfterMs : undefined
    const threshold = waits[waits.length - 1]
    // Why: ADR 0009 (reactive quota backoff).
    if (retryAfter !== undefined && retryAfter > threshold) return { retry: false }

    let delay = waits[index] * jitterFactor(random)
    if (retryAfter !== undefined && retryAfter >= 0) delay = Math.max(delay, retryAfter)
    return { retry: true, delay: Math.round(delay) }
  } catch {
    return undefined
  }
}
