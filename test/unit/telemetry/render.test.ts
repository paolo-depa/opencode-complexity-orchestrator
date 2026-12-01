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

// ---- Golden strings, one per record kind ----------------------------------------------------------------

test("a setup record joins list fields and renders the rules", () => {
  const record: TelemetryRecord = {
    kind: "setup",
    at: 0,
    seq: 7,
    buildId: "b1",
    version: "1.2.3",
    optionErrors: ["replies", "remote"],
    unknownModels: ["acme/ghost"],
    rules: { low: 1, medium: 2, high: 3 },
  }
  assert.equal(
    renderDebug([record]),
    expected([
      "00:00:00 #7 setup buildId=b1 version=1.2.3 optionErrors=replies,remote unknownModels=acme/ghost rules=low:1,medium:2,high:3",
    ]),
  )
})

test("a dispatch record renders its fields in order", () => {
  const record: TelemetryRecord = {
    kind: "dispatch",
    at: 3723000,
    seq: 8,
    parentID: "ses_p",
    childID: "ses_c",
    tier: "medium",
    model: "acme/m1",
    job: 2,
  }
  assert.equal(
    renderDebug([record]),
    expected(["01:02:03 #8 dispatch parentID=ses_p childID=ses_c tier=medium model=acme/m1 job=2"]),
  )
})

test("an outcome record renders failure, status and reply", () => {
  const record: TelemetryRecord = {
    kind: "outcome",
    at: 86399000,
    seq: 9,
    childID: "ses_c",
    tier: "high",
    outcome: "failed",
    failure: "provider",
    status: 500,
    replyHead: "boom",
  }
  assert.equal(
    renderDebug([record]),
    expected(["23:59:59 #9 outcome childID=ses_c tier=high outcome=failed failure=provider status=500 replyHead=boom"]),
  )
})

test("a permission record renders its fields", () => {
  const record: TelemetryRecord = {
    kind: "permission",
    at: 1000,
    seq: 10,
    sessionID: "ses_p",
    agent: "build",
    action: "bash",
    ruleClass: "remote-shell",
    effect: "deny",
  }
  assert.equal(
    renderDebug([record]),
    expected(["00:00:01 #10 permission sessionID=ses_p agent=build action=bash ruleClass=remote-shell effect=deny"]),
  )
})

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
  const dispatch: TelemetryRecord = { kind: "dispatch", at: 0, seq: 1, parentID: "p", childID: "c", tier: "low" }
  const line = renderDebug([dispatch]).split("\n").find((l) => l.startsWith("00:00:00 #1 dispatch"))
  assert.equal(line, "00:00:00 #1 dispatch parentID=p childID=c tier=low")
  assert.ok(!line?.includes("model="))
  assert.ok(!line?.includes("job="))

  const outcome: TelemetryRecord = { kind: "outcome", at: 0, seq: 2, childID: "c", tier: "low", outcome: "done" }
  assert.ok(!renderDebug([outcome]).includes("failure="))
  assert.ok(!renderDebug([outcome]).includes("status="))
  assert.ok(!renderDebug([outcome]).includes("replyHead="))

  const failure: TelemetryRecord = { kind: "failure", at: 0, seq: 3, sessionID: "s", phase: "step", errorClass: "other" }
  assert.ok(!renderDebug([failure]).includes("status="))
  assert.ok(!renderDebug([failure]).includes("attempt="))
})

// ---- Quoting, truncation and backtick replacement --------------------------------------------------------

test("a value with spaces is quoted and backticks become apostrophes", () => {
  const record: TelemetryRecord = {
    kind: "outcome",
    at: 0,
    seq: 1,
    childID: "c",
    tier: "low",
    outcome: "done",
    replyHead: "hello `world` here",
  }
  const out = renderDebug([record])
  const line = out.split("\n").find((l) => l.startsWith("00:00:00 #1 outcome"))
  assert.equal(line, "00:00:00 #1 outcome childID=c tier=low outcome=done replyHead=\"hello 'world' here\"")
  assert.ok(!line?.includes("\u0060"), "the record line must contain no backtick")
})

test("a value is truncated to 60 characters before quoting", () => {
  const padded = "x ".repeat(50) // 100 characters
  const record: TelemetryRecord = {
    kind: "outcome",
    at: 0,
    seq: 1,
    childID: "c",
    tier: "low",
    outcome: "done",
    replyHead: padded,
  }
  const line = renderDebug([record]).split("\n").find((l) => l.startsWith("00:00:00 #1 outcome"))
  assert.equal(line, `00:00:00 #1 outcome childID=c tier=low outcome=done replyHead="${"x ".repeat(30)}"`)
})

test("a long value without spaces is truncated and not quoted", () => {
  const record: TelemetryRecord = {
    kind: "outcome",
    at: 0,
    seq: 1,
    childID: "c",
    tier: "low",
    outcome: "done",
    replyHead: "a".repeat(61),
  }
  const line = renderDebug([record]).split("\n").find((l) => l.startsWith("00:00:00 #1 outcome"))
  assert.equal(line, `00:00:00 #1 outcome childID=c tier=low outcome=done replyHead=${"a".repeat(60)}`)
})

test("tabs and line breaks in a value become spaces, keeping one line per record", () => {
  const record: TelemetryRecord = {
    kind: "outcome",
    at: 0,
    seq: 1,
    childID: "c",
    tier: "low",
    outcome: "done",
    replyHead: "a\tb\nc",
  }
  const out = renderDebug([record])
  const line = out.split("\n").find((l) => l.startsWith("00:00:00 #1 outcome"))
  assert.equal(line, "00:00:00 #1 outcome childID=c tier=low outcome=done replyHead=\"a b c\"")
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
    { kind: "setup", at: 0, seq: 0, buildId: "b", version: "v", optionErrors: [], unknownModels: [], rules: { low: 0, medium: 0, high: 0 } },
    { kind: "dispatch", at: 1, seq: 1, parentID: "p", childID: "c", tier: "low", model: "m/n", job: 1 },
    { kind: "outcome", at: 2, seq: 2, childID: "c", tier: "low", outcome: "done", replyHead: "a b" },
    { kind: "permission", at: 3, seq: 3, sessionID: "s", agent: "a", action: "act", ruleClass: "c", effect: "ask" },
    { kind: "failure", at: 4, seq: 4, sessionID: "s", phase: "execution", errorClass: "quota", status: 429, attempt: 1 },
  ]
  const out = renderDebug(records)
  assert.ok(!out.includes("\t"), "no tab characters")
  for (const line of out.split("\n")) {
    assert.equal(line, line.replace(/[ \t]+$/, ""), `trailing whitespace on: ${JSON.stringify(line)}`)
  }
})

test("empty list fields render as empty values", () => {
  const record: TelemetryRecord = {
    kind: "setup",
    at: 0,
    seq: 0,
    buildId: "b",
    version: "v",
    optionErrors: [],
    unknownModels: [],
    rules: { low: 1, medium: 2, high: 3 },
  }
  assert.equal(
    renderDebug([record]),
    expected(["00:00:00 #0 setup buildId=b version=v optionErrors= unknownModels= rules=low:1,medium:2,high:3"]),
  )
})
