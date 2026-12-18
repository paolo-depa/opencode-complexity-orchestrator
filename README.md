# opencode-complexity-orchestrator

[![npm](https://img.shields.io/npm/v/opencode-complexity-orchestrator)](https://www.npmjs.com/package/opencode-complexity-orchestrator) [![release](https://img.shields.io/github/v/release/paolo-depa/opencode-complexity-orchestrator)](https://github.com/paolo-depa/opencode-complexity-orchestrator/releases/latest) [![license](https://img.shields.io/github/license/paolo-depa/opencode-complexity-orchestrator)](LICENSE) [![OpenCode](https://img.shields.io/badge/OpenCode-2.4%2B-blue)](https://opencode.ai)

An [OpenCode](https://opencode.ai) plugin that sorts work by complexity and sends each piece to the cheapest model that can do it.

This project is not built by, and is not affiliated with, the OpenCode team.

You hand the **orchestrator** a list of jobs. It splits them into small tasks, labels each `low`, `medium` or `high`, shows you the plan, and waits for your approval. Then it dispatches every task to a worker (a **tier**) running on a model you chose for that complexity. A worker that finds its task too hard refuses it instead of guessing, and the orchestrator re-plans.

```
you ──► orchestrator ──► plan (you approve) ──► complexity-low     your cheap or local model
        (no edits)                          ├─► complexity-medium  your mid model
                                            └─► complexity-high    your strongest model
```

| Complexity | What it is for |
| --- | --- |
| `low` | Trivial code writing: typos, renames, small mechanical edits fully specified in one or two files. |
| `medium` | Writing functions or similar: a new function, method or class, a bounded change in one module, plus tests. |
| `high` | Code architecture: design decisions, interfaces and module boundaries, cross-cutting or security-sensitive work, hard debugging. |

## Why

Cheap models are enough for mechanical work, and a strong model is wasted on it. The plugin makes that split explicit: it shows the plan first and waits for your approval before anything runs. A worker tier that finds a task above its level refuses it instead of guessing, and the orchestrator re-plans (escalation). `/metrics` reports what a job cost, on demand.

## Quick start

Use this entry in `opencode.jsonc`; see [Install](#install) for the other ways to install and for what each field means.

```jsonc
{
  "plugins": [
    {
      "package": "opencode-complexity-orchestrator@<version>",
      "options": {
        "models": {
          "low": "provider/small-model",
          "medium": "provider/mid-model",
          "high": "provider/strong-model#high"
        }
      }
    }
  ]
}
```

Pin an exact version in place of `@<version>` instead of using `@latest`: the plugin writes permission rules, so you want them to change only when you choose to update.

1. Restart or reload OpenCode so it loads the plugin.
2. Select the **complexity-orchestrator** agent.
3. Paste your jobs and approve the plan.

Full install notes, the other `package` values and the model-binding options are in [Install](#install).

## Requirements

- OpenCode V2 (developed against 2.4.x) with at least three models available.
- Node.js 22.18 or newer, only for the scripts and tests in this repo (they run TypeScript directly). The plugin itself runs inside OpenCode.
- Nothing else: the plugin has no runtime dependencies, so installing it installs no other packages.

## Install

The plugin is a single entry in the `plugins` array of your global `opencode.jsonc` (`~/.config/opencode/opencode.jsonc`). Your model bindings go in that same entry's `options`. `opencode plugin add` adds the entry for you but does not create the bindings, so add the `options` yourself:

```jsonc
{
  "plugins": [
    {
      "package": "opencode-complexity-orchestrator@latest",
      "options": {
        "models": {
          "low": "provider/small-model",
          "medium": "provider/mid-model",
          "high": "provider/strong-model#high"
        }
      }
    }
  ]
}
```

Pick the value of `package` from the table. Every row uses the same entry and the same `options`.

| Way to install | `package` value | Pinned or self-updating |
| --- | --- | --- |
| npm, following the latest release | `opencode-complexity-orchestrator@latest` | self-updating |
| npm, pinned | `opencode-complexity-orchestrator@0.1.2` | pinned |
| Git tag | `github:paolo-depa/opencode-complexity-orchestrator#v0.1.2` | pinned |
| Git repository, no ref | `github:paolo-depa/opencode-complexity-orchestrator` | pinned to the version it first installed |
| A local checkout | `/path/to/opencode-complexity-orchestrator` | loaded in place from disk |

According to [OpenCode's plugin docs](https://opencode.ai/docs), a plugin named with `@latest`, a version range or a Git branch updates itself (checked at startup and every 24 hours), while a bare Git repository, an exact version or a commit hash stays pinned. The package is published on npm (see [CHANGELOG.md](CHANGELOG.md) and the repository's releases). Provenance can be checked with npm 11 (`npm audit signatures`); npm 10 reports a false "tampered" warning.

### Managing

A package install can also be managed with the OpenCode CLI: `opencode plugin add opencode-complexity-orchestrator`, `opencode plugin list`, `opencode plugin check`, `opencode plugin update` and `opencode plugin remove` (add the exact version to `add` to pin it).

To disable the plugin without removing its entry, add `"-opencode-complexity-orchestrator"` to the `plugins` array of your `opencode.json(c)`.

Model ids use OpenCode's own form, `provider/model` with an optional `#variant`. Open `/models` in OpenCode to see the valid ids. The configuration is reloaded when you save the file.

## Options

| Option | Required | Meaning |
| --- | --- | --- |
| `models.low`, `models.medium`, `models.high` | yes | The model bound to each tier. |
| `overrides` | no | Extra instructions appended to one tier's prompt, for example `{ "low": "Use tabs." }`. |
| `backoff` | no | Per-tier retry base for rate-limit (HTTP 429) failures: a positive integer in seconds — the first wait and the base of the ladder — or one of the deprecated names `short` (3), `standard` (5) and `long` (15), which still work, for example `{ "low": 1, "high": 3 }`. A tier with no entry uses OpenCode's own retry. See [Quota backoff](#quota-backoff). |
| `onBackoffExpire` | no | What the orchestrator does after a **Quota stop**, per tier: `ask` (default) prints a new plan and asks you to wait, stop or scale up; `loop` re-dispatches the same task by itself with no cap, for unattended runs. For example `{ "low": "loop", "medium": "ask", "high": "ask" }`. A missing tier is `ask`. Quota errors are no longer retried by the plugin, so a quota stop follows the failed dispatch directly. See [Quota backoff](#quota-backoff). |
| `telemetry` | no | Off by default. `true` keeps a small debug log of failures in the plugin's storage; the object forms `{}` and `{ "replies": ... }` are still accepted for backward compatibility, but `replies` is ignored. See [Debug log (optional)](#debug-log-optional). |
| `maxEscalations` | no | Max escalations per task before the orchestrator reports it blocked. Default 2. |
| `maxParallel` | no | Caps on concurrent dispatches. A positive integer caps the total; an object `{ "global": 4, "low": 2, "medium": 1, "high": 1 }` adds per-tier caps, each optional. A tier grows into free global slots up to its own cap, never beyond, and tiers never borrow. Enforced at dispatch time; default: no cap. See [Parallel caps](#parallel-caps). |

### Parallel caps

`maxParallel` is enforced at dispatch time, not by prompt advice. With no value (or `{}`) there is no cap and no gate.

- A running dispatch counts against its tier cap and the global cap.
- A tier may use free global slots up to its own cap, never beyond it; tiers do not borrow from each other.
- A missing tier or `global` entry imposes no limit on that dimension.

When a cap is full, the `subagent` tool call waits and retries with the tier's `backoff` policy (or OpenCode's default 2 s–10 s schedule, 10 retries). If it is still full, the dispatch ends in a **Capacity stop**: no worker started, the call reports `CAPACITY STOP: <scope> is at its parallel cap`, and the orchestrator handles it like a Quota stop through `onBackoffExpire` (`ask` or `loop`). It is not an escalation and does not count toward `maxEscalations`.

Tier workers may not start subagents: the plugin denies the `subagent` action to them, closing both the tool and Code Mode `agent()`. With caps configured, the orchestrator can only dispatch tier agents through the `subagent` tool; `agent()` for a tier is denied, while Code Mode stays available for other work. See [ADR 0019](docs/adr/0019-parallel-caps-and-capacity-stop.md).

Unknown options and malformed option values are errors, so a mistake in the configuration shape cannot pass silently. Model ids are not checked at startup, so a mistyped id shows up as a failed dispatch the first time that tier runs.

The orchestrator always runs on the model the session has selected, the one shown in OpenCode's model picker. The plugin does not set the orchestrator's model and cannot override it: OpenCode resolves a session's model from the session's own selection, which takes priority over any model set on an agent. To run the orchestrator on a different model, for example a cheaper one, change the session's model in the picker; the three worker tiers are unaffected, because each runs in a fresh subagent session that takes its model from its bound model. See [ADR 0014](docs/adr/0014-orchestrator-runs-on-the-session-model.md).

### If it is misconfigured

The plugin fails closed. It registers no tiers and never falls back to your session model, because a silent fallback to an expensive model would defeat the point. Only `complexity-orchestrator` is registered, marked **SETUP NEEDED**, with no tools. Select it and it lists exactly what is wrong and shows the config to add. This mode is used only for an invalid configuration, such as an unknown option or a model id not in `provider/model` form; model ids themselves are not checked at startup, so a mistyped id shows up as a failed dispatch from the host the first time that tier runs. The plugin also prints the errors to `console.error`, but that output does not reach OpenCode's log file or its OTLP export: it is visible only on stderr of a private `--standalone --print-logs` run.

## Use

1. Select the **complexity-orchestrator** agent.
2. Paste your jobs, one per line. Labels are optional hints:

   ```
   [low] Fix the typo "project" in README.md
   [medium] Add unique_words(text) to wc.py, with a test
   [high] Decide whether wc.py should stream large files
   ```

3. Read the plan. It lists every task with its complexity, tier, files and dependencies, and what runs in parallel. **Nothing runs until you approve it** ("go", "ok", ...). Telling it to proceed without confirmation in the job text does not count.
4. After the last task you get a report.

Jobs are marked automatically: the orchestrator calls a silent plugin tool at the first plan of a request and again after the final report, so `/metrics` can report on the run without any setup on your side. See [Metrics](#metrics).

### Escalation

Cheaper models tend to under-estimate. Each tier is told to judge the task from its wording before reading anything. If the task is above its tier, it makes no edits and answers `ESCALATE: <complexity> - <reason>` with its findings. The orchestrator then shows a **new plan** for your approval. A task is escalated at most twice. A re-plan that only splits a task into smaller pieces is re-dispatched without asking and listed in the final report, while an escalation still asks for your approval.

### Permissions

The worker tiers follow OpenCode's default permission rules plus your own rules, like any OpenCode agent. The plugin registers no rules for them beyond two structural denies: a tier cannot call the metrics job tool or the `/iamhere` tool. The orchestrator is narrower: a catch-all deny refuses every tool, followed by an allowlist of read, glob, grep, webfetch, skills, the question tool, Code Mode, the three tiers and the two plugin tools. It has no shell and cannot edit. Rule order matters: agent rules come first and the last matching rule wins, so one of your own `allow` rules can re-open a tool for the orchestrator. If one of your own rules refuses a worker a command, it stops that step and replies `BLOCKED: command not permitted - <command>`, and the orchestrator reports it to you and does not re-dispatch it to a higher tier. To gate worker shells, add permission rules to your own `opencode.jsonc`, for example `{ "action": "shell", "resource": "*", "effect": "ask" }`.

Permission patterns for reads inside a repository match the workspace-relative path. A rule written as `*/.netrc`, `**/.netrc` or `/workspace/.netrc` therefore does not match a `.netrc` in the repository, while `*.netrc` and `.netrc` do. The same applies to the `policies` layer, where the matching resource is `read:*.netrc`. A deny that never matches fails silently, so check a new rule against the path the tool reports. This was verified on OpenCode 2.4.5 and 2.4.0 and is not specific to this plugin: `build` behaves identically.

## Demo

Illustrative, not captured output. For the three sample jobs from [Use](#use), the plan might look like this:

```
plan: 3 tasks

task 1  [low]     Fix the typo "project" in README.md
        tier:       complexity-low
        files:      README.md
        depends on: -
        parallel:   yes

task 2  [medium]  Add unique_words(text) to wc.py, with a test
        tier:       complexity-medium
        files:      wc.py, test_wc.py
        depends on: -
        parallel:   yes

task 3  [high]    Decide whether wc.py should stream large files
        tier:       complexity-high
        files:      wc.py
        depends on: task 2
        parallel:   no

tasks 1 and 2 run in parallel; task 3 waits for task 2.

Approve? (go / change)
```

What a finished run records is shown by the job report example in [How to run it](#how-to-run-it).

## Quota backoff

For rate-limit (HTTP 429) failures, a worker tier with a `backoff` entry retries on a per-tier ladder. The `backoff` value is a positive integer in seconds — the first wait and the base of the ladder — or one of the deprecated names `short` (3), `standard` (5) or `long` (15), which still work. A tier with no `backoff` entry uses OpenCode's own retry, and the plugin makes no decision for it.

The ladder applies only to the three worker tiers (not the orchestrator or other agents) and only to rate-limit failures that OpenCode has already decided to retry, through OpenCode's session `retry` hook; every other error keeps OpenCode's own retry behaviour. The wait for retry `k` (the first retry is `k = 1`) is `min(base × 2^(k−1), 30 s)` multiplied by OpenCode's jitter factor. When the provider sends a `Retry-After` longer than that wait, the provider's wait is used in full and uncapped, with an up-only jitter of 0 to 20%, so it is never shorter than the server's wait. The retries, the retry count and the growth of the ladder are OpenCode's; the plugin only re-paces the waits and never turns a failure OpenCode does not retry into a retry. Timeouts and unreachable-network errors are left to OpenCode. Quota errors are not retried by the plugin: a quota failure follows directly to a Quota stop. See [ADR 0018](docs/adr/0018-integer-backoff-base-opencode-retries-and-no-quota-retries.md).

A **Quota stop** is a dispatch that ended with a rate-limit or quota error the worker could not clear. Quota errors are not retried by the plugin, so a quota stop follows the failed dispatch directly, with no wait; a rate-limit stop is one whose ladder ran out (OpenCode's retry limit, 10 retries per step). The orchestrator recognises it only when the dispatch failed (OpenCode delivers its result with `state="error"`) and the error text mentions a rate limit, a quota, `429`, too many requests, exhausted, insufficient or limit reached; a completed reply (`DONE`, `ESCALATE` or `BLOCKED`) that merely mentions such words is not a Quota stop. The wording is a classification aid, not a plugin marker. A Quota stop is not an escalation and not `BLOCKED`. After a Quota stop the remaining tasks bound to the same model (same provider and model id, ignoring `#variant`) are dispatched one at a time.

What happens to the blocked task is set per tier with the `onBackoffExpire` option (a missing tier is `ask`):

- `ask` (default): the orchestrator prints a new plan and asks you to choose **wait** (re-dispatch the same task), **stop**, or **scale up** (move the task one tier up; it costs more and counts toward the two escalations per task; not offered for a `high` task). When several workers stop at the same time, it waits for the dispatches still running to report, then asks once for all of them. It tells you the tier's `backoff` base and that a larger base means more automatic waiting before a rate-limit Quota stop.
- `loop`: the orchestrator re-dispatches the same task by itself, with no cap on rounds, for unattended runs; you stop the run with the stop button. It never scales up on its own. A quota stop gets no wait before the re-dispatch.

Re-dispatches from `wait` or `loop` do not count as escalations; only `scale up` does.

> **Warning:** in `loop` mode a quota that does not clear keeps re-dispatching forever and keeps spending orchestrator tokens (and a fresh worker context every round) until you stop it; a quota stop gets no wait, so the rounds follow one another back-to-back. A rate-limit provider that asks for hours of waiting makes this worse, because the provider's wait is used in full and uncapped on every retry of a round. Use `loop` only for unattended runs you can stop, and prefer a larger `backoff` base. One local test against a mock that always returned `429`, at the `standard` level, looped for about 12 minutes and produced 8 dispatches, all failed, costing about $0.10 and about 360k input tokens on the orchestrator's model; that is a single measurement against a mock, not a guarantee, and the real cost depends on the orchestrator's model and context size. In that run the stop button ended the dispatch that was running and the orchestrator did not re-dispatch afterwards (observed once, not guaranteed).

Honest limits: recognising a Quota stop (a failed dispatch with `state="error"` whose error matches the wording) has only been tested against a local mock that always returns `429`; a real provider's wording may differ, and `/metrics` shows how the plugin classified the failure (`Failed: ... (quota n)`). The options take effect when the configuration is reloaded (when you save the file); changes to a locally loaded plugin's code may still require restarting OpenCode.

## Metrics

A **job** is what you hand the orchestrator: it runs from the first plan of a request until that plan is exhausted. The orchestrator marks where a job starts and ends with a silent plugin tool that only it may call (the worker tiers are denied). The plugin stores only these job markers - job number, label, session id, start and end times, status, and the child session ids - and recomputes every number from OpenCode's own session records when you ask for it.

`/metrics` computes a Markdown table on demand; nothing is shown automatically. It posts a message that tells the orchestrator to print the table verbatim, which starts one orchestrator turn: it costs a few cents on the orchestrator's model, and the table then stays in the chat history and is sent to the model on later turns.

| Command | Shows |
| --- | --- |
| `/metrics` | the latest job |
| `/metrics job <n>` | job `<n>` of this session |
| `/metrics session [id]` | every job of the session (this one by default), summed, plus one line per job |
| `/metrics debug [n]` | the last `n` debug records (default 20); see [Debug log (optional)](#debug-log-optional) |
| `/metrics save [scope] <path>` | writes the report for `[scope]` (latest, `job <n>`, or `session [id]`) to `<path>` and confirms in chat |

A relative `<path>` is resolved against the server's working directory.

### How to run it

`/metrics` is a plugin command, not a model prompt. It runs only when a client executes it as a command, in one of the four forms above (`/metrics`, `/metrics job <n>`, `/metrics session [id]`, `/metrics debug [n]`).

Verified on OpenCode 2.4.3: `opencode run` has no command flag in this build and sends a message beginning with `/metrics` to the model as plain text, so the plugin command does not execute and the model reports that it received no report. Any script that only sends message text behaves the same way.

Scripts and API clients should use the server's command API instead:

```sh
opencode api post "/api/session/<session-id>/command" \
  --data '{"name":"metrics","text":"session"}'
```

Replace `<session-id>` with the target session. The `text` field holds the arguments after `/metrics`: `job 3`, `debug 20`, or an empty string for the latest job. If your server is reached through a working directory, pass that directory URL-encoded. The call returns before the orchestrator finishes; the report then appears in the session's messages.

The desktop and terminal composers are expected to run `/metrics` through the same command API, since the command is listed, but this has not been verified yet.

A job report looks like this (numbers invented):

**job 7** "docs refresh" · closed · wall 2m30s

| tier | n | esc | fail | busy | in | cache | out | in/n | out/n | $ |
|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|
| low | 2 | 0 | 0 | 0m24s | 5.0k | 0% | 600 | 2.5k | 0.3k | n/a |
| medium | 3 | 1 | 0 | 1m10s | 40.0k | 75% | 2.4k | 13.3k | 0.8k | n/a |
| high | 1 | 0 | 0 | 0m56s | 100.0k | 96% | 3.1k | 100.0k | 3.1k | $0.18 |
| orch | - | - | - | 0m33s | 60.0k | 90% | 1.9k | - | - | $0.27 |
| **total** | 6 | 1 | 0 | **2m30s wall** | 199.0k | - | 8.0k | - | - | ≥$0.45 |

**Legend**
- **n** dispatches; **esc** escalated; **fail** errored with no reply
- **busy** summed time of the tier's dispatches; the total row shows wall-clock time
- **in** all prompt tokens, cache included; **cache** share of `in` served from cache
- **out** output plus reasoning tokens; **in/n**, **out/n** averages per dispatch
- **$** cost recorded by OpenCode; `n/a` = the model has no known price; `≥` = partial total

Money follows OpenCode's list prices: `n/a` when a model has no known price, `$0` for an explicitly free model, otherwise the cost OpenCode recorded. A total that skips an unpriced tier is partial and shown with `≥`. For tokens, `in` counts input plus cache reads and cache writes, and `out` counts output plus reasoning. `busy` sums a tier's dispatch times, while the total row shows wall-clock time of the job window (from start to end). The orchestrator row is a lower bound (`≥`) when OpenCode's compaction hid its older messages. Deleted sessions take their numbers with them.

When dispatches failed, a note under the table breaks them down by failure class, for example `Failed: low 2 (quota 1, rate-limit 1)`.

## Self-assessment

`/self-assessment` asks the orchestrator for a compact, read-only judgment of how well a job was split into tasks, how well the tasks fit the tiers, how efficiently the tiers spent tokens, and what to change. Run it at the end of a job, or at a gate (plan approval, a re-plan after an escalation, a Quota stop); on an open job it covers the tasks finished so far and ends with a decision hint.

| Command | Shows |
| --- | --- |
| `/self-assessment` | the latest job, open or closed |
| `/self-assessment job <n>` | job `<n>` of this session |
| `/self-assessment session [id]` | every job of the session, with one line per job and the 10 most expensive dispatches |

The plugin posts the usual report table, one line per dispatch (child id, tier, outcome, time, tokens; no prompt or reply text), and computed numbers (orchestrator share of tokens and cost, escalation rate per tier, escalation waste, outliers: a tier with at least 3 dispatches and a dispatch with at least twice the tier's median tokens). At most 30 dispatch lines per job.

You get back about 25 lines in six sections (verdict first, split quality, tier fit, tier efficiency, overhead, config advice); every claim cites a task id or a number, and the response ends with what it could not see. You can ask for detail on any section afterwards.

It is read-only and suggest-only: no tool calls, no job changes, no plan, no config edits; advice is text for you to apply. Nothing is stored.

Honest limits: the orchestrator grades its own plan; each run costs one orchestrator turn on the orchestrator's model (the `high` model by default) and the message stays in the chat context; it only runs from clients that execute plugin commands (see [How to run it](#how-to-run-it) under Metrics; the server command API takes `{"name":"self-assessment","text":"session"}`); older steps hidden by compaction are reported as unseen.

Design notes: [ADR 0010](docs/adr/0010-self-assessment.md).

## Where are we (`/iamhere`)

`/iamhere` is a plugin command, read-only and on-demand, that shows where the current (latest) job's plan is. The plugin renders the view itself: the orchestrator only rebuilds the plan from its own context as structured data (one entry per task: id, tier, status, a short goal, and its wave, the group of tasks that run in parallel) and hands it to an orchestrator-only plugin tool, `complexity_iamhere`; it then relays the tool's output verbatim, as it does for `/metrics`. The first line is the job header (number, label, status), taken from the plugin's own job marker. Then comes one bullet per task, `- wave 1 · T2 medium ● "Add unique-words function"`, with the status marks ✓ done, ● running, ○ pending, ⊘ blocked and →<tier> escalated, and exactly one `▲ you are here` bullet at the current point: after the running task, before the next wave when nothing is running, or at the end when everything is done. The plugin derives that position from the statuses, so the layout does not depend on the model drawing anything. If part of the plan has dropped out of the orchestrator's context (for example after compaction), a final `Could not see:` line says so. A plan view shows at most 12 tasks, and markup characters in goals and labels are replaced by spaces. It takes no arguments, costs one orchestrator turn (a tool call, then the relay), and only runs from clients that execute plugin commands (same as `/metrics` and `/self-assessment`).

Design notes: [ADR 0015](docs/adr/0015-deterministic-iamhere-rendering.md).

## Debug log (optional)

Set `"telemetry": true` in the plugin options to keep a small debug log in the plugin's own storage. The object forms `{}` and `{ "replies": ... }` are still accepted for backward compatibility, but `replies` is ignored. `/metrics debug [n]` prints the last `n` records (default 20).

The log is a ring of at most 500 small records. Each record is rebuilt from an allowlist, so it never holds prompts, file contents, credentials or command text. The log keeps only failure records: the error class and status of a model failure or retry, plus its phase and attempt when known.

## Check which version is running

The orchestrator's description ends with `[build xxxxxxxx]`, a hash of the plugin's source files.

## Develop

```sh
npm install
npm run lint        # oxlint, no OpenCode or network needed
npm test            # unit tests, no OpenCode or network needed
npm run typecheck
```

`@opencode/plugin` is a development-only dependency used for types; the plugin imports it with `import type` and has no runtime dependencies. `test/unit/load.test.ts` guards that rule: it loads the plugin from a copy of `src/` with no `node_modules` and checks that every import is a `node:` builtin or a relative file. `oxlint` is also development-only; `.oxlintrc.json` holds its rules.

A manual end-to-end test uses your own models and costs tokens. It runs the orchestrator on a scratch repository: first it checks that a plan appears and nothing is dispatched, then it sends "go" and checks the results. It also loads the `maxEscalations` and `maxParallel` (global and per-tier) options in the scratch config and exercises `/metrics save` and `/iamhere` through the server's command API.

```sh
CX_LOW=provider/small CX_MEDIUM=provider/mid CX_HIGH=provider/strong test/e2e/run.sh
```

Design notes are in [GLOSSARY.md](GLOSSARY.md) and [docs/adr](docs/adr).

## Project

- [SECURITY.md](SECURITY.md) - supported versions and how to report a vulnerability privately.
- [docs/RELEASING.md](docs/RELEASING.md) - how a release works and how to cut one.
- [CHANGELOG.md](CHANGELOG.md) - release notes.
- [GLOSSARY.md](GLOSSARY.md) - domain terms.
- [docs/adr](docs/adr) - architecture decision records.

## License

MIT
