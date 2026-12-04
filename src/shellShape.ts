import type { Rule } from "./permissions.ts"

/*
 * Shared "shape" guards for shell rules: the characters that let a command hide a word or run a
 * second command from a pattern that only sees TEXT (`*` is the only wildcard, there are no
 * character classes). They are fail-closed: any command that contains one of them gets the chosen
 * effect (the Tier shell uses "ask"), even where the construct would be harmless.
 *
 * Interface (kept small on purpose, one place for the metacharacter policy):
 *
 *   SHAPE_FRAGMENTS                   the default fragment list, documented below
 *   shapeGuards(effect, scopes, fragments)   one rule per (scope, fragment)
 *   slashVariants(fragment)           the spellings of a fragment with one slash inside it
 *
 * A scope is either "*" (the whole command text, `*frag*`) or a literal command prefix such as
 * `git fetch` (`git fetch *frag*`). Put the generated rules AFTER every allow rule of the same
 * scope: OpenCode evaluates rules in order and the last match wins.
 *
 * The caller owns the rule order and the effect; this module only generates the patterns.
 * Redirect targets (`> /tmp/x`) are NOT here: a Tier may redirect inside the worktree, the
 * Orchestrator denies every `>`, so each owner writes its own redirect rules.
 *
 * THE BACKSLASH LIMIT (verified live on host 2.4.3 and in the OpenCode docs). The host rewrites
 * every backslash to a forward slash, in the pattern AND in the command text, before it matches.
 * So a backslash can NOT be matched as a character of its own: a pattern `*\` + `*` means
 * "contains a slash" and would ask for every command that has a path. There is therefore no
 * backslash fragment below. Bash, however, still reads a backslash as a quote: `.\.` is `..`,
 * `\/etc` is `/etc`, `-e\xec` is `-exec`, while the host sees `./.`, `//etc`, `-e/xec`. What is
 * done instead:
 *   - guards are written for the NORMALIZED text (`./.` stands for a backslash-built `..`),
 *   - slashVariants() adds, for the words that matter (protected names, credential names,
 *     dangerous flags), the spelling with ONE slash inside the word,
 *   - a slash followed by a line break is a fragment (a backslash-newline continuation joins words),
 *   - `$'` and `$"` (ANSI-C and locale quoting, which spell any character as an escape) are fragments.
 * Residual: a word with TWO OR MORE backslashes inside it is not recognised, and nothing can
 * recognise a backslash that sits where a slash may legitimately be.
 *
 * Other limits: this is a text filter. A flag split by NON-empty quotes (`-e"x"ec`) or by brace
 * expansion is not recognisable without a parser and is not covered.
 */

/**
 * `$(` and a backtick start a command substitution, `<(` and `>(` a process substitution, `${`
 * a parameter expansion that can build words. `$'` and `$"` are ANSI-C and locale quoting: they
 * spell any character as an escape (`$'\056\056'` is `..`). An empty quote pair splits a word
 * (`c""url`), and a tab separates words without the space the allow patterns require. A slash
 * followed by a line break (or carriage return) is what the host sees of a backslash-newline
 * continuation, which makes bash join the two lines into one word.
 */
export const SHAPE_FRAGMENTS: readonly string[] = ["$(", "`", "<(", ">(", "${", "$'", '$"', '""', "''", "\t", "/\n", "/\r"]

/** Rules (action `shell`) that give `effect` to every command in `scopes` containing a fragment. */
export function shapeGuards(
  effect: Rule["effect"],
  scopes: readonly string[] = ["*"],
  fragments: readonly string[] = SHAPE_FRAGMENTS,
): Rule[] {
  return scopes.flatMap((scope) =>
    fragments.map((fragment): Rule => ({ action: "shell", resource: scope === "*" ? `*${fragment}*` : `${scope} *${fragment}*`, effect })),
  )
}

/**
 * One slash between two characters of `fragment`, at every interior position: `.env` gives
 * `./env`, `.e/nv`, `.en/v`. These are what the host sees when bash is given one backslash inside
 * the word (see the header). A `?` in the fragment is kept as a wildcard.
 */
export function slashVariants(fragment: string): string[] {
  return Array.from({ length: Math.max(fragment.length - 1, 0) }, (_, index) => fragment.slice(0, index + 1) + "/" + fragment.slice(index + 1))
}
