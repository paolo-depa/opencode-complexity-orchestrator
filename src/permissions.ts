import { AGENT_IDS, type Complexity } from "./tiers.ts"

export { AGENT_IDS }

export interface Rule {
  action: string
  resource: string
  effect: "allow" | "ask" | "deny"
}

/** The plugin tool that only the orchestrator may call (job start/end markers for metrics). */
export const JOB_TOOL = "complexity_job" as const

/** The plugin tool that only the orchestrator may call (renders the `/iamhere` plan view). */
export const IAMHERE_TOOL = "complexity_iamhere" as const

/**
 * The rules the vanilla `build`, `general` and `explore` agents carry (checked with
 * `opencode debug agents`). A plugin that assigns `permissions` replaces the agent's defaults, so it
 * must restate them here first; otherwise every unmatched action would fall back to "ask".
 */
export const BASE_POLICY: readonly Rule[] = [
  { action: "*", resource: "*", effect: "allow" },
  { action: "read", resource: "*.env", effect: "ask" },
  { action: "read", resource: "*.env.*", effect: "ask" },
  { action: "read", resource: "*.env.example", effect: "allow" },
]

const TIER_ORDER = ["low", "medium", "high"] as const satisfies readonly Complexity[]

// Why: ADR 0011 (subagents behave as vanilla agents).
/**
 * The worker tiers: the host's default base policy plus the plugin-tool denies. Nothing else: a tier
 * behaves like any OpenCode subagent (the host itself refuses nested subagents at its default
 * depth of 1). The job-tool deny stays because a tier that marked a job would corrupt `/metrics`.
 */
export function tierPermissions(): Rule[] {
  return [
    ...BASE_POLICY,
    { action: JOB_TOOL, resource: "*", effect: "deny" },
    // Why: ADR 0015 (deterministic iamhere rendering).
    { action: IAMHERE_TOOL, resource: "*", effect: "deny" },
  ]
}

// Why: ADR 0012 (delegation rules and lean startup).
/**
 * The orchestrator: the host's default base policy plus an edit deny and a shell deny (it never
 * edits and never runs commands; it delegates edits and shell commands to a subagent), then a
 * broad subagent deny narrowed to the three tiers. The broad deny must come before the specific
 * allows so they win (last match wins).
 */
export function orchestratorPermissions(): Rule[] {
  return [
    ...BASE_POLICY,
    { action: "edit", resource: "*", effect: "deny" },
    { action: "shell", resource: "*", effect: "deny" },
    { action: "subagent", resource: "*", effect: "deny" },
    ...TIER_ORDER.map((complexity): Rule => ({ action: "subagent", resource: AGENT_IDS[complexity], effect: "allow" })),
  ]
}

export function setupNeededPermissions(): Rule[] {
  return [{ action: "*", resource: "*", effect: "deny" }]
}
