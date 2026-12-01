// Keeps the session-created subscription alive. The orchestrator dispatches every task as a child
// session, and `session.created` is the only event that carries the child's `parentID`. This module
// turns those events into `jobs.attach` calls (which open an unlabelled job when none is open) and
// reports each attributed child to the caller.
//
// The public event stream is volatile: it can end or overflow without an error, and it can throw while
// being consumed. Events emitted during a disconnect are lost; a later reconciliation step covers those
// gaps. Here we only make sure the subscription is re-established, with an exponential backoff that
// resets after a subscription that actually delivered events.

import type { Plugin } from "@opencode/plugin"
import type { Jobs } from "./jobs.ts"
import type { Tier } from "./types.ts"
import { tierOfAgent } from "./classify.ts"

/** A child session attributed to a parent by a `session.created` event. */
export interface ChildCreated {
  readonly parentID: string
  readonly childID: string
  readonly agent?: string
  readonly tier: Tier
  readonly created: number
}

/** Everything `watchEvents` needs from its host. */
export interface WatchDeps {
  readonly jobs: Jobs
  readonly signal: AbortSignal
  readonly onChild?: (c: ChildCreated) => void
  /** Test seam. Defaults to a setTimeout-based sleep that resolves early when the signal aborts. */
  readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>
  readonly backoff?: { readonly initialMs: number; readonly maxMs: number }
}

const DEFAULT_INITIAL_MS = 500
const DEFAULT_MAX_MS = 30_000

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

/**
 * Reads a `session.created` payload. Returns the attribution when the payload carries a string
 * `sessionID`, a string `parentID` and an agent that maps to a tier. Any other shape is ignored.
 */
async function handleCreated(data: unknown, created: number, deps: WatchDeps): Promise<void> {
  if (data === null || typeof data !== "object") return
  const record = data as { readonly sessionID?: unknown; readonly parentID?: unknown; readonly agent?: unknown }

  const sessionID = record.sessionID
  const parentID = record.parentID
  if (typeof sessionID !== "string" || typeof parentID !== "string") return

  const agent = typeof record.agent === "string" ? record.agent : undefined
  const tier = tierOfAgent(agent)
  if (tier === undefined) return

  await deps.jobs.attach(parentID, sessionID)
  deps.onChild?.({ parentID, childID: sessionID, agent, tier, created })
}

/**
 * Subscribes to `session.created` and attributes each child that belongs to a tier. Keeps the
 * subscription alive until `deps.signal` aborts: when the stream ends or throws it waits with
 * exponential backoff (reset after a subscription that delivered events) and subscribes again.
 * Handler failures are swallowed so the next event is still handled.
 */
export async function watchEvents(
  event: Pick<Plugin.Context, "event">["event"],
  deps: WatchDeps,
): Promise<void> {
  const sleep = deps.sleep ?? defaultSleep
  const initialMs = deps.backoff?.initialMs ?? DEFAULT_INITIAL_MS
  const maxMs = deps.backoff?.maxMs ?? DEFAULT_MAX_MS

  let delay = initialMs

  while (!deps.signal.aborted) {
    let handled = 0
    try {
      const subscription = event.subscribe<"session.created">({ types: ["session.created"], signal: deps.signal })
      for await (const ev of subscription) {
        if (deps.signal.aborted) break
        if (ev.type !== "session.created") continue
        handled += 1
        try {
          await handleCreated(ev.data, ev.created, deps)
        } catch {
          // A handler failure must not tear down the subscription; keep going with the next event.
        }
      }
    } catch {
      // A stream that ends abnormally is treated like a normal end: back off and resubscribe.
    }

    if (deps.signal.aborted) return

    if (handled > 0) delay = initialMs
    await sleep(delay, deps.signal)
    if (deps.signal.aborted) return
    delay = Math.min(delay * 2, maxMs)
  }
}
