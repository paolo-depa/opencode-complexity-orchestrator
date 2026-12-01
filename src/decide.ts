import { buildAgents, buildSetupNeeded, type AgentSpec } from "./agents.ts"
import { findUnavailable, parseOptions, type AvailableModel } from "./config.ts"

export interface Decision {
  agents: AgentSpec[]
  errors: string[]
}

export type AvailableModels = readonly AvailableModel[]

/**
 * Decides which agents to register. `available` is undefined while the model catalog is
 * not known yet: a well-formed config is then accepted optimistically and checked later.
 */
export function decide(options: unknown, available: AvailableModels | undefined, buildId: string): Decision {
  const parsed = parseOptions(options)
  if (!parsed.ok) return { agents: buildSetupNeeded(parsed.errors, buildId), errors: parsed.errors }
  const errors = available ? findUnavailable(parsed.config, available) : []
  if (errors.length > 0) return { agents: buildSetupNeeded(errors, buildId), errors }
  return { agents: buildAgents(parsed.config, buildId), errors: [] }
}
