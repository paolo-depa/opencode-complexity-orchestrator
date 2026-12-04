// Registers the OpenCode retry hook that applies the configured backoff policy to the worker tiers.
// Pure decision logic lives in backoff.ts; this file only maps agents to tiers and assigns decisions.
import { retryDecision } from "./backoff.ts"
import type { Config } from "./config.ts"
import { tierOfAgent } from "./tiers.ts"

export interface RetryError {
  readonly type: string
  readonly message?: string
  readonly status?: number
  readonly retryAfterMs?: number
}

export type RetryDecision = { readonly retry: true; readonly delay: number } | { readonly retry: false }

export interface RetryEvent {
  readonly sessionID: string
  readonly agent: string
  readonly model: { readonly providerID: string; readonly id: string; readonly variant?: string }
  readonly error: RetryError
  readonly attempt: number
  decision: RetryDecision
}

/** Only the bit of the plugin context this module needs, so tests can fake it. */
export interface RetryHookContext {
  readonly session?: {
    readonly hook?: (
      name: "retry",
      callback: (event: RetryEvent) => void,
    ) => Promise<{ readonly dispose: () => Promise<void> }>
  }
}

/**
 * Registers the retry hook for the worker tiers and returns its registration. Returns undefined when
 * the host exposes no session hook, so older hosts and test fakes keep working.
 *
 * The callback ignores every non-tier agent (including the orchestrator) and never throws: a hook is
 * called from the host's retry loop, so its failures must not surface there.
 */
export async function registerRetryHook(
  ctx: RetryHookContext,
  config: Config,
): Promise<{ readonly dispose: () => Promise<void> } | undefined> {
  const session = ctx?.session
  if (typeof session?.hook !== "function") return undefined
  return session.hook("retry", (event) => {
    try {
      const tier = tierOfAgent(event.agent)
      if (tier === undefined) return
      const decision = retryDecision({ error: event.error, attempt: event.attempt }, config.backoff[tier])
      if (decision !== undefined) event.decision = decision
    } catch {
      // A retry hook must never throw into the host loop.
    }
  })
}
