import { readFileSync } from "node:fs"
import { dirname } from "node:path"
import { fileURLToPath } from "node:url"
import type { Plugin } from "@opencode/plugin"
import { computeBuildId } from "./buildId.ts"
import { decide, decideUnavailable, sanitizeReason, MAX_CATALOG_FAILURES, type AvailableModels, type Decision } from "./decide.ts"
import { parseOptions } from "./config.ts"
import { registerMetrics } from "./metrics/register.ts"
import { AGENT_IDS } from "./permissions.ts"
import { registerRetryHook } from "./retryHook.ts"
import { portFromStorage } from "./storagePort.ts"
import { printable } from "./text.ts"
import { collectSetup, watchTelemetry } from "./telemetry/collect.ts"
import { createRingSink } from "./telemetry/log.ts"
import type { RecordSink } from "./telemetry/types.ts"

const PREFIX = "[opencode-complexity-orchestrator]"
const DEFAULT_SETTLE_MS = 1500
const DEFAULT_READ_TIMEOUT_MS = 10_000
const DEFAULT_BACKOFF_CAP_MS = 30_000

/**
 * A timer setting in milliseconds. Tests set the `CX_*` variables (read once per `setup`) to shorten them;
 * anything missing or invalid keeps the default.
 */
function timerMs(name: string, fallback: number): number {
  const raw = process.env[name]
  if (raw === undefined) return fallback
  const value = Number(raw)
  return Number.isFinite(value) && value >= 0 ? value : fallback
}

/**
 * Settles with `read()`, or rejects when it throws, takes longer than `ms`, or `signal` aborts, so a hanging
 * host call cannot wedge the caller. Its timer is always cleared. A late answer of `read()` is ignored.
 */
function readWithin<T>(read: () => Promise<T>, ms: number, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => finish(() => reject(new Error(`timed out after ${ms}ms`))), ms)
    const onAbort = () => finish(() => reject(new Error("plugin disposed")))
    const finish = (settle: () => void) => {
      clearTimeout(timer)
      signal.removeEventListener("abort", onAbort)
      settle()
    }
    if (signal.aborted) return onAbort()
    signal.addEventListener("abort", onAbort, { once: true })
    // `async` so a synchronous throw from `read` becomes a rejection too.
    void (async () => read())().then(
      (value) => finish(() => resolve(value)),
      (error) => finish(() => reject(error)),
    )
  })
}

/** The package version, or "unknown" when package.json cannot be read or parsed. */
function readVersion(): string {
  try {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version?: unknown }
    return typeof pkg.version === "string" ? pkg.version : "unknown"
  } catch {
    return "unknown"
  }
}

/**
 * The `provider/model` id of each catalog failure, read from the `findUnavailable` message
 * (`<option>: <provider>/<id> is not an available model ...`). Messages with no such token are skipped.
 */
function unknownModelsOf(errors: readonly string[]): string[] {
  const models: string[] = []
  for (const message of errors) {
    const match = /^[^:\s]+:\s+(\S+?)\s+(?:is|has)\b/.exec(message)
    const token = match?.[1]
    if (token !== undefined && token.includes("/")) models.push(token)
  }
  return models
}

export default {
  id: "opencode-complexity-orchestrator",
  async setup(ctx) {
    const buildId = computeBuildId(dirname(fileURLToPath(import.meta.url)))
    // Parse the options exactly once; every decision below reuses this result.
    const parsed = parseOptions(ctx.options)
    let current: Decision = decide(parsed, undefined, buildId)
    let reported = ""

    const registration = await ctx.agent.transform((editor) => {
      for (const spec of current.agents) {
        editor.update(spec.id, (agent) => {
          agent.description = spec.description
          agent.mode = spec.mode
          agent.system = spec.system
          agent.permissions = spec.permissions as typeof agent.permissions
          if (spec.model) agent.model = spec.model as typeof agent.model
        })
      }
    })

    // Only a good parse has a backoff policy to apply. Older hosts without a session hook return undefined.
    const retryRegistration = parsed.ok ? await registerRetryHook(ctx, parsed.config) : undefined

    // Telemetry is on only for a good parse with the option explicitly enabled. Otherwise the sink stays
    // undefined and nothing below touches storage or the event stream for telemetry.
    const telemetryOn = parsed.ok && parsed.config.telemetry
    const telemetryController = new AbortController()
    const sink: RecordSink | undefined = telemetryOn && parsed.ok
      ? createRingSink(portFromStorage(ctx.storage), { now: () => Date.now() }, true)
      : undefined
    const version = sink !== undefined ? readVersion() : "unknown"

    // Only the setup snapshot below is written from here; permission and failure records come from `watchTelemetry`.
    const emitSetup = (decision: Decision): void => {
      if (sink === undefined) return
      const working = decision.errors.length === 0
      const count = (id: string): number => decision.agents.find((agent) => agent.id === id)?.permissions.length ?? 0
      const rules = working
        ? { low: count(AGENT_IDS.low), medium: count(AGENT_IDS.medium), high: count(AGENT_IDS.high) }
        : { low: 0, medium: 0, high: 0 }
      // Unknown-model ids only come from the catalog check, which requires a successful parse.
      const unknownModels = parsed.ok && !working ? unknownModelsOf(decision.errors) : []
      sink.write(
        collectSetup({ buildId, version, optionErrors: decision.errors, unknownModels, rules }),
      )
    }

    // One snapshot at startup, then another whenever the decision signature changes (see `evaluate`).
    let setupSignature = current.errors.join("\n")
    emitSetup(current)

    let metricsCleanup: (() => Promise<void>) | undefined
    try {
      const metrics = sink !== undefined ? await registerMetrics(ctx, { telemetry: { sink } }) : await registerMetrics(ctx)
      metricsCleanup = metrics.dispose
    } catch (error) {
      console.error(`${PREFIX} metrics unavailable: ${error instanceof Error ? error.message : String(error)}`)
    }

    if (sink !== undefined) {
      void watchTelemetry(ctx.event, sink, telemetryController.signal).catch(() => {})
    }

    // Apply a decision: report and record a changed error list, and reload the agents when the specs changed.
    const apply = async (next: Decision) => {
      const signature = next.errors.join("\n")
      if (signature !== reported) {
        reported = signature
        if (signature) console.error(`${PREFIX} not configured, no tiers registered:\n- ${next.errors.map((error) => printable(error)).join("\n- ")}`)
      }
      if (signature !== setupSignature) {
        setupSignature = signature
        emitSetup(next)
      }
      // Compare the whole spec, not just id + description: in Setup-needed mode the description is constant
      // while the `system` prompt carries the error list, so a changed list must still reload the agents.
      const changed = JSON.stringify(next.agents) !== JSON.stringify(current.agents)
      current = next
      if (changed) await ctx.agent.reload()
    }

    // The model catalog is still filling in while plugins load, so check again whenever it changes.
    //
    // Catalog reads, fail closed: fewer than MAX_CATALOG_FAILURES failed reads in a row leave the registered
    // agents alone; the MAX-th switches to Setup-needed; any success resets the count and decides normally.
    // Only one read is in flight; an event meanwhile sets `again`, and a result after dispose is dropped.
    const settle = timerMs("CX_SETTLE_MS", DEFAULT_SETTLE_MS)
    const readTimeout = timerMs("CX_MODEL_TIMEOUT_MS", DEFAULT_READ_TIMEOUT_MS)
    const backoffCap = timerMs("CX_BACKOFF_CAP_MS", DEFAULT_BACKOFF_CAP_MS)
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    let reading = false
    let again = false
    let failures = 0
    let failureReason = ""

    const schedule = (delay: number = settle) => {
      if (controller.signal.aborted) return
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => {
        timer = undefined
        void check().catch((error) => {
          if (!controller.signal.aborted) console.error(`${PREFIX} model check failed: ${error}`)
        })
      }, delay)
    }

    const onFailure = async (error: unknown) => {
      const reason = sanitizeReason(error)
      failures += 1
      if (failures === 1) {
        console.error(`${PREFIX} model list read failed (${reason}); keeping the current agents until ${MAX_CATALOG_FAILURES} reads in a row fail`)
      }
      if (failures < MAX_CATALOG_FAILURES) return
      // The reason is frozen at the MAX-th failure so later failures do not rewrite the registered prompt.
      if (failures === MAX_CATALOG_FAILURES) failureReason = reason
      failures = Math.min(failures, MAX_CATALOG_FAILURES + 16)
      await apply(decideUnavailable(parsed, failureReason, buildId))
    }

    const onSuccess = async (data: Awaited<ReturnType<typeof ctx.model.list>>["data"]) => {
      if (failures >= MAX_CATALOG_FAILURES) console.error(`${PREFIX} model list available again`)
      failures = 0
      const available: AvailableModels = data
        .filter((model) => model.enabled !== false)
        .map((model) => ({
          providerID: String(model.providerID),
          id: String(model.id),
          variants: (model.variants ?? []).map((variant) => String(variant.id)),
        }))
      await apply(decide(parsed, available, buildId))
    }

    const check = async (): Promise<void> => {
      if (controller.signal.aborted) return
      if (reading) {
        again = true
        return
      }
      reading = true
      again = false
      try {
        let result: { ok: true; data: Awaited<ReturnType<typeof ctx.model.list>>["data"] } | { ok: false; error: unknown }
        try {
          result = { ok: true, data: (await readWithin(() => ctx.model.list(), readTimeout, controller.signal)).data }
        } catch (error) {
          result = { ok: false, error }
        }
        if (controller.signal.aborted) return
        if (result.ok) await onSuccess(result.data)
        else await onFailure(result.error)
      } finally {
        reading = false
        // While reads fail keep trying, backing off from the settle interval up to the cap; otherwise only
        // an event that arrived during the read needs another one.
        if (again) schedule()
        else if (failures > 0) schedule(Math.min(settle * 2 ** Math.min(failures, 16), backoffCap))
      }
    }

    void (async () => {
      for await (const _event of ctx.event.subscribe({ types: ["provider.updated", "model.updated"], signal: controller.signal })) {
        if (reading) again = true
        else schedule()
      }
    })().catch(() => {})
    schedule()

    return async () => {
      controller.abort()
      telemetryController.abort()
      if (timer) clearTimeout(timer)
      await registration.dispose()
      await retryRegistration?.dispose()
      if (metricsCleanup) await metricsCleanup()
    }
  },
} satisfies Plugin.Plugin
