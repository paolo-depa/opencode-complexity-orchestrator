import { dirname } from "node:path"
import { fileURLToPath } from "node:url"
// Why: ADR 0006 (no runtime dependencies).
import type { Plugin } from "@opencode/plugin"
import { computeBuildId } from "./buildId.ts"
import { decide } from "./decide.ts"
import { parallelCaps, parseOptions, type Config } from "./config.ts"
import { registerEnforcement } from "./enforcement.ts"
import { registerMetrics } from "./metrics/register.ts"
import { registerParallelGate } from "./parallelGate.ts"
import { registerRetryHook } from "./retryHook.ts"
import { portFromStorage } from "./storagePort.ts"
import { watchTelemetry } from "./telemetry/collect.ts"
import { createRingSink } from "./telemetry/log.ts"
import type { RecordSink } from "./telemetry/types.ts"

const PREFIX = "[opencode-complexity-orchestrator]"

type Disposable = { readonly dispose: () => Promise<void> }

function hasCaps(config: Config): boolean {
  const caps = parallelCaps(config)
  return caps.global !== undefined || Object.keys(caps.tiers).length > 0
}

/** Runs one registration; a failure is logged and leaves that registration undefined, so setup goes on. */
async function registerOrLog(label: string, register: () => Promise<Disposable>): Promise<Disposable | undefined> {
  try {
    return await register()
  } catch (error) {
    console.error(`${PREFIX} ${label} unavailable: ${error instanceof Error ? error.message : String(error)}`)
    return undefined
  }
}

export default {
  id: "opencode-complexity-orchestrator",
  async setup(ctx) {
    const buildId = computeBuildId(dirname(fileURLToPath(import.meta.url)))
    // Parse the options exactly once; the decision below reuses this result.
    const parsed = parseOptions(ctx.options)
    const decision = decide(parsed, buildId)
    if (decision.errors.length > 0) {
      console.error(`${PREFIX} not configured, no tiers registered:\n- ${decision.errors.join("\n- ")}`)
    }

    // Why: ADR 0001 (plugin over agent files).
    const registration = await ctx.agent.transform((editor) => {
      for (const spec of decision.agents) {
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

    // Why: ADR 0019 (parallel caps and capacity stop).
    // Enforcement is always on for a good parse: tier workers must never start children. The gate only exists with caps.
    let enforcementRegistration: Disposable | undefined
    let gateRegistration: Disposable | undefined
    if (parsed.ok) {
      const config = parsed.config
      enforcementRegistration = await registerOrLog("enforcement", () => registerEnforcement(ctx, config))
      if (hasCaps(config)) {
        gateRegistration = await registerOrLog("parallel gate", () => registerParallelGate(ctx, config))
      }
    }

    // Telemetry is on only for a good parse with the option explicitly enabled. Otherwise the sink stays
    // undefined and nothing below touches storage or the event stream for telemetry.
    const telemetryOn = parsed.ok && parsed.config.telemetry
    const telemetryController = new AbortController()
    const sink: RecordSink | undefined = telemetryOn && parsed.ok
      ? createRingSink(portFromStorage(ctx.storage), { now: () => Date.now() })
      : undefined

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

    return async () => {
      telemetryController.abort()
      await gateRegistration?.dispose()
      await enforcementRegistration?.dispose()
      await registration.dispose()
      await retryRegistration?.dispose()
      if (metricsCleanup) await metricsCleanup()
    }
  },
} satisfies Plugin.Plugin
