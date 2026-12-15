# The orchestrator denies every tool except an explicit allowlist

Status: accepted. Amends [ADR 0011](0011-subagents-behave-as-vanilla-agents.md) and [ADR 0012](0012-delegation-rules-and-lean-startup.md) for the orchestrator's rules. The tiers are unchanged.

## Decision

`orchestratorPermissions()` ends in a catch-all deny (`*` on `*`) followed by an allowlist.
Order: base policy, `edit` deny, `shell` deny, catch-all deny, then the allows.
The allows are the three tier `subagent` rules, `read`, `glob`, `grep`, `webfetch`, `skill`, `question`, `execute`, `complexity_job` and `complexity_iamhere`.
The three `.env` read rules (ask, ask, allow) come after the broad `read` allow. The old broad `subagent` deny is gone.

## Why

The orchestrator runs unattended and must never edit or run commands itself (ADR 0012).
A deny on the tool name `shell` is defeated by any other tool that runs code, for example a third-party `ctx_execute`.
So the plugin denies by default and names what the orchestrator needs.
- `read`, `glob`, `grep`: planning reads the repo.
- `webfetch`: reading issues and PRs. `skill`, `question`: loading a skill, asking the user.
- `execute`: the only route to the plugin tools `complexity_job` and `complexity_iamhere`.
- The three tier `subagent` rules: the dispatch itself.

The last matching rule wins, so the catch-all comes before the allows.
The `.env` asks come after the broad `read` allow, or the allow would override them.
The plugin does not restate the host's own `browser` and `skill/browser` denies; the host appends them after the plugin's rules.

## Verified facts

On OpenCode 2.4.5 (container); rule ordering also checked on 2.4.0.
- A user's rules append after the agent's. A user deny beats the catch-all; a user allow can re-open a tool (2.4.5, 2.4.0).
- With `read` left out of the allowlist, `read` failed with "Permission denied: read" while `glob` still worked (2.4.5).
- `read`, `glob`, `grep`, `complexity_job` (through `execute`) and subagent dispatch work under this shape (2.4.5).
- `.env` reads are rejected when the asks sit after the broad allow, and leak when they sit before it (2.4.5).
- `execute` is the Code Mode sandbox. Only the plugin tools exist in it; `read`, `edit`, `glob`, `grep`, `shell` and `bash` throw `Unknown tool` (2.4.5).
- Unverified: the `webfetch`, `skill` and `question` allows at runtime. `webfetch` was missing from the tool catalog on the versions tested.
- Only 2.4.5 was tested for this shape; the 2.4.0 check covered rule ordering only.

## Glob matching

A `read` rule matches the workspace-relative path for a file inside the repository.
- `*.netrc` and `.netrc` block an in-repo `.netrc`.
- `*/.netrc`, `**/.netrc` and `/workspace/.netrc` do not.
- `policies` matches the same way: `read:*.netrc` works, `read:*/.netrc` does not.
- Verified on 2.4.5 and 2.4.0 with `build` as well as with a tier, so this is host behaviour, not a plugin rule.

## Alternatives rejected

- Do nothing and document a user-side `policies` workaround: it depends on every user's config and leaves third-party code tools usable.
- Deny only `ctx_execute` by name: any other code-running tool defeats it. This is the argument that made ADR 0012 deny `shell`, not only `edit`.
- Enforce it in the prompt only: a prompt is not enforcement.
- Also deny `execute`: it would break `complexity_job` and `complexity_iamhere`.

## Consequences

- The orchestrator fails closed for any tool it does not know.
- A new host tool the orchestrator needs is denied until the code adds it.
- A user's own allow can still re-open a tool, because user rules append last.
- The tiers are unaffected.
