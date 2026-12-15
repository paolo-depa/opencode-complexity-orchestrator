// Argument parsing for `/metrics` and `/self-assessment`. Both parsers are total: they never throw, and a bad
// argument returns the one-line usage text of its command. Keywords are case-insensitive and extra spaces are
// tolerated.

import type { ReportScopeParse, ScopeParse } from "./types.ts"

/** The one-line help printed for any `/metrics` argument that does not parse. */
export const USAGE =
  "Usage: /metrics | /metrics job <n> | /metrics session [id] | /metrics debug [n] | /metrics save [scope] <path>"

/** The one-line help printed for any `/self-assessment` argument that does not parse. */
export const ASSESS_USAGE = "Usage: /self-assessment | /self-assessment job <n> | /self-assessment session [id]"

/** A positive decimal integer token, or undefined. */
function positiveInt(token: string): number | undefined {
  if (!/^[0-9]+$/.test(token)) return undefined
  const value = Number(token)
  return value >= 1 ? value : undefined
}

/** Strips ONE optional leading command word (case-insensitive, followed by whitespace or end). */
function stripCommand(text: string, command: string): string[] {
  const trimmed = text.trim()
  let body = trimmed
  if (trimmed.toLowerCase().startsWith(command)) {
    const rest = trimmed.slice(command.length)
    if (rest.length === 0) body = ""
    else if (/^\s/.test(rest)) body = rest.trim()
  }
  return body.length === 0 ? [] : body.split(/\s+/)
}

/** The forms both commands share: no argument, `job <n>` and `session [id]`. */
function parseReportScope(tokens: readonly string[], usageText: string): ReportScopeParse {
  if (tokens.length === 0) return { ok: true, scope: { kind: "latest" } }
  const head = tokens[0].toLowerCase()

  if (head === "job" && tokens.length === 2) {
    const job = positiveInt(tokens[1])
    if (job !== undefined) return { ok: true, scope: { kind: "job", job } }
  }
  if (head === "session" && tokens.length === 1) return { ok: true, scope: { kind: "session" } }
  if (head === "session" && tokens.length === 2) return { ok: true, scope: { kind: "session", sessionID: tokens[1] } }
  return { ok: false, message: usageText }
}

/** Parses the `/metrics` argument text. `debug [n]` is the last `n` debug records (the reader applies the default). */
export function parseScope(text: string): ScopeParse {
  const tokens = stripCommand(text, "/metrics")
  if (tokens[0]?.toLowerCase() === "debug") {
    if (tokens.length === 1) return { ok: true, scope: { kind: "debug" } }
    const limit = tokens.length === 2 ? positiveInt(tokens[1]) : undefined
    return limit === undefined ? { ok: false, message: USAGE } : { ok: true, scope: { kind: "debug", limit } }
  }
  if (tokens[0]?.toLowerCase() === "save") {
    const rest = tokens.slice(1)
    if (rest.length === 0) return { ok: false, message: USAGE }
    const path = rest[rest.length - 1]
    const parsedScope = parseReportScope(rest.slice(0, -1), USAGE)
    if (!parsedScope.ok) return { ok: false, message: USAGE }
    return { ok: true, save: { scope: parsedScope.scope, path } }
  }
  return parseReportScope(tokens, USAGE)
}

/** Parses the `/self-assessment` argument text: the shared forms only, there is no `debug` form. */
export function parseAssessScope(text: string): ReportScopeParse {
  return parseReportScope(stripCommand(text, "/self-assessment"), ASSESS_USAGE)
}
