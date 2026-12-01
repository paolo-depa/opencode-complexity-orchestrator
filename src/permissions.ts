import type { Complexity, OrchestratorRemote, Remote } from "./config.ts"
import { credentialReadRules, credentialShellRules, orchestratorShellRules } from "./remote.ts"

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
 */
export const BASE_POLICY: readonly Rule[] = [
  { action: "*", resource: "*", effect: "allow" },
  { action: "read", resource: "*.env", effect: "ask" },
  { action: "read", resource: "*.env.*", effect: "ask" },
  { action: "read", resource: "*.env.example", effect: "allow" },
]

export const REMOTE_SHELL_PATTERNS = [
  "*git push*",
  "*git pull*",
  "*git fetch*",
  "*git clone*",
  "*git remote*",
  "*git ls-remote*",
  "*git submodule update*",
  "*curl *",
  "*wget *",
  "*ssh *",
  "*scp *",
  "*sftp *",
  "*rsync *",
  "*telnet *",
  "*glab *",
  "*osc *",
  "*kubectl*",
  "nc *",
  "ncat *",
  "gh *",
  "aws *",
  "*npm install*",
  "*npm i *",
  "*pnpm install*",
  "*pnpm add*",
  "*yarn add*",
  "*yarn install*",
  "*pip install*",
  "*pip3 install*",
  "*cargo install*",
  "*cargo fetch*",
  "*go install*",
  "*go get*",
  "*go mod download*",
  "*docker pull*",
  "*docker push*",
  "*podman pull*",
  "*podman push*",
] as const

export function tierPermissions(remote: Remote): Rule[] {
  return [
    ...BASE_POLICY,
    ...REMOTE_SHELL_PATTERNS.map((resource): Rule => ({ action: "shell", resource, effect: remote })),
    { action: "webfetch", resource: "*", effect: remote },
    { action: "websearch", resource: "*", effect: remote },
    { action: "subagent", resource: "*", effect: "deny" },
    // The orchestrator alone calls the job tool; the credential rules stay last so they win.
    { action: JOB_TOOL, resource: "*", effect: "deny" },
    ...credentialShellRules(),
    ...credentialReadRules(),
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
