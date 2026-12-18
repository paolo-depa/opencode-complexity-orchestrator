# Back off per tier on rate-limit and quota failures, and ask before moving a blocked task up

Status: the default, the string levels (`short`, `standard`, `long`), the ladder waits, the jitter and the Retry-After rules in the Decision below, and the quota retries, are superseded by [ADR 0018](0018-integer-backoff-base-opencode-retries-and-no-quota-retries.md). The quota stop flow and `onBackoffExpire` still apply.

## Decision

The plugin option `backoff` maps each of the three worker tiers to a level, `short`, `standard` or `long`. A missing tier is `standard`, and a config without the option behaves as that default.

The plugin registers OpenCode's session `retry` hook. Only for the worker tiers, and only for rate-limit (HTTP 429) and quota failures, it sets the retry decision from the level's ladder of waits: short 3s/6s/12s/24s/48s, standard 5s/10s/20s/40s/80s, long 15s/30s/60s/120s/240s. Each wait is equal-jittered — a uniform random value between 50% and 100% of the step, drawn from a cryptographically random source (`globalThis.crypto`) — with a 3-second floor, so every wait is at least 3 seconds. Every other error keeps OpenCode's own retry behaviour. If the provider's own wait (`Retry-After`) is longer than the level's last wait, or the ladder is exhausted, the plugin stops retrying so the failure surfaces. Otherwise the delay is the larger of the jittered ladder step and the provider's wait, the latter itself jittered by up to +20% so concurrent workers do not wake at the same instant. OpenCode's built-in maximum attempt count remains a hard limit.

A blocked task is never moved up a tier silently: the user is asked first.

When the ladder runs out, or the provider asks for a wait beyond the level's last step, and the worker then ends with a rate-limit or quota error, the dispatch is a **Quota stop**. It is recognised when the dispatch ended in failure (the host delivers its background-result with `state="error"`) and the error text matches the wording list (a rate limit, a quota, 429, too many requests, exhausted, insufficient or limit reached). A `state="completed"` reply that merely mentions such wording is not a Quota stop. The wording is only a classification aid, not a plugin marker, and the dispatch is not an escalation or a blocked reply.

After a Quota stop, the remaining tasks of the same model (same provider and model id, ignoring variant) are dispatched one at a time, and the blocked task follows the tier's `onBackoffExpire` action. `ask` (default) prints a new plan and asks the user to wait (one more ladder round), stop, or scale up (one tier up; it costs more, counts toward the two escalations per task, and is not offered for a high task). `loop` re-dispatches the same task by itself with no cap on rounds, and never scales up on its own. Re-dispatches from wait or loop are not escalations.

## Why

Quota pressure is per provider and per tier, so the retry waits belong to the tier that is throttled. Moving a task to a more expensive tier is a cost decision, so it needs the user.

## Sources of the retry policy

The ladder and jitter choices follow published guidance for retrying throttled HTTP calls:

- Marc Brooker, "Exponential Backoff and Jitter", AWS Architecture Blog (https://aws.amazon.com/blogs/architecture/exponential-backoff-and-jitter/): compares no jitter, Full Jitter (uniform in 0…min(cap, base·2^attempt)), Equal Jitter (half the backoff plus a uniform share of the other half) and Decorrelated Jitter. Findings: no jitter is the clear loser (synchronized retries thunder the server), Full Jitter does the least client work, Equal Jitter does slightly more work but "prevents very short sleeps". The post's 2023 update notes that all AWS SDKs standardize on capped exponential backoff with jitter as their retry behaviour. Chosen here: Equal Jitter, because the 3-second floor (every wait at least 3 s) is part of this plugin's contract and Equal Jitter's built-in 50% lower bound matches it.
- Anthropic, "Rate limits" (https://platform.claude.com/docs/en/api/rate-limits): "when the response has a `retry-after` header, wait that many seconds before retrying"; not every 429 carries one (the spend-cap 429 never does), so the client-side ladder remains the fallback; a `Retry-After` beyond the level's last wait is surfaced to the user instead of slept.
- OpenAI, "Rate limits" guide (https://platform.openai.com/docs/guides/rate-limits): `Retry-After` is "the minimum number of seconds to wait before retrying a temporary rate-limit error, when present"; "if `Retry-After` is missing, increase the delay between retries and add a small random delay"; "limit both the number of attempts and the total elapsed time… If the server delay exceeds your budget, defer the work". Basis for the capped ladders and for treating the level's last wait as the Retry-After budget.
- DeepSeek, "Rate Limit & Isolation" (https://api-docs.deepseek.com/quick_start/rate_limit): 429 on concurrency-limit breach with no documented `Retry-After` header — the ladder must work for providers that never send one.

## Alternatives rejected

- Cost/performance "profiles": they did not change quota pressure, only routing.
- Per-model lane limits and a launch counter: they need the user to know the provider's limits, only affect unstarted tasks, and are large machinery.
- A fallback model per tier: it opens the door to model proxying, out of scope; a customer who needs it sets up a proxy elsewhere, and a silent fallback would break the fail-closed rule of [ADR 0001](0001-plugin-over-agent-files.md).
- A proactive quota cap such as 70%: the model catalog has no quota numbers, and rate-limit headers are not available from every provider.

## Consequences

- While a tier is throttled the waits can be long (up to about 93 s cumulative on short, 155 s on standard and 465 s on long), and the ladder is best-effort because OpenCode's attempt limit can cut it short.
- The user chose to leave `loop` uncapped: it is meant for unattended running, which the user stops with the stop button. An unclearing quota keeps re-dispatching forever, spending orchestrator tokens and a fresh worker context each round; a provider that asks for hours of waiting makes this worse, because every round fails after the first request. A longer `backoff` level is preferable.
- Matching the wording of a failed dispatch's error has only been tested against a local mock that always returns 429 (no provider or host version recorded, unverified). A real provider's wording may differ. `/metrics` shows how the plugin classified the failure (`Failed: ... (quota n)`).
- The `backoff` and `onBackoffExpire` options take effect after an OpenCode restart.
