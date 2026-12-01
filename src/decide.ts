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
