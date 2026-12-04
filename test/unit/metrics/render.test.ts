import { test } from "node:test"
import assert from "node:assert/strict"
import { fmtCount, fmtCost, fmtDuration, legend, renderJob, renderNotFound, renderSession } from "../../../src/metrics/render.ts"
import type { FailureClass, JobReport, ReportRow, RowKey, SessionReport, TierStats, Tokens } from "../../../src/metrics/types.ts"

function tokens(partial: Partial<Tokens> = {}): Tokens {
  return { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, reasoning: 0, ...partial }
}

function stats(partial: Partial<TierStats> = {}): TierStats {
  return {
    n: 0,
    esc: 0,
    fail: 0,
    blocked: 0,
    running: 0,
    busyMs: 0,
    tokens: tokens(),
    cost: { usd: 0, state: "exact" },
    ...partial,
  }
}

function row(key: RowKey, s: TierStats = stats()): ReportRow {
  return { key, stats: s }
}

function counts(partial: Partial<Record<FailureClass, number>> = {}): Record<FailureClass, number> {
  return { quota: 0, "rate-limit": 0, provider: 0, interrupted: 0, other: 0, ...partial }
}

function job(overrides: Partial<JobReport> = {}): JobReport {
  const rows = overrides.rows ?? [row("low"), row("medium"), row("high"), row("orch"), row("total")]
  return {
    sessionID: "ses_test",
    job: 1,
    status: "closed",
    start: 0,
    rows,
    blocked: [],
    failures: [],
    reconciled: 0,
    orchTruncated: false,
    ...overrides,
  }
}

function assertClean(text: string): void {
  assert.ok(!text.includes("\t"), "output contains a tab")
  for (const line of text.split("\n")) assert.equal(line, line.trimEnd(), `trailing space in: ${JSON.stringify(line)}`)
}

const LEGEND_LINES = [
  "**Legend**",
  "- **n** dispatches; **esc** escalated; **fail** errored with no reply",
  "- **busy** summed time of the tier's dispatches; the total row shows wall-clock time",
  "- **in** all prompt tokens, cache included; **cache** share of `in` served from cache",
  "- **out** output plus reasoning tokens; **in/n**, **out/n** averages per dispatch",
  "- **$** cost recorded by OpenCode; `n/a` = the model has no known price; `≥` = partial total",
]
const TRUNCATED_LINE = "- **≥** on orch and total: older orchestrator steps are no longer visible, so these are lower bounds"

test("fmtCount boundaries", () => {
  assert.equal(fmtCount(0), "0")
  assert.equal(fmtCount(999), "999")
  assert.equal(fmtCount(1000), "1.0k")
  assert.equal(fmtCount(1100), "1.1k")
  assert.equal(fmtCount(12_400), "12.4k")
  assert.equal(fmtCount(999_999), "1000.0k")
  assert.equal(fmtCount(1_000_000), "1.0M")
})

test("fmtDuration boundaries", () => {
  assert.equal(fmtDuration(0), "0m00s")
  assert.equal(fmtDuration(59_900), "0m59s")
  assert.equal(fmtDuration(59_000), "0m59s")
  assert.equal(fmtDuration(252_000), "4m12s")
  assert.equal(fmtDuration(3_600_000), "1h00m")
  assert.equal(fmtDuration(3_900_000), "1h05m")
  assert.equal(fmtDuration(-1), "0m00s")
  assert.equal(fmtDuration(Number.NaN), "0m00s")
})

test("fmtCost states and rounding", () => {
  assert.equal(fmtCost({ usd: 0, state: "na" }), "n/a")
  assert.equal(fmtCost({ usd: 0, state: "free" }), "$0")
  assert.equal(fmtCost({ usd: 0.31, state: "exact" }), "$0.31")
  assert.equal(fmtCost({ usd: 0, state: "exact" }), "$0.00")
  assert.equal(fmtCost({ usd: 0.73, state: "partial" }), "≥$0.73")
  assert.equal(fmtCost({ usd: 0.005, state: "exact" }), "$0.01")
})

test("legend text, with and without the truncation note", () => {
  assert.equal(legend(false), LEGEND_LINES.join("\n"))
  assert.equal(legend(), LEGEND_LINES.join("\n"))
  assert.equal(legend(true), [...LEGEND_LINES, TRUNCATED_LINE].join("\n"))
})

test("renderJob reproduces the documented example", () => {
  const report = job({
    job: 3,
    label: "typos + unique_words",
    status: "closed",
    rows: [
      row("low", stats({ n: 3, busyMs: 41_000, tokens: tokens({ input: 12_400, output: 1_100 }), cost: { usd: 0, state: "na" } })),
      row(
        "medium",
        stats({
          n: 2,
          esc: 1,
          busyMs: 112_000,
          tokens: tokens({ input: 27_840, cacheRead: 68_160, output: 8_200 }),
          cost: { usd: 0, state: "na" },
        }),
      ),
      row(
        "high",
        stats({
          n: 1,
          busyMs: 128_000,
          tokens: tokens({ input: 8_400, cacheRead: 201_600, output: 6_900 }),
          cost: { usd: 0.31, state: "exact" },
        }),
      ),
      row(
        "orch",
        stats({
          n: 7,
          busyMs: 55_000,
          tokens: tokens({ input: 12_740, cacheRead: 169_260, output: 3_400 }),
          cost: { usd: 0.42, state: "exact" },
        }),
      ),
      row(
        "total",
        stats({
          n: 6,
          esc: 1,
          busyMs: 252_000,
          tokens: tokens({ input: 61_380, cacheRead: 439_020, output: 19_600 }),
          cost: { usd: 0.73, state: "partial" },
        }),
      ),
    ],
  })

  const expected = [
    '**job 3** "typos + unique_words" · closed · wall 4m12s',
    "",
    "| tier | n | esc | fail | busy | in | cache | out | in/n | out/n | $ |",
    "|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|",
    "| low | 3 | 0 | 0 | 0m41s | 12.4k | 0% | 1.1k | 4.1k | 0.4k | n/a |",
    "| medium | 2 | 1 | 0 | 1m52s | 96.0k | 71% | 8.2k | 48.0k | 4.1k | n/a |",
    "| high | 1 | 0 | 0 | 2m08s | 210.0k | 96% | 6.9k | 210.0k | 6.9k | $0.31 |",
    "| orch | - | - | - | 0m55s | 182.0k | 93% | 3.4k | - | - | $0.42 |",
    "| **total** | 6 | 1 | 0 | **4m12s wall** | 500.4k | - | 19.6k | - | - | ≥$0.73 |",
    "",
    ...LEGEND_LINES,
  ].join("\n")

  const rendered = renderJob(report)
  assert.equal(rendered, expected)
  assertClean(rendered)
})

test("renderJob shows the status and omits the quotes for an unlabelled job", () => {
  const open = renderJob(job({ job: 1, status: "open", rows: [row("low"), row("medium"), row("high"), row("orch"), row("total")] }))
  assert.equal(open.split("\n")[0], "**job 1** · open · wall 0m00s")
  assert.ok(!open.split("\n")[0].includes('"'))

  const abandoned = renderJob(job({ job: 2, status: "abandoned" }))
  assert.equal(abandoned.split("\n")[0], "**job 2** · abandoned · wall 0m00s")
})

test("renderJob marks orch and total cells with ≥ when the steps are truncated", () => {
  const report = job({
    job: 2,
    rows: [
      row("low", stats({ n: 1, busyMs: 20_000, tokens: tokens({ input: 2000, output: 200 }), cost: { usd: 0.2, state: "exact" } })),
      row("medium"),
      row("high"),
      row(
        "orch",
        stats({
          n: 1,
          busyMs: 61_000,
          tokens: tokens({ input: 500, cacheRead: 500, output: 100 }),
          cost: { usd: 0.5, state: "partial" },
        }),
      ),
      row(
        "total",
        stats({
          n: 1,
          busyMs: 120_000,
          tokens: tokens({ input: 2500, cacheRead: 500, output: 300 }),
          cost: { usd: 0.7, state: "exact" },
        }),
      ),
    ],
    orchTruncated: true,
  })

  const expected = [
    "**job 2** · closed · wall 2m00s",
    "",
    "| tier | n | esc | fail | busy | in | cache | out | in/n | out/n | $ |",
    "|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|",
    "| low | 1 | 0 | 0 | 0m20s | 2.0k | 0% | 200 | 2.0k | 0.2k | $0.20 |",
    "| medium | - | - | - | - | - | - | - | - | - | - |",
    "| high | - | - | - | - | - | - | - | - | - | - |",
    "| orch | - | - | - | ≥1m01s | ≥1.0k | 50% | ≥100 | - | - | ≥$0.50 |",
    "| **total** | 1 | 0 | 0 | **≥2m00s wall** | ≥3.0k | - | ≥300 | - | - | ≥$0.70 |",
    "",
    ...LEGEND_LINES,
    TRUNCATED_LINE,
  ].join("\n")

  const rendered = renderJob(report)
  assert.equal(rendered, expected)
  assertClean(rendered)
})

test("renderJob lists blocked, running and reconciled dispatches under the table", () => {
  const report = job({
    rows: [
      row("low", stats({ n: 1, running: 1 })),
      row("medium", stats({ n: 1, running: 1 })),
      row("high"),
      row("orch"),
      row("total", stats({ n: 2, running: 2 })),
    ],
    blocked: [
      { tier: "low", childID: "c1" },
      { tier: "high", childID: "c2" },
    ],
    reconciled: 3,
  })

  const text = renderJob(report)
  const blocked = "Blocked: low c1, high c2"
  const running = "2 dispatch(es) still running: counted in n, not in busy."
  const reconciled = "3 dispatch(es) were found by reconciliation rather than recorded live."
  assert.ok(text.includes(blocked))
  assert.ok(text.includes(running))
  assert.ok(text.includes(reconciled))
  assert.ok(text.indexOf(blocked) < text.indexOf(running))
  assert.ok(text.indexOf(running) < text.indexOf(reconciled))
  assertClean(text)
})

test("renderJob prints one exact Failed line per tier with failures, in fixed class order", () => {
  const one = renderJob(job({ failures: [{ tier: "medium", counts: counts({ "rate-limit": 1, quota: 1 }) }] }))
  assert.ok(one.includes("Failed: medium 2 (quota 1, rate-limit 1)"))
  assertClean(one)

  const two = renderJob(
    job({
      failures: [
        { tier: "medium", counts: counts({ "rate-limit": 1, quota: 1 }) },
        { tier: "high", counts: counts({ other: 1, provider: 2 }) },
      ],
    }),
  )
  assert.ok(two.includes("Failed: medium 2 (quota 1, rate-limit 1)"))
  assert.ok(two.includes("Failed: high 3 (provider 2, other 1)"))
  assert.ok(two.indexOf("Failed: medium") < two.indexOf("Failed: high"))
  assertClean(two)
})

test("renderJob omits the Failed line when no tier has failures", () => {
  assert.ok(!renderJob(job()).includes("Failed:"))
})

test("the Failed lines sit right after the Blocked line, before the running and reconciled notes", () => {
  const report = job({
    rows: [row("low"), row("medium"), row("high"), row("orch"), row("total", stats({ n: 1, running: 1 }))],
    blocked: [{ tier: "low", childID: "c1" }],
    failures: [{ tier: "high", counts: counts({ interrupted: 1 }) }],
    reconciled: 1,
  })
  const text = renderJob(report)
  const blocked = "Blocked: low c1"
  const failed = "Failed: high 1 (interrupted 1)"
  const running = "1 dispatch(es) still running: counted in n, not in busy."
  const reconciled = "1 dispatch(es) were found by reconciliation rather than recorded live."
  assert.ok(text.indexOf(blocked) < text.indexOf(failed))
  assert.ok(text.indexOf(failed) < text.indexOf(running))
  assert.ok(text.indexOf(running) < text.indexOf(reconciled))
  assertClean(text)
})

test("a tier row with n = 0 is dashes in every cell but its name", () => {
  const text = renderJob(job({ rows: [row("low"), row("medium"), row("high"), row("orch"), row("total")] }))
  assert.ok(text.includes("| high | - | - | - | - | - | - | - | - | - | - |"))
})

test("renderSession renders the summed table and the job list", () => {
  const report: SessionReport = {
    sessionID: "ses_abc",
    rows: [
      row("low", stats({ n: 2, busyMs: 60_000, tokens: tokens({ input: 3000, output: 400 }), cost: { usd: 0.1, state: "exact" } })),
      row("medium"),
      row("high"),
      row(
        "orch",
        stats({ n: 1, busyMs: 30_000, tokens: tokens({ input: 500, cacheRead: 500, output: 100 }), cost: { usd: 0.05, state: "exact" } }),
      ),
      row(
        "total",
        stats({ n: 2, busyMs: 90_000, tokens: tokens({ input: 3500, cacheRead: 500, output: 500 }), cost: { usd: 0.15, state: "exact" } }),
      ),
    ],
    jobs: [
      {
        job: 1,
        label: "alpha",
        status: "closed",
        start: 0,
        total: stats({ n: 2, busyMs: 60_000, cost: { usd: 0.1, state: "exact" } }),
      },
      {
        job: 2,
        status: "abandoned",
        start: 1,
        total: stats({ n: 0, busyMs: 30_000, cost: { usd: 0.05, state: "exact" } }),
      },
    ],
    orchTruncated: false,
  }

  const expected = [
    "**session ses_abc** · 2 job(s)",
    "",
    "| tier | n | esc | fail | busy | in | cache | out | in/n | out/n | $ |",
    "|---|--:|--:|--:|--:|--:|--:|--:|--:|--:|--:|",
    "| low | 2 | 0 | 0 | 1m00s | 3.0k | 0% | 400 | 1.5k | 0.2k | $0.10 |",
    "| medium | - | - | - | - | - | - | - | - | - | - |",
    "| high | - | - | - | - | - | - | - | - | - | - |",
    "| orch | - | - | - | 0m30s | 1.0k | 50% | 100 | - | - | $0.05 |",
    "| **total** | 2 | 0 | 0 | **1m30s busy** | 4.0k | - | 500 | - | - | $0.15 |",
    "",
    "Jobs:",
    '- **#1** "alpha" · closed · 2 disp · 0 esc · 0 fail · 1m00s · $0.10',
    "- **#2** · abandoned · 0 disp · 0 esc · 0 fail · 0m30s · $0.05",
    "",
    ...LEGEND_LINES,
  ].join("\n")

  const rendered = renderSession(report)
  assert.equal(rendered, expected)
  assertClean(rendered)
})

test("renderSession keeps an other row before total and without per-dispatch averages", () => {
  const report: SessionReport = {
    sessionID: "ses_other",
    rows: [
      row("low"),
      row("medium"),
      row("high"),
      row("orch", stats({ n: 1, busyMs: 1000, tokens: tokens({ input: 100, output: 10 }), cost: { usd: 0.01, state: "exact" } })),
      row("other", stats({ n: 2, busyMs: 2000, tokens: tokens({ input: 200, output: 20 }), cost: { usd: 0.02, state: "exact" } })),
      row("total", stats({ n: 3, busyMs: 3000, tokens: tokens({ input: 300, output: 30 }), cost: { usd: 0.03, state: "exact" } })),
    ],
    jobs: [],
    orchTruncated: false,
  }

  const text = renderSession(report)
  const orchAt = text.indexOf("| orch |")
  const otherAt = text.indexOf("| other |")
  const totalAt = text.indexOf("| **total** |")
  assert.ok(orchAt >= 0 && otherAt > orchAt && totalAt > otherAt)
  assert.ok(text.includes("| other | 2 | 0 | 0 | 0m02s | 200 | 0% | 20 | - | - | $0.02 |"))
  assert.ok(text.includes("**session ses_other** · 0 job(s)"))
  assert.ok(text.includes("Jobs:\n\n"))
  assertClean(text)
})

test("renderSession marks the total busy cell with ≥ when truncated", () => {
  const report: SessionReport = {
    sessionID: "ses_trunc",
    rows: [row("low"), row("medium"), row("high"), row("orch"), row("total", stats({ busyMs: 65_000 }))],
    jobs: [],
    orchTruncated: true,
  }
  const text = renderSession(report)
  assert.ok(text.includes("| **total** | 0 | 0 | 0 | **≥1m05s busy** |"))
  assert.ok(text.endsWith(TRUNCATED_LINE))
})

test("renderNotFound covers every scope", () => {
  const latest = "No jobs recorded for this session yet. Metrics appear once the orchestrator has started a job."
  assert.equal(renderNotFound({ kind: "latest" }), latest)
  assert.equal(renderNotFound({ kind: "job", job: 7 }), "Job 7 was not found in this session.")
  assert.equal(renderNotFound({ kind: "session", sessionID: "ses_x" }), "No jobs recorded for session ses_x.")
  assert.equal(renderNotFound({ kind: "session" }), latest)
  assert.equal(renderNotFound({ kind: "debug" }), "No debug records. Enable the telemetry option to collect them.")
  assert.equal(renderNotFound({ kind: "debug", job: 3 }), "No debug records. Enable the telemetry option to collect them.")
})

// ---- Controls and bidi formatting ------------------------------------------------------------------------

test("control and bidi characters in labels, session ids and blocked child ids become '?'", () => {
  const rendered = renderJob(job({ job: 1, label: "evil\u001b[2J\u0007\u202e" }))
  assert.ok(rendered.startsWith('**job 1** "evil?[2J??" · closed'))
  assert.ok(!rendered.includes("\u001b"))
  assert.ok(!rendered.includes("\u0007"))
  assert.ok(!rendered.includes("\u202e"))

  const session = renderSession({
    sessionID: "ses\u001b[2J\u202e",
    rows: [row("total", stats())],
    jobs: [],
    orchTruncated: false,
  })
  assert.ok(session.startsWith("**session ses?[2J?**"))
  assert.ok(!session.includes("\u001b"))
  assert.ok(!session.includes("\u202e"))

  const blocked = renderJob(job({ blocked: [{ tier: "low", childID: "child\u001b[2J" }] }))
  assert.ok(blocked.includes("Blocked: low child?[2J"))
  assert.ok(!blocked.includes("\u001b"))
})
