import { AGENT_IDS, COMPLEXITIES, type Complexity } from "./tiers.ts"
import type { Config, ModelRef } from "./config.ts"
import { orchestratorPermissions, setupNeededPermissions, tierPermissions, type Rule } from "./permissions.ts"
import { orchestratorPrompt, setupNeededPrompt, tierPrompt, TIER_DESCRIPTION } from "./prompts.ts"

export interface AgentSpec {
  id: string
  description: string
  mode: "primary" | "subagent"
  model?: ModelRef
  system: string
  permissions: Rule[]
}

export function buildAgents(config: Config, buildId: string): AgentSpec[] {
  const tiers = COMPLEXITIES.map((complexity: Complexity): AgentSpec => ({
    id: AGENT_IDS[complexity],
    description: TIER_DESCRIPTION[complexity],
    mode: "subagent",
    model: config.models[complexity],
    system: tierPrompt(complexity, config),
    // Why: ADR 0011 (subagents behave as vanilla agents).
    permissions: tierPermissions(),
  }))
  const orchestrator: AgentSpec = {
    // Why: ADR 0014 (orchestrator runs on the session's model).
    id: AGENT_IDS.orchestrator,
    description: `Splits jobs into the simplest possible tasks, shows a plan for approval, then dispatches each task to the cheapest capable complexity tier [build ${buildId}]`,
    mode: "primary",
    system: orchestratorPrompt(config),
    permissions: orchestratorPermissions(),
  }
  return [orchestrator, ...tiers]
}

// Why: ADR 0001 (plugin over agent files).
export function buildSetupNeeded(errors: readonly string[], buildId: string): AgentSpec[] {
  return [
    {
      id: AGENT_IDS.orchestrator,
      description: `SETUP NEEDED: opencode-complexity-orchestrator is not configured, select it to see what to fix [build ${buildId}]`,
      mode: "primary",
      system: setupNeededPrompt(errors),
      permissions: setupNeededPermissions(),
    },
  ]
}
