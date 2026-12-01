# Workers escalate instead of attempting; local-only is enforced by permissions plus prompts

Status: partly superseded by [ADR 0005](0005-orchestrator-remote-allowance.md). The orchestrator may now run remote git and GitHub commands within its remote allowance; the worker tiers remain local-only as described below.

A tier that judges a task to be above its complexity must make no edits and reply with an escalation, and the orchestrator must show a new plan and wait for approval before re-dispatching. Cheaper models under-estimate, so the prompts tell them to prefer the higher complexity when unsure; a wrong escalation costs little, while a wrong edit costs a lot.

All work is local. This is enforced twice: the prompts forbid remote actions, and each tier's permissions deny (low, medium) or ask about (high) the web tools and a list of network shell commands. The shell list is best effort, because a script run through an interpreter can bypass it, so the prompts remain the primary guard for the cheaper tiers. The `remote` option can only be `deny` or `ask`, never `allow`.

If the models are misconfigured the plugin fails closed (ADR 0001): it registers no tiers and never falls back to the session model, because a silent fallback to an expensive model defeats the purpose.
