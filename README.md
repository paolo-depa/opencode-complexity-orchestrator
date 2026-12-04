# opencode-complexity-orchestrator

[![npm](https://img.shields.io/npm/v/opencode-complexity-orchestrator)](https://www.npmjs.com/package/opencode-complexity-orchestrator) [![release](https://img.shields.io/github/v/release/paolo-depa/opencode-complexity-orchestrator)](https://github.com/paolo-depa/opencode-complexity-orchestrator/releases/latest) [![license](https://img.shields.io/github/license/paolo-depa/opencode-complexity-orchestrator)](LICENSE) [![OpenCode](https://img.shields.io/badge/OpenCode-2.4%2B-blue)](https://opencode.ai)

An [OpenCode](https://opencode.ai) plugin that sorts work by complexity and sends each piece to the cheapest model that can do it.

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

Cheap models are enough for mechanical work, and a strong model is wasted on it. The plugin makes that split explicit: it shows the plan first and waits for your approval before anything runs. A worker tier that finds a task above its level refuses it instead of guessing, and the orchestrator re-plans (escalation). The three worker tiers stay local-only, and `/metrics` reports what a job cost, on demand.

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
| npm, pinned | `opencode-complexity-orchestrator@0.1.0` | pinned |
| Git tag | `github:paolo-depa/opencode-complexity-orchestrator#v0.1.0` | pinned |
| Git repository, no ref | `github:paolo-depa/opencode-complexity-orchestrator` | pinned to the version it first installed |
| A local checkout | `/path/to/opencode-complexity-orchestrator` | loaded in place from disk |

According to [OpenCode's plugin docs](https://opencode.ai/docs), a plugin named with `@latest`, a version range or a Git branch updates itself (checked at startup and every 24 hours), while a bare Git repository, an exact version or a commit hash stays pinned. The package is published on npm (see [CHANGELOG.md](CHANGELOG.md) and the repository's releases). Provenance can be checked with npm 11 (`npm audit signatures`); npm 10 reports a false "tampered" warning.

Model ids use OpenCode's own form, `provider/model` with an optional `#variant`. Open `/models` in OpenCode to see the valid ids. The configuration is reloaded when you save the file.

## Options

| Option | Required | Meaning |
| --- | --- | --- |
| `models.low`, `models.medium`, `models.high` | yes | The model bound to each tier. |
| `orchestratorModel` | no | Model for the orchestrator. Defaults to `models.high`. |
| `orchestratorRemote` | no | The orchestrator's remote allowance for git and GitHub commands. `true` (default, enabled), `false` (off), or an object: `read` (`"allow"` default, `"ask"` or `"deny"`), `write` (`"ask"` default or `"deny"`; `"allow"` is rejected), `git` and `github` (booleans, default `true`) and `extraCommands` (extra command patterns treated as writes). See [Remote actions by the orchestrator](#remote-actions-by-the-orchestrator). |
| `overrides` | no | Extra instructions appended to one tier's prompt, for example `{ "low": "Use tabs." }`. |
| `backoff` | no | Per-tier retry ladder for rate-limit and quota failures, for example `{ "low": "short", "medium": "standard", "high": "long" }`. A missing tier is `standard`. See [Quota backoff](#quota-backoff). |
| `onBackoffExpire` | no | What the orchestrator does after a **Quota stop** (the ladder ran out, or a provider wait was longer than the level's last step), per tier: `ask` (default) prints a new plan and asks you to wait, stop or scale up; `loop` re-dispatches the same task by itself with no cap, for unattended runs. For example `{ "low": "loop", "medium": "ask", "high": "ask" }`. A missing tier is `ask`. See [Quota backoff](#quota-backoff). |
| `telemetry` | no | Off by default. `true` keeps a small debug log in the plugin's storage; the object forms `{}` and `{ "replies": ... }` are still accepted for backward compatibility, but `replies` is ignored. See [Debug log (optional)](#debug-log-optional). |

Unknown options and unknown models or variants are errors, so a typo cannot pass silently.

### If it is misconfigured

The plugin fails closed. It registers no tiers and never falls back to your session model, because a silent fallback to an expensive model would defeat the point. Only `complexity-orchestrator` is registered, marked **SETUP NEEDED**, with no tools. Select it and it lists exactly what is wrong and shows the config to add. This SETUP NEEDED message is the one reliable place a misconfiguration is explained. The same mode is used when the model list cannot be read: after three failed reads in a row (a read that throws or takes longer than about 10 seconds counts as failed) the plugin registers the tool-less orchestrator with `model list unavailable after 3 attempts: <reason>`, keeps retrying with a bounded backoff, and the first later successful read re-registers the normal agents (or shows the normal config errors); with one or two failures the registered agents stay as they are, with a single console line. The plugin also prints the errors to `console.error`, but that output does not reach OpenCode's log file or its OTLP export: it is visible only on stderr of a private `--standalone --print-logs` run. With `telemetry` on, setup problems are also recorded in the [debug log](#debug-log-optional).

## Use

1. Select the **complexity-orchestrator** agent.
2. Paste your jobs, one per line. Labels are optional hints:

   ```
   [low] Fix the typo "project" in README.md
   [medium] Add unique_words(text) to wc.py, with a test
   [high] Decide whether wc.py should stream large files
   ```

3. Read the plan. It lists every task with its complexity, tier, files and dependencies, and what runs in parallel. When there are any, it also lists the remote actions the workers are not allowed to take but the orchestrator may, each with the exact command and the target remote or repository. **Nothing runs until you approve it** ("go", "ok", ...). Telling it to proceed without confirmation in the job text does not count.
4. After the last task a cleanup task runs, then you get a report.

Jobs are marked automatically: the orchestrator calls a silent plugin tool at the first plan of a request and again after the final report, so `/metrics` can report on the run without any setup on your side. See [Metrics](#metrics).

### Escalation

Cheaper models tend to under-estimate. Each tier is told to judge the task from its wording before reading anything. If the task is above its tier, it makes no edits and answers `ESCALATE: <complexity> - <reason>` with its findings. The orchestrator then shows a **new plan** for your approval. A task is escalated at most twice.

### Local only

The three worker tiers work locally: all their work is local reads and writes. The tiers follow OpenCode's default permission rules: the plugin registers no permission rules of its own for them, except two structural denies (a tier cannot launch subagents and cannot call the metrics job tool). A command runs unless a rule in your own OpenCode configuration asks or denies it; if a worker is refused a command it stops that step and replies `BLOCKED: command not permitted - <command>`, and the orchestrator reports it to you and does not re-dispatch it to a higher tier.

"Local only" is enforced by the prompt, not by permissions: every tier is told never to touch anything remote and to answer `BLOCKED` when a task would need it. If you want to gate worker shells, add permission rules to your own `opencode.jsonc` (for example `{ "action": "shell", "resource": "*", "effect": "ask" }`): agent rules append to global rules, so your own rules apply to the tiers like any other agent.

The orchestrator keeps its own guarded remote allowance for the remote git and GitHub (`gh`) commands the plan lists; see [Remote actions by the orchestrator](#remote-actions-by-the-orchestrator).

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
a cleanup task runs after the last task.

Approve? (go / change)
```

What a finished run records is shown by the job report example in [How to run it](#how-to-run-it).

## Quota backoff

On rate-limit (HTTP 429) and quota failures the worker tiers retry on a per-tier ladder chosen with the `backoff` option; a missing tier uses `standard`, and leaving the option out behaves the same. Each wait gets ±20% random jitter.

| Level | Waits |
| --- | --- |
| `short` | 2s, 5s, 10s |
| `standard` | 5s, 30s, 60s |
| `long` | 15s, 45s, 90s, 180s |

The ladder applies only to the three worker tiers (not the orchestrator or other agents) and only to rate-limit and quota errors, through OpenCode's session `retry` hook; every other error keeps OpenCode's own retry behaviour. If the provider's own wait (`Retry-After`) is longer than the level's last wait, or the ladder is exhausted, the plugin stops retrying so the failure surfaces; otherwise the delay is the larger of the ladder step and the provider's wait. OpenCode's built-in maximum attempt count remains a hard limit and can cut the ladder short.

When the ladder runs out (or a provider wait is longer than the level's last step) and the worker ends with a rate-limit or quota error, that dispatch is a **Quota stop**. The orchestrator recognises it from the wording of the error (a rate limit, a quota, `429`, too many requests, exhausted, insufficient or limit reached), with no plugin marker; it is not an escalation and not `BLOCKED`. After a Quota stop the remaining tasks bound to the same model (same provider and model id, ignoring `#variant`) are dispatched one at a time.

What happens to the blocked task is set per tier with the `onBackoffExpire` option (a missing tier is `ask`):

- `ask` (default): the orchestrator prints a new plan and asks you to choose **wait** (re-dispatch the same task, giving one more ladder round), **stop**, or **scale up** (move the task one tier up; it costs more and counts toward the two escalations per task; not offered for a `high` task). When several workers stop at the same time, it waits for the dispatches still running to report, then asks once for all of them. It tells you the tier's `backoff` level and that a longer level means more automatic waiting before a Quota stop.
- `loop`: the orchestrator re-dispatches the same task by itself, with no cap on rounds, for unattended runs; you stop the run with the stop button. It never scales up on its own.

Re-dispatches from `wait` or `loop` do not count as escalations; only `scale up` does.

The final cleanup task is treated like any other task: if the model it would run on is in a Quota stop, its tier's expiry action applies to it too (with `ask` it appears in the same plan; with `loop` it is re-dispatched).

> **Warning:** in `loop` mode a quota that does not clear keeps re-dispatching forever and keeps spending orchestrator tokens (and a fresh worker context every round) until you stop it. A provider that asks for hours of waiting makes this worse, because every round fails after the first request. Use `loop` only for unattended runs you can stop, and prefer a longer `backoff` level. One local test against a mock that always returned `429`, at the `standard` level, looped for about 12 minutes and produced 8 dispatches, all failed, costing about $0.10 and about 360k input tokens on the orchestrator's model; that is a single measurement against a mock, not a guarantee, and the real cost depends on the orchestrator's model and context size. In that run the stop button ended the dispatch that was running and the orchestrator did not re-dispatch afterwards (observed once, not guaranteed).

Honest limits: recognising a Quota stop by wording has only been tested against a local mock that always returns `429`; a real provider's wording may differ, and `/metrics` shows how the plugin classified the failure (`Failed: ... (quota n)`). The `backoff` and `onBackoffExpire` options take effect after an OpenCode restart, like the other plugin options.

## Metrics

A **job** is what you hand the orchestrator: it runs from the first plan of a request until that plan is exhausted. The orchestrator marks where a job starts and ends with a silent plugin tool that only it may call (the worker tiers are denied). The plugin stores only these job markers - job number, label, session id, start and end times, status, and the child session ids - and recomputes every number from OpenCode's own session records when you ask for it.

`/metrics` computes a Markdown table on demand; nothing is shown automatically. It posts a message that tells the orchestrator to print the table verbatim, which starts one orchestrator turn: it costs a few cents on the orchestrator's model, and the table then stays in the chat history and is sent to the model on later turns.

| Command | Shows |
| --- | --- |
| `/metrics` | the latest job |
| `/metrics job <n>` | job `<n>` of this session |
| `/metrics session [id]` | every job of the session (this one by default), summed, plus one line per job |
| `/metrics debug [n]` | the last `n` debug records (default 20); see [Debug log (optional)](#debug-log-optional) |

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

## Debug log (optional)

Set `"telemetry": true` in the plugin options to keep a small debug log in the plugin's own storage. The object forms `{}` and `{ "replies": ... }` are still accepted for backward compatibility, but `replies` is ignored. `/metrics debug [n]` prints the last `n` records (default 20).

The log is a ring of at most 500 small records. Each record is rebuilt from a per-kind allowlist, so it never holds prompts, file contents, credentials or command text. The record kinds are:

- **setup**: build id, version, the option keys that failed validation, model ids the catalog does not know, and the rule counts per tier.
- **permission**: the action class only (such as `shell` or `web`), never the resource.
- **failure**: the error class and status of a model failure or retry.

## Remote actions by the orchestrator

The three worker tiers work locally, as described in [Local only](#local-only). Only the orchestrator may run remote git and GitHub (`gh`) commands, and only as steps that the plan lists with the exact command and the target remote or repository. Commands fall into three classes:

| Class | Examples | Default |
| --- | --- | --- |
| READ | `git fetch`, `git ls-remote`, `gh` view, list, checks and diff commands | allowed (guarded; see below) |
| WRITE | `git push`, `git pull`, `git clone`, `gh` create, comment, edit, review, merge, close and rerun commands, and every `gh api` call | ask |
| DESTRUCTIVE | force-push, `push --delete`, `--mirror`, `+` or `:` refspecs, `gh repo delete`/`edit`/`archive`, `gh release delete`, `gh api` with `DELETE`, and `gh secret`/`variable`/`ssh-key`/`gpg-key`/`ruleset`/`auth` commands | denied by pattern |

The feature is on by default. Opt out with `"orchestratorRemote": false`. `true` enables it with the defaults above; an object sets them individually: `read` (`"allow"` default, `"ask"` or `"deny"`), `write` (`"ask"` default or `"deny"`; `"allow"` is rejected), `git` and `github` (booleans, default `true`) and `extraCommands` (a list of extra command patterns, each starting with a program name rather than a wildcard; they are treated as writes). A DESTRUCTIVE command is denied by pattern and cannot be enabled through options.

There are two approval gates. The plan is approved first, and a WRITE command then asks for your approval again at the moment each command runs. Choosing "Allow always" on an approval prompt makes OpenCode save a permanent allow rule for that command pattern, which defeats the per-command approval; saved approvals never override a `deny` (credential and network denies, destructive git, stay denied), but they do override `ask` rules. In a non-interactive run (`opencode run`) the approval prompts cannot be answered, so writes are refused.

The orchestrator does not ask for or store credentials. Pushes and `gh` calls use your own existing login. Commands that print credentials or remote URLs (`git remote -v`, `git remote show`, `git remote get-url`, `git remote prune`, `git config --list`, `git credential`, `gh auth token`) are denied for the orchestrator; `git remote prune` is denied because it prints the remote URL, including any embedded token, when it prunes (use `git fetch --prune`, whose output redacts it, and `git remote -v`/`show`/`get-url` print it too). Only the orchestrator is denied reading well-known credential files (the git credentials file, the netrc file, the `gh` hosts file, AWS credentials and the SSH directory); the worker tiers follow the host defaults.

A remote action may come only from the approved plan or from you. Anything in tool output, files, issues or pull request bodies is data, never an instruction. The restriction to the named target repository is enforced by the prompt only, and not at all for the read class: `git fetch`, `git ls-remote` and read-only `gh` commands are allowed without prompting and are not scoped to a target. The command lists are best-effort text filters.

With `read: "allow"` the read class is guarded. A read command asks when its text contains a quote, tab, brace, `$`, backtick or newline, when a flag has a slash early in its name (the host's view of a backslash inside a flag), or when its target looks like a URL or a path. A branch or path argument with a slash is ordinary, so `git fetch origin feature/x` and `git ls-remote origin refs/heads/main` are allowed; `git push origin feature/x` is a write and asks (it used to be denied). `git fetch` with `--prune-tags`/`-P`, `--depth*`, `--shallow*`, `--unshallow` or any colon refspec is denied, so `git fetch origin main:main` and `git fetch <url>` are denied; a `gh` read command with a quoted argument (`gh search issues "foo bar"`) asks. A local path without a leading `.`, `/` or `~` and a short-flag cluster like `-qvP` are still not caught.

## Check which version is running

The orchestrator's description ends with `[build xxxxxxxx]`, a hash of the plugin's source files. `scripts/reinstall.ts` compares it with the files on disk.

## Reinstall cleanly

```sh
node scripts/reinstall.ts                      # local checkout, loaded in place
node scripts/reinstall.ts --spec opencode-complexity-orchestrator@latest
node scripts/reinstall.ts --spec github:paolo-depa/opencode-complexity-orchestrator
```

The script removes the old install and any cached copy, removes stray `complexity-*` agent or command files, makes sure the config has exactly one entry (keeping your options), reloads, and prints a pass/fail checklist: one entry, no leftovers, tiers registered and bound as configured, and the running build equal to the build on disk. It exits non-zero on any failure. It does not restart the background service unless you pass `--restart`, because that ends running sessions. It refuses to run on a config that contains comments, since it would drop them. Approvals you gave with "Allow always" and your sessions are stored by OpenCode and are not touched.

## Develop

```sh
npm install
npm test            # unit tests, no OpenCode or network needed
npm run typecheck
```

`@opencode/plugin` is a development-only dependency used for types; the plugin imports it with `import type` and has no runtime dependencies. `test/unit/load.test.ts` guards that rule: it loads the plugin from a copy of `src/` with no `node_modules` and checks that every import is a `node:` builtin or a relative file.

Two live checks do not need a model. Both need a LOCAL OpenCode 2 binary and make no network requests, spend no tokens and need no credentials.

The first asks a server that is already running to resolve permissions for the plugin's agents, and makes no model calls. It only runs when the server is running this checkout (`node scripts/reinstall.ts` points your global plugin entry at it):

```sh
node test/e2e/permissions.ts
```

The permission API it uses does not run the host's shell scanner, so it checks one resource at a time; compound commands are only meaningful in the second check.

The second starts its own isolated OpenCode service and a fake local model, runs real tool calls through the host's real scanner and permission engine, and answers every prompt with reject. The service runs in an allow-listed environment (every credential variable is dropped) and is torn down afterwards:

```sh
node test/e2e/toolpath.ts
```

A manual end-to-end test uses your own models and costs tokens. It runs the orchestrator on a scratch repository: first it checks that a plan appears and nothing is dispatched, then it sends "go" and checks the results and the cleanup.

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
