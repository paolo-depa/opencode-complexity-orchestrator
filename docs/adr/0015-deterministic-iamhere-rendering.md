# The plugin renders the /iamhere plan view; the orchestrator supplies the plan as data

Status: accepted.

## Decision

The plugin renders the `/iamhere` view itself, with the same division of labour as `/metrics`: the plugin computes, the orchestrator relays verbatim. The command posts the marker line `[complexity-orchestrator iamhere]`, a rubric and the plugin-computed dispatch facts. The rubric tells the orchestrator to rebuild the plan from its own context as data and to call the orchestrator-only tool `complexity_iamhere` with one entry per task (id, tier, status, a goal of at most 60 characters, a wave of 1 to 12, and `escalatedTo` for an escalated task), at most 12 tasks, and then to reply with the tool's output exactly as returned, plus at most a final `Could not see:` line. The plugin never reads message text ([ADR 0007](0007-job-metrics.md)), so the plan can only come from the orchestrator.

The tool builds the job header (number, label, status) from the job marker of the calling session. It derives the single "you are here" position from the statuses: the running task, else the next pending wave, else the stopped task, else all done. It renders a Markdown bullet list with one self-contained line per task and no column alignment, because bullets keep each line separate in renderers that fold single newlines. Goals and labels are LLM text, so markup characters are replaced by spaces before rendering. The three worker tiers are denied the tool, like `complexity_job`. The orchestrator's system prompt is unchanged; the instructions travel in the posted message ([ADR 0012](0012-delegation-rules-and-lean-startup.md)).

## Why

`/iamhere` used to ask the orchestrator to draw the current job's plan as free-form ASCII art. In chat clients the drawing was consistently misformatted: proportional fonts, unstable cross-line alignment and variable-width unicode made it unreadable. The root cause is free-form drawing in a proportional-font chat, so the plugin renders the view from data instead.

## Alternatives rejected

- A strict rubric that keeps the LLM-drawn output: the format can still deviate with weaker models or after context compaction, and the root cause stays.
- Letting the orchestrator also state the current position: the plugin derives it from the statuses, so the view can never show two markers or one that contradicts the statuses.
- A plugin-side plan reader that parses the orchestrator's printed plan: the plugin does not read message text, and the plan table has no stable machine format.

## Consequences

- There is one more orchestrator-only tool and one more tier deny rule.
- The orchestrator must reconstruct the plan as data, so its statuses are still self-reported (as before), and a plan the orchestrator no longer sees is limited to what it can still read, reported on the `Could not see:` line.
- A plan view shows at most 12 tasks.
- Each run costs a tool call plus the relay (two model calls in one turn).
- An escalated or blocked task that still has pending tasks after it gives `next: wave N` rather than `stopped`.
- The end-to-end step for `/iamhere` can now assert exact strings (the job header, exactly one `▲ **you are here**` line, task lines with status marks, no marker leak) instead of loose greps.
- Underscores and other markup characters in goals and labels are shown as spaces.
