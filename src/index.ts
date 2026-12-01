import { dirname } from "node:path"
import { fileURLToPath } from "node:url"
import type { Plugin } from "@opencode/plugin"
import { computeBuildId } from "./buildId.ts"
import { decide, type AvailableModels, type Decision } from "./decide.ts"

const PREFIX = "[opencode-complexity-orchestrator]"
const SETTLE_MS = 1500

export default {
  id: "opencode-complexity-orchestrator",
  async setup(ctx) {
    const buildId = computeBuildId(dirname(fileURLToPath(import.meta.url)))
    let current: Decision = decide(ctx.options, undefined, buildId)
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

    const evaluate = async () => {
      const { data } = await ctx.model.list()
      const available: AvailableModels = data
        .filter((model) => model.enabled !== false)
        .map((model) => ({
          providerID: String(model.providerID),
          id: String(model.id),
          variants: (model.variants ?? []).map((variant) => String(variant.id)),
        }))
      const next = decide(ctx.options, available, buildId)
      const signature = next.errors.join("\n")
      if (signature !== reported) {
        reported = signature
        if (signature) console.error(`${PREFIX} not configured, no tiers registered:\n- ${next.errors.join("\n- ")}`)
      }
      const changed = next.agents.map((agent) => agent.id + agent.description).join("|") !== current.agents.map((agent) => agent.id + agent.description).join("|")
      current = next
      if (changed) await ctx.agent.reload()
    }

    // The model catalog is still filling in while plugins load, so check again whenever it changes.
    let timer: ReturnType<typeof setTimeout> | undefined
    const schedule = () => {
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => void evaluate().catch((error) => console.error(`${PREFIX} model check failed: ${error}`)), SETTLE_MS)
    }
    const controller = new AbortController()
    void (async () => {
      for await (const _event of ctx.event.subscribe({ types: ["provider.updated", "model.updated"], signal: controller.signal })) schedule()
    })().catch(() => {})
    schedule()

    return async () => {
      controller.abort()
      if (timer) clearTimeout(timer)
      await registration.dispose()
    }
  },
} satisfies Plugin.Plugin
