import { readFileSync } from "node:fs"
import { dirname } from "node:path"
import { fileURLToPath } from "node:url"
import type { Plugin } from "@opencode/plugin"
import { computeBuildId } from "./buildId.ts"
import { decide, type AvailableModels, type Decision } from "./decide.ts"
import { parseOptions } from "./config.ts"
import { registerMetrics } from "./metrics/register.ts"
import { AGENT_IDS } from "./permissions.ts"
import { portFromStorage } from "./storagePort.ts"
import { collectSetup, watchTelemetry } from "./telemetry/collect.ts"
import { createRingSink } from "./telemetry/log.ts"
import type { RecordSink } from "./telemetry/types.ts"

const PREFIX = "[opencode-complexity-orchestrator]"
const DEFAULT_SETTLE_MS = 1500

/**
 * The model catalog is still filling in while plugins load, so the first check is delayed by the settle
 * timer. Tests set `CX_SETTLE_MS` (read once per `setup`) to shorten it; anything else keeps the default.
 */
function settleMs(): number {
  const raw = process.env.CX_SETTLE_MS
  if (raw === undefined) return DEFAULT_SETTLE_MS
  const value = Number(raw)
  return Number.isFinite(value) && value >= 0 ? value : DEFAULT_SETTLE_MS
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

    // Telemetry is on only for a good parse with the option explicitly enabled. Otherwise the sink stays
    // undefined and nothing below touches storage or the event stream for telemetry.
    const telemetryOn = parsed.ok && parsed.config.telemetry !== false
    const telemetryController = new AbortController()
    const sink: RecordSink | undefined = telemetryOn && parsed.ok
      ? createRingSink(portFromStorage(ctx.storage), { now: () => Date.now() }, parsed.config.telemetry)
      : undefined
    const version = sink !== undefined ? readVersion() : "unknown"

    // Dispatch/outcome records are NOT emitted in this task (there is no second watcher): only the setup
    // snapshot below is written to the sink.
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

    const evaluate = async () => {
      const { data } = await ctx.model.list()
      const available: AvailableModels = data
        .filter((model) => model.enabled !== false)
        .map((model) => ({
          providerID: String(model.providerID),
          id: String(model.id),
          variants: (model.variants ?? []).map((variant) => String(variant.id)),
        }))
      const next = decide(parsed, available, buildId)
      const signature = next.errors.join("\n")
      if (signature !== reported) {
        reported = signature
        if (signature) console.error(`${PREFIX} not configured, no tiers registered:\n- ${next.errors.join("\n- ")}`)
      }
      if (signature !== setupSignature) {
        setupSignature = signature
        emitSetup(next)
      }
      const changed = next.agents.map((agent) => agent.id + agent.description).join("|") !== current.agents.map((agent) => agent.id + agent.description).join("|")
      current = next
      if (changed) await ctx.agent.reload()
    }

    // The model catalog is still filling in while plugins load, so check again whenever it changes.
    let timer: ReturnType<typeof setTimeout> | undefined
    const schedule = () => {
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => void evaluate().catch((error) => console.error(`${PREFIX} model check failed: ${error}`)), settleMs())
    }
    const controller = new AbortController()
    void (async () => {
      for await (const _event of ctx.event.subscribe({ types: ["provider.updated", "model.updated"], signal: controller.signal })) schedule()
    })().catch(() => {})
    schedule()

    return async () => {
      controller.abort()
      telemetryController.abort()
      if (timer) clearTimeout(timer)
      await registration.dispose()
      if (metricsCleanup) await metricsCleanup()
    }
  },
} satisfies Plugin.Plugin
