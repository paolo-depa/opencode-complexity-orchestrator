// Enforces the parallel caps on the orchestrator's `subagent` dispatches. Two concerns live here, kept apart:
// `createParallelGate` is the pure accounting core (admission, reservation, binding, release, reconciliation) and
// `registerParallelGate` is the host adapter (tool wrap, event subscription, `experimental.idle` hook).
// Why: ADR 0019 (parallel caps and capacity stop).
import type { Plugin } from "@opencode/plugin"
import { CAPACITY_RETRIES, capacityWait, type BackoffLevel } from "./backoff.ts"
import { parallelCaps, type Config, type ParallelCaps } from "./config.ts"
import { AGENT_IDS, tierOfAgent, type Complexity } from "./tiers.ts"

const PREFIX = "[opencode-complexity-orchestrator]"

/** The literal prefix of the error a dispatch throws when its retries ran out; the orchestrator prompt quotes it. */
export const CAPACITY_STOP_MARKER = "CAPACITY STOP"

/** What a full cap names: a tier, or the global cap. */
export type CapScope = Complexity | "global"

/** A sleep that resolves after `ms`, or early (without throwing) when `signal` aborts. */
export type Sleep = (ms: number, signal: AbortSignal) => Promise<void>

export interface GateOptions {
  readonly caps: ParallelCaps
  /** Per-tier backoff level, the input of `capacityWait`. */
  readonly backoff: Readonly<Record<Complexity, BackoffLevel | undefined>>
  /** Test seam. Defaults to a setTimeout-based sleep. */
  readonly sleep?: Sleep
  /** Test seam for the wait jitter. Defaults to `capacityWait`'s own source. */
  readonly random?: () => number
}

export interface DispatchRequest {
  readonly tier: Complexity
  /** The orchestrator session that dispatches. */
  readonly parent: string
  /** The call's stop signal; aborting it ends the wait. */
  readonly signal?: AbortSignal
}

/** One slot held by a dispatch that has not started its child yet. Each method acts once. */
export interface Reservation {
  /** The child started: the slot moves from pending to running under this child id. */
  bind(childID: string): void
  /** The child did not start: the slot is freed. */
  release(): void
}

export interface ChildEntry {
  readonly childID: string
  readonly tier: Complexity
}

export interface ParallelGate {
  /** Resolves with a reservation once a slot is free; rejects on exhaustion, on abort and on dispose. */
  acquire(request: DispatchRequest): Promise<Reservation>
  /** True while this child holds a slot. */
  holds(childID: string): boolean
  /** Frees the slot of this child only; unknown ids are ignored. */
  release(childID: string): void
  /** Aligns the slots of one parent with the children its session still lists as running. */
  reconcile(parent: string, listed: readonly ChildEntry[]): void
  /** Drops every bound slot (stale after an event gap) but keeps pending reservations. */
  clearBound(): void
  /** Aborted by `dispose`. */
  readonly signal: AbortSignal
  /** Rejects every waiting admission. Idempotent. */
  dispose(): void
}

interface BoundChild {
  readonly tier: Complexity
  readonly parent: string
}

/** A sleep that resolves after `ms`, or early when `signal` aborts. Never leaves a timer armed. */
function defaultSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve) => {
    if (signal.aborted) {
      resolve()
      return
    }
    const finish = (): void => {
      clearTimeout(timer)
      signal.removeEventListener("abort", finish)
      resolve()
    }
    const timer = setTimeout(finish, ms)
    signal.addEventListener("abort", finish, { once: true })
  })
}

function capacityStop(scope: CapScope): Error {
  return new Error(`${CAPACITY_STOP_MARKER}: ${scope} is at its parallel cap`)
}

function stoppedWhileWaiting(): Error {
  return new Error("dispatch stopped while waiting for a parallel slot")
}

export function createParallelGate(options: GateOptions): ParallelGate {
  const { caps, backoff, random } = options
  const sleep = options.sleep ?? defaultSleep
  const bound = new Map<string, BoundChild>()
  const pending: Record<Complexity, number> = { low: 0, medium: 0, high: 0 }
  const disposed = new AbortController()

  const runningOf = (tier: Complexity): number => [...bound.values()].filter((child) => child.tier === tier).length
  const pendingTotal = (): number => pending.low + pending.medium + pending.high

  /** The scope that refuses one more dispatch of this tier, or undefined when a slot is free. The tier cap goes first. */
  function fullScope(tier: Complexity): CapScope | undefined {
    const tierCap = caps.tiers[tier]
    if (tierCap !== undefined && runningOf(tier) + pending[tier] >= tierCap) return tier
    if (caps.global !== undefined && bound.size + pendingTotal() >= caps.global) return "global"
    return undefined
  }

  function reserve(tier: Complexity, parent: string): Reservation {
    pending[tier] += 1
    let settled = false
    const settle = (): boolean => {
      if (settled) return false
      settled = true
      pending[tier] -= 1
      return true
    }
    return {
      bind(childID) {
        // A reconcile may have adopted this child already; then the pending slot is just consumed.
        if (settle() && !bound.has(childID)) bound.set(childID, { tier, parent })
      },
      release() {
        settle()
      },
    }
  }

  async function acquire(request: DispatchRequest): Promise<Reservation> {
    const { tier, parent } = request
    const signal = request.signal === undefined ? disposed.signal : AbortSignal.any([request.signal, disposed.signal])
    for (let retry = 1; ; retry += 1) {
      if (signal.aborted) throw stoppedWhileWaiting()
      // Check and reserve are one synchronous step, so two dispatches never take the same last slot.
      const full = fullScope(tier)
      if (full === undefined) return reserve(tier, parent)
      if (retry > CAPACITY_RETRIES) throw capacityStop(full)
      await sleep(capacityWait(retry, backoff[tier], random), signal)
    }
  }

  return {
    acquire,
    holds: (childID) => bound.has(childID),
    release(childID) {
      bound.delete(childID)
    },
    reconcile(parent, listed) {
      const listedIDs = new Set(listed.map((child) => child.childID))
      for (const [childID, child] of bound) {
        if (child.parent === parent && !listedIDs.has(childID)) bound.delete(childID)
      }
      for (const { childID, tier } of listed) {
        if (!bound.has(childID)) bound.set(childID, { tier, parent })
      }
    },
    clearBound() {
      bound.clear()
    },
    signal: disposed.signal,
    dispose() {
      disposed.abort()
    },
  }
}

// ---- Host adapter -------------------------------------------------------------------------------------------

/** Only the slice of the plugin context the gate uses. */
export type GateContext = Pick<Plugin.Context, "tool" | "event" | "session">

const GATE_EVENTS = ["session.idle", "session.status", "session.deleted", "experimental.job.updated"] as const
type GateEventType = (typeof GATE_EVENTS)[number]

const EVENT_RECONNECT_INITIAL_MS = 500
const EVENT_RECONNECT_MAX_MS = 30_000

const TERMINAL_JOB_STATUSES: readonly string[] = ["completed", "error", "cancelled"]

const NO_REGISTRATION: { readonly dispose: () => Promise<void> } = { dispose: async () => {} }

function readString(record: unknown, key: string): string | undefined {
  if (typeof record !== "object" || record === null) return undefined
  const value = (record as Record<string, unknown>)[key]
  return typeof value === "string" ? value : undefined
}

function readField(record: unknown, key: string): unknown {
  return typeof record === "object" && record !== null ? (record as Record<string, unknown>)[key] : undefined
}

/** The child session id of a `subagent` result: `metadata.sessionID`, else `output.sessionID`. */
function childIDOf(result: unknown): string | undefined {
  return readString(readField(result, "metadata"), "sessionID") ?? readString(readField(result, "output"), "sessionID")
}

/** Frees the slot an event says is over. Events carry the child id in different places. */
function releaseOnEvent(gate: ParallelGate, event: { readonly type: GateEventType; readonly data: unknown }): void {
  switch (event.type) {
    case "session.idle":
    case "session.deleted": {
      const id = readString(event.data, "sessionID")
      if (id !== undefined) gate.release(id)
      return
    }
    case "session.status": {
      const idle = readString(readField(event.data, "status"), "type") === "idle"
      const id = readString(event.data, "sessionID")
      if (idle && id !== undefined) gate.release(id)
      return
    }
    case "experimental.job.updated": {
      const info = readField(event.data, "info")
      const status = readString(info, "status")
      const id = readString(info, "childSessionID")
      if (readString(info, "kind") === "subagent" && id !== undefined && status !== undefined && TERMINAL_JOB_STATUSES.includes(status)) {
        gate.release(id)
      }
      return
    }
  }
}

/**
 * Keeps the event subscription alive until the gate is disposed, like the metrics watcher: a stream that ends or
 * throws is resubscribed after an exponential wait that resets once a subscription delivered events. Events missed
 * during the gap leave stale slots, so a stream that delivered events and then ended clears the bound slots.
 */
async function watchGateEvents(event: GateContext["event"], gate: ParallelGate, sleep: Sleep): Promise<void> {
  const { signal } = gate
  let delay = EVENT_RECONNECT_INITIAL_MS
  while (!signal.aborted) {
    let delivered = 0
    try {
      for await (const ev of event.subscribe<GateEventType>({ types: [...GATE_EVENTS], signal })) {
        if (signal.aborted) break
        delivered += 1
        try {
          releaseOnEvent(gate, ev)
        } catch {
          // A malformed event must not tear down the subscription.
        }
      }
    } catch {
      // A stream that ends abnormally is treated like a normal end.
    }
    if (signal.aborted) return
    if (delivered > 0) {
      gate.clearBound()
      delay = EVENT_RECONNECT_INITIAL_MS
    }
    await sleep(delay, signal)
    delay = Math.min(delay * 2, EVENT_RECONNECT_MAX_MS)
  }
}

/** The part of an `experimental.idle` input the reconciliation reads. */
interface IdleInput {
  readonly sessionID: string
  readonly background: ReadonlyArray<{
    readonly kind: string
    readonly sessionID: string
    readonly childSessionID?: string
    readonly agent?: string
  }>
}

/** The idle session's own `subagent` background entries for tier children, as the gate's reconcile input. */
function listedTierChildren(idle: IdleInput): ChildEntry[] {
  const listed: ChildEntry[] = []
  for (const entry of idle.background) {
    if (entry.kind !== "subagent" || entry.sessionID !== idle.sessionID || entry.childSessionID === undefined) continue
    const tier = tierOfAgent(entry.agent)
    if (tier !== undefined) listed.push({ childID: entry.childSessionID, tier })
  }
  return listed
}

type ToolExecute = (input: never, context: never) => Promise<unknown>

/** Wraps `execute` so an orchestrator dispatch to a tier first takes a slot; everything else is untouched. */
function gatedExecute(original: ToolExecute, gate: ParallelGate): ToolExecute {
  let reportedMissingID = false
  const call = original as (input: unknown, context: unknown) => Promise<unknown>

  return async (rawInput, rawContext) => {
    const input: unknown = rawInput
    const context: unknown = rawContext
    const target = tierOfAgent(readString(input, "agent"))
    if (target === undefined) return call(input, context)

    const caller = readString(context, "agent")
    if (tierOfAgent(caller) !== undefined) {
      throw new Error("a worker tier cannot dispatch another tier (no nesting)")
    }
    if (caller !== AGENT_IDS.orchestrator) return call(input, context)

    // A follow-up to a child that still holds a slot joins its run.
    const followUp = readString(input, "sessionID")
    if (followUp !== undefined && gate.holds(followUp)) return call(input, context)

    const reservation = await gate.acquire({
      tier: target,
      parent: readString(context, "sessionID") ?? "",
      signal: readField(context, "signal") as AbortSignal | undefined,
    })
    let result: unknown
    try {
      result = await call(input, context)
    } catch (error) {
      reservation.release()
      throw error
    }
    const childID = childIDOf(result)
    if (childID === undefined) {
      reservation.release()
      if (!reportedMissingID) {
        reportedMissingID = true
        console.error(`${PREFIX} parallel gate: the subagent result has no child session id, so its dispatches are not counted`)
      }
      return result
    }
    reservation.bind(childID)
    return result
  }
}

/**
 * Wraps the host `subagent` tool with the parallel gate and wires its releases: session and job events and the
 * `experimental.idle` reconciliation. Without caps, or when the tool is missing, nothing is wrapped (fail open).
 */
export async function registerParallelGate(
  ctx: GateContext,
  config: Config,
  deps: { readonly sleep?: Sleep; readonly random?: () => number } = {},
): Promise<{ readonly dispose: () => Promise<void> }> {
  const caps = parallelCaps(config)
  if (caps.global === undefined && Object.keys(caps.tiers).length === 0) return NO_REGISTRATION

  const sleep = deps.sleep ?? defaultSleep
  const gate = createParallelGate({ caps, backoff: config.backoff, sleep, ...(deps.random === undefined ? {} : { random: deps.random }) })

  let toolMissing = false
  const transform = await ctx.tool.transform((editor) => {
    const tool = editor.get("subagent")
    if (tool === undefined || typeof tool.execute !== "function") {
      if (!toolMissing) console.error(`${PREFIX} parallel gate not registered: the "subagent" tool is missing or has no execute`)
      toolMissing = true
      return
    }
    const wrapped = gatedExecute(tool.execute as ToolExecute, gate) as typeof tool.execute
    editor.update("subagent", (draft) => {
      draft.execute = wrapped
    })
  })
  if (toolMissing) {
    await transform.dispose()
    gate.dispose()
    return NO_REGISTRATION
  }

  void watchGateEvents(ctx.event, gate, sleep).catch(() => {})

  let idleHook: { readonly dispose: () => Promise<void> } | undefined
  try {
    idleHook = await ctx.session.hook("experimental.idle", (idle) => {
      try {
        gate.reconcile(idle.sessionID, listedTierChildren(idle))
      } catch {
        // A hook failure must never surface in the host's idle path.
      }
    })
  } catch {
    // Older hosts have no experimental.idle hook; releases then rely on events alone.
  }

  let disposing: Promise<void> | undefined
  const dispose = (): Promise<void> => {
    disposing ??= (async () => {
      gate.dispose()
      await transform.dispose()
      await idleHook?.dispose()
    })()
    return disposing
  }
  return { dispose }
}
