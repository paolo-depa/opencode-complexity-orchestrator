import { buildAgents, buildSetupNeeded, type AgentSpec } from "./agents.ts"
import { findUnavailable, type AvailableModel, type Config, type ParseResult } from "./config.ts"

export interface Decision {
  agents: AgentSpec[]
  errors: string[]
  /** The parsed config when `parseOptions` succeeded (even if the catalog check then failed). */
  config?: Config
}

export type AvailableModels = readonly AvailableModel[]

/**
 * Decides which agents to register from an already-parsed config. `decide` never parses: the options are
 * parsed once in `setup`, so "bad options means telemetry is off" lives in exactly one place.
 *
 * `available` is undefined while the model catalog is not known yet: a well-formed config is then accepted
 * optimistically and checked later.
 */
export function decide(parsed: ParseResult, available: AvailableModels | undefined, buildId: string): Decision {
  if (!parsed.ok) return { agents: buildSetupNeeded(parsed.errors, buildId), errors: parsed.errors }
  const errors = available ? findUnavailable(parsed.config, available) : []
  if (errors.length > 0) return { agents: buildSetupNeeded(errors, buildId), errors, config: parsed.config }
  return { agents: buildAgents(parsed.config, buildId), errors: [], config: parsed.config }
}

/** Failed model-catalog reads in a row after which the plugin stops trusting its optimistic agents. */
export const MAX_CATALOG_FAILURES = 3

const MAX_REASON_LENGTH = 120

/**
 * A short, safe reason for a failed catalog read: the first line of the message only (never a stack), runs of
 * whitespace collapsed, at most 120 characters. It lands in the registered prompt and on the console.
 */
export function sanitizeReason(error: unknown): string {
  if (error === undefined || error === null) return "unknown error"
  const text = error instanceof Error ? error.message : String(error)
  const line = (text.split(/\r?\n/, 1)[0] ?? "").replace(/\s+/g, " ").trim()
  if (line === "") return "unknown error"
  return line.length <= MAX_REASON_LENGTH ? line : `${line.slice(0, MAX_REASON_LENGTH - 1)}…`
}

/**
 * The decision once `MAX_CATALOG_FAILURES` catalog reads failed in a row: fail closed to Setup-needed (the
 * tool-less orchestrator only, no tier, no fallback model). The attempt count in the message is the fixed
 * threshold, so further failures do not change the registered prompt. A malformed config keeps its own errors.
 */
export function decideUnavailable(parsed: ParseResult, reason: string, buildId: string): Decision {
  if (!parsed.ok) return decide(parsed, undefined, buildId)
  const errors = [`model list unavailable after ${MAX_CATALOG_FAILURES} attempts: ${reason}`]
  return { agents: buildSetupNeeded(errors, buildId), errors, config: parsed.config }
}
