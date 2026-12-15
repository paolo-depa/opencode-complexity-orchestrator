import { test } from "node:test"
import assert from "node:assert/strict"
import { parseIamhereInput, renderIamhere } from "../../../src/metrics/iamhere.ts"
import type { IamhereJob, IamhereTask } from "../../../src/metrics/iamhere.ts"

const JOB2: IamhereJob = { job: 2, label: "Word count helpers", status: "open" }
const JOB2_OPEN: IamhereJob = { job: 2, status: "open" }
const JOB2_CLOSED: IamhereJob = { job: 2, label: "Word count helpers", status: "closed" }

function lines(...text: readonly string[]): string {
  return text.join("\n")
}

// ---- The literal examples -----------------------------------------------------------------------------------

test("example A: a running task places the marker after its wave", () => {
  const tasks: IamhereTask[] = [
    { id: "T1", tier: "low", status: "done", goal: "Fix typo in README", wave: 1 },
    { id: "T2", tier: "medium", status: "running", goal: "Add unique-words function", wave: 1 },
    { id: "T3", tier: "low", status: "pending", goal: "Write DECISION.md", wave: 2 },
    { id: "T4", tier: "low", status: "pending", goal: "Final check of the repo", wave: 3 },
  ]
  assert.equal(
    renderIamhere(JOB2, tasks),
    lines(
      '**job 2** "Word count helpers" · open',
      "",
      '- wave 1 · T1 low ✓ "Fix typo in README"',
      '- wave 1 · T2 medium ● "Add unique-words function"',
      "- ▲ **you are here** · T2 running",
      '- wave 2 · T3 low ○ "Write DECISION.md"',
      '- wave 3 · T4 low ○ "Final check of the repo"',
    ),
  )
})

test("example B: no running task places the marker before the first pending wave", () => {
  const tasks: IamhereTask[] = [
    { id: "T1", tier: "low", status: "done", goal: "Fix typo in README", wave: 1 },
    { id: "T2", tier: "medium", status: "done", goal: "Add unique-words function", wave: 1 },
    { id: "T3", tier: "low", status: "pending", goal: "Write DECISION.md", wave: 2 },
    { id: "T4", tier: "low", status: "pending", goal: "Final check of the repo", wave: 3 },
  ]
  assert.equal(
    renderIamhere(JOB2, tasks),
    lines(
      '**job 2** "Word count helpers" · open',
      "",
      '- wave 1 · T1 low ✓ "Fix typo in README"',
      '- wave 1 · T2 medium ✓ "Add unique-words function"',
      "- ▲ **you are here** · next: wave 2",
      '- wave 2 · T3 low ○ "Write DECISION.md"',
      '- wave 3 · T4 low ○ "Final check of the repo"',
    ),
  )
})

test("example C: an escalated task and its running re-dispatch", () => {
  const tasks: IamhereTask[] = [
    { id: "T1", tier: "low", status: "done", goal: "Fix typo in README", wave: 1 },
    { id: "T2", tier: "medium", status: "escalated", goal: "Add unique-words function", wave: 1, escalatedTo: "high" },
    { id: "T2b", tier: "high", status: "running", goal: "Add unique-words function", wave: 2 },
    { id: "T3", tier: "low", status: "pending", goal: "Write DECISION.md", wave: 3 },
  ]
  assert.equal(
    renderIamhere(JOB2, tasks),
    lines(
      '**job 2** "Word count helpers" · open',
      "",
      '- wave 1 · T1 low ✓ "Fix typo in README"',
      '- wave 1 · T2 medium →high "Add unique-words function"',
      '- wave 2 · T2b high ● "Add unique-words function"',
      "- ▲ **you are here** · T2b running",
      '- wave 3 · T3 low ○ "Write DECISION.md"',
    ),
  )
})

test("example D: a blocked task with nothing running or pending places a stopped marker", () => {
  const tasks: IamhereTask[] = [
    { id: "T1", tier: "low", status: "done", goal: "Fix typo in README", wave: 1 },
    { id: "T2", tier: "medium", status: "blocked", goal: "Add unique-words function", wave: 1 },
  ]
  assert.equal(
    renderIamhere(JOB2, tasks),
    lines(
      '**job 2** "Word count helpers" · open',
      "",
      '- wave 1 · T1 low ✓ "Fix typo in README"',
      '- wave 1 · T2 medium ⊘ "Add unique-words function"',
      "- ▲ **you are here** · T2 stopped",
    ),
  )
})

test("example E: all done places the marker after the last bullet", () => {
  const tasks: IamhereTask[] = [
    { id: "T1", tier: "low", status: "done", goal: "Fix typo in README", wave: 1 },
    { id: "T2", tier: "medium", status: "done", goal: "Add unique-words function", wave: 1 },
  ]
  assert.equal(
    renderIamhere(JOB2_CLOSED, tasks),
    lines(
      '**job 2** "Word count helpers" · closed',
      "",
      '- wave 1 · T1 low ✓ "Fix typo in README"',
      '- wave 1 · T2 medium ✓ "Add unique-words function"',
      "- ▲ **you are here** · all tasks done",
    ),
  )
})

test("example F: no tasks shows the unknown position bullet", () => {
  assert.equal(
    renderIamhere(JOB2, []),
    lines(
      '**job 2** "Word count helpers" · open',
      "",
      "- no tasks to show: position unknown",
    ),
  )
})

test("example G: no job marker renders the unknown header", () => {
  const tasks: IamhereTask[] = [{ id: "T1", tier: "low", status: "running", goal: "Do it", wave: 1 }]
  assert.equal(
    renderIamhere(undefined, tasks),
    lines(
      "**job ?** · unknown",
      "",
      '- wave 1 · T1 low ● "Do it"',
      "- ▲ **you are here** · T1 running",
    ),
  )
})

// ---- Header label handling ----------------------------------------------------------------------------------

test("example H: an absent, whitespace-only or all-markup label is omitted", () => {
  const tasks: IamhereTask[] = [{ id: "T1", tier: "low", status: "done", goal: "Do it", wave: 1 }]
  const expectedHeader = "**job 2** · open"
  for (const label of [undefined, "   ", "|<>[]*_~"]) {
    const job: IamhereJob = label === undefined ? JOB2_OPEN : { job: 2, label, status: "open" }
    const output = renderIamhere(job, tasks)
    assert.equal(output.split("\n")[0], expectedHeader, `label ${JSON.stringify(label)}`)
  }
})

// ---- Parallel running tasks ---------------------------------------------------------------------------------

test("example I: two parallel running tasks share one marker after the last wave-1 bullet", () => {
  const tasks: IamhereTask[] = [
    { id: "T2", tier: "low", status: "running", goal: "one", wave: 1 },
    { id: "T3", tier: "high", status: "running", goal: "two", wave: 1 },
  ]
  assert.equal(
    renderIamhere(JOB2, tasks),
    lines(
      '**job 2** "Word count helpers" · open',
      "",
      '- wave 1 · T2 low ● "one"',
      '- wave 1 · T3 high ● "two"',
      "- ▲ **you are here** · T2, T3 running",
    ),
  )
})

// ---- Rule precedence ----------------------------------------------------------------------------------------

test("running beats pending, and pending beats stopped", () => {
  const runningBeatsPending: IamhereTask[] = [
    { id: "T1", tier: "low", status: "pending", goal: "later", wave: 1 },
    { id: "T2", tier: "low", status: "running", goal: "now", wave: 2 },
  ]
  const rb = renderIamhere(JOB2, runningBeatsPending)
  assert.ok(rb.includes("T2 running"), rb)
  assert.ok(!rb.includes("next: wave"), rb)

  const pendingBeatsStopped: IamhereTask[] = [
    { id: "T1", tier: "high", status: "escalated", goal: "gave up", wave: 1, escalatedTo: "high" },
    { id: "T2", tier: "low", status: "pending", goal: "still to do", wave: 2 },
  ]
  const pb = renderIamhere(JOB2, pendingBeatsStopped)
  assert.ok(pb.includes("next: wave 2"), pb)
  assert.ok(!pb.includes("stopped"), pb)
})

// ---- Ordering -----------------------------------------------------------------------------------------------

test("tasks sort by wave, stable inside a wave, and non-contiguous waves are shown as given", () => {
  const tasks: IamhereTask[] = [
    { id: "T3", tier: "low", status: "done", goal: "c", wave: 5 },
    { id: "T1", tier: "low", status: "done", goal: "a", wave: 1 },
    { id: "T2", tier: "low", status: "done", goal: "b", wave: 1 },
    { id: "T4", tier: "low", status: "done", goal: "d", wave: 9 },
  ]
  const output = renderIamhere(JOB2, tasks)
  const body = output.split("\n").slice(2)
  assert.deepEqual(
    body.slice(0, 4),
    [
      '- wave 1 · T1 low ✓ "a"',
      '- wave 1 · T2 low ✓ "b"',
      '- wave 5 · T3 low ✓ "c"',
      '- wave 9 · T4 low ✓ "d"',
    ],
  )
  assert.equal(body[body.length - 1], "- ▲ **you are here** · all tasks done")
})

// ---- Invariants over the examples ---------------------------------------------------------------------------

test("every rendering has one marker (none when empty), an empty second line and only bullets in the body", () => {
  const cases: Array<{ readonly output: string; readonly marker: boolean }> = [
    {
      output: renderIamhere(JOB2, [
        { id: "T1", tier: "low", status: "done", goal: "a", wave: 1 },
        { id: "T2", tier: "medium", status: "running", goal: "b", wave: 1 },
      ]),
      marker: true,
    },
    {
      output: renderIamhere(JOB2, [{ id: "T1", tier: "low", status: "pending", goal: "a", wave: 1 }]),
      marker: true,
    },
    {
      output: renderIamhere(JOB2, [{ id: "T1", tier: "low", status: "blocked", goal: "a", wave: 1 }]),
      marker: true,
    },
    {
      output: renderIamhere(JOB2, [{ id: "T1", tier: "low", status: "done", goal: "a", wave: 1 }]),
      marker: true,
    },
    { output: renderIamhere(JOB2, []), marker: false },
    { output: renderIamhere(undefined, [{ id: "T1", tier: "low", status: "running", goal: "a", wave: 1 }]), marker: true },
  ]
  for (const { output, marker } of cases) {
    const parts = output.split("\n")
    assert.equal(parts[1], "", output)
    for (const line of parts.slice(2)) assert.ok(line.startsWith("- "), output)
    const count = (output.match(/you are here/g) ?? []).length
    assert.equal(count, marker ? 1 : 0, output)
  }
})

// ---- Size ---------------------------------------------------------------------------------------------------

test("the view stays within 15 lines at the maximum size", () => {
  const byWave: IamhereTask[] = Array.from({ length: 12 }, (_unused, i) => ({
    id: `T${i + 1}`,
    tier: "low" as const,
    status: "done" as const,
    goal: `task ${i + 1}`,
    wave: i + 1,
  }))
  const oneWave: IamhereTask[] = byWave.map((task) => ({ ...task, wave: 1 }))
  for (const tasks of [byWave, oneWave]) {
    assert.ok(renderIamhere(JOB2, tasks).split("\n").length <= 15)
  }
})

// ---- Cleaning -----------------------------------------------------------------------------------------------

test("goals and labels are cleaned to a single plain line", () => {
  const goal = 'Fix *bold* `x` | a_b\nnext "q"'
  const tasks: IamhereTask[] = [{ id: "T9", tier: "low", status: "done", goal, wave: 1 }]
  assert.equal(
    renderIamhere(JOB2_OPEN, tasks),
    lines(
      "**job 2** · open",
      "",
      '- wave 1 · T9 low ✓ "Fix bold x a b next \'q\'"',
      "- ▲ **you are here** · all tasks done",
    ),
  )
})

test("an all-markup goal renders the bullet without a quoted goal", () => {
  const tasks: IamhereTask[] = [{ id: "T9", tier: "low", status: "done", goal: "*_<>[]", wave: 1 }]
  const output = renderIamhere(JOB2_OPEN, tasks)
  assert.ok(output.includes("- wave 1 · T9 low ✓\n"), output)
})

test("an escalated task without a target renders the unknown arrow", () => {
  const tasks: IamhereTask[] = [{ id: "T1", tier: "medium", status: "escalated", goal: "stuck", wave: 1 }]
  const output = renderIamhere(JOB2, tasks)
  assert.ok(output.includes('- wave 1 · T1 medium →? "stuck"'), output)
  assert.ok(output.includes("- ▲ **you are here** · T1 stopped"), output)
})

// ---- Parsing ------------------------------------------------------------------------------------------------

const good = { id: "T1", tier: "low", status: "done", goal: "Fix typo", wave: 1 }

test("parse accepts a valid payload, an escalated entry and an empty array", () => {
  const valid = parseIamhereInput({ tasks: [good] })
  assert.ok(valid.ok)
  if (valid.ok) assert.deepEqual(valid.tasks, [good])

  const escalated = parseIamhereInput({
    tasks: [{ id: "T2", tier: "medium", status: "escalated", goal: "g", wave: 2, escalatedTo: "high" }],
  })
  assert.ok(escalated.ok)
  if (escalated.ok) {
    assert.deepEqual(escalated.tasks[0], {
      id: "T2",
      tier: "medium",
      status: "escalated",
      goal: "g",
      wave: 2,
      escalatedTo: "high",
    })
  }

  const empty = parseIamhereInput({ tasks: [] })
  assert.ok(empty.ok)
  if (empty.ok) assert.deepEqual(empty.tasks, [])
})

test("parse returns the rejects from the error table, each a short single line", () => {
  const tooMany = Array.from({ length: 13 }, (_unused, i) => ({
    id: `T${i}`,
    tier: "low",
    status: "done",
    goal: "x",
    wave: 1,
  }))
  const cases: Array<{ readonly input: unknown; readonly message: string }> = [
    { input: null, message: "invalid input: expected an object with a tasks array" },
    { input: [], message: "invalid input: expected an object with a tasks array" },
    { input: "x", message: "invalid input: expected an object with a tasks array" },
    { input: { tasks: [], extra: 1 }, message: "invalid input: unknown field" },
    { input: { tasks: "x" }, message: "invalid input: tasks must be an array" },
    { input: { tasks: tooMany }, message: "invalid input: at most 12 tasks" },
    { input: { tasks: [null] }, message: "invalid input: task 1 is not an object" },
    { input: { tasks: [{ ...good, foo: 1 }] }, message: "invalid input: task 1 has an unknown field" },
    {
      input: { tasks: [{ ...good, id: "T 1" }] },
      message: "invalid input: task 1 id must be 1 to 8 letters, digits, dots or dashes",
    },
    {
      input: { tasks: [{ ...good, id: "T12345678" }] },
      message: "invalid input: task 1 id must be 1 to 8 letters, digits, dots or dashes",
    },
    { input: { tasks: [{ ...good, tier: "xl" }] }, message: "invalid input: task 1 tier must be low, medium or high" },
    {
      input: { tasks: [{ ...good, status: "nope" }] },
      message: "invalid input: task 1 status must be done, running, pending, blocked or escalated",
    },
    { input: { tasks: [{ ...good, goal: "" }] }, message: "invalid input: task 1 goal must be 1 to 60 characters" },
    { input: { tasks: [{ ...good, goal: "   " }] }, message: "invalid input: task 1 goal must be 1 to 60 characters" },
    {
      input: { tasks: [{ ...good, goal: "x".repeat(61) }] },
      message: "invalid input: task 1 goal must be 1 to 60 characters",
    },
    { input: { tasks: [{ ...good, wave: 0 }] }, message: "invalid input: task 1 wave must be an integer from 1 to 12" },
    {
      input: { tasks: [{ ...good, wave: 13 }] },
      message: "invalid input: task 1 wave must be an integer from 1 to 12",
    },
    {
      input: { tasks: [{ ...good, wave: 1.5 }] },
      message: "invalid input: task 1 wave must be an integer from 1 to 12",
    },
    {
      input: { tasks: [{ ...good, escalatedTo: "high" }] },
      message: "invalid input: task 1 escalatedTo needs status escalated",
    },
    {
      input: { tasks: [{ ...good, status: "escalated", escalatedTo: "xl" }] },
      message: "invalid input: task 1 escalatedTo must be low, medium or high",
    },
    { input: { tasks: [good, { ...good }] }, message: "invalid input: duplicate task id" },
  ]

  for (const { input, message } of cases) {
    const parsed = parseIamhereInput(input)
    assert.equal(parsed.ok, false, JSON.stringify(input))
    if (!parsed.ok) {
      assert.equal(parsed.message, message, JSON.stringify(input))
      assert.equal(parsed.message.split("\n").length, 1)
      assert.ok(parsed.message.length <= 120, parsed.message)
    }
  }
})

test("parse never mutates the input and returns fresh task objects", () => {
  const input = { tasks: [{ ...good }] }
  const snapshot = JSON.stringify(input)
  const parsed = parseIamhereInput(input)
  assert.equal(JSON.stringify(input), snapshot)
  assert.ok(parsed.ok)
  if (parsed.ok) assert.notEqual(parsed.tasks[0], input.tasks[0])
})
