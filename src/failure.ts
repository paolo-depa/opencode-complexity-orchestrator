// Pure classification of why a child session failed. No I/O, no environment, no side effects.
// It lives outside the metrics module so the retry/backoff policy can use it without depending on metrics.
import type { ChildError, FailureClass } from "./metrics/types.ts"

/** Classifies why a dispatch failed. The checks run in a fixed order; the first match wins. */
export function failureClass(error?: ChildError): FailureClass {
  if (error === undefined) return "other"
  const type = error.type.toLowerCase()
  // Why: ADR 0009 (reactive quota backoff).
  if (type.includes("quota") || type.includes("exhausted")) return "quota"
  // "provider.rate-limit" also ends in "-limit", so it must be matched before the quota suffix check.
  if (type.includes("rate-limit")) return "rate-limit"
  if (type.endsWith("-limit")) return "quota"
  if (error.status === 429) return "rate-limit"
  if (type.includes("interrupt") || type.includes("abort")) return "interrupted"
  if ((error.status !== undefined && error.status >= 400 && error.status <= 599) || type.includes("provider") || type.includes("api")) {
    return "provider"
  }
  return "other"
}
