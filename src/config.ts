import { BACKOFF_LEVELS, isBackoffLevel, type BackoffLevel } from "./backoff.ts"
import { printable } from "./text.ts"

export const COMPLEXITIES = ["low", "medium", "high"] as const
export type Complexity = (typeof COMPLEXITIES)[number]

export const EXPIRY_ACTIONS = ["ask", "loop"] as const
export type ExpiryAction = (typeof EXPIRY_ACTIONS)[number]

export type RemoteLevel = "allow" | "ask" | "deny"

export interface OrchestratorRemote {
  read: RemoteLevel
  write: "ask" | "deny"
  git: boolean
  github: boolean
  extraCommands: string[]
}

export interface ModelRef {
  providerID: string
  id: string
  variant?: string
}

export interface Config {
  models: Record<Complexity, ModelRef>
  orchestratorModel: ModelRef
  overrides: Partial<Record<Complexity, string>>
  backoff: Record<Complexity, BackoffLevel>
  onBackoffExpire: Record<Complexity, ExpiryAction>
  orchestratorRemote: OrchestratorRemote | false
  telemetry: boolean
}

export type ParseResult = { ok: true; config: Config } | { ok: false; errors: string[] }

const OPTION_KEYS = ["models", "orchestratorModel", "overrides", "backoff", "onBackoffExpire", "orchestratorRemote", "telemetry"]

const ORCHESTRATOR_REMOTE_KEYS = ["read", "write", "git", "github", "extraCommands"]

const TELEMETRY_KEYS = ["replies"]

const DEFAULT_ORCHESTRATOR_REMOTE: OrchestratorRemote = {
  read: "allow",
  write: "ask",
  git: true,
  github: true,
  extraCommands: [],
}

function defaultOrchestratorRemote(): OrchestratorRemote {
  return { ...DEFAULT_ORCHESTRATOR_REMOTE, extraCommands: [] }
}

const BACKOFF_LEVEL_LIST = BACKOFF_LEVELS.map((level) => `"${level}"`).join(", ").replace(/, ([^,]*)$/, " or $1")

function defaultBackoff(): Record<Complexity, BackoffLevel> {
  return { low: "standard", medium: "standard", high: "standard" }
}

function isExpiryAction(value: unknown): value is ExpiryAction {
  return (EXPIRY_ACTIONS as readonly unknown[]).includes(value)
}

function defaultOnBackoffExpire(): Record<Complexity, ExpiryAction> {
  return { low: "ask", medium: "ask", high: "ask" }
}

/**
 * True when `value` contains a character `printable` would replace, except those listed in `allowed`. Used to
 * reject control and formatting characters without echoing the offending value back in the error message.
 */
function containsUnprintable(value: string, allowed = ""): boolean {
  for (const char of value) {
    if (allowed.includes(char)) continue
    if (printable(char) !== char) return true
  }
  return false
}

function checkExtraCommand(value: unknown): { command: string } | { error: string } {
  if (typeof value !== "string") return { error: "must be a non-empty string" }
  const trimmed = value.trim()
  if (trimmed === "") return { error: "must be a non-empty string" }
  if (trimmed.includes("\n") || trimmed.includes("\r")) return { error: "must not contain a newline" }
  if (containsUnprintable(trimmed)) return { error: "must not contain control or formatting characters" }
  if (trimmed.startsWith("*") || trimmed.startsWith("?")) {
    return { error: `must start with a program name, not a wildcard (got "${trimmed}")` }
  }
  return { command: trimmed }
}

export function parseModel(spec: unknown): ModelRef | string {
  if (typeof spec !== "string" || spec.trim() === "") return "must be a non-empty string like provider/model or provider/model#variant"
  const text = spec.trim()
  if (containsUnprintable(text)) return "must not contain control or formatting characters"
  const hash = text.indexOf("#")
  const ref = hash === -1 ? text : text.slice(0, hash)
  const variant = hash === -1 ? undefined : text.slice(hash + 1)
  const slash = ref.indexOf("/")
  if (slash <= 0 || slash === ref.length - 1) return `"${text}" is not in provider/model form`
  if (variant !== undefined && (variant === "" || variant.includes("#"))) return `"${text}" has an empty or malformed #variant`
  return { providerID: ref.slice(0, slash), id: ref.slice(slash + 1), ...(variant ? { variant } : {}) }
}

export function formatModel(model: ModelRef): string {
  return `${model.providerID}/${model.id}${model.variant ? `#${model.variant}` : ""}`
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export function parseOptions(options: unknown): ParseResult {
  const errors: string[] = []
  const input = options === undefined || options === null ? {} : options
  if (!isRecord(input)) return { ok: false, errors: ["options must be an object"] }

  for (const key of Object.keys(input)) {
    if (!OPTION_KEYS.includes(key)) errors.push(`unknown option "${key}" (valid options: ${OPTION_KEYS.join(", ")})`)
  }

  const models: Partial<Record<Complexity, ModelRef>> = {}
  if (!isRecord(input.models)) {
    errors.push('missing option "models": set models.low, models.medium and models.high')
  } else {
    for (const key of Object.keys(input.models)) {
      if (!(COMPLEXITIES as readonly string[]).includes(key)) errors.push(`models.${key} is not a complexity (use low, medium, high)`)
    }
    for (const complexity of COMPLEXITIES) {
      const value = input.models[complexity]
      if (value === undefined) {
        errors.push(`missing models.${complexity}`)
        continue
      }
      const parsed = parseModel(value)
      if (typeof parsed === "string") errors.push(`models.${complexity}: ${parsed}`)
      else models[complexity] = parsed
    }
  }

  let orchestratorModel: ModelRef | undefined
  if (input.orchestratorModel !== undefined) {
    const parsed = parseModel(input.orchestratorModel)
    if (typeof parsed === "string") errors.push(`orchestratorModel: ${parsed}`)
    else orchestratorModel = parsed
  }

  const overrides: Partial<Record<Complexity, string>> = {}
  if (input.overrides !== undefined) {
    if (!isRecord(input.overrides)) {
      errors.push("overrides must be an object like { low: \"extra instructions\" }")
    } else {
      for (const key of Object.keys(input.overrides)) {
        if (!(COMPLEXITIES as readonly string[]).includes(key)) {
          errors.push(`overrides.${key} is not a complexity (use low, medium, high)`)
          continue
        }
        const value = input.overrides[key]
        if (typeof value !== "string") {
          errors.push(`overrides.${key} must be a string`)
        } else {
          const trimmed = value.trim()
          if (trimmed !== "" && containsUnprintable(trimmed, "\n\t")) {
            errors.push(`overrides.${key} must not contain control or formatting characters`)
          } else if (trimmed !== "") {
            overrides[key as Complexity] = trimmed
          }
        }
      }
    }
  }

  const backoff = defaultBackoff()
  if (input.backoff !== undefined) {
    if (!isRecord(input.backoff)) {
      errors.push('backoff must be an object like { low: "short", high: "long" }')
    } else {
      for (const key of Object.keys(input.backoff)) {
        if (!(COMPLEXITIES as readonly string[]).includes(key)) {
          errors.push(`backoff.${key} is not a complexity (use low, medium, high)`)
          continue
        }
        const value = input.backoff[key]
        if (!isBackoffLevel(value)) {
          errors.push(`backoff.${key} must be ${BACKOFF_LEVEL_LIST}`)
        } else {
          backoff[key as Complexity] = value
        }
      }
    }
  }

  const onBackoffExpire = defaultOnBackoffExpire()
  if (input.onBackoffExpire !== undefined) {
    if (!isRecord(input.onBackoffExpire)) {
      errors.push('onBackoffExpire must be an object like { low: "loop", high: "ask" }')
    } else {
      for (const key of Object.keys(input.onBackoffExpire)) {
        if (!(COMPLEXITIES as readonly string[]).includes(key)) {
          errors.push(`onBackoffExpire.${key} is not a complexity (use low, medium, high)`)
          continue
        }
        const value = input.onBackoffExpire[key]
        if (!isExpiryAction(value)) {
          errors.push(`onBackoffExpire.${key} must be "ask" or "loop"`)
        } else {
          onBackoffExpire[key as Complexity] = value
        }
      }
    }
  }

  let orchestratorRemote: OrchestratorRemote | false = defaultOrchestratorRemote()
  if (input.orchestratorRemote !== undefined) {
    const value = input.orchestratorRemote
    if (value === true) {
      // keep the defaults
    } else if (value === false) {
      orchestratorRemote = false
    } else if (!isRecord(value)) {
      errors.push('orchestratorRemote must be true, false or an object like { read: "allow", write: "ask" }')
    } else {
      const remoteConfig = defaultOrchestratorRemote()
      for (const key of Object.keys(value)) {
        const setting = value[key]
        switch (key) {
          case "read":
            if (setting === "allow" || setting === "ask" || setting === "deny") remoteConfig.read = setting
            else errors.push('orchestratorRemote.read must be "allow", "ask" or "deny"')
            break
          case "write":
            if (setting === "ask" || setting === "deny") remoteConfig.write = setting
            else if (setting === "allow")
              errors.push('orchestratorRemote.write must be "ask" or "deny" (never "allow": remote writes always need the user\'s approval)')
            else errors.push('orchestratorRemote.write must be "ask" or "deny"')
            break
          case "git":
            if (typeof setting === "boolean") remoteConfig.git = setting
            else errors.push("orchestratorRemote.git must be a boolean")
            break
          case "github":
            if (typeof setting === "boolean") remoteConfig.github = setting
            else errors.push("orchestratorRemote.github must be a boolean")
            break
          case "extraCommands":
            if (!Array.isArray(setting)) {
              errors.push("orchestratorRemote.extraCommands must be an array of command strings")
            } else {
              const commands: string[] = []
              setting.forEach((entry, index) => {
                const checked = checkExtraCommand(entry)
                if ("error" in checked) errors.push(`orchestratorRemote.extraCommands[${index}] ${checked.error}`)
                else commands.push(checked.command)
              })
              remoteConfig.extraCommands = commands
            }
            break
          default:
            errors.push(`orchestratorRemote.${key} is not a recognised option (use ${ORCHESTRATOR_REMOTE_KEYS.join(", ")})`)
        }
      }
      orchestratorRemote = remoteConfig
    }
  }

  // `true` or any valid object turns the debug log on. The object form (`{ "replies": ... }`) is how the log
  // used to be enabled; `replies` is still accepted for compatibility but has no effect.
  let telemetry = false
  if (input.telemetry !== undefined && input.telemetry !== false) {
    const value = input.telemetry
    if (value === true) {
      telemetry = true
    } else if (!isRecord(value)) {
      errors.push("telemetry must be true or false")
    } else {
      telemetry = true
      for (const key of Object.keys(value)) {
        if (!TELEMETRY_KEYS.includes(key)) {
          errors.push(`telemetry.${key} is not a valid option (valid: ${TELEMETRY_KEYS.join(", ")}, which has no effect; use "telemetry": true)`)
          continue
        }
        if (typeof value[key] !== "boolean") errors.push("telemetry.replies must be true or false")
      }
    }
  }

  if (errors.length > 0) return { ok: false, errors }
  const complete = models as Record<Complexity, ModelRef>
  return { ok: true, config: { models: complete, orchestratorModel: orchestratorModel ?? complete.high, overrides, backoff, onBackoffExpire, orchestratorRemote, telemetry } }
}

export interface AvailableModel {
  providerID: string
  id: string
  variants?: readonly string[]
}

export function findUnavailable(config: Config, available: readonly AvailableModel[]): string[] {
  const known = new Map(available.map((model) => [`${model.providerID}/${model.id}`, model]))
  const wanted: [string, ModelRef][] = [
    ...COMPLEXITIES.map((complexity): [string, ModelRef] => [`models.${complexity}`, config.models[complexity]]),
    ["orchestratorModel", config.orchestratorModel],
  ]
  const problems: string[] = []
  for (const [option, model] of wanted) {
    const found = known.get(`${model.providerID}/${model.id}`)
    if (!found) {
      problems.push(`${option}: ${model.providerID}/${model.id} is not an available model (check the spelling, and that the provider is connected; open /models to see valid ids)`)
    } else if (model.variant && found.variants && !found.variants.includes(model.variant)) {
      const offered = found.variants.length > 0 ? found.variants.join(", ") : "none"
      problems.push(`${option}: ${model.providerID}/${model.id} has no variant "${model.variant}" (it offers: ${offered})`)
    }
  }
  return problems
}
