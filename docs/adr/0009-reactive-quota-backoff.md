# Back off per tier on rate-limit and quota failures, and ask before moving a blocked task up

Status: accepted.

## Decision

The plugin option `backoff` maps each of the three worker tiers to a level, `short`, `standard` or `long`. A missing tier is `standard`, and a config without the option behaves as that default.

The plugin registers OpenCode's session `retry` hook. Only for the worker tiers, and only for rate-limit (HTTP 429) and quota failures, it sets the retry decision from the level's ladder of waits: short 2s/5s/10s, standard 5s/30s/60s, long 15s/45s/90s/180s, each with ±20% jitter. Every other error keeps OpenCode's own retry behaviour. If the provider's own wait (`Retry-After`) is longer than the level's last wait, or the ladder is exhausted, the plugin stops retrying so the failure surfaces. Otherwise the delay is the larger of the ladder step and the provider's wait. OpenCode's built-in maximum attempt count remains a hard limit.

A blocked task is never moved up a tier silently: the user is asked first.

When the ladder runs out, or the provider asks for a wait beyond the level's last step, and the worker then ends with a rate-limit or quota error, the dispatch is a **Quota stop**. It is recognised when the dispatch ended in failure (the host delivers its background-result with `state="error"`) and the error text matches the wording list (a rate limit, a quota, 429, too many requests, exhausted, insufficient or limit reached). A `state="completed"` reply that merely mentions such wording is not a Quota stop. The wording is only a classification aid, not a plugin marker, and the dispatch is not an escalation or a blocked reply.

After a Quota stop, the remaining tasks of the same model (same provider and model id, ignoring variant) are dispatched one at a time, and the blocked task follows the tier's `onBackoffExpire` action. `ask` (default) prints a new plan and asks the user to wait (one more ladder round), stop, or scale up (one tier up; it costs more, counts toward the two escalations per task, and is not offered for a high task). `loop` re-dispatches the same task by itself with no cap on rounds, and never scales up on its own. Re-dispatches from wait or loop are not escalations.

## Why

Quota pressure is per provider and per tier, so the retry waits belong to the tier that is throttled. Moving a task to a more expensive tier is a cost decision, so it needs the user.

## Alternatives rejected

- Cost/performance "profiles": they did not change quota pressure, only routing.
- Per-model lane limits and a launch counter: they need the user to know the provider's limits, only affect unstarted tasks, and are large machinery.
- A fallback model per tier: it opens the door to model proxying, out of scope; a customer who needs it sets up a proxy elsewhere, and a silent fallback would break the fail-closed rule of [ADR 0001](0001-plugin-over-agent-files.md).
- A proactive quota cap such as 70%: the model catalog has no quota numbers, and rate-limit headers are not available from every provider.

## Consequences

- While a tier is throttled the waits can be long (up to three or four minutes), and the ladder is best-effort because OpenCode's attempt limit can cut it short.
- The user chose to leave `loop` uncapped: it is meant for unattended running, which the user stops with the stop button. An unclearing quota keeps re-dispatching forever, spending orchestrator tokens and a fresh worker context each round; a provider that asks for hours of waiting makes this worse, because every round fails after the first request. A longer `backoff` level is preferable.
- Matching the wording of a failed dispatch's error has only been tested against a local mock that always returns 429 (no provider or host version recorded, unverified). A real provider's wording may differ. `/metrics` shows how the plugin classified the failure (`Failed: ... (quota n)`).
- The `backoff` and `onBackoffExpire` options take effect after an OpenCode restart.
