import type { Complexity, OrchestratorRemote, Remote } from "./config.ts"
import { credentialReadRules, orchestratorShellRules } from "./remote.ts"
import { tierShellRules } from "./tierShell.ts"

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
 * The Orchestrator keeps this catch-all `allow`; the worker tiers follow it with `* * ask` and
 * explicit allows (see tierPermissions).
 */
export const BASE_POLICY: readonly Rule[] = [
  { action: "*", resource: "*", effect: "allow" },
  { action: "read", resource: "*.env", effect: "ask" },
  { action: "read", resource: "*.env.*", effect: "ask" },
  { action: "read", resource: "*.env.example", effect: "allow" },
]

/**
 * Protected `edit` paths for the worker tiers (security review F-03). A worker that writes
 * `.git/hooks` or `.git/config` plants code or a remote URL that the Orchestrator's later git
 * commands run with network access, so these are hard denies. `.opencode/**`, the opencode config
 * and the shell startup files ask: a plugin-development task may legitimately edit them, but a
 * human decides.
 *
 * Each resource is listed in the spellings the `edit` resource may use: relative (`.git/hooks/x`),
 * nested or absolute (the double-star patterns below; `*` matches `/`), and the literal `~` home
 * prefix that no host would expand before matching.
 *
 * `.gitmodules` asks (it configures submodule URLs); names that merely contain `.git`
 * (`.gitignore`, `.gitattributes`, `.gitmodules-notes`, `foo.git`) are deliberately not matched.
 *
 * HOST UNCERTAINTY: whether the host names the resource with an absolute or relative path, and
 * whether the `write`/`patch` tools are evaluated as `edit`, is unverified (design note T0(c)). If
 * they are not, these rules are inert; this is the same caveat as the rest of the policy.
 */
const PROTECTED_EDIT_RULES: readonly { effect: Rule["effect"]; resources: readonly string[] }[] = [
  { effect: "deny", resources: [".git", ".git/**", "**/.git", "**/.git/**"] },
  { effect: "ask", resources: [".gitmodules", "**/.gitmodules"] },
  { effect: "ask", resources: [".opencode", ".opencode/**", "**/.opencode", "**/.opencode/**"] },
  {
    effect: "ask",
    resources: [
      "opencode.json",
      "opencode.jsonc",
      "**/opencode.json",
      "**/opencode.jsonc",
      "**/opencode/opencode.json*",
      "~/.config/opencode/**",
      "**/.config/opencode/**",
    ],
  },
  {
    effect: "ask",
    resources: [
      ".bashrc", "**/.bashrc",
      ".zshrc", "**/.zshrc",
      ".profile", "**/.profile",
      ".bash_profile", "**/.bash_profile",
      ".zshenv", "**/.zshenv",
    ],
  },
]

function protectedEditRules(): Rule[] {
  return PROTECTED_EDIT_RULES.flatMap(({ effect, resources }) =>
    resources.map((resource): Rule => ({ action: "edit", resource, effect })),
  )
}

/**
 * The local actions a worker tier may run without asking. Every one was seen on the real host
 * path (live findings 2026-12-03): `read`, `edit` (also covers `write` and `patch`), `glob`,
 * `grep`, `skill`, `question`, and `execute` (Code Mode: its nested tools enforce their own rules,
 * so `fetch` hits the `webfetch` rule and a shell automation is checked against the creator's
 * shell rules). `shell` is not here: it has its own allow-list.
 */
const TIER_LOCAL_ACTIONS = ["read", "edit", "glob", "grep", "skill", "question", "execute"] as const

/**
 * Actions that reach a model provider (network, cost) and run a background job. Same treatment as
 * `webfetch`: the tier's remote level. `generate_image` is the verified action name (resource
 * `providerID/modelID`); `generate_video` is ASSUMED to be named the same way (not verified).
 */
const GENERATE_ACTIONS = ["generate_image", "generate_video"] as const

/**
 * The worker tiers. The base policy comes first, then `* * ask`: an action that no rule below
 * names (a new host action, an MCP tool `<server>_<tool>`, `generate_audio`) asks instead of
 * running silently. Then the explicit local allows, then the `.env` read asks restated (they were
 * overridden by the broad `read` allow, and `.env.example` stays readable). `external_directory`
 * asks: it is the host's guard for `cd ..` and for paths outside the project (verified live;
 * its default is allow), it fires for the real `cd`, which the shell rules never see. The
 * protected edit rules come after the broad `edit` allow so they win.
 *
 * The shell rules come from tierShellRules() (an allow-list, see tierShell.ts); they end with the
 * credential shell denies, which stay immediately before the credential read denies so that both
 * are the last rules of the tier: everything else is placed before them.
 */
export function tierPermissions(remote: Remote, allowCommands: readonly string[] = []): Rule[] {
  return [
    ...BASE_POLICY,
    { action: "*", resource: "*", effect: "ask" },
    ...TIER_LOCAL_ACTIONS.map((action): Rule => ({ action, resource: "*", effect: "allow" })),
    ...BASE_POLICY.filter((rule) => rule.action === "read"),
    { action: "webfetch", resource: "*", effect: remote },
    { action: "websearch", resource: "*", effect: remote },
    ...GENERATE_ACTIONS.map((action): Rule => ({ action, resource: "*", effect: remote })),
    { action: "subagent", resource: "*", effect: "deny" },
    // The orchestrator alone calls the job tool.
    { action: JOB_TOOL, resource: "*", effect: "deny" },
    { action: "external_directory", resource: "*", effect: "ask" },
    ...protectedEditRules(),
    ...tierShellRules(remote, allowCommands),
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
