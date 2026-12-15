# Workers escalate instead of attempting; local-only is enforced by permissions plus prompts

Status: the orchestrator's remote allowance (ADR 0005) and the local-only enforcement section below are superseded by [ADR 0011](0011-subagents-behave-as-vanilla-agents.md); the escalation part still applies. Later changes to the orchestrator and tier rules are in [ADR 0012](0012-delegation-rules-and-lean-startup.md).

A tier that judges a task to be above its complexity must make no edits and reply with an escalation, and the orchestrator must show a new plan and wait for approval before re-dispatching. Cheaper models under-estimate, so the prompts tell them to prefer the higher complexity when unsure; a wrong escalation costs little, while a wrong edit costs a lot.

## Local-only enforcement

Superseded by [ADR 0011](0011-subagents-behave-as-vanilla-agents.md): the worker prompts no longer enforce a local-only rule, so a tier may use the network like any OpenCode agent. The worker tiers register no permission rules of their own except the structural ones orchestration needs. Everything else resolves to OpenCode's base policy plus the user's own global and project permission rules, which append to the agent rules. A tier can therefore do whatever an ordinary OpenCode agent can do in that project, unless the user's own rules ask about or deny it. A command refused by those rules ends the step as `BLOCKED: command not permitted - <command>`, never as an Escalation.

## Fail closed

If the models are misconfigured the plugin fails closed (ADR 0001): it registers no tiers and never falls back to the session model, because a silent fallback to an expensive model defeats the purpose.

The same rule covers a host that does not answer the model-list read. After three failed reads in a row (a read that rejects or throws, or exceeds a timeout of about 10 s, counts as failed) the plugin switches to Setup-needed mode with the error `model list unavailable after 3 attempts: <reason>`, where the reason is the first line of the failure, at most about 120 characters. It keeps retrying with a bounded backoff (doubling up to 30 s). With one or two failures the registered agents stay as they are (optimistic) with one console line, and the first later successful read re-registers the normal agents (or shows the normal config errors). Re-checks never overlap and nothing happens after dispose.

## History

Originally the tiers had deny/ask rules for the web tools and network shell commands (the `remote` option). On 2026-12-03 the shell became an allow-list with guards, protected-edit rules and the `allowCommands` option. On 2026-12-04 all of that was removed: it produced a prompt for every ordinary step and was judged unmanageable, so the tiers follow the host's defaults instead.

The orchestrator case in [ADR 0016](0016-orchestrator-catch-all-deny-with-allowlist.md) differs from that removed tier allow-list: the tiers' list used `ask` and prompted on every step, while the orchestrator's uses `deny` over a fixed, small tool set, so it cannot prompt.

## Host facts that still apply

Verified on OpenCode 2.4.3. These host facts still apply.

- The host rewrites backslashes to slashes in both the pattern and the command, so a backslash cannot be matched. The guards cover one-slash spellings; two or more backslashes inside one name or flag are not recognised, so `git push --f\orce` drops from deny to ask for the orchestrator.
- The host scanner splits `;`, `&&`, `||`, `|`, `&`, newline, subshells and brace groups, and extracts `$()` and `<()` bodies. It analyses `eval`, `bash -c` and heredocs as one resource.
- Pattern `*` crosses `/`, `?` matches one character, and there are no character classes.
- "Allow always" saves a project-scoped approval that overrides `ask` rules but never a `deny`.
