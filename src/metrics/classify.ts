// Pure classification of a child session into a Dispatch: agent -> tier, final reply -> escalation,
// error -> failure class, times -> run interval. No I/O, no environment, no side effects.
import { COMPLEXITIES, tierOfAgent } from "../tiers.ts"
import { failureClass } from "../failure.ts"
import type { ChildInfo, Dispatch, DispatchOutcome, FailureClass, Tier } from "./types.ts"

/**
 * Reads an escalation or blocked reply. The parent-side copy of a child's reply can carry a leading
 * `<background-result ...>` header line; it is dropped before the reply itself is inspected.
 */
export function parseEscalation(text: string | undefined): { kind: "escalated" | "blocked"; to?: Tier } | undefined {
  if (text === undefined) return undefined
  const body = stripWrapper(text).trimStart()

  if (body.startsWith("ESCALATE:")) {
    const rest = body.slice("ESCALATE:".length).trimStart()
    const word = rest.split(/\s+/)[0]?.toLowerCase()
    if (word !== undefined && (COMPLEXITIES as readonly string[]).includes(word)) {
      return { kind: "escalated", to: word as Tier }
    }
    return { kind: "escalated" }
  }
  if (body.startsWith("BLOCKED:")) return { kind: "blocked" }
  return undefined
}

function stripWrapper(text: string): string {
  if (!text.startsWith("<background-result")) return text
  const newline = text.indexOf("\n")
  return newline === -1 ? "" : text.slice(newline + 1)
}

/** Turns the raw facts about a child session plus its final reply into a Dispatch. */
export function classify(info: ChildInfo, finalText: string | undefined): Dispatch | undefined {
  const tier = tierOfAgent(info.agent)
  if (tier === undefined) return undefined

  const parsed = parseEscalation(finalText)
  let outcome: DispatchOutcome
  let failure: FailureClass | undefined
  let escalatesTo: Tier | undefined

  if (parsed?.kind === "escalated") {
    outcome = "escalated"
    escalatesTo = parsed.to
  } else if (parsed?.kind === "blocked") {
    outcome = "blocked"
  } else if (info.outcome === "failed") {
    outcome = "failed"
    failure = failureClass(info.error)
  } else if (info.outcome === "interrupted") {
    outcome = "failed"
    failure = "interrupted"
  } else {
    outcome = "done"
  }

  const usable =
    info.outcome !== undefined &&
    typeof info.busy === "number" &&
    typeof info.idle === "number" &&
    info.idle >= info.busy

  return {
    childID: info.id,
    parentID: info.parentID,
    tier,
    model: info.model,
    outcome,
    ...(outcome === "escalated" && escalatesTo !== undefined ? { escalatesTo } : {}),
    ...(outcome === "failed" && failure !== undefined ? { failure } : {}),
    created: info.created,
    ...(usable ? { start: info.busy, end: info.idle } : {}),
    running: !usable,
    tokens: info.tokens,
    cost: info.cost,
    price: info.price,
  }
}
