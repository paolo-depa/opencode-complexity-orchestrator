// Pure retry/backoff policy for rate-limit and quota failures. No I/O, no environment, no side effects.
// The policy follows ADR 0009 (docs/adr/0009-reactive-quota-backoff.md); the equal-jitter choice follows the
// AWS Architecture Blog post "Exponential Backoff and Jitter"
// (https://aws.amazon.com/blogs/architecture/exponential-backoff-and-jitter/), as documented in that ADR.
// A decision of undefined means "not ours": leave OpenCode's own retry handling untouched.
import { failureClass } from "./failure.ts"

export const BACKOFF_LEVELS = ["short", "standard", "long"] as const

export type BackoffLevel = (typeof BACKOFF_LEVELS)[number]

/** Waits in ms per level. The last wait is the level's ask threshold. */
const WAITS: Record<BackoffLevel, readonly number[]> = {
  short: [3_000, 6_000, 12_000, 24_000, 48_000],
  standard: [5_000, 10_000, 20_000, 40_000, 80_000],
  long: [15_000, 30_000, 60_000, 120_000, 240_000],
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

/** Draws one uniform value in [0, 1) from the platform CSPRNG. */
function defaultRandom(): number {
  const crypto = globalThis.crypto as Crypto | undefined
  if (typeof crypto?.getRandomValues !== "function") return Math.random()
  return crypto.getRandomValues(new Uint32Array(1))[0] / 2 ** 32
}

/** Draws a clamped jitter value in [0, 1]. A misbehaving source falls back to the 0.5 midpoint. */
function draw(random: () => number): number {
  const value = random()
  return Number.isFinite(value) ? Math.min(Math.max(value, 0), 1) : 0.5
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
  random: () => number = defaultRandom,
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

    // Equal jitter: half the step is fixed, the other half is spread uniformly over [0, step/2].
    const step = waits[index]
    const jitteredStep = step / 2 + draw(random) * (step / 2)

    let delay = jitteredStep
    if (retryAfter !== undefined && retryAfter >= 0) {
      // Up-only jitter on the server's wait: it can grow by up to 20%, never shrink.
      const jitteredRetryAfter = retryAfter + draw(random) * 0.2 * retryAfter
      delay = Math.max(delay, jitteredRetryAfter)
    }
    // 3 s is a hard floor on every delay, whatever the step or the server asked for.
    return { retry: true, delay: Math.round(Math.max(3_000, delay)) }
  } catch {
    return undefined
  }
}
