import type { Rule } from "../../src/permissions.ts"

/*
 * Test-only model of OpenCode V2 permission resolution, per its documentation:
 *  - rules are an ordered list; the LAST matching rule wins; no match means "ask"
 *  - in a pattern `*` matches zero or more characters (including `/`), `?` matches exactly one,
 *    everything else is literal, and the whole value must match
 *  - for the shell action a pattern ending in ` *` also matches the command without arguments
 *    (`git status *` matches `git status` and `git status -s`)
 *  - for compound commands each sub-command is checked; any deny denies the whole command,
 *    otherwise any ask asks, otherwise it is allowed
 *  - BACKSLASHES ARE NORMALIZED TO FORWARD SLASHES, in the pattern AND in the resource, before
 *    matching (verified live on host 2.4.3 and in the docs). A backslash therefore can not be
 *    matched as a distinct character: pattern `*\*` means "contains a slash", and the resource
 *    `rm .\./x` that bash runs as `rm ../x` is matched as `rm ././x`. This resolver only models
 *    TEXT rules: directory inference and the `external_directory` action are not modelled.
 *
 * `resolveCommand` APPROXIMATES OpenCode's real shell scanner (quote-aware splitting on
 * `&&`, `||`, `;`, `|`, `&`, newlines and extraction of `$(...)` / backtick substitutions). The real
 * scanner may differ in corner cases, so the live end-to-end test remains the final check.
 */

export type Effect = Rule["effect"]

/** What the host does to every pattern and resource before matching: `\` becomes `/`. */
export function hostText(text: string): string {
  return text.replaceAll("\\", "/")
}

const regexCache = new Map<string, RegExp>()

function globToRegExp(pattern: string): RegExp {
  let regex = regexCache.get(pattern)
  if (!regex) {
    const source = [...hostText(pattern)].map((char) => (char === "*" ? "[\\s\\S]*" : char === "?" ? "[\\s\\S]" : char.replace(/[.+^${}()|[\]\\\/-]/g, "\\$&"))).join("")
    regex = new RegExp(`^${source}$`)
    regexCache.set(pattern, regex)
  }
  return regex
}

/** Whether a glob pattern matches the whole value. */
export function matches(pattern: string, value: string): boolean {
  return globToRegExp(pattern).test(hostText(value))
}

function matchesResource(action: string, pattern: string, value: string): boolean {
  if (matches(pattern, value)) return true
  // shell: a pattern ending in " *" also matches the command without arguments
  return action === "shell" && pattern.endsWith(" *") && matches(pattern.slice(0, -2), value)
}

export function resolve(rules: readonly Rule[], action: string, resource: string): Effect {
  let result: Effect = "ask"
  for (const rule of rules) {
    if (matches(rule.action, action) && matchesResource(action, rule.resource, resource)) result = rule.effect
  }
  return result
}

/** Index of the `)` closing a `$(` whose contents start at `start`, or -1. */
function closingParen(text: string, start: number): number {
  let depth = 1
  let quote = ""
  for (let i = start; i < text.length; i++) {
    const char = text[i]
    if (quote) {
      if (char === quote) quote = ""
    } else if (char === "'" || char === '"') quote = char
    else if (char === "(") depth++
    else if (char === ")" && --depth === 0) return i
  }
  return -1
}

/** Every sub-command of a command line, innermost substitutions included. */
export function subCommands(command: string): string[] {
  const found: string[] = []
  let current = ""
  let quote = ""
  const flush = () => {
    if (current.trim() !== "") found.push(current.trim())
    current = ""
  }
  for (let i = 0; i < command.length; i++) {
    const char = command[i]
    const next = command[i + 1]
    if (char === "\\" && quote !== "'" && next !== undefined) {
      current += char + next
      i++
      continue
    }
    if (quote === "'") {
      if (char === "'") quote = ""
      current += char
      continue
    }
    // `$(...)`, `<(...)` and `>(...)` all contain a command body; the body is checked too.
    if ((char === "$" || char === "<" || char === ">") && next === "(") {
      const end = closingParen(command, i + 2)
      const stop = end === -1 ? command.length : end
      found.push(...subCommands(command.slice(i + 2, stop)))
      current += command.slice(i, end === -1 ? command.length : end + 1)
      i = end === -1 ? command.length : end
      continue
    }
    if (char === "`") {
      const end = command.indexOf("`", i + 1)
      const stop = end === -1 ? command.length : end
      found.push(...subCommands(command.slice(i + 1, stop)))
      current += command.slice(i, end === -1 ? command.length : end + 1)
      i = end === -1 ? command.length : end
      continue
    }
    if (quote === '"') {
      if (char === '"') quote = ""
      current += char
      continue
    }
    if (char === "'" || char === '"') {
      quote = char
      current += char
      continue
    }
    const pair = char + (next ?? "")
    if (pair === "&&" || pair === "||") {
      flush()
      i++
    } else if (char === ";" || char === "|" || char === "\n") {
      flush()
    } else if (char === "&" && command[i - 1] !== ">" && command[i - 1] !== "<" && next !== ">") {
      flush()
    } else {
      current += char
    }
  }
  flush()
  return found
}

export function resolveCommand(rules: readonly Rule[], command: string): Effect {
  const parts = subCommands(command)
  const effects = (parts.length > 0 ? parts : [command.trim()]).map((part) => resolve(rules, "shell", part))
  if (effects.includes("deny")) return "deny"
  if (effects.includes("ask")) return "ask"
  return "allow"
}

/**
 * Resolves the WHOLE command text as one shell resource, without splitting compound commands or
 * extracting substitutions. This models a host that does not decompose the command line
 * (assumption N in the design note) and is how the tests prove which text guards are mandatory:
 * an allow-list built from prefix patterns is only safe under splitting, so the always-emitted
 * shape guards must keep a dangerous command from resolving to "allow" here too.
 */
export function resolveWhole(rules: readonly Rule[], command: string): Effect {
  return resolve(rules, "shell", command.trim())
}
