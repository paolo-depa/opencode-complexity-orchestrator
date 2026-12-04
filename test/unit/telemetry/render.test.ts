import { test } from "node:test"
import assert from "node:assert/strict"
import { renderDebug } from "../../../src/telemetry/render.ts"
import { renderNotFound } from "../../../src/metrics/render.ts"
import type { TelemetryRecord } from "../../../src/telemetry/types.ts"

const EMPTY = "No debug records. Enable the telemetry option to collect them."

/** The fenced block expected for a given set of record lines: header, blank line, fence, body, fence. */
function expected(lines: readonly string[]): string {
  return `**debug log** · ${lines.length} record(s)\n\n\`\`\`plain\n${lines.join("\n")}\n\`\`\``
}

// ---- Golden string, the only record kind ----------------------------------------------------------------

test("a failure record renders its fields", () => {
  const record: TelemetryRecord = {
    kind: "failure",
    at: 2000,
    seq: 11,
    sessionID: "ses_p",
    phase: "retry",
    errorClass: "provider",
    status: 503,
    attempt: 2,
  }
  assert.equal(
    renderDebug([record]),
    expected(["00:00:02 #11 failure sessionID=ses_p phase=retry errorClass=provider status=503 attempt=2"]),
  )
})

// ---- Empty state ----------------------------------------------------------------------------------------

test("an empty list returns the debug empty-state text from renderNotFound", () => {
  assert.equal(renderDebug([]), EMPTY)
  assert.equal(renderDebug([]), renderNotFound({ kind: "debug" }))
})

// ---- Undefined fields ------------------------------------------------------------------------------------

test("undefined optional fields are omitted", () => {
  const failure: TelemetryRecord = { kind: "failure", at: 0, seq: 3, sessionID: "s", phase: "step", errorClass: "other" }
  assert.ok(!renderDebug([failure]).includes("status="))
  assert.ok(!renderDebug([failure]).includes("attempt="))
})

// ---- Quoting, truncation and backtick replacement --------------------------------------------------------

const FAILURE_PREFIX = "00:00:00 #1 failure"

function failureLine(errorClass: string): string | undefined {
  const record: TelemetryRecord = {
    kind: "failure",
    at: 0,
    seq: 1,
    sessionID: "s",
    phase: "step",
    errorClass,
  }
  return renderDebug([record]).split("\n").find((l) => l.startsWith(FAILURE_PREFIX))
}

test("a value with spaces is quoted and backticks become apostrophes", () => {
  const line = failureLine("hello `world` here")
  assert.equal(line, `${FAILURE_PREFIX} sessionID=s phase=step errorClass="hello 'world' here"`)
  assert.ok(!line?.includes("\u0060"), "the record line must contain no backtick")
})

test("a value is truncated to 60 characters before quoting", () => {
  const line = failureLine("x ".repeat(50)) // 100 characters
  assert.equal(line, `${FAILURE_PREFIX} sessionID=s phase=step errorClass="${"x ".repeat(30)}"`)
})

test("a long value without spaces is truncated and not quoted", () => {
  const line = failureLine("a".repeat(61))
  assert.equal(line, `${FAILURE_PREFIX} sessionID=s phase=step errorClass=${"a".repeat(60)}`)
})

test("tabs and line breaks in a value become spaces, keeping one line per record", () => {
  const line = failureLine("a\tb\nc")
  assert.equal(line, `${FAILURE_PREFIX} sessionID=s phase=step errorClass="a b c"`)
})

// ---- UTC time formatting at boundaries -------------------------------------------------------------------

test("the time is the UTC time of at, at the day boundaries", () => {
  const start: TelemetryRecord = { kind: "failure", at: 0, seq: 1, sessionID: "s", phase: "step", errorClass: "other" }
  const end: TelemetryRecord = { kind: "failure", at: 86399000, seq: 2, sessionID: "s", phase: "step", errorClass: "other" }
  const lines = renderDebug([start, end]).split("\n")
  assert.ok(lines.some((l) => l.startsWith("00:00:00 #1 failure")), lines.join("\n"))
  assert.ok(lines.some((l) => l.startsWith("23:59:59 #2 failure")), lines.join("\n"))
  // The last millisecond of the day is still 23:59:59.
  const last: TelemetryRecord = { kind: "failure", at: 86399999, seq: 3, sessionID: "s", phase: "step", errorClass: "other" }
  assert.ok(renderDebug([last]).startsWith("**debug log** · 1 record(s)\n\n```plain\n23:59:59 #3 failure"))
})

// ---- Ordering and output hygiene -------------------------------------------------------------------------

test("the input order is preserved (oldest first is the caller's contract)", () => {
  const a: TelemetryRecord = { kind: "failure", at: 0, seq: 5, sessionID: "s", phase: "step", errorClass: "other" }
  const b: TelemetryRecord = { kind: "failure", at: 0, seq: 3, sessionID: "s", phase: "step", errorClass: "other" }
  const out = renderDebug([a, b])
  assert.ok(out.indexOf("#5") < out.indexOf("#3"), out)
})

test("the output has no tabs and no trailing spaces on any line", () => {
  const records: readonly TelemetryRecord[] = [
    { kind: "failure", at: 0, seq: 0, sessionID: "s", phase: "step", errorClass: "quota" },
    { kind: "failure", at: 3, seq: 1, sessionID: "s", phase: "retry", errorClass: "provider", status: 429, attempt: 1 },
  ]
  const out = renderDebug(records)
  assert.ok(!out.includes("\t"), "no tab characters")
  for (const line of out.split("\n")) {
    assert.equal(line, line.replace(/[ \t]+$/, ""), `trailing whitespace on: ${JSON.stringify(line)}`)
  }
})
