/*
 * Helpers for comparing permission rule lists by action.
 *
 * OpenCode evaluates its rules as one ordered list, but the server exposes (and a plugin
 * registers) them grouped by action. The order inside one action is what decides the outcome,
 * so a comparison has to look at each action's ordered list rather than the flat order.
 */

/** The shape shared by this repo's `Rule` and the server's permission rules. */
export interface RuleLike {
  action: string
  resource: string
  effect: string
}

/** One entry of an action's ordered rule list. */
export interface ActionRule {
  resource: string
  effect: string
}

/** Action name -> its rules, in the order they apply within that action. */
export type RulesByAction = Map<string, ActionRule[]>

/**
 * Groups rules by action, preserving the relative order of the rules of each action.
 * The insertion order of the map follows the first appearance of each action.
 */
export function rulesByAction(rules: readonly RuleLike[]): RulesByAction {
  const grouped: RulesByAction = new Map()
  for (const rule of rules) {
    const list = grouped.get(rule.action)
    if (list) list.push({ resource: rule.resource, effect: rule.effect })
    else grouped.set(rule.action, [{ resource: rule.resource, effect: rule.effect }])
  }
  return grouped
}

/**
 * Compares `expected` with `actual` one action at a time.
 *
 * Returns `undefined` when every expected action has the same ordered rule list in `actual`.
 * Actions listed in `ignoreActions`, or present only in `actual`, are skipped. An expected
 * action that is missing from `actual` is a difference. Otherwise returns a short description
 * of the first difference found.
 */
export function firstActionDifference(expected: RulesByAction, actual: RulesByAction, ignoreActions: readonly string[] = []): string | undefined {
  const ignored = new Set(ignoreActions)
  for (const [action, wanted] of expected) {
    if (ignored.has(action)) continue
    const got = actual.get(action)
    if (!got) return `missing action "${action}"`
    if (got.length !== wanted.length) return `action "${action}" has ${got.length} rules, expected ${wanted.length}`
    for (let index = 0; index < wanted.length; index++) {
      const want = wanted[index]
      const have = got[index]
      if (want.resource !== have.resource || want.effect !== have.effect) {
        return `action "${action}" rule ${index + 1}: expected ${want.effect} ${want.resource}, got ${have.effect} ${have.resource}`
      }
    }
  }
  return undefined
}
