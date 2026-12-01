import { test } from "node:test"
import assert from "node:assert/strict"
import { firstActionDifference, rulesByAction, type RuleLike } from "../helpers/rules.ts"

const rule = (action: string, resource: string, effect: string): RuleLike => ({ action, resource, effect })

test("rulesByAction groups by action and keeps each action's order", () => {
  const grouped = rulesByAction([
    rule("shell", "first", "allow"),
    rule("read", "env", "deny"),
    rule("shell", "second", "ask"),
    rule("read", "key", "deny"),
  ])

  assert.deepEqual([...grouped.keys()], ["shell", "read"])
  assert.deepEqual(grouped.get("shell"), [
    { resource: "first", effect: "allow" },
    { resource: "second", effect: "ask" },
  ])
  assert.deepEqual(grouped.get("read"), [
    { resource: "env", effect: "deny" },
    { resource: "key", effect: "deny" },
  ])
})

test("equal rule lists have no difference", () => {
  const expected = rulesByAction([rule("shell", "*", "deny"), rule("read", "*.env", "ask")])
  const actual = rulesByAction([rule("shell", "*", "deny"), rule("read", "*.env", "ask")])

  assert.equal(firstActionDifference(expected, actual, []), undefined)
})

test("moving whole actions around is not a difference", () => {
  const expected = rulesByAction([rule("shell", "a", "allow"), rule("read", "x", "deny"), rule("shell", "b", "ask")])
  const actual = rulesByAction([rule("read", "x", "deny"), rule("shell", "a", "allow"), rule("shell", "b", "ask")])

  assert.equal(firstActionDifference(expected, actual, []), undefined)
})

test("reordering rules inside one action is a difference", () => {
  const expected = rulesByAction([rule("shell", "a", "allow"), rule("shell", "b", "deny")])
  const actual = rulesByAction([rule("shell", "b", "deny"), rule("shell", "a", "allow")])

  assert.match(firstActionDifference(expected, actual, []) ?? "", /action "shell" rule 1/)
})

test("a differing effect is reported", () => {
  const expected = rulesByAction([rule("read", "/home/u/.ssh/id_rsa", "deny")])
  const actual = rulesByAction([rule("read", "/home/u/.ssh/id_rsa", "allow")])

  assert.match(firstActionDifference(expected, actual, []) ?? "", /expected deny .* got allow/)
})

test("an expected action missing from the actual rules is a difference", () => {
  const expected = rulesByAction([rule("read", "*", "deny")])
  const actual = rulesByAction([rule("shell", "*", "deny")])

  assert.equal(firstActionDifference(expected, actual, []), 'missing action "read"')
})

test("a different rule count is reported", () => {
  const expected = rulesByAction([rule("shell", "a", "allow"), rule("shell", "b", "deny")])
  const actual = rulesByAction([rule("shell", "a", "allow")])

  assert.match(firstActionDifference(expected, actual, []) ?? "", /has 1 rules, expected 2/)
})

test("extra actions in the actual rules are ignored", () => {
  const expected = rulesByAction([rule("shell", "*", "deny")])
  const actual = rulesByAction([
    rule("shell", "*", "deny"),
    rule("browser", "*", "deny"),
    rule("skill", "browser", "deny"),
  ])

  assert.equal(firstActionDifference(expected, actual, ["browser", "skill"]), undefined)
  assert.equal(firstActionDifference(expected, actual, []), undefined)
})

test("an ignored expected action is skipped", () => {
  const expected = rulesByAction([rule("shell", "*", "deny"), rule("browser", "*", "allow")])
  const actual = rulesByAction([rule("shell", "*", "deny"), rule("browser", "*", "deny")])

  assert.match(firstActionDifference(expected, actual, []) ?? "", /action "browser"/)
  assert.equal(firstActionDifference(expected, actual, ["browser"]), undefined)
})
