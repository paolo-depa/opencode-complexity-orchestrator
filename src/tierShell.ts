import type { Remote } from "./config.ts"
import type { Rule } from "./permissions.ts"
import { credentialShellRules } from "./remote.ts"
import { shapeGuards, slashVariants } from "./shellShape.ts"

/*
 * Shell rules of the three worker tiers (low, medium, high). The Orchestrator has its own rules
 * in remote.ts.
 *
 * The tier shell is an ALLOW-LIST: the first shell rule is `shell * ask`, and only a short list of
 * read-mostly local commands is opened on top of it. Everything that is not listed asks the human
 * (a worker that is refused replies BLOCKED, it does not escalate). OpenCode V2 evaluates rules in
 * order, the LAST matching rule wins, and a shell pattern ending in ` *` also matches the command
 * without arguments. For compound commands each sub-command is checked on its own (the host was
 * probed for `;`, `&&`, `||`, `|`, `&`, newline, subshells and brace groups: it splits all of
 * them, so no separator guard is emitted and pipelines stay allowed when every part is allowed).
 * So the order of the rules below is the whole design:
 *
 *   1. `shell * ask`                        the fallback: an unlisted command asks
 *   2. ALLOW entries                        `<program> *` or `<program> <subcommand> *`, built-in
 *   3. allowCommands                        the user's own allow entries, used verbatim
 *   4. OPTION guards (ask)                  dangerous options of allowed commands, and path
 *                                           guards of the commands that write to an operand
 *   5. SHAPE guards (ask)                   `$(`, backtick, `<(`, `>(`, `${`, `$'`, `$"`, empty
 *                                           quote pairs, tab, slash+newline, redirects to
 *                                           absolute/home/parent/computed paths
 *   6. PROTECTED paths (ask)                .git, opencode and shell startup files, .env files
 *   7. NETWORK patterns                     effect = the tier's `remote` level (deny or ask); the
 *                                           package-install patterns always ask
 *   8. CREDENTIAL denies                    credentialShellRules(), always last
 *
 * Rules 4 to 8 come after every allow rule (built-in or from allowCommands), so they win: no
 * user entry can switch a guard, the remote level or a credential deny off. Nothing may be
 * emitted after rule 8 and no `allow` rule may appear after rule 3 (the unit tests check both).
 *
 * MEMBERSHIP CRITERION. A command (or program plus subcommand) is allowed only if it
 *   - cannot reach the network,
 *   - cannot run a program named in its arguments (`find -exec`, `rg --pre`, `sort
 *     --compress-program`, `git --ext-diff`, and launchers such as `env`, `xargs`, `bash -c`),
 *   - writes only to an operand path (never through an embedded script language: no `sed`, `awk`),
 *   - does not print the environment (`env`, `printenv`, `/proc/*` environ),
 *   - and does not run the project's own scripts (test runners, `make`, `npm run`: those ask,
 *     or the user lists them in allowCommands).
 * A dangerous option that can be matched as contiguous text becomes a guard in rule 4; if it
 * cannot, the command is not on the list. To add a command read its man page against the five
 * points above, add its guards, and add samples to test/helpers/tierSamples.ts.
 *
 * RESIDUAL LIMITS. This is a best-effort filter over command TEXT, not a sandbox: a text filter
 * plus a human gate for everything it does not know.
 *  - It depends on the host splitting compound commands and recursing into substitutions. That
 *    was verified only for the separator forms listed above (host OpenCode v2.4.3, probed through
 *    the shell tool); `eval`, here-document and `bash -c`
 *    payloads are not scanned by the host, which is why those programs are not on the list.
 *  - Arguments of an allowed command are constrained only by the guards. `cat` reads any path
 *    that is not a protected or credential fragment; `cp`, `mv`, `rm`, `touch` and `mkdir` may
 *    write anywhere inside the worktree (that is a local write).
 *  - BACKSLASH. The host rewrites every backslash to a slash in the pattern and in the command
 *    (verified live), so no rule can match a backslash, and none tries: a `*\*` rule would ask for
 *    every command with a path. Bash still reads a backslash as a quote, so the guards are written
 *    for what the HOST sees: `./.` stands for a backslash-built `..` (`.\.`, `\.\.`), `/` + newline
 *    for a backslash-newline continuation, and protected names, credential names and dangerous
 *    flags also carry their one-slash spellings (`.g/it`, `-e/xec`; see slashVariants in
 *    shellShape.ts). RESIDUAL: a name or flag with TWO or more backslashes inside is not recognised.
 *  - `cd` is deliberately NOT on the allow-list, but that only matters for a text resolver: the
 *    real host does not emit `cd` as a shell resource (verified live). On the real host `cd`
 *    outside the project is governed by the `external_directory` rule (ask, see permissions.ts) and
 *    `cd` inside the project is not prompted. The unit resolver only models the text rules, where
 *    `cd` asks and `cd .. && rm x` asks too.
 *  - A flag split by NON-empty quotes (`find . -de"l"ete`), brace expansion inside a flag
 *    (`sort -{o,u} out in`), or a short-flag cluster longer than two letters (`sort -ruo f`) is
 *    not recognised. `rm -rf .*` (a dot-glob reaching `.git`) is not recognised either, nor is a
 *    glob that spells `..` on an old bash (`rm .?/x`, `.[.]/x`).
 *  - `git status`, `git diff` and `git log` can run code configured in `.git/config`
 *    (`core.fsmonitor`, `diff.external`); the edit denies for `.git/**` and `git config` asking
 *    are what close that, not this list.
 *  - Over-blocking is accepted on purpose: `2>/dev/null` asks (redirect to an absolute path), a
 *    `$'` or `$"`, a tab or a backtick anywhere asks, so does any `$` in the operands of rm, cp, mv,
 *    touch, mkdir and after a redirect (`$HOME`), and so does `./.hidden` as such an operand
 *    (`./.` is the host's view of a backslash-built `..`), `cp /abs/src dst` asks (an operand cannot be told from
 *    a target), `grep` of a file named `.env*` asks. A token matching `-o` or `-?o` anywhere in a
 *    `sort` command asks, as does any `git` option starting with `--out`, `--ext`, `--textc`,
 *    `--op` or containing `-O`.
 *  - Entries of allowCommands are the user's own trust decision: a test runner runs repo code.
 */

type Effect = Rule["effect"]

function shell(resource: string, effect: Effect): Rule {
  return { action: "shell", resource, effect }
}

// ---- 2. ALLOW ------------------------------------------------------------------------------

/** Programs allowed with any arguments. The option and path guards below still apply. */
const PLAIN_PROGRAMS = [
  "ls", "cat", "grep", "wc", "diff", "head", "tail", "cut", "tr", "echo", "pwd",
  "mkdir", "cp", "mv", "touch", "rm", "find", "rg", "sort",
] as const

/** git subcommands that only read, plus `add` (local, no hook). Each allows any arguments. */
const GIT_SUBCOMMANDS = [
  "status", "log", "diff", "show", "rev-parse", "ls-files", "ls-tree", "blame", "grep", "describe",
  "merge-base", "cat-file", "shortlog", "rev-list", "name-rev", "add",
] as const

/** Exact git commands and the two branch listings (`git branch -D x` is not among them). */
const GIT_EXACT = ["git branch", "git branch --show-current"] as const
const GIT_BRANCH_LIST = "git branch --list *"

/** Snapshot of the program names that appear in an allow rule. An addition is a visible diff. */
export const TIER_ALLOWED_PROGRAMS: readonly string[] = [...PLAIN_PROGRAMS, "git"]

const ALLOW: readonly string[] = [
  ...PLAIN_PROGRAMS.map((program) => `${program} *`),
  ...GIT_SUBCOMMANDS.map((subcommand) => `git ${subcommand} *`),
  ...GIT_EXACT,
  GIT_BRANCH_LIST,
]

// ---- 4. OPTION guards ----------------------------------------------------------------------

/**
 * Options that run a program, write a file or print through a configured driver, as
 * `[program, flag text]`. The flag text is matched anywhere after the program. Prefixes are used
 * where the program accepts abbreviated long options (git, GNU sort).
 */
const OPTION_FLAGS: readonly (readonly [string, string])[] = [
  ["find", "-exec"], // also -execdir
  ["find", "-ok"], // also -okdir
  ["find", "-delete"],
  ["find", "-fprint"], // also -fprintf, -fprint0
  ["find", "-fls"],
  ["rg", "--pre"], // also --pre-glob
  ["rg", "--hostname-bin"],
  ["sort", "-o"], // -o, --output
  ["sort", "-?o"], // two-letter cluster: -uo
  ["sort", "--co"], // --compress-program
  ["git", "--out"], // --output
  ["git", "--ext"], // --ext-diff (not --no-ext-diff)
  ["git", "--textc"], // --textconv
  ["git", "--op"], // --open-files-in-pager
  ["git", "-O"], // -O<pager> (git grep)
]

/**
 * Each flag also in the spellings with one slash inside it: bash reads `-e\xec` as `-exec`, the
 * host sees `-e/xec` (it turns a backslash into a slash), which the plain flag pattern misses.
 */
const OPTION_GUARDS: readonly string[] = OPTION_FLAGS.flatMap(([program, flag]) =>
  [flag, ...slashVariants(flag)].map((spelling) => `${program} *${spelling}*`),
)

/** Commands that write to an operand path: the operand must not leave the worktree or be computed. */
const PATH_WRITERS = ["rm", "cp", "mv", "touch", "mkdir"] as const

/** Operand starts that mean absolute, home (also quoted): `rm /x`, `rm -f ~/x`, `rm "/x"`. */
const OPERAND_STARTS = ["/", "~", '"/', '"~', "'/", "'~"]

/**
 * Words that can build an operand the starts above do not show, anywhere in the command. Every
 * one over-blocks a little; the effect is ask, never deny.
 *  - `..` parent directory; `=/` `=~` `{/` `{~` `,/` `,~` an absolute or home word after `=`, in a brace;
 *  - `$` any expansion (`$HOME`, `${X}`, `$(..)`, ANSI-C `$'\056\056'`, locale `$"../x"`);
 *  - `./.` what the host sees of a backslash-built `..` (`.\.` is `./.`, `\.\.` is `/./.`): this is
 *    why `rm ./.hidden` asks while `rm ./notes.md` does not;
 *  - `.'` and `."` a dot closed by a quote: `'.'.` is `..` (a dot next to a quote is rare in a real path);
 *  - `.{` `{.` `.}` `,.` `.,` a dot next to a brace or comma: brace expansion joins `.` and `.` into `..`
 *    (`.{.,}`, `{.,}.`, `{a,.,b}.`). `mkdir -p a/{b,c}` is not affected, `rm x.{ts,js}` asks.
 */
const OPERAND_FRAGMENTS = ["..", "$", "=/", "=~", "{/", "{~", ",/", ",~", "./.", ".'", '."', ".{", "{.", ".}", ",.", ".,"]

function pathGuards(): string[] {
  const patterns: string[] = []
  for (const program of PATH_WRITERS) {
    for (const start of OPERAND_STARTS) patterns.push(`${program} ${start}*`, `${program} * ${start}*`)
    for (const fragment of OPERAND_FRAGMENTS) patterns.push(`${program} *${fragment}*`)
  }
  // `cp -t DIR` and `mv -t DIR` take the target first (also attached: `-t/tmp`).
  for (const program of ["cp", "mv"]) patterns.push(`${program} -t*`, `${program} * -t*`, `${program} --t*`, `${program} * --t*`)
  // Deleting the worktree itself (`.git` included) or the root.
  for (const operand of [".", "./"]) patterns.push(`rm ${operand} *`, `rm * ${operand} *`)
  patterns.push("rm *--no-preserve-root*")
  return patterns
}

// ---- 5. SHAPE guards (the shared fragments come from shellShape.ts) -------------------------

/**
 * Redirect to an absolute, home, parent or computed path (also quoted, also `>&`). A Tier may
 * redirect to a relative path inside the worktree. Two or more spaces after `>` also ask, because
 * the patterns below assume at most one.
 */
function redirectGuards(): string[] {
  // The same computed-path words as the operand fragments (see there), found after any `>`.
  const patterns: string[] = ["*>  *", ...OPERAND_FRAGMENTS.filter((fragment) => !fragment.startsWith("=")).map((fragment) => `*>*${fragment}*`)]
  for (const operator of [">", ">&"]) {
    for (const space of ["", " "]) {
      for (const quote of ["", '"', "'"]) {
        for (const target of ["/", "~"]) patterns.push(`*${operator}${space}${quote}${target}*`)
      }
    }
  }
  return patterns
}

// ---- 6. PROTECTED paths --------------------------------------------------------------------

/** Words that end a path fragment inside a command: a space, a quote, or the end of the text. */
function directoryPatterns(directory: string): string[] {
  return [`*${directory}`, `*${directory}/*`, `*${directory} *`, `*${directory}"*`, `*${directory}'*`]
}

/**
 * `.git` (hooks and config run code), the opencode project files and user config, git and shell
 * startup files. Plain substrings, over-blocking on purpose (`.gitconfig` also matches
 * `.gitconfig.bak`). `.gitignore` and `.github/` are not matched. `/environ` is
 * `/proc/<pid>/environ`, which prints the environment.
 */
const PROTECTED_FRAGMENTS = [
  ".opencode",
  "opencode.json",
  ".config/opencode",
  ".config/git",
  ".gitconfig",
  ".bashrc",
  ".bash_profile",
  ".profile",
  ".zshrc",
  ".zshenv",
  ".zprofile",
  "/environ",
]

/**
 * `.env*` as the start of a path component (`cat .env`, `src/.env.local`, `--file=.env`), and a
 * name ending in `.env` at the end of the command. `process.env` in a grep pattern is not matched.
 */
const ENV_PREFIXES = [" ", "/", '"', "'", "=", "<", ">"]

/**
 * Every name also with one slash inside it (`.git` -> `./git`, `.g/it`, `.gi/t`): bash reads
 * `.g\it` as `.git`, the host sees `.g/it`. Two or more backslashes in one name are not recognised.
 */
function withSlashVariants(word: string): string[] {
  return [word, ...slashVariants(word)]
}

function protectedPatterns(): string[] {
  return [
    ...withSlashVariants(".git").flatMap(directoryPatterns),
    ...PROTECTED_FRAGMENTS.flatMap(withSlashVariants).map((fragment) => `*${fragment}*`),
    ...withSlashVariants(".env").flatMap((name) => ENV_PREFIXES.map((prefix) => `*${prefix}${name}*`)),
    ...withSlashVariants(".env").map((name) => `*${name}`),
  ]
}

// ---- 7. NETWORK ----------------------------------------------------------------------------

/** git subcommands that talk to a remote. */
const NETWORK_GIT = ["git push", "git pull", "git fetch", "git clone", "git remote", "git ls-remote", "git submodule update"]

const NETWORK_CLIENTS = [
  "*curl *", "*wget *", "*ssh *", "*scp *", "*sftp *", "*rsync *", "*telnet *", "*glab *", "*osc *", "*kubectl*",
  "nc *", "ncat *", "gh *", "aws *",
]

/**
 * Package managers, installers and registries: a download or upload. They always ASK, whatever
 * `remote` is: without allowCommands they ask anyway (fallback), and with `npm *` in allowCommands
 * `npm install` still asks instead of being allowed. A human gate, not a refusal, because a
 * package install is a normal task step.
 */
const NETWORK_PACKAGES = [
  "*npm install*", "*npm i *", "*pnpm install*", "*pnpm add*", "*yarn add*", "*yarn install*", "*pip install*",
  "*pip3 install*", "*cargo install*", "*cargo fetch*", "*go install*", "*go get*", "*go mod download*",
  "*docker pull*", "*docker push*", "*podman pull*", "*podman push*",
]

/** The anchored client patterns also have to see a path-qualified binary and an env prefix. */
const ANCHORED_CLIENTS = ["nc", "ncat", "gh", "aws"]

function networkPatterns(): string[] {
  return [
    ...NETWORK_GIT.map((command) => `*${command}*`),
    // A git global option before the subcommand: `git -C . push`, `git -c x=y fetch`.
    ...NETWORK_GIT.map((command) => `git -* ${command.slice("git ".length)} *`),
    ...NETWORK_CLIENTS,
    ...ANCHORED_CLIENTS.flatMap((client) => [`*/${client} *`, `env * ${client} *`, `*=* ${client} *`]),
  ]
}

// ---------------------------------------------------------------------------------------------

/**
 * The complete shell rules of a worker tier. `remote` is the tier's remote level (the effect of the
 * network patterns); `allowCommands` are the user's extra allow patterns, used verbatim and
 * validated elsewhere. See the header comment for the order and its reasons.
 */
export function tierShellRules(remote: Remote, allowCommands: readonly string[]): Rule[] {
  return [
    shell("*", "ask"),
    ...ALLOW.map((pattern) => shell(pattern, "allow")),
    ...allowCommands.map((pattern) => shell(pattern, "allow")),
    ...[...OPTION_GUARDS, ...pathGuards()].map((pattern) => shell(pattern, "ask")),
    ...shapeGuards("ask"),
    ...redirectGuards().map((pattern) => shell(pattern, "ask")),
    ...protectedPatterns().map((pattern) => shell(pattern, "ask")),
    ...networkPatterns().map((pattern) => shell(pattern, remote)),
    ...NETWORK_PACKAGES.map((pattern) => shell(pattern, "ask")),
    ...credentialShellRules(),
  ]
}
