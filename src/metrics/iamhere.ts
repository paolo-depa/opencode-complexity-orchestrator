// Deterministic rendering of the `/iamhere` plan view: turns the plan the orchestrator reports as data
// into a compact bullet list with exactly one "you are here" marker. Pure: no I/O, no clock, no host
// access. The position is derived from the task statuses, never supplied by the caller.
//
// Why: ADR 0015 (deterministic iamhere rendering).

import { COMPLEXITIES } from "../tiers.ts"
import type { Complexity } from "../tiers.ts"
import type { JobMarker } from "./types.ts"

/** The fixed limits the schema and the validator share. */
export const IAMHERE_LIMITS = { maxTasks: 12, maxGoal: 60, maxWave: 12 } as const

/** A task id: 1 to 8 letters, digits, dots or dashes. */
export const IAMHERE_ID_PATTERN = "^[A-Za-z0-9.-]{1,8}$"

/** The statuses a plan task may have. */
export const IAMHERE_STATUSES = ["done", "running", "pending", "blocked", "escalated"] as const
export type IamhereStatus = (typeof IAMHERE_STATUSES)[number]

/** One task of the plan, as the orchestrator reports it. */
export interface IamhereTask {
  readonly id: string
  readonly tier: Complexity
  readonly status: IamhereStatus
  readonly goal: string
  readonly wave: number // integer 1..12
  readonly escalatedTo?: Complexity // only with status "escalated"
}

/** The job facts the header shows (the latest job of the caller's session). */
export type IamhereJob = Pick<JobMarker, "job" | "label" | "status">

export type IamhereParse =
  | { readonly ok: true; readonly tasks: readonly IamhereTask[] }
  | { readonly ok: false; readonly message: string }

// ---- Text cleaning ------------------------------------------------------------------------------------------

/** Quotes, control characters and Markdown/inline markup that would break the one-line view. */
// oxlint-disable-next-line no-control-regex, no-useless-escape -- the class must strip control characters, and the bracket escapes keep `[]` literal inside it.
const MARKUP = /[\u0000-\u001f\u007f`*_~|\\<>\[\]]/g

/** Plain single-line text: `"` becomes `'`, markup becomes spaces, runs of whitespace collapse. */
function plain(text: string): string {
  return text
    .replace(/"/g, "'")
    .replace(MARKUP, " ")
    .replace(/\s+/g, " ")
    .trim()
}

// ---- Parsing ------------------------------------------------------------------------------------------------

const ID_RE = new RegExp(IAMHERE_ID_PATTERN)
const TASK_KEYS = new Set(["id", "tier", "status", "goal", "wave", "escalatedTo"])

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function isComplexity(value: unknown): value is Complexity {
  return typeof value === "string" && (COMPLEXITIES as readonly string[]).includes(value)
}

function isStatus(value: unknown): value is IamhereStatus {
  return typeof value === "string" && (IAMHERE_STATUSES as readonly string[]).includes(value)
}

/**
 * Validates the tool input into fresh tasks. Strict, total, never throws: the first failure returns a
 * fixed one-line message that never echoes the input.
 */
export function parseIamhereInput(input: unknown): IamhereParse {
  if (!isPlainObject(input)) return { ok: false, message: "invalid input: expected an object with a tasks array" }
  for (const key of Object.keys(input)) {
    if (key !== "tasks") return { ok: false, message: "invalid input: unknown field" }
  }

  const rawTasks = input.tasks
  if (!Array.isArray(rawTasks)) return { ok: false, message: "invalid input: tasks must be an array" }
  if (rawTasks.length > IAMHERE_LIMITS.maxTasks) return { ok: false, message: "invalid input: at most 12 tasks" }

  const tasks: IamhereTask[] = []
  for (let i = 0; i < rawTasks.length; i += 1) {
    const n = i + 1
    const raw: unknown = rawTasks[i]
    if (!isPlainObject(raw)) return { ok: false, message: `invalid input: task ${n} is not an object` }
    for (const key of Object.keys(raw)) {
      if (!TASK_KEYS.has(key)) return { ok: false, message: `invalid input: task ${n} has an unknown field` }
    }

    const id = raw.id
    if (typeof id !== "string" || !ID_RE.test(id)) {
      return { ok: false, message: `invalid input: task ${n} id must be 1 to 8 letters, digits, dots or dashes` }
    }
    const tier = raw.tier
    if (!isComplexity(tier)) return { ok: false, message: `invalid input: task ${n} tier must be low, medium or high` }
    const status = raw.status
    if (!isStatus(status)) {
      return { ok: false, message: `invalid input: task ${n} status must be done, running, pending, blocked or escalated` }
    }
    const goal = raw.goal
    if (typeof goal !== "string" || goal.length > IAMHERE_LIMITS.maxGoal || goal.trim().length === 0) {
      return { ok: false, message: `invalid input: task ${n} goal must be 1 to 60 characters` }
    }
    const wave = raw.wave
    if (typeof wave !== "number" || !Number.isInteger(wave) || wave < 1 || wave > IAMHERE_LIMITS.maxWave) {
      return { ok: false, message: `invalid input: task ${n} wave must be an integer from 1 to 12` }
    }

    let escalatedTo: Complexity | undefined
    const rawEscalated = raw.escalatedTo
    if (rawEscalated !== undefined) {
      if (!isComplexity(rawEscalated)) {
        return { ok: false, message: `invalid input: task ${n} escalatedTo must be low, medium or high` }
      }
      if (status !== "escalated") {
        return { ok: false, message: `invalid input: task ${n} escalatedTo needs status escalated` }
      }
      escalatedTo = rawEscalated
    }

    tasks.push({
      id,
      tier,
      status,
      goal,
      wave,
      ...(escalatedTo !== undefined ? { escalatedTo } : {}),
    })
  }

  const seen = new Set<string>()
  for (const task of tasks) {
    if (seen.has(task.id)) return { ok: false, message: "invalid input: duplicate task id" }
    seen.add(task.id)
  }

  return { ok: true, tasks }
}

// ---- Rendering ----------------------------------------------------------------------------------------------

function markOf(task: IamhereTask): string {
  switch (task.status) {
    case "done":
      return "✓"
    case "running":
      return "●"
    case "pending":
      return "○"
    case "blocked":
      return "⊘"
    case "escalated":
      return task.escalatedTo === undefined ? "→?" : `→${task.escalatedTo}`
  }
}

function taskLine(task: IamhereTask): string {
  const goal = plain(task.goal)
  const goalPart = goal.length > 0 ? ` "${goal}"` : ""
  return `- wave ${task.wave} · ${task.id} ${task.tier} ${markOf(task)}${goalPart}`
}

function headerLine(job: IamhereJob | undefined): string {
  if (job === undefined) return "**job ?** · unknown"
  const label = job.label === undefined ? "" : plain(job.label)
  const labelPart = label.length > 0 ? ` "${label}"` : ""
  return `**job ${job.job}**${labelPart} · ${job.status}`
}

function firstIndexAtWave(tasks: readonly IamhereTask[], wave: number): number {
  for (let i = 0; i < tasks.length; i += 1) if (tasks[i].wave === wave) return i
  return 0
}

function lastIndexAtWave(tasks: readonly IamhereTask[], wave: number): number {
  let last = 0
  for (let i = 0; i < tasks.length; i += 1) if (tasks[i].wave === wave) last = i
  return last
}

/** The marker bullet's position (index into the ordered bullets) and its text; first matching rule wins. */
function markerFor(ordered: readonly IamhereTask[]): { readonly index: number; readonly text: string } {
  const running = ordered.filter((task) => task.status === "running")
  if (running.length > 0) {
    const wave = Math.min(...running.map((task) => task.wave))
    const ids = ordered
      .filter((task) => task.status === "running" && task.wave === wave)
      .map((task) => task.id)
      .sort()
    return { index: lastIndexAtWave(ordered, wave) + 1, text: `${ids.join(", ")} running` }
  }

  const pending = ordered.filter((task) => task.status === "pending")
  if (pending.length > 0) {
    const wave = Math.min(...pending.map((task) => task.wave))
    return { index: firstIndexAtWave(ordered, wave), text: `next: wave ${wave}` }
  }

  const stopped = ordered.filter((task) => task.status === "blocked" || task.status === "escalated")
  if (stopped.length > 0) {
    const wave = Math.min(...stopped.map((task) => task.wave))
    const ids = ordered
      .filter((task) => (task.status === "blocked" || task.status === "escalated") && task.wave === wave)
      .map((task) => task.id)
      .sort()
    return { index: lastIndexAtWave(ordered, wave) + 1, text: `${ids.join(", ")} stopped` }
  }

  return { index: ordered.length, text: "all tasks done" }
}

/**
 * Renders the plan view: a header line, a blank line, then one `- ` bullet per task in wave order plus
 * exactly one marker bullet (or, with no tasks, a single "no tasks" bullet). No trailing newline.
 */
export function renderIamhere(job: IamhereJob | undefined, tasks: readonly IamhereTask[]): string {
  const header = headerLine(job)
  if (tasks.length === 0) return `${header}\n\n- no tasks to show: position unknown`

  const ordered = [...tasks]
    .map((task, index) => ({ task, index }))
    .sort((a, b) => a.task.wave - b.task.wave || a.index - b.index)
    .map((entry) => entry.task)

  const bullets = ordered.map(taskLine)
  const marker = markerFor(ordered)
  const body = [...bullets]
  body.splice(marker.index, 0, `- ▲ **you are here** · ${marker.text}`)

  return `${header}\n\n${body.join("\n")}`
}
