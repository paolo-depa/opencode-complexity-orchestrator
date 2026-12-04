import type { Complexity, OrchestratorRemote } from "./config.ts"
import { credentialReadRules, orchestratorShellRules } from "./remote.ts"

export interface Rule {
  action: string
  resource: string
  effect: "allow" | "ask" | "deny"
}

export const AGENT_IDS = {
  orchestrator: "complexity-orchestrator",
  low: "complexity-low",
  medium: "complexity-medium",
  high: "complexity-high",
} as const

/** The plugin tool that only the orchestrator may call (job start/end markers for metrics). */
export const JOB_TOOL = "complexity_job" as const

/**
 * What every OpenCode agent starts with. A plugin that assigns `permissions` replaces the
 * defaults, so it must restate them first; otherwise every unmatched action falls back to "ask".
 * The Orchestrator keeps this catch-all `allow`; the worker tiers add only the two structural
 * denies on top (see tierPermissions).
 */
export const BASE_POLICY: readonly Rule[] = [
  { action: "*", resource: "*", effect: "allow" },
  { action: "read", resource: "*.env", effect: "ask" },
  { action: "read", resource: "*.env.*", effect: "ask" },
  { action: "read", resource: "*.env.example", effect: "allow" },
]

/**
 * Actions that reach a model provider (network, cost) and run a background job. The Orchestrator
 * denies both; the worker tiers follow the OpenCode defaults (no rule of their own).
 * `generate_image` is the verified action name (resource `providerID/modelID`); `generate_video`
 * is ASSUMED to be named the same way (not verified).
 */
const GENERATE_ACTIONS = ["generate_image", "generate_video"] as const

/**
 * The worker tiers: OpenCode's default base policy plus exactly two structural denies. The tiers
 * deliberately register NO other rules: every action no rule here names (shell, webfetch,
 * websearch, MCP tools, `generate_image`, `external_directory`, credential files, `.git/**`
 * edits) resolves to the host's default, which is `allow` (see BASE_POLICY). The user's own
 * global and project permission rules still apply, because agent rules append to them; a tier
 * behaves like any other OpenCode agent, with the two structural denies on top.
 */
export function tierPermissions(): Rule[] {
  return [
    ...BASE_POLICY,
    { action: "subagent", resource: "*", effect: "deny" },
    // The orchestrator alone calls the job tool.
    { action: JOB_TOOL, resource: "*", effect: "deny" },
  ]
}

export function orchestratorPermissions(remote: OrchestratorRemote | false): Rule[] {
  const rules: Rule[] = [
    ...BASE_POLICY,
    { action: "edit", resource: "*", effect: "deny" },
    // With the remote allowance enabled orchestratorShellRules() starts with its own `shell * deny`.
    ...(remote === false ? [{ action: "shell", resource: "*", effect: "deny" } as Rule] : []),
    { action: "webfetch", resource: "*", effect: "deny" },
    { action: "websearch", resource: "*", effect: "deny" },
    // Image and video generation (network, cost): `generate_video` is an assumed action name.
    ...GENERATE_ACTIONS.map((action): Rule => ({ action, resource: "*", effect: "deny" })),
    // The broad deny must come before the specific tier allows so they win (last match wins).
    { action: "subagent", resource: "*", effect: "deny" },
    ...(["low", "medium", "high"] as Complexity[]).map((complexity): Rule => ({ action: "subagent", resource: AGENT_IDS[complexity], effect: "allow" })),
  ]
  if (remote !== false) rules.push(...orchestratorShellRules(remote))
  rules.push(...credentialReadRules())
  return rules
}

export function setupNeededPermissions(): Rule[] {
  return [{ action: "*", resource: "*", effect: "deny" }]
}
