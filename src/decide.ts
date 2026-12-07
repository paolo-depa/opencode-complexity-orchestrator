import { buildAgents, buildSetupNeeded, type AgentSpec } from "./agents.ts"
import type { ParseResult } from "./config.ts"

export interface Decision {
  agents: AgentSpec[]
  errors: string[]
}

// Why: ADR 0012 (delegation rules and lean startup).
/**
 * Decides which agents to register from an already-parsed config. `decide` never parses and never reads the
 * model catalog: the options are parsed once in `setup`, and a mistyped model id surfaces as a failed dispatch
 * from the host rather than as a startup check.
 *
 * Only option-format errors switch to Setup-needed; a well-formed config always gets the normal agents.
 */
export function decide(parsed: ParseResult, buildId: string): Decision {
  if (!parsed.ok) return { agents: buildSetupNeeded(parsed.errors, buildId), errors: parsed.errors }
  return { agents: buildAgents(parsed.config, buildId), errors: [] }
}
