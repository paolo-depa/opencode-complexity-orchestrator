# Complexity orchestration

An OpenCode plugin that splits a job into tasks, sorts each task by how demanding it is, and hands it to a worker bound to a model suited to that demand.

## Language

**Complexity**:
The category of a task: `low`, `medium` or `high`. It is judged from what the task asks for, not from how long it feels.
_Avoid_: Weight, difficulty, size, level

**Task**:
One self-contained unit of work, small enough for a single worker, with named files and acceptance criteria.
_Avoid_: Ticket, job step, subtask

**Job**:
What the user hands to the orchestrator, from its first plan until the plan is exhausted. The orchestrator splits a job into tasks; approvals and re-plans after an escalation belong to the same job.
_Avoid_: Request, work item, run

**Tier**:
The worker that handles one complexity: an agent together with the model the user bound to it.
_Avoid_: Level, worker class, agent tier

**Binding**:
The user's choice of model for a tier, written as `provider/model` or `provider/model#variant`.
_Avoid_: Mapping, assignment

**Orchestrator**:
The primary agent that plans, asks for approval, dispatches tasks to tiers and reports. It never edits files itself, and it may run remote git and GitHub commands only within its remote allowance.
_Avoid_: Coordinator, manager, router

**Plan**:
The table the orchestrator shows before any work starts: each task with its complexity, tier, files and dependencies. Nothing runs until the user approves it.
_Avoid_: Proposal, breakdown

**Plan exhausted**:
The state in which every task of a job, including re-planned ones and the cleanup, has reached a terminal state and the final report has been given. It is what ends a job.
_Avoid_: Done, finished

**Escalation**:
A tier refusing a task because it is more complex than that tier, and naming the complexity it belongs to. The refusing tier makes no edits.
_Avoid_: Handoff, bounce, failure

**Dispatch**:
One task sent to one tier, as one child session. A task that escalates and is sent again counts as two dispatches.
_Avoid_: Call, invocation, run

**Local-only rule**:
The rule that binds the worker tiers: they do all their work as local reads and writes, and anything that needs the network or changes remote state is blocked for them, not attempted.
_Avoid_: Offline mode, sandbox

**External directory**:
The host action `external_directory`, which governs changing to or working in a directory outside the project. The worker tiers set it to `ask`, so `cd ..` and paths outside the project ask; it is not a shell rule, because the host does not emit `cd` as a shell command.
_Avoid_: Directory permission, outside-project access

**Remote allowance**:
What the orchestrator may do on remotes: which classes of remote action it may run freely, must ask the user about, or may never run.
_Avoid_: Remote policy, network permissions

**Remote action**:
A command that reaches a git remote or GitHub, such as a fetch, a push or a pull request.
_Avoid_: Network call, online action

**Allow-list**:
The short list of local commands a worker tier may run without asking. Every other shell command asks the user, except recognised network commands, which run at the tier's `remote` level (ask or deny); package installs always ask, and credential patterns always deny.
_Avoid_: Whitelist, safe list, deny-list

**`allowCommands`**:
The plugin option that adds command patterns workers may run without asking. It is read from the global and the project config, so a project-level list is the repository's trust decision; guards, network and credential rules still win.
_Avoid_: Extra commands, custom commands, command overrides

**Shape guard**:
A rule, placed after the allow entries, that makes a command containing a character which can hide a word or start a second command (`$(`, backtick, `<(`/`>(`, `${`, `$'`, `$"`, an empty quote pair, a tab, a slash followed by a newline) ask. It matches the text the host sees, which has no backslash: the host rewrites every backslash to a slash before matching, so the guard covers the spellings that result (for example `./.` for a backslash-built `..`) instead.
_Avoid_: Metacharacter filter, injection check

**Protected path**:
A path a worker tier may not silently change: `.git/**` is denied for `edit`, while `.opencode/**`, the opencode config, `.gitmodules` and shell rc files ask, because code planted there can run later with more access.
_Avoid_: Forbidden path, blocked file

**Blocked reply**:
The reply `BLOCKED: command not permitted - <command>` a worker gives when a shell command is refused. It is not an Escalation, and the orchestrator does not re-dispatch it to a higher tier.
_Avoid_: Permission error, refusal escalation

**Leftovers**:
Temporary files that a worker's own run created and that are not part of the deliverable, such as caches and backups.
_Avoid_: Garbage, artifacts

**Setup-needed mode**:
The state in which the plugin registers only a tool-less orchestrator that explains what to fix, and no tier. It is entered when the configuration is invalid, or after three failed model-list reads in a row; a later successful read leaves it and re-registers the normal tiers.
_Avoid_: Fallback, degraded mode

**Build ID**:
A short hash of the plugin's own source files, shown in the orchestrator's description to prove which version is running.
_Avoid_: Version stamp, revision

**Job report**:
The compact per-tier table for one job: dispatches, escalations, failures, time, tokens and money.
_Avoid_: Stats, metrics report

**Session report**:
The same table summed over all the jobs of one session, with one line per job.
_Avoid_: Total, summary
