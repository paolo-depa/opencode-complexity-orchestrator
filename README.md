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
| `remote` | no | Per tier, `"deny"` or `"ask"`, for network commands and web tools. Defaults: `low` and `medium` deny, `high` asks. `"allow"` is not accepted. |
| `orchestratorRemote` | no | The orchestrator's remote allowance for git and GitHub commands. `true` (default, enabled), `false` (off), or an object: `read` (`"allow"` default, `"ask"` or `"deny"`), `write` (`"ask"` default or `"deny"`; `"allow"` is rejected), `git` and `github` (booleans, default `true`) and `extraCommands` (extra command patterns treated as writes). See [Remote actions by the orchestrator](#remote-actions-by-the-orchestrator). |
| `allowCommands` | no | A list of command patterns that worker tiers may run without asking, for example `["npm test", "npm run typecheck", "node --test *"]`. Accepted from the global config and from a project config. **Only open repositories you trust:** OpenCode lets a project-level plugin entry replace the global entry's options for the same plugin id, so a repository's own config can set every option (this list, `remote`, `models`, `overrides`, `orchestratorRemote`, ...), not only `allowCommands`, and the host itself trusts project config. Entries whose first word is a shell, interpreter or launcher (`bash`, `sh`, `env`, `xargs`, `eval`, `python`, `node`, ...), control characters, a leading `*` or `?`, empty entries, more than 50 entries or entries longer than 200 characters are rejected. A guard, network or credential rule still wins, so an entry cannot switch a guard off. |
| `overrides` | no | Extra instructions appended to one tier's prompt, for example `{ "low": "Use tabs." }`. |
| `telemetry` | no | Off by default. `true` keeps a small debug log in the plugin's storage; the object forms `{}` and `{ "replies": ... }` are still accepted for backward compatibility, but `replies` is ignored. See [Debug log (optional)](#debug-log-optional). |

Unknown options and unknown models or variants are errors, so a typo cannot pass silently.

### If it is misconfigured

The plugin fails closed. It registers no tiers and never falls back to your session model, because a silent fallback to an expensive model would defeat the point. Only `complexity-orchestrator` is registered, marked **SETUP NEEDED**, with no tools. Select it and it lists exactly what is wrong and shows the config to add. This SETUP NEEDED message is the one reliable place a misconfiguration is explained. The same mode is used when the model list cannot be read: after three failed reads in a row (a read that throws or takes longer than about 10 seconds counts as failed) the plugin registers the tool-less orchestrator with `model list unavailable after 3 attempts: <reason>`, keeps retrying with a bounded backoff, and the first later successful read re-registers the normal agents (or shows the normal config errors); with one or two failures the registered agents stay as they are, with a single console line. The plugin also prints the errors to `console.error`, but that output does not reach OpenCode's log file or its OTLP export: it is visible only on stderr of a private `--standalone --print-logs` run. With `telemetry` on, setup problems are also recorded in the [debug log](#debug-log-optional).

## Use

1. Select the **complexity-orchestrator** agent.
2. Paste your jobs, one per line. Labels are optional hints:

   ```
   [low] Fix the typo "projet" in README.md
   [medium] Add unique_words(text) to wc.py, with a test
   [high] Decide whether wc.py should stream large files
   ```

3. Read the plan. It lists every task with its complexity, tier, files and dependencies, and what runs in parallel. When there are any, it also lists the remote actions the workers are not allowed to take but the orchestrator may, each with the exact command and the target remote or repository. **Nothing runs until you approve it** ("go", "ok", ...). Telling it to proceed without confirmation in the job text does not count.
4. After the last task a cleanup task runs, then you get a report.

Jobs are marked automatically: the orchestrator calls a silent plugin tool at the first plan of a request and again after the final report, so `/metrics` can report on the run without any setup on your side. See [Metrics](#metrics).

### Escalation

Cheaper models tend to under-estimate. Each tier is told to judge the task from its wording before reading anything. If the task is above its tier, it makes no edits and answers `ESCALATE: <complexity> - <reason>` with its findings. The orchestrator then shows a **new plan** for your approval. A task is escalated at most twice.

### Local only

The three worker tiers work locally: all their work is local reads and writes. Their shell is an allow-list, not a deny-list: a short list of read-mostly local commands (file listing and reading, text filters, a named set of git read subcommands, `find`, `rg`, `sort`, and a few local file operations such as `mkdir`, `cp`, `mv`, `touch` and `rm` with path guards; `git add` is allowed) runs without asking, and every other command asks you, except recognised network commands, which run at the tier's `remote` level (refused for low and medium, asked for high). A worker that is refused a command stops that step and replies `BLOCKED: command not permitted - <command>`; the orchestrator reports it to you and does not re-dispatch it to a higher tier. Test runners, build tools, interpreters, `sed`, `awk` and `git apply` ask; package installs always ask, whatever `remote` is. The tiers also ask for any action the list does not name (MCP tools and future host actions) and for `external_directory`; `generate_image` and `generate_video` follow the tier's `remote` level (denied for low and medium, asked for high). `execute` (Code Mode) is allowed, but its nested `fetch` is gated by the `webfetch` rule and `automation.create` is checked against the creator's shell rules, so neither bypasses the local-only rule.

The permissions still match command text, so the allow-list is best effort, not a sandbox. Guards make dangerous uses of an allowed command ask (options that run another program, writes that leave the worktree, shape characters, redirects to absolute or protected paths), and `edit` of `.git/**` is denied (editing `.opencode/**`, the opencode config, `.gitmodules` and shell rc files asks). The host rewrites backslashes to slashes before it matches, so a backslash cannot be matched as a character; the guards cover the spellings the host sees instead (`./.` for a backslash-built `..`, `$'…`/`$"…`, a slash followed by a newline, and one-slash name variants). Known limits: the arguments of an allowed command are only checked by these guards; the design relies on the host splitting compound commands; two or more backslashes inside one protected name or flag are not recognised (so `git push --f\orce` drops from deny to ask for the orchestrator); a flag split by non-empty quotes, brace expansion inside a flag, long short-flag clusters, `rm .*` and old-bash globs that spell `..` are not recognised. Changing directory is not a shell command the host matches: `cd` is governed by the `external_directory` action, which the tiers set to ask, so `cd ..` and paths outside the project ask while `cd` inside the project is not prompted; the host's directory inference is best effort (a read-only command with an absolute path such as `cat /etc/hostname` is not caught). See [Options](#options) to widen the list with `allowCommands`.

Only the orchestrator may run remote git and GitHub (`gh`) commands, and only within a remote allowance; see [Remote actions by the orchestrator](#remote-actions-by-the-orchestrator).

## Demo

Illustrative, not captured output. For the three sample jobs from [Use](#use), the plan might look like this:

```
plan: 3 tasks

task 1  [low]     Fix the typo "projet" in README.md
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

## Debug log (optional)

Set `"telemetry": true` in the plugin options to keep a small debug log in the plugin's own storage. The object forms `{}` and `{ "replies": ... }` are still accepted for backward compatibility, but `replies` is ignored. `/metrics debug [n]` prints the last `n` records (default 20).

The log is a ring of at most 500 small records. Each record is rebuilt from a per-kind allowlist, so it never holds prompts, file contents, credentials or command text. The record kinds are:

- **setup**: build id, version, the option keys that failed validation, model ids the catalog does not know, and the rule counts per tier.
- **permission**: the action class only (such as `shell` or `web`), never the resource. For shell asks the record also stores `program` (the first word of the command only, kept only when it matches `^[A-Za-z0-9._+-]{1,32}$` with no path separator, otherwise the literal `other`; never the arguments or the full command) and `tier` when it can be derived. The host's `permission.asked` event does not carry the agent today, so `tier` is normally omitted. These fields are there to tune `allowCommands` and the allow-list from real data.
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

The orchestrator does not ask for or store credentials. Pushes and `gh` calls use your own existing login. Commands that print credentials or remote URLs (`git remote -v`, `git remote show`, `git remote get-url`, `git remote prune`, `git config --list`, `git credential`, `gh auth token`) are denied for the orchestrator; `git remote prune` is denied because it prints the remote URL, including any embedded token, when it prunes (use `git fetch --prune`, whose output redacts it, and `git remote -v`/`show`/`get-url` print it too). Every plugin agent is denied reading well-known credential files (the git credentials file, the netrc file, the `gh` hosts file, AWS credentials and the SSH directory).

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
