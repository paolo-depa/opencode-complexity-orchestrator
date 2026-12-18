import { isBackoffLevel, type BackoffLevel } from "./backoff.ts"
import { COMPLEXITIES, type Complexity } from "./tiers.ts"

export { COMPLEXITIES, type Complexity }

export const EXPIRY_ACTIONS = ["ask", "loop"] as const
export type ExpiryAction = (typeof EXPIRY_ACTIONS)[number]

export interface ModelRef {
  providerID: string
  id: string
  variant?: string
}

export interface MaxParallelObject {
  global?: number
  low?: number
  medium?: number
  high?: number
}

export type MaxParallel = number | MaxParallelObject

export interface ParallelCaps {
  global?: number
  tiers: Partial<Record<Complexity, number>>
}

export interface Config {
  models: Record<Complexity, ModelRef>
  overrides: Partial<Record<Complexity, string>>
  /** `undefined` means the tier is unset: the plugin returns no decision and OpenCode's default applies. */
  backoff: Record<Complexity, BackoffLevel | undefined>
  onBackoffExpire: Record<Complexity, ExpiryAction>
  maxEscalations: number
  maxParallel: MaxParallel | undefined
  telemetry: boolean
}

export type ParseResult = { ok: true; config: Config } | { ok: false; errors: string[] }

const OPTION_KEYS = ["models", "overrides", "backoff", "onBackoffExpire", "maxEscalations", "maxParallel", "telemetry"]

const TELEMETRY_KEYS = ["replies"]

const MAX_PARALLEL_KEYS = ["global", ...COMPLEXITIES]

const MAX_PARALLEL_SCALAR_ERROR = "maxParallel must be a positive integer (>= 1) or an object like { global: 4, high: 1 }"

const DEFAULT_ON_BACKOFF_EXPIRE: Record<Complexity, ExpiryAction> = { low: "ask", medium: "ask", high: "ask" }

function isExpiryAction(value: unknown): value is ExpiryAction {
  return (EXPIRY_ACTIONS as readonly unknown[]).includes(value)
}

// `undefined` means the key is absent, so the default applies. Any other non-integer, non-number or value < 1 is an error.
function parsePositiveInt(value: unknown, name: string): { value: number } | { error: string } | undefined {
  if (value === undefined) return undefined
  if (typeof value === "number" && Number.isInteger(value) && value >= 1) return { value }
  return { error: `${name} must be a positive integer (>= 1)` }
}

export function parseModel(spec: unknown): ModelRef | string {
  if (typeof spec !== "string" || spec.trim() === "") return "must be a non-empty string like provider/model or provider/model#variant"
  const text = spec.trim()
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

function parseTierMap<T>(
  raw: unknown,
  name: string,
  notObjectMessage: string,
  parseValue: (value: unknown, tierKey: string) => { value: T } | { error: string } | undefined,
  errors: string[],
): Partial<Record<Complexity, T>> {
  const result: Partial<Record<Complexity, T>> = {}
  if (!isRecord(raw)) {
    errors.push(notObjectMessage)
    return result
  }
  for (const key of Object.keys(raw)) {
    if (!(COMPLEXITIES as readonly string[]).includes(key)) {
      errors.push(`${name}.${key} is not a complexity (use low, medium, high)`)
      continue
    }
    const parsed = parseValue(raw[key], key)
    if (parsed === undefined) continue
    if ("error" in parsed) errors.push(parsed.error)
    else result[key as Complexity] = parsed.value
  }
  return result
}

// Why: ADR 0019 (parallel caps and capacity stop).
function parseMaxParallel(raw: unknown, errors: string[]): MaxParallel | undefined {
  if (raw === undefined) return undefined
  if (typeof raw === "number") {
    const parsed = parsePositiveInt(raw, "maxParallel")
    if (parsed !== undefined && "value" in parsed) return parsed.value
    errors.push(MAX_PARALLEL_SCALAR_ERROR)
    return undefined
  }
  if (!isRecord(raw)) {
    errors.push(MAX_PARALLEL_SCALAR_ERROR)
    return undefined
  }
  const result: MaxParallelObject = {}
  for (const key of Object.keys(raw)) {
    if (!MAX_PARALLEL_KEYS.includes(key)) {
      errors.push(`maxParallel.${key} is not a cap (use global, low, medium, high)`)
      continue
    }
    const parsed = parsePositiveInt(raw[key], `maxParallel.${key}`)
    if (parsed === undefined) continue
    if ("error" in parsed) errors.push(parsed.error)
    else result[key as keyof MaxParallelObject] = parsed.value
  }
  return result
}

/** The only reader of caps: modules call this instead of inspecting `maxParallel`. Does not mutate the config. */
export function parallelCaps(config: Config): ParallelCaps {
  const { maxParallel } = config
  if (maxParallel === undefined) return { tiers: {} }
  if (typeof maxParallel === "number") return { global: maxParallel, tiers: {} }
  const tiers: Partial<Record<Complexity, number>> = {}
  for (const tier of COMPLEXITIES) {
    const cap = maxParallel[tier]
    if (cap !== undefined) tiers[tier] = cap
  }
  return { ...(maxParallel.global === undefined ? {} : { global: maxParallel.global }), tiers }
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

  const overrides =
    input.overrides === undefined
      ? {}
      : parseTierMap(input.overrides, "overrides", 'overrides must be an object like { low: "extra instructions" }', (value, tierKey) => {
          if (typeof value !== "string") return { error: `overrides.${tierKey} must be a string` }
          const trimmed = value.trim()
          return trimmed === "" ? undefined : { value: trimmed }
        }, errors)

  const backoffTiers =
    input.backoff === undefined
      ? {}
      : parseTierMap(input.backoff, "backoff", 'backoff must be an object like { low: 1, high: 3 }', (value, tierKey) =>
          isBackoffLevel(value) ? { value } : { error: `backoff.${tierKey} must be a positive integer (seconds) or "short", "standard" or "long"` }, errors)
  const backoff: Record<Complexity, BackoffLevel | undefined> = { low: undefined, medium: undefined, high: undefined, ...backoffTiers }

  const onBackoffExpire = {
    ...DEFAULT_ON_BACKOFF_EXPIRE,
    ...(input.onBackoffExpire === undefined
      ? {}
      : parseTierMap(input.onBackoffExpire, "onBackoffExpire", 'onBackoffExpire must be an object like { low: "loop", high: "ask" }', (value, tierKey) =>
          isExpiryAction(value) ? { value } : { error: `onBackoffExpire.${tierKey} must be "ask" or "loop"` }, errors)),
  }

  const parsedMaxEscalations = parsePositiveInt(input.maxEscalations, "maxEscalations")
  if (parsedMaxEscalations !== undefined && "error" in parsedMaxEscalations) errors.push(parsedMaxEscalations.error)
  const maxEscalations = parsedMaxEscalations !== undefined && "value" in parsedMaxEscalations ? parsedMaxEscalations.value : 2

  const maxParallel = parseMaxParallel(input.maxParallel, errors)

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
  return { ok: true, config: { models: complete, overrides, backoff, onBackoffExpire, maxEscalations, maxParallel, telemetry } }
}
