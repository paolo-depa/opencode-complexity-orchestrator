# Compute metrics on demand from OpenCode's records; store only job markers

Status: accepted.

## Decision

The orchestrator marks a job with the plugin tool `complexity_job` (`{"action":"start","label":"..."}` and `{"action":"end"}`). The tool prints nothing, and only the orchestrator may call it: the worker tiers are denied. A job runs from the first plan of a request until its plan is exhausted.

The plugin persists only job markers: job number, label, session id, start and end times, status `open`/`closed`/`abandoned`, child session ids. Every number in a report is recomputed from OpenCode's own session records when the user asks.

`/metrics` posts a message that tells the orchestrator to print a Markdown table, with a legend, verbatim; that starts one orchestrator turn. Nothing is shown automatically. Dispatches are attributed from the `session.created` event's `parentID`, plus a reconciliation step that reads the session list for events that were missed.

## Why

Job markers are small and stable, and every number comes from OpenCode's records. Counters kept by the plugin would drift from those records and die with a deleted session.

## Alternatives rejected

- Counters kept by the plugin: they drift from OpenCode's records and are lost when a session is deleted.
- Mechanical "burst" runs delimited by idle time: a pause in a plan would end a run.
- An automatic summary at the end of every job: rejected by the user, reports are on demand only.
- A TUI or GUI part: it would add packages, and plain Markdown works everywhere.
- A command that prints text directly: impossible, a plugin command's `execute` returns nothing.
- Posting the message without resuming the agent: it stays invisible until the next turn.

## Consequences

- Safety nets: a dispatch with no open job opens an unlabelled job, and starting a job while one is open closes the old one as abandoned.
- Each `/metrics` costs one orchestrator turn; the table then stays in the chat context and is sent to the model on later turns.
- Job boundaries depend on the model calling the tool, which the safety nets and reconciliation only partly cover.
- Orchestrator rows are lower bounds when OpenCode's compaction hides older steps; deleted sessions take their numbers with them.
- The command only runs from clients that execute plugin commands: `opencode run` does not in this build (verified on OpenCode 2.4.3), and the tests drive it through the server's command API.
- The `session.created` `parentID` attribution and the session-record reads have no recorded host version (unverified).
