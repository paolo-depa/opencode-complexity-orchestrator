// The permission and tool hooks that keep dispatch where the plugin can see it: tier workers never start
// subagents, and with parallel caps set the orchestrator dispatches tiers only through the `subagent` tool
// (never Code Mode `agent()`), so the parallel gate counts every dispatch.
// Why: ADR 0019 (parallel caps and capacity stop).
import type { Plugin } from "@opencode/plugin"
import { parallelCaps, type Config } from "./config.ts"
import { AGENT_IDS, tierOfAgent } from "./tiers.ts"

/** Only the slice of the plugin context the hooks use. */
export type EnforcementContext = Pick<Plugin.Context, "tool" | "permission">

const SUBAGENT = "subagent"

/** The fields of the host's permission evaluation that this module reads or sets. */
interface SubagentEvaluation {
  readonly agent?: string
  readonly action: string
  readonly resources: ReadonlyArray<string>
  readonly source?: { readonly id: string }
  effect: "allow" | "deny" | "ask"
  message?: string
}

const NESTING_MESSAGE = "Tier workers must not start subagents; the orchestrator dispatches tasks."
const DISPATCH_MESSAGE = "Dispatch tier agents through the subagent tool; Code Mode agent() may not start them."

/** The caller agents of the direct `subagent` tool calls in flight, keyed by call id. */
type DirectCalls = Map<string, string | undefined>

function readString(record: unknown, key: string): string | undefined {
  if (typeof record !== "object" || record === null) return undefined
  const value = (record as Record<string, unknown>)[key]
  return typeof value === "string" ? value : undefined
}

function hasCaps(config: Config): boolean {
  const caps = parallelCaps(config)
  return caps.global !== undefined || Object.keys(caps.tiers).length > 0
}

function targetsTier(resources: unknown): boolean {
  return Array.isArray(resources) && resources.some((resource) => typeof resource === "string" && tierOfAgent(resource) !== undefined)
}

type Registration = { dispose(): Promise<void> }

/**
 * Records or drops direct `subagent` tool calls; these ids are what tell a tool call from `agent()`.
 * Each registration is pushed as soon as it is obtained, so a failure here leaves the earlier handles known.
 */
async function trackDirectCalls(ctx: EnforcementContext, direct: DirectCalls, registrations: Registration[]): Promise<void> {
  registrations.push(
    await ctx.tool.hook("execute.before", (event) => {
      try {
        if (event.tool !== SUBAGENT || event.codemode !== false) return
        direct.set(event.id, readString(event, "agent"))
      } catch {
        // A hook must never throw into the host.
      }
    }),
  )
  registrations.push(
    await ctx.tool.hook("execute.after", (event) => {
      try {
        direct.delete(event.id)
      } catch {
        // A hook must never throw into the host.
      }
    }),
  )
}

/** Disposes the given registrations in reverse order. A failing dispose is not allowed to hide the original error. */
async function disposeRegistrations(registrations: Registration[]): Promise<void> {
  for (const registration of [...registrations].reverse()) {
    try {
      await registration.dispose()
    } catch {
      // Best effort during rollback; the caller reports the registration error.
    }
  }
}

function deny(evaluation: SubagentEvaluation, message: string): void {
  evaluation.message = message
  evaluation.effect = "deny"
}

/** The decision for one `subagent` request. Sets `effect` last, so an error leaves the evaluation unchanged. */
function enforce(evaluation: SubagentEvaluation, direct: DirectCalls, capsSet: boolean): void {
  if (evaluation.action !== SUBAGENT) return
  const sourceID = readString(evaluation.source, "id")
  const caller = readString(evaluation, "agent") ?? (sourceID === undefined ? undefined : direct.get(sourceID))

  if (tierOfAgent(caller) !== undefined) return deny(evaluation, NESTING_MESSAGE)

  if (!capsSet || !targetsTier(evaluation.resources)) return
  // A known caller other than the orchestrator is outside this rule; an unknown caller fails closed.
  if (caller !== undefined && caller !== AGENT_IDS.orchestrator) return
  if (sourceID !== undefined && direct.has(sourceID)) return
  deny(evaluation, DISPATCH_MESSAGE)
}

/**
 * Registers the tool hooks (direct `subagent` call tracking) and the permission hook (the two denials).
 * The returned `dispose` removes all three hooks and is idempotent.
 * If a registration fails, the ones already obtained are disposed and the original error is rethrown.
 */
export async function registerEnforcement(ctx: EnforcementContext, config: Config): Promise<{ dispose(): Promise<void> }> {
  const direct: DirectCalls = new Map()
  const capsSet = hasCaps(config)
  const registrations: Registration[] = []
  try {
    await trackDirectCalls(ctx, direct, registrations)
    registrations.push(
      await ctx.permission.hook("evaluate", (evaluation) => {
        try {
          enforce(evaluation, direct, capsSet)
        } catch {
          // A permission hook must never throw into the engine; the effect stays as the rules left it.
        }
      }),
    )
  } catch (error) {
    await disposeRegistrations(registrations)
    throw error
  }
  let disposed = false
  return {
    async dispose() {
      if (disposed) return
      disposed = true
      direct.clear()
      await Promise.all(registrations.map((registration) => registration.dispose()))
    },
  }
}
