# Parallel caps are enforced, globally and per tier, and a full cap is a Capacity stop

Status: accepted. Narrows [ADR 0011](0011-subagents-behave-as-vanilla-agents.md) (worker nesting). Reuses the ladder of [ADR 0018](0018-integer-backoff-base-opencode-retries-and-no-quota-retries.md) and the format of [ADR 0013](0013-development-guidelines.md). Later tasks follow the names below.

## Decision

- Option key `maxParallel` takes an integer `n` (same as `{ global: n }`) or `MaxParallelObject = { global?, low?, medium?, high? }`: every key optional, each present value an integer >= 1, unknown keys rejected. `{}` and `undefined` mean no caps and no gate. `Config.maxParallel: MaxParallel | undefined` with `MaxParallel = number | MaxParallelObject`. `config.ts` exports `parallelCaps(config): ParallelCaps` with `ParallelCaps = { global?: number; tiers: Partial<Record<Complexity, number>> }`; all other modules read caps only through it.
- Exact errors: `maxParallel must be a positive integer (>= 1) or an object like { global: 4, high: 1 }` (any other type, `null`, array); `maxParallel.<key> is not a cap (use global, low, medium, high)`; `maxParallel.<key> must be a positive integer (>= 1)`. A key set to `undefined` is absent.
- A running dispatch counts against its tier cap and the global cap. A tier may use free global slots up to its own cap, never beyond it. Tiers never borrow from each other. A missing entry means no limit on that dimension.
- Only `subagent` tool calls by `complexity-orchestrator` to `complexity-low|medium|high` are gated. Other callers and targets pass through.
- Check and reservation are one synchronous step before the child starts. The slot binds to the child id in `metadata.sessionID`, else `output.sessionID`, of the result, and is held until that child is idle, terminal or deleted. A follow-up to a child that holds a slot joins its run and takes no second slot. A follow-up to an idle child takes a new slot. A throwing call frees its slot. If no child id is readable, the slot is freed at once, one `console.error` is logged and that child is uncounted (fail open).
- With no free slot the gate does not start the child. It waits and retries, at most 10 retries per dispatch, with no cross-dispatch counter and no reset on admission. `capacityWait(retry, level, random?)` in `backoff.ts` is pure (`retry` from 1): tier `backoff: N` gives `min(N × 1000 × 2^(retry−1), 30000)` ms; no tier `backoff` gives OpenCode 2.4.5's `min(2000 × 2^(retry−1), 10000)` ms; both times a jitter factor in [0.8, 1.2]. `CAPACITY_RETRIES = 10`. An abort of the call ends the wait.
- On exhaustion the call throws a plain `Error` (no runtime import from `@opencode/plugin`, ADR 0006) whose message starts `CAPACITY STOP: <scope> is at its parallel cap`. `<scope>` is `low`, `medium`, `high` or `global`; the tier cap is checked first. The literal prefix is `CAPACITY_STOP_MARKER` in `parallelGate.ts`; the prompt quotes it and a test pins both.
- A capacity failure is a **Capacity stop**. It reuses the quota-stop handling and `onBackoffExpire` per tier (`ask` shows the wait, stop or scale-up plan; `loop` re-dispatches). It is not an Escalation and does not count toward `maxEscalations`. The prompt and GLOSSARY.md define it.
- No nesting: `permission.hook("evaluate")` sets `effect = "deny"` for action `subagent` whenever the caller is a tier (`evaluation.agent`, else the agent that `execute.before` recorded for `source.id`). It is always on for a valid config. The gate also rejects a tier caller. The `subagent` tool and Code Mode `agent()` assert the same action and resource, so both are closed.
- With caps set, the same hook denies an orchestrator `subagent` request for a tier id whose `source.id` is not a direct `subagent` tool call id recorded by `tool.hook("execute.before")` (`codemode` false, dropped on `execute.after`). Code Mode stays for other uses. Non-tier agents are unaffected.
- Fail open at setup: if the `subagent` tool is absent or lacks an `execute` function, `registerParallelGate` logs `console.error` naming `subagent`, registers no gate and no agent() restriction, and the prompt guidance stays. The gap is recorded here.
- Event gaps: slots are freed on `session.idle`, `session.status` of type `idle`, `session.deleted` and a terminal (`completed`, `error`, `cancelled`) `experimental.job.updated` of a subagent job. The `experimental.idle` session hook reconciles from `background` (kind `subagent`): it frees held children not listed and adopts listed tier children not held. A stream that resubscribes after delivering events clears all bound slots. Over-dispatch is brief; the gate never stalls.
- Modules: `config.ts` (shape, `parallelCaps`), `backoff.ts` (`capacityWait`), `parallelGate.ts` (`createParallelGate`, `registerParallelGate(ctx, config)`: admission, lifecycle), `enforcement.ts` (`registerEnforcement(ctx, config)`: the permission and tool hooks), `prompts.ts` (instructions), `index.ts` (wiring only). `permissions.ts` and `agents.ts` stay unchanged: the hook runs after the rules, so the ADR 0016 allowlist is intact. Type-only imports from `@opencode/plugin`; no new dependency.

## Why

Checked OpenCode 2.4.5 (guideline 5): its config schema has no concurrency setting for subagents, and `experimental.subagent_depth` (default 1) limits nesting only; the plugin context has no config domain, so the plugin cannot read or set it. The mechanisms used instead are the `subagent` tool wrap, `permission.hook("evaluate")`, `tool.hook("execute.before")`, the `experimental.idle` hook and session and job events.
`subagent` returns at once with `{ sessionID, status: "running" }`, so a slot must live until an event says the child ended. `maxParallel` was a prompt sentence a model can ignore.
A full cap behaves like a 429, so one wait policy, one stop flow and the existing `backoff` and `onBackoffExpire` knobs cover it.
Code Mode `agent()` is a sandbox global that asserts action `subagent` with the `execute` call id as `source.id` (flag `codemode_agents`: on in dev builds, off in releases), so it cannot be wrapped and the hook is the only seam.
Unverified on 2.4.5, to be checked end to end: `execute.before` runs before the assertion of the same call; the tool editor can see and wrap `subagent`; `evaluation.agent` is set.

## Alternatives rejected

- Prompt-only caps: not enforcement. A nested-object-only `maxParallel`: breaks existing integer configs for no gain.
- A FIFO or queue gate: it hides stalls from the model and needs drain and fairness rules; waits and retries reuse the 429 flow.
- Fail-fast without retries: every short burst would reach the human or the loop.
- Unbounded capacity retries: a stuck slot would hold the orchestrator for ever; 10 matches OpenCode and ADR 0018.
- Denying Code Mode to the orchestrator: `execute` is its only route to the plugin tools (ADR 0016); only tier dispatch from it is denied.
- A static worker deny rule instead of the evaluate hook: user rules append last and can re-open it; the hook runs after the rules.
- Forcing `experimental.subagent_depth`: impossible, the plugin has no config API.
- A runtime scheduler outside the plugin: a new process or dependency (ADR 0006) outside the host's permission and event model.

## Consequences

- `maxParallel` changes from advisory to enforced. The "Run at most N" sentence is replaced by cap and Capacity stop instructions that must fit the 10000-char prompt budget.
- A dispatch can wait through the retry ladder: 84 s nominal without `backoff`, 225 s for base 3, at most 1.2 times that with jitter.
- After an event gap there is a brief over-dispatch window until the next release or reconcile. `experimental.idle` does not run after interruption or failure, so reconcile is best effort.
- Worker nesting is denied by a plugin hook even if a user raises `experimental.subagent_depth`.
- With caps, the `agent()` dispatch path is denied; Code Mode stays. If the unverified ordering above is wrong, caps would deny every orchestrator dispatch, so the e2e run must catch it before release.
- README, GLOSSARY ("Capacity stop"), CHANGELOG and tests follow: config, backoff, prompts and index tests change; new gate and enforcement tests; the old scalar-only `maxParallel` error test is updated.
