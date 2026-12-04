import type { OrchestratorRemote } from "./config.ts"
import type { Rule } from "./permissions.ts"
import { SHAPE_FRAGMENTS, shapeGuards, slashVariants } from "./shellShape.ts"

/*
 * Remote allowance for the orchestrator (never for the three worker tiers).
 *
 * The orchestrator's shell stays DENIED BY DEFAULT: the first shell rule is `shell * deny`, and
 * only an allowlist of patterns is opened on top of it. OpenCode V2 evaluates rules in order, the
 * LAST matching rule wins, and no match means "ask". A shell pattern ending in ` *` also matches
 * the command without arguments. For compound commands each sub-command is checked on its own and
 * any deny denies the whole command. So the order of the rules below is the whole design:
 *
 *   1. `shell * deny`                       the broad deny (everything not listed below)
 *   2. READ allowlist                       effect = remote.read   (fetch, ls-remote, gh view/list ...)
 *   3. READ guards                          effect = "ask", ONLY while remote.read is "allow": a read
 *                                           command with a shape fragment (quote, tab, brace, `$`,
 *                                           backtick, newline ...), a flag with a slash early in its
 *                                           name (the host's view of a backslash) or a URL/path target
 *   4. WRITE rules                          effect = remote.write  ("ask" or "deny", never "allow")
 *   5. `gh api *`                           write class, always (a raw API call can do anything)
 *   6. extraCommands                        write class, one pattern per configured entry
 *   7. DESTRUCTIVE denies                   force/delete/mirror/prune push, destructive gh commands,
 *                                           and the fetches that can overwrite/delete local refs
 *   8. OPTION-EXECUTION denies              git options that run commands or inject config
 *   9. redirection deny                     any `>` (see "Over-blocking")
 *  10. CREDENTIAL denies (b)                commands that print remote URLs / settings
 *  11. CREDENTIAL denies (a)                any mention of a well-known credential file
 *
 * Rules 7 to 11 come after every allow/ask rule, so they win, and no option can change them: they
 * are emitted even when git and github are both false and whatever remote.read/write are. Rule 3
 * is not emitted for read "ask" or "deny" (it would be redundant, or would turn a deny into an
 * ask); it sits before rule 4 so that a later write/extraCommands rule or deny still wins.
 *
 * READ guards (rule 3) exist because the host matches the RAW command text: `git fetch . "--upload-pack=x"`,
 * a tab before the flag, or brace expansion (`{--upload-pack=x,}`) hide an option from every
 * deny below, and `git fetch *` would still allow the command. A read command that contains such
 * a fragment therefore asks. A read command whose target looks like a URL or a path (`://`, `@`,
 * `file:`, or a word starting with `.`, `/` or `~`) asks too: the read class is meant for
 * configured remote names, and an arbitrary URL is an exfiltration channel while a local path
 * makes git execute `--upload-pack`. Plain `git fetch`, `git fetch origin [branch]` and
 * `git ls-remote origin` stay allowed. Quoted arguments of gh read commands (`gh search issues
 * "foo bar"`) ask for the same reason; that is an accepted cost.
 *
 * The git patterns are only emitted when remote.git is true, the gh patterns only when
 * remote.github is true. extraCommands are independent of both.
 *
 * THE BACKSLASH LIMIT. The host rewrites every backslash to a slash in the pattern and in the
 * command before matching (verified live), so a pattern can not match a backslash: there is no
 * backslash fragment, and a slash in a branch or ref name (`git fetch origin feature/x`) is
 * ordinary. Bash still reads a backslash as a quote (`--u\pload-pack` is `--upload-pack`), but
 * the host sees `--u/pload-pack`, which no flag deny matches. Hence the read class asks for a
 * flag token that has a slash within its first characters (`-` then up to six characters then
 * `/`; `?` also matches a space, so a short flag followed by a slashed value may ask too, an
 * accepted cost). A write-class command with such a spelling still asks (or denies, write:deny):
 * only the "destructive" deny degrades to an ask. Credential names carry the one-slash spellings
 * (see credentialShellRules). Two or more backslashes inside one flag or name are not recognised.
 *
 * This is a BEST-EFFORT filter over command TEXT, not a sandbox. The write class defaults to
 * "ask", so a human sees every command that changes remote state; the denies are defence in depth
 * that stop a careless approval from being fatal. Known limitations:
 *
 *  - Patterns only see text. Quoting that splits a word (`gh api -X DE""LETE`), variable
 *    expansion, aliases, shell functions and similar tricks are not understood. For `git push`
 *    any quote, `$`, backtick or `{` makes the command deny (fail closed); for the other
 *    commands this is NOT done because quotes are normal there (`--body "..."`).
 *  - `?` matches a space too, so patterns cannot say "one flag letter". Combined short flags are
 *    therefore covered only for two-letter clusters whose other letter is one of u n v q 4 6
 *    (`-uf`, `-fu`, `-vd`, ...). A longer cluster such as `git push -uvf` is NOT caught by the
 *    deny; it is still a write-class command, so it asks (or denies when write is "deny").
 *    The same applies to `-c` clusters (`-qc x=y`) outside that letter set.
 *  - Long options may be abbreviated in git (`--forc` is ambiguous but `--for` is not rejected
 *    by every command). The denies use the shortest unambiguous prefixes (`--for*`, `--de*`,
 *    `--m*`, `--pru*`, `--upl*`, `--rece*`, `--ex*`, `--co*`, `--te*`). This over-blocks a few
 *    harmless options that share the prefix (see "Over-blocking").
 *  - Only the literal prefixes below are allowed, so git global options before the subcommand
 *    (`git -C dir fetch`, `git -c x=y fetch`), environment prefixes (`GH_HOST=x gh ...`) and
 *    gh/git aliases all fall to the broad deny. This is intended (fail closed), and it means the
 *    option-execution denies only matter when extraCommands opens something broad such as
 *    `git *`. Even then `git -C dir config ...` is caught only by the `git * config *` rule.
 *  - `gh api` can still do harm through POST/PUT/PATCH (change visibility, transfer a repository,
 *    GraphQL mutations other than delete*). Those stay write class: they ask. Only DELETE (any
 *    case, found anywhere in a `gh api` command, which also catches `deleteRepository` mutations)
 *    is denied.
 *  - Ask-class commands can read local files and send them to the remote (`--body-file`,
 *    `gh api -F x=@file`, `--input`). Only the credential files in rule 10 are blocked; `.env`
 *    and other files are not. The approval prompt is the guard.
 *  - Input redirection (`<`), process substitution and here-documents are not denied.
 *  - If remote.write is "ask" and the user approves a command, that is the user's decision.
 *  - extraCommands patterns are used verbatim: `glab mr list` matches only that exact text, so
 *    write `glab mr list *` to allow arguments. A broad entry (`git *`, `gh *`) makes every such
 *    command ask; rules 6 to 10 still apply to it, but the denylist stays best-effort.
 *
 * Over-blocking accepted on purpose (a pattern that denies a few legitimate commands beats one
 * that lets a dangerous one through):
 *  - `git status`, `git log`, `git diff`, `ls`, ... are not allowlisted, so they deny. The
 *    orchestrator never edits or inspects the tree itself; workers do that.
 *  - ANY `>` in an allowlisted command denies (`2>&1`, `--jq '.n > 3'`, `-> ` in a PR body). It
 *    is the only way to stop `gh pr view 3 > AGENTS.md` from bypassing the orchestrator's edit
 *    deny. Reword the text or avoid redirections.
 *  - `git push` with a quote, `$`, backtick or `{` anywhere denies (not a backslash: see above).
 *  - `git fetch`, `git ls-remote` and the allowed gh read commands with a quote, tab, backslash,
 *    `$`, backtick, brace, `<(`, `>(`, `$'`, `$"` or newline ask (read guards above). The host does not scan
 *    `eval`, here-documents or `bash -c`, which are not allowlisted at all.
 *  - `git push --follow-tags` ASKS (it is not a force push); `-?f` style clusters are enumerated
 *    rather than wildcarded precisely so that `--follow-tags` is not caught.
 *  - `git fetch|pull` with `-f`, `--for*` or a `+refspec` denies (forced overwrite of local refs).
 *  - `git fetch` with `--prune-tags`/`-P`, `--depth*`/`--deepen*`, `--shallow-*`, `--unshallow` or
 *    ANY `:` in the command denies. Plain `git fetch --prune` is ALLOWED: with the default
 *    refspec it only deletes local remote-tracking refs. That is NOT true in general (confirmed
 *    by probe): with a refspec such as `refs/heads/*:refs/heads/*`, `--prune` deletes local
 *    branches that are missing on the remote, and `--prune-tags` deletes local tags. A colon
 *    refspec is what makes the first possible, hence the colon deny. A `:` also appears in URLs
 *    and `host:path` targets, so `git fetch https://x/y.git` denies (not just asks); the same
 *    URL given to `git ls-remote` only asks. Short-flag clusters are covered for `-?P` with one
 *    of a f k p t u n q v 4 6 before the P; a longer cluster (`-qvP`) is not, and then only the
 *    colon deny and the flag-less default protect the tags.
 *  - A local path given WITHOUT a leading `.`, `/` or `~` (`git fetch sub/dir`) cannot be told
 *    from a remote name by a pattern and is allowed: it is a limit of the text filter.
 *  - git options starting with `--co`, `--ex`, `--te`, `--upl`, `--rece`: e.g. `git pull --commit`
 *    and `git clone --template` deny. A token starting with `-c` denies.
 *  - A branch or remote named like a denied flag token (`git push origin +x`, `:x`) denies.
 *  - `git remote prune` denies: it prints the remote URL, with any embedded token, when it
 *    prunes (verified live). `git fetch --prune` is the replacement and redacts the URL.
 *  - `git remote *-v*` style: `-v`/`--verbose` as a separate token denies; a remote literally
 *    named `show`, `get-url` or a branch named `config` denies in the `git * ...` rules.
 *  - `gh api` with the text "delete" in any case anywhere (even in a body) denies.
 *  - Credential file names match anywhere in the text: `*.ssh*`, `*.netrc*`, `*id_rsa*` ... also
 *    deny harmless mentions (and apply to the orchestrator, which adds credentialShellRules()).
 */

type Effect = Rule["effect"]

function shell(resource: string, effect: Effect): Rule {
  return { action: "shell", resource, effect }
}

/** `<prefix> <flag>*` and `<prefix> * <flag>*`: the flag at the start of any later argument. */
function tokenPatterns(prefix: string, flags: readonly string[]): string[] {
  return flags.flatMap((flag) => [`${prefix} ${flag}*`, `${prefix} * ${flag}*`])
}

/** Two-letter short-flag clusters ending in `letter`: `-uf`, `-nf`, ... (see the limitations above). */
const CLUSTER_LETTERS = ["u", "n", "v", "q", "4", "6"] as const
function clusters(letter: string): string[] {
  return CLUSTER_LETTERS.map((other) => `-${other}${letter}`)
}

/** Every upper/lower case spelling of a word: "delete" -> 64 spellings. */
function caseVariants(word: string): string[] {
  const variants: string[] = []
  for (let mask = 0; mask < 1 << word.length; mask++) {
    variants.push([...word].map((char, index) => (mask & (1 << index) ? char.toUpperCase() : char)).join(""))
  }
  return variants
}

/** `gh <group> <verb>` for each verb. A trailing ` *` also matches the bare command. */
function gh(group: string, verbs: readonly string[]): string[] {
  return verbs.map((verb) => `gh ${group} ${verb} *`)
}

const GIT_READ = ["git fetch *", "git ls-remote *"]

const GH_READ = [
  ...gh("pr", ["list", "view", "checks", "diff", "status"]),
  ...gh("issue", ["list", "view", "status"]),
  ...gh("run", ["list", "view", "watch"]),
  ...gh("release", ["list", "view"]),
  ...gh("repo", ["view"]),
  ...gh("workflow", ["list", "view"]),
  ...gh("label", ["list"]),
  "gh search *",
  "gh status *",
]

/**
 * Shape fragments that make a read command ask. SHAPE_FRAGMENTS only lists the empty quote pair, but
 * these commands have no use for any quote, `$`, brace or line break, and a quoted flag
 * (`"--upload-pack=x"`) is exactly what hides it from the denies (finding F-01).
 */
const READ_SHAPE_FRAGMENTS: readonly string[] = [...SHAPE_FRAGMENTS, '"', "'", "$", "{", "}", "\n", "\r"]

/**
 * The host's view of a backslash inside a flag: `--u\pload-pack` reaches the patterns as
 * `--u/pload-pack`, which no `--upl*` deny matches. A word that starts with `-` and has a slash
 * within its first seven characters asks (also a bare `-` then slash: `-\c`). Flags in the denies
 * are recognised by prefixes of at most eight characters, so a slash further in leaves the prefix intact.
 */
function slashFlagGuards(scopes: readonly string[]): Rule[] {
  const patterns: string[] = []
  for (const scope of scopes) {
    for (let gap = 0; gap <= 6; gap++) patterns.push(`${scope} -${"?".repeat(gap)}/*`, `${scope} * -${"?".repeat(gap)}/*`)
  }
  return patterns.map((pattern) => shell(pattern, "ask"))
}

/** `git fetch *` -> `git fetch`: the literal prefix a guard is scoped to. */
function scopesOf(patterns: readonly string[]): string[] {
  return patterns.map((pattern) => pattern.replace(/ \*$/, ""))
}

/**
 * A positional that is a URL or a path, not a configured remote name: `://`, `@` (user@host), `file:`,
 * or a word starting with `.`, `/` or `~`. They ask (rule 3).
 */
const GIT_READ_TARGETS = ["git fetch", "git ls-remote"].flatMap((prefix) => [
  `${prefix} *://*`,
  `${prefix} *@*`,
  `${prefix} *file:*`,
  ...tokenPatterns(prefix, [".", "/", "~"]),
])

const GIT_WRITE = [
  "git push *",
  "git pull *",
  "git clone *",
  // not "prune": that one is denied below (CREDENTIAL_COMMANDS)
  ...["add", "set-url", "remove", "rename"].map((verb) => `git remote ${verb} *`),
]

const GH_WRITE = [
  ...gh("pr", ["create", "comment", "edit", "review", "merge", "close", "reopen", "ready", "checkout"]),
  ...gh("issue", ["create", "comment", "edit", "close", "reopen", "lock", "unlock", "pin", "unpin"]),
  ...gh("release", ["create", "upload", "edit"]),
  ...gh("run", ["rerun", "cancel"]),
  ...gh("workflow", ["run", "enable", "disable"]),
  ...gh("label", ["create", "edit"]),
  ...gh("repo", ["create", "fork", "clone", "sync"]),
]

/** gh groups whose every subcommand is denied. `ext`, `extensions` and `cs` are gh's own aliases. */
const GH_DENIED_GROUPS = ["secret", "variable", "ssh-key", "gpg-key", "ruleset", "auth", "config", "extension", "extensions", "ext", "alias", "codespace", "cs"]

const GH_DESTRUCTIVE = [
  ...gh("repo", ["delete", "edit", "archive", "unarchive", "rename"]),
  ...gh("release", ["delete", "delete-asset"]),
  ...gh("issue", ["delete"]),
  ...gh("label", ["delete"]),
  ...gh("run", ["delete"]),
  ...gh("cache", ["delete"]),
  ...gh("gist", ["delete"]),
  ...GH_DENIED_GROUPS.map((group) => `gh ${group} *`),
  // DELETE method in any spelling and case (`-X DELETE`, `-XDELETE`, `--method=delete`, ...).
  // It is matched as a bare word anywhere in the command, which also catches GraphQL
  // `deleteRepository`-style mutations.
  ...caseVariants("delete").map((word) => `gh api *${word}*`),
]

/**
 * git push: force (`--force`, `-f`, `--force-with-lease[=..]`, `--force-if-includes`, `-fu`, `-uf`),
 * `--delete`/`-d`, `--mirror`, `--prune`, and refspecs starting with `+` (forced) or `:` (delete).
 */
const GIT_PUSH_DESTRUCTIVE = tokenPatterns("git push", ["-f", "-d", "--for", "--de", "--m", "--pru", ...clusters("f"), ...clusters("d"), "+", ":"])

/**
 * Metacharacters that could hide a flag or refspec from the patterns above (fail closed). Not the
 * backslash: the host sees it as a slash, which every branch name (`feature/x`) contains.
 */
const GIT_PUSH_OBFUSCATION = ["\"", "'", "$", "`", "{"].map((char) => `git push *${char}*`)

/** Forced overwrite of local refs through fetch/pull: the same flags and `+refspec` deny. */
const GIT_FETCH_PULL_FORCE = ["fetch", "pull"].flatMap((command) => tokenPatterns(`git ${command}`, ["-f", "--for", "+"]))

/**
 * Fetches that can overwrite or delete local refs or history. A `:` means a refspec (or a URL, see the
 * header): `refs/heads/*:refs/heads/*` makes --prune delete local branches. `--prune-` is
 * `--prune-tags`; `--dep`/`--dee` are `--depth`/`--deepen`; `--sh` is `--shallow-*`; `--un` is
 * `--unshallow`.
 */
const GIT_FETCH_LOCAL_DAMAGE = [
  ...tokenPatterns("git fetch", ["--prune-", "--dep", "--dee", "--sh", "--un", "-P", ...["a", "f", "k", "p", "t", ...CLUSTER_LETTERS].map((other) => `-${other}P`)]),
  "git fetch *:*",
]

/** git options that run arbitrary commands or inject configuration. */
const GIT_OPTION_EXECUTION = [
  ...tokenPatterns("git", ["--upl", "--rece", "--ex", "--co", "-c", ...clusters("c")]),
  // `git clone -u` is --upload-pack; `--template` copies hooks into the new repository.
  ...tokenPatterns("git clone", ["-u", "--te", ...clusters("u")]),
  // remote helpers that execute a command: `git fetch "ext::sh -c ..."`
  "git *ext::*",
  "git *fd::*",
]

/** (b) Commands that print remote URLs or settings, which can contain embedded tokens. */
const CREDENTIAL_COMMANDS = [
  ...tokenPatterns("git remote", ["-v", "--v"]),
  "git remote show *",
  "git remote * show *",
  "git remote get-url *",
  "git remote * get-url *",
  // `git remote prune` prints `URL: <remote url>` when it prunes, token included: verified live
  "git remote prune *",
  "git remote * prune *",
  ...tokenPatterns("git ls-remote", ["--get"]),
  "git config *",
  "git * config *",
  "git credential*",
  "git * credential *",
  "git * credential-*",
  "gh auth *",
]

/**
 * Well-known credential files, as path fragments. The shell rules match them anywhere in the
 * command text (`*frag*`); the read rules are path patterns (a leading-star slash form, and the bare name). Fragments are
 * deliberately loose (`.ssh` also matches `.sshd_config`): see the over-blocking notes above.
 */
const CREDENTIAL_FILES = [
  ".git-credentials",
  ".config/git/credentials",
  ".netrc",
  "gh/hosts.yml",
  ".aws/credentials",
  ".ssh",
  ".gnupg",
  ".docker/config.json",
  ".kube/config",
  ".oscrc",
  "osc/oscrc",
  "glab-cli",
]

/** Private key file names, wherever a copy lives. */
const KEY_FILES = ["id_rsa", "id_ed25519", "id_ecdsa", "id_dsa"]

/** (a) For the orchestrator: deny any command text that mentions a credential file. */
export function credentialShellRules(): Rule[] {
  // Plus the spelling with one slash inside the name: the host sees a backslash as a slash, so a
  // name with one backslash in it reaches the pattern with a slash while bash opens the real file.
  const fragments = [...CREDENTIAL_FILES, ...KEY_FILES].flatMap((fragment) => [fragment, ...slashVariants(fragment)])
  return fragments.map((fragment) => shell(`*${fragment}*`, "deny"))
}

/**
 * For the orchestrator: deny reading the same files with the read tool. Leading-`*` patterns because
 * `~` may not be expanded for plugin-registered agents. `.ssh` covers everything under it.
 */
export function credentialReadRules(): Rule[] {
  const paths = CREDENTIAL_FILES.flatMap((file) => (file === ".ssh" || file === ".gnupg" || file === "glab-cli" ? [file, `${file}/*`] : [file]))
  const keys = KEY_FILES.map((name) => `${name}*`)
  return [...paths, ...keys].flatMap((path) => [`*/${path}`, path]).map((resource): Rule => ({ action: "read", resource, effect: "deny" }))
}

/** The orchestrator's complete shell rules. See the header comment for the order and its reasons. */
export function orchestratorShellRules(remote: OrchestratorRemote): Rule[] {
  const rules: Rule[] = [shell("*", "deny")]
  const add = (patterns: readonly string[], effect: Effect) => {
    for (const pattern of patterns) rules.push(shell(pattern, effect))
  }

  if (remote.git) add(GIT_READ, remote.read)
  if (remote.github) add(GH_READ, remote.read)

  // Rule 3: only while read is "allow" (see the header), and before every write rule.
  if (remote.read === "allow") {
    if (remote.git) rules.push(...shapeGuards("ask", scopesOf(GIT_READ), READ_SHAPE_FRAGMENTS), ...slashFlagGuards(scopesOf(GIT_READ)))
    if (remote.git) add(GIT_READ_TARGETS, "ask")
    if (remote.github) rules.push(...shapeGuards("ask", scopesOf(GH_READ), READ_SHAPE_FRAGMENTS), ...slashFlagGuards(scopesOf(GH_READ)))
  }

  if (remote.git) add(GIT_WRITE, remote.write)
  if (remote.github) add(GH_WRITE, remote.write)

  if (remote.github) add(["gh api *"], remote.write)

  add(remote.extraCommands, remote.write)

  add(GIT_PUSH_DESTRUCTIVE, "deny")
  add(GIT_PUSH_OBFUSCATION, "deny")
  add(GIT_FETCH_PULL_FORCE, "deny")
  add(GIT_FETCH_LOCAL_DAMAGE, "deny")
  add(GH_DESTRUCTIVE, "deny")

  add(GIT_OPTION_EXECUTION, "deny")

  add(["*>*"], "deny")

  add(CREDENTIAL_COMMANDS, "deny")
  rules.push(...credentialShellRules())
  return rules
}
