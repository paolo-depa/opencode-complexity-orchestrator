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
The primary agent that plans, asks for approval, dispatches tasks to tiers and reports. It never edits files itself.
_Avoid_: Coordinator, manager, router

**Plan**:
The table the orchestrator shows before any work starts: each task with its complexity, tier, files and dependencies. Nothing runs until the user approves it.
_Avoid_: Proposal, breakdown

**Wave**:
A group of tasks of one job that have no dependency on each other and run in parallel. Waves run in order; a task that depends on another is in a later wave.
_Avoid_: Stage, phase, batch, step

**Parallel cap**:
The maximum number of running dispatches, set globally (`maxParallel` as a number or `global`) and optionally per tier. A tier may take free global slots up to its own cap and never beyond it; tiers do not borrow. The plugin enforces the caps at dispatch time.
_Avoid_: Concurrency limit, parallelism setting

**Plan exhausted**:
The state in which every task of a job, including re-planned ones, has reached a terminal state and the final report has been given. It is what ends a job.
_Avoid_: Done, finished

**Escalation**:
A tier refusing a task because it is more complex than that tier, and naming the complexity it belongs to. The refusing tier makes no edits.
_Avoid_: Handoff, bounce, failure

**Dispatch**:
One task sent to one tier, as one child session. A task that escalates and is sent again counts as two dispatches.
_Avoid_: Call, invocation, run

**Blocked reply**:
The reply `BLOCKED: command not permitted - <command>` a worker gives when a shell command is refused by a permission rule. It is not an Escalation, and the orchestrator does not re-dispatch it to a higher tier.
_Avoid_: Permission error, refusal escalation

**Backoff ladder**:
The waits a worker with a `backoff` entry makes, one per retry, when its model answers with a rate-limit (HTTP 429) error: `min(base × 2^(k−1), 30 s)` per retry, times OpenCode's jitter factor, with a provider wait (`Retry-After`) longer than that used in full and uncapped. The retries, the retry count and the growth are OpenCode's; when they run out the failure reaches the orchestrator, which then acts per the Expiry action. Quota errors are not retried by the plugin.
_Avoid_: Retry policy, throttle

**Backoff level**:
The integer base, in seconds, of a tier's backoff ladder: the first wait and the base of the growth. The deprecated names `short` (3), `standard` (5) and `long` (15) still work. A tier with no entry uses OpenCode's own retry.
_Avoid_: Profile, aggressiveness

**Quota stop**:
A dispatch that ended with a rate-limit or quota error the worker could not clear. Quota errors are not retried by the plugin, so they stop with no wait; a rate-limit error is one whose backoff ladder ran out (OpenCode's retry limit). The orchestrator recognises it from the dispatch having failed (the host's `state="error"` signal) plus the wording of the error. It is not an Escalation and not a Blocked reply, and the orchestrator never calls it either.
_Avoid_: Blocked, rate-limit failure, provider error

**Capacity stop**:
A `subagent` call refused because a parallel cap stayed full through the tier's retry ladder; no worker started. It is handled like a Quota stop through `onBackoffExpire`, is not an Escalation and does not count toward `maxEscalations`.
_Avoid_: Full, throttled, blocked

**Expiry action**:
What the orchestrator does after a Quota stop, set per tier: `ask` (the default) puts a new plan to the user with the choices wait, stop and scale up; `loop` re-dispatches the same task by itself, without limit, until the user stops the run.
_Avoid_: Retry mode, fallback

**Setup-needed mode**:
The state in which the plugin registers only a tool-less orchestrator that explains what to fix, and no tier. It is entered when the configuration is invalid.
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

**Self-assessment**:
The compact, read-only judgment the orchestrator gives, on the user's request, of how well a job was split into tasks, how well the tasks fit the tiers, how efficiently the tiers and the orchestrator spent tokens, and what to change. It may be asked for on an open job, and at a gate it ends with a decision hint. It is advice only: it starts no dispatch, changes no job and edits nothing.
_Avoid_: Review, audit, retrospective, post-mortem

**Gate**:
A point where the orchestrator stops and waits for the user: plan approval, a re-plan after an Escalation, or the choices after a Quota stop.
_Avoid_: Checkpoint, pause

**Escalation waste**:
The tokens spent on dispatches that ended in an Escalation. They bought no result, only the findings passed to the next dispatch.
_Avoid_: Escalation cost, overhead

**Catch-all deny**:
The rule `{ "action": "*", "resource": "*", "effect": "deny" }` in the orchestrator's permission array. Every tool that is not explicitly allowed after it is refused. The orchestrator uses it so a tool the plugin does not know about, such as a third-party code-execution tool, cannot be called.

**Orchestrator allowlist**:
The rules after the catch-all deny in the orchestrator's permission array: the three tiers, read, glob, grep, webfetch, skills, the question tool, Code Mode, and the two plugin tools. Anything else is denied. See ADR 0016.
