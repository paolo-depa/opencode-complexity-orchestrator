// The single source of truth for the three complexity tiers and the agent ids that implement them.
// No imports: this module sits below config, permissions and the metrics code so none of them has to
// depend on another just to learn what a tier is.

// Why: ADR 0002 (three fixed complexities with user-bound models).
export const COMPLEXITIES = ["low", "medium", "high"] as const
export type Complexity = (typeof COMPLEXITIES)[number]

export const AGENT_IDS = {
  orchestrator: "complexity-orchestrator",
  low: "complexity-low",
  medium: "complexity-medium",
  high: "complexity-high",
} as const

/** Worker agent id -> tier. Derived from AGENT_IDS, so the ids and the mapping stay in one place. */
const AGENT_TIERS: Readonly<Record<string, Complexity>> = {
  [AGENT_IDS.low]: "low",
  [AGENT_IDS.medium]: "medium",
  [AGENT_IDS.high]: "high",
}

/** Maps a worker agent name (`complexity-<tier>`) to its tier; undefined for anything else. */
export function tierOfAgent(agent?: string): Complexity | undefined {
  if (agent === undefined) return undefined
  return AGENT_TIERS[agent]
}
