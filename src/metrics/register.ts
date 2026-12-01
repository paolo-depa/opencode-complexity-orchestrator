// Registration of the metrics feature into an OpenCode plugin context: the job-marker tool, the `/metrics`
// command and the background `session.created` watcher. All host access goes through the ports the pure
// modules expect; nothing here logs, and background work swallows its own errors.
//
// The `Jobs` store is shared for the plugin's lifetime, but a fresh `SessionSource` is built for every report
// so the model catalog and prices are not stale. `registerMetrics` is easy to extend: add a registration,
// collect it, and dispose it in `dispose`.

import type { Plugin } from "@opencode/plugin"
import { createJobs, type Jobs } from "./jobs.ts"
import { createSource } from "./source.ts"
import { createMetrics, parseScope } from "./service.ts"
import { watchEvents } from "./events.ts"
import type { Clock, StorageEntry, StoragePort, StoredValue } from "./types.ts"
import type { RecordSink } from "../telemetry/types.ts"
import { renderDebug } from "../telemetry/render.ts"
import { JOB_TOOL } from "../permissions.ts"
import { METRICS_MARKER } from "../prompts.ts"

type Context = Pick<Plugin.Context, "tool" | "command" | "session" | "model" | "storage" | "event">

/** The debug reader asks the sink for between 1 and 500 records. */
const DEBUG_MIN = 1
const DEBUG_MAX = 500

export interface RegisterOptions {
  /** Optional `/metrics debug` reader (limit -> text). Forwarded to the service. Wins over `telemetry`. */
  readonly debug?: (limit: number) => Promise<string | undefined>
  /** Optional telemetry sink; when given (and no `debug`), `/metrics debug` renders its records. */
  readonly telemetry?: { readonly sink: RecordSink }
  /** Aborts the background watcher. `dispose()` aborts it too. */
  readonly signal?: AbortSignal
}

/** Clamps a debug limit to the range the sink is asked for. */
function clampDebugLimit(limit: number): number {
  return Math.min(Math.max(limit, DEBUG_MIN), DEBUG_MAX)
}

export interface MetricsRegistration {
  dispose(): Promise<void>
}

// ---- Storage adapter ----------------------------------------------------------------------------------------

/**
 * Converts a JSON value from the host storage (readonly arrays/objects) to the mutable `StoredValue` shape
 * the job store consumes. The values are plain JSON, so a structural copy is exact.
 */
function toStored(value: unknown): StoredValue {
  if (value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean") return value
  if (Array.isArray(value)) return value.map((item) => toStored(item))
  if (typeof value === "object") {
    const record: { [key: string]: StoredValue } = {}
    for (const [key, item] of Object.entries(value)) record[key] = toStored(item)
    return record
  }
  // Storage only ever holds JSON; anything else is treated as "nothing".
  return null
}

function createStoragePort(storage: Plugin.Context["storage"]): StoragePort {
  return {
    async get(key: string): Promise<StoredValue | undefined> {
      const value = await storage.get(key)
      return value === undefined ? undefined : toStored(value)
    },
    async set(key: string, value: StoredValue): Promise<void> {
      await storage.set(key, value)
    },
    async remove(key: string): Promise<void> {
      await storage.remove(key)
    },
    async scan(options: { readonly prefix: string; readonly after?: string; readonly limit?: number }): Promise<{
      readonly entries: readonly StorageEntry[]
      readonly next?: string
    }> {
      const page = await storage.scan(options)
      const entries: StorageEntry[] = page.entries.map((entry) => ({ key: entry.key, value: toStored(entry.value) }))
      return page.next === undefined ? { entries } : { entries, next: page.next }
    },
  }
}

// ---- Input reading ------------------------------------------------------------------------------------------

function readAction(input: unknown): "start" | "end" | undefined {
  if (input === null || typeof input !== "object") return undefined
  const action = (input as { readonly action?: unknown }).action
  return action === "start" || action === "end" ? action : undefined
}

function readLabel(input: unknown): string | undefined {
  if (input === null || typeof input !== "object") return undefined
  const label = (input as { readonly label?: unknown }).label
  return typeof label === "string" ? label : undefined
}

/** A one-line, ≤120-character description of an error, for the command's failure message. */
function errorLine(error: unknown): string {
  let detail: string
  if (error instanceof Error) detail = error.message.trim().length > 0 ? error.message : error.name
  else if (typeof error === "string") detail = error
  else detail = String(error)
  detail = detail.replace(/\s+/g, " ").trim().slice(0, 120)
  return `Metrics could not be computed: ${detail}`
}

// ---- Registration -------------------------------------------------------------------------------------------

/**
 * Registers the tool, the command and the event watcher. Returns a `dispose` that aborts the watcher and
 * disposes every registration. The `session.created` watcher and the startup prune run in the background.
 */
export async function registerMetrics(ctx: Context, opts: RegisterOptions = {}): Promise<MetricsRegistration> {
  const clock: Clock = { now: () => Date.now() }
  const jobs: Jobs = createJobs(createStoragePort(ctx.storage), clock)

  // A caller-supplied reader wins; otherwise a telemetry sink (when present) becomes the debug reader.
  const telemetry = opts.telemetry
  const debug =
    opts.debug ??
    (telemetry === undefined
      ? undefined
      : async (limit: number): Promise<string | undefined> => {
          const records = await telemetry.sink.read(clampDebugLimit(limit))
          return records.length === 0 ? undefined : renderDebug(records)
        })

  // ---- The job start/end tool ---------------------------------------------------------------------------------
  const toolRegistration = await ctx.tool.transform((editor) => {
    editor.add({
      name: JOB_TOOL,
      description:
        "Marks the start or end of a job for the metrics feature. Call it exactly as your instructions say. It prints nothing.",
      input: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["start", "end"] },
          label: { type: "string", maxLength: 80 },
        },
        required: ["action"],
        additionalProperties: false,
      },
      options: { permission: JOB_TOOL },
      execute: async (input, toolCtx) => {
        try {
          const action = readAction(input)
          if (action === undefined) return { content: "invalid action" }
          const sessionID: unknown = toolCtx.sessionID
          if (typeof sessionID !== "string") return { content: "" }
          if (action === "start") await jobs.start(sessionID, readLabel(input))
          else await jobs.end(sessionID)
          return { content: "" }
        } catch {
          // The tool is silent: a failure must never surface to the orchestrator.
          return { content: "" }
        }
      },
    })
  })

  // ---- The /metrics command -----------------------------------------------------------------------------------
  const commandRegistration = await ctx.command.transform((editor) => {
    editor.add({
      name: "metrics",
      description: "Show job or session metrics: /metrics, /metrics job <n>, /metrics session [id], /metrics debug [n]",
      execute: async ({ sessionID, prompt, delivery }) => {
        const parsed = parseScope(prompt.text)
        let text: string
        if (!parsed.ok) {
          text = parsed.message
        } else {
          try {
            // A fresh source per report keeps the model catalog and prices reasonably current.
            const source = createSource(ctx)
            const metrics = createMetrics({ jobs, source, clock, ...(debug !== undefined ? { debug } : {}) })
            text = await metrics.report(parsed.scope, sessionID)
          } catch (error) {
            text = errorLine(error)
          }
        }
        try {
          await ctx.session.synthetic({
            sessionID,
            text: `${METRICS_MARKER}\n${text}`,
            description: "metrics",
            resume: true,
            delivery: delivery ?? "queue",
          })
        } catch {
          // A failed delivery must not throw out of the command.
        }
      },
    })
  })

  // ---- Background watcher and startup prune -------------------------------------------------------------------
  const controller = new AbortController()
  const onAbort = (): void => controller.abort()
  if (opts.signal !== undefined) {
    if (opts.signal.aborted) controller.abort()
    else opts.signal.addEventListener("abort", onAbort, { once: true })
  }

  void watchEvents(ctx.event, { jobs, signal: controller.signal }).catch(() => {})
  void jobs.prune(createSource(ctx)).catch(() => {})

  let disposed = false
  async function dispose(): Promise<void> {
    if (disposed) return
    disposed = true
    controller.abort()
    opts.signal?.removeEventListener("abort", onAbort)
    await Promise.allSettled([toolRegistration.dispose(), commandRegistration.dispose()])
  }

  return { dispose }
}
