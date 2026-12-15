import { test } from "node:test"
import assert from "node:assert/strict"
import { ASSESS_USAGE, parseAssessScope, parseScope, USAGE } from "../../../src/metrics/scope.ts"
import type { ScopeParse } from "../../../src/metrics/types.ts"

test("parseScope accepts every documented form", () => {
  const cases: ReadonlyArray<readonly [string, ScopeParse]> = [
    ["", { ok: true, scope: { kind: "latest" } }],
    ["   ", { ok: true, scope: { kind: "latest" } }],
    ["/metrics", { ok: true, scope: { kind: "latest" } }],
    ["/metrics   ", { ok: true, scope: { kind: "latest" } }],
    ["job 3", { ok: true, scope: { kind: "job", job: 3 } }],
    ["/metrics job 3", { ok: true, scope: { kind: "job", job: 3 } }],
    ["JOB 4", { ok: true, scope: { kind: "job", job: 4 } }],
    ["  /Metrics   job   5  ", { ok: true, scope: { kind: "job", job: 5 } }],
    ["session", { ok: true, scope: { kind: "session" } }],
    ["SESSION", { ok: true, scope: { kind: "session" } }],
    ["session ses_abc", { ok: true, scope: { kind: "session", sessionID: "ses_abc" } }],
    ["/metrics session ses_abc", { ok: true, scope: { kind: "session", sessionID: "ses_abc" } }],
    ["debug", { ok: true, scope: { kind: "debug" } }],
    ["debug 5", { ok: true, scope: { kind: "debug", limit: 5 } }],
    ["/metrics debug 7", { ok: true, scope: { kind: "debug", limit: 7 } }],
    ["save out.md", { ok: true, save: { scope: { kind: "latest" }, path: "out.md" } }],
    ["/metrics save job 3 out.md", { ok: true, save: { scope: { kind: "job", job: 3 }, path: "out.md" } }],
    ["/metrics save session out.md", { ok: true, save: { scope: { kind: "session" }, path: "out.md" } }],
    [
      "/metrics save session ses_x out.md",
      { ok: true, save: { scope: { kind: "session", sessionID: "ses_x" }, path: "out.md" } },
    ],
  ]
  for (const [input, expected] of cases) {
    assert.deepEqual(parseScope(input), expected, `input: ${JSON.stringify(input)}`)
  }
})

test("parseScope rejects bad input with the exact usage message", () => {
  const bad = [
    "job 0",
    "job -1",
    "job x",
    "job 1 2",
    "job",
    "session a b",
    "bogus",
    "/metrics bogus",
    "/metricsfoo",
    "debug x",
    "debug 0",
    "debug 1 2",
    "save",
    "save job 3",
    "save out.md extra",
  ]
  for (const input of bad) {
    const parsed = parseScope(input)
    assert.deepEqual(parsed, { ok: false, message: USAGE }, `input: ${JSON.stringify(input)}`)
    assert.equal(parsed.ok === false && parsed.message, USAGE)
  }
})

test("parseAssessScope accepts every documented form, tolerating case and spaces", () => {
  const cases: ReadonlyArray<readonly [string, ScopeParse]> = [
    ["", { ok: true, scope: { kind: "latest" } }],
    ["   ", { ok: true, scope: { kind: "latest" } }],
    ["/self-assessment", { ok: true, scope: { kind: "latest" } }],
    ["/self-assessment   ", { ok: true, scope: { kind: "latest" } }],
    ["job 3", { ok: true, scope: { kind: "job", job: 3 } }],
    ["/self-assessment job 3", { ok: true, scope: { kind: "job", job: 3 } }],
    ["JOB 4", { ok: true, scope: { kind: "job", job: 4 } }],
    ["  /Self-Assessment   job   5  ", { ok: true, scope: { kind: "job", job: 5 } }],
    ["session", { ok: true, scope: { kind: "session" } }],
    ["SESSION", { ok: true, scope: { kind: "session" } }],
    ["session ses_abc", { ok: true, scope: { kind: "session", sessionID: "ses_abc" } }],
    ["/self-assessment session ses_abc", { ok: true, scope: { kind: "session", sessionID: "ses_abc" } }],
  ]
  for (const [input, expected] of cases) {
    assert.deepEqual(parseAssessScope(input), expected, `input: ${JSON.stringify(input)}`)
  }
})

test("parseAssessScope rejects debug and malformed input with the exact usage message", () => {
  const bad = [
    "debug",
    "debug 5",
    "/self-assessment debug",
    "/metrics",
    "/metrics job 3",
    "job 0",
    "job -1",
    "job x",
    "job 1 2",
    "job",
    "session a b",
    "bogus",
    "/self-assessment bogus",
    "/self-assessmentfoo",
  ]
  for (const input of bad) {
    assert.deepEqual(parseAssessScope(input), { ok: false, message: ASSESS_USAGE }, `input: ${JSON.stringify(input)}`)
  }
})

