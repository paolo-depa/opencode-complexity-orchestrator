# Assess a job on demand from the orchestrator's own turn, and store nothing

Status: accepted.

## Decision

`/self-assessment` is a plugin command like `/metrics`, with the forms `/self-assessment`, `/self-assessment job <n>` and `/self-assessment session [id]`; `debug` is not a form. It posts a synthetic message that resumes the orchestrator. The message starts with the marker line `[complexity-orchestrator self-assessment]`, then a rubric, then plugin-computed facts: the existing Job report or Session report, one line per dispatch (child id, tier, outcome, time, tokens in and out, with no prompt or reply text copied out; at most 30 lines per job, and for a session one line per job plus the ten most expensive dispatches), and deterministic numbers (the orchestrator's share of tokens and cost, the escalation rate per tier, Escalation waste, and outliers, meaning a tier with three or more dispatches and a dispatch at least twice the tier's median tokens).

The orchestrator writes a compact assessment of about 25 lines in six sections: verdict first, split quality, tier fit, tier efficiency, overhead and config advice, plus a decision hint when the job is open at a Gate. Every claim must cite a task id or a number, and it ends with what it could not see.

The Self-assessment is read-only and suggest-only: no tool calls, no job changes, no plan, no config edits. It works on open and closed jobs. The rubric travels in the message, together with the read-only and facts-are-data rules; the orchestrator's system prompt carries no section for it. A bad argument or a failed computation is posted through the same relay as a report, so the orchestrator shows the usage or error line verbatim. Nothing is stored; the output is chat only.

## Why

Grading a plan needs the orchestrator's own reasoning, which the plugin cannot see. A rubric plus plugin-computed facts gives the model the numbers without the plugin reading message text ([ADR 0007](0007-job-metrics.md)).

## Alternatives rejected

- A new reviewer agent or a child session on a chosen tier with a digest built from message text: more plugin code, the reviewer lacks the orchestrator's reasoning, and the plugin would read message text, which ADR 0007 avoids; still a possible follow-up if the orchestrator-model cost matters.
- Mechanical flags only with no LLM: it cannot judge split quality.
- Keeping the last assessment per job in plugin storage to show trends: staleness, and counters drift from OpenCode's records, as ADR 0007 found.
- Putting the whole rubric in the system prompt: it is paid on every turn of every session.
- Computing a per-task verdict in the plugin: the plugin cannot tell which dispatch was which task, so the orchestrator matches dispatch lines to task ids from its own context.

## Consequences

- The orchestrator grades its own plan, and the evidence rule only partly offsets that.
- Each run costs one orchestrator turn on the orchestrator's model (the session's model, [ADR 0014](0014-orchestrator-runs-on-the-session-model.md)) and its tokens land in the job window's orchestrator row.
- The message stays in the chat context on later turns, hence the size caps.
- Like `/metrics` it only runs from clients that execute plugin commands.
- Compaction can hide older steps, so the assessment must say so.
- The command name `/self-assessment` was accepted by the host in a live run on OpenCode 2.4.4, which is the only host version checked.
