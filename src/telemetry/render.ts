// Compact Markdown rendering of the telemetry debug log for the chat client. Pure: the only runtime import is
// `renderNotFound` from the metrics renderer, so an empty log shows the same empty-state text as the metrics
// reports. Every record becomes exactly one line, tab-free and free of trailing spaces; values are flattened,
// truncated and have backticks replaced with apostrophes so a value can never break the fenced code block.

import type { TelemetryRecord } from "./types.ts"
import { renderNotFound } from "../metrics/render.ts"

/** The longest content rendered for one field value; longer values are cut. */
const VALUE_LIMIT = 60

/** Two-digit zero padding, by hand (no Intl). */
function pad2(value: number): string {
  return value < 10 ? `0${value}` : String(value)
}

/** The UTC time of day `HH:MM:SS` of an epoch-ms instant. */
function utcTime(at: number): string {
  const seconds = ((Math.floor(at / 1000) % 86400) + 86400) % 86400
  return `${pad2(Math.floor(seconds / 3600))}:${pad2(Math.floor((seconds % 3600) / 60))}:${pad2(seconds % 60)}`
}

/**
 * Renders one field value: backticks become apostrophes, tabs and line breaks are flattened to spaces, the
 * content is truncated to `VALUE_LIMIT`, and a value containing a space is quoted.
 */
function formatValue(value: string | number): string {
  let text = typeof value === "number" ? String(value) : value
  text = text.replace(/`/g, "'").replace(/[\t\r\n\f\v]+/g, " ")
  if (text.length > VALUE_LIMIT) text = text.slice(0, VALUE_LIMIT)
  if (text.includes(" ")) text = `"${text}"`
  return text
}

/** The allowlisted fields of a record, in declaration order, keeping only the defined ones. */
function fieldPairs(record: TelemetryRecord): Array<readonly [string, string | number]> {
  switch (record.kind) {
    case "setup":
      return [
        ["buildId", record.buildId],
        ["version", record.version],
        ["optionErrors", record.optionErrors.join(",")],
        ["unknownModels", record.unknownModels.join(",")],
        ["rules", `low:${record.rules.low},medium:${record.rules.medium},high:${record.rules.high}`],
      ]
    case "dispatch": {
      const pairs: Array<readonly [string, string | number]> = [
        ["parentID", record.parentID],
        ["childID", record.childID],
        ["tier", record.tier],
      ]
      if (record.model !== undefined) pairs.push(["model", record.model])
      if (record.job !== undefined) pairs.push(["job", record.job])
      return pairs
    }
    case "outcome": {
      const pairs: Array<readonly [string, string | number]> = [
        ["childID", record.childID],
        ["tier", record.tier],
        ["outcome", record.outcome],
      ]
      if (record.failure !== undefined) pairs.push(["failure", record.failure])
      if (record.status !== undefined) pairs.push(["status", record.status])
      if (record.replyHead !== undefined) pairs.push(["replyHead", record.replyHead])
      return pairs
    }
    case "permission": {
      const pairs: Array<readonly [string, string | number]> = [["sessionID", record.sessionID]]
      if (record.agent !== undefined) pairs.push(["agent", record.agent])
      pairs.push(["action", record.action], ["ruleClass", record.ruleClass], ["effect", record.effect])
      return pairs
    }
    case "failure": {
      const pairs: Array<readonly [string, string | number]> = [
        ["sessionID", record.sessionID],
        ["phase", record.phase],
        ["errorClass", record.errorClass],
      ]
      if (record.status !== undefined) pairs.push(["status", record.status])
      if (record.attempt !== undefined) pairs.push(["attempt", record.attempt])
      return pairs
    }
  }
}

/** One debug-log line: time, sequence, kind, then the defined fields as `key=value` pairs. */
function recordLine(record: TelemetryRecord): string {
  const fields = fieldPairs(record)
    .map(([key, value]) => `${key}=${formatValue(value)}`)
    .join(" ")
  return `${utcTime(record.at)} #${record.seq} ${record.kind} ${fields}`
}

/** Renders the debug log as a compact Markdown block; an empty log shows the metrics empty-state text. */
export function renderDebug(records: readonly TelemetryRecord[]): string {
  if (records.length === 0) return renderNotFound({ kind: "debug" })
  const body = records.map(recordLine).join("\n")
  return `**debug log** · ${records.length} record(s)\n\n\`\`\`plain\n${body}\n\`\`\``
}
