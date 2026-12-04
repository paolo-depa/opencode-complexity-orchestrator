import { test } from "node:test"
import assert from "node:assert/strict"
import { orchestratorPermissions, setupNeededPermissions, tierPermissions } from "../../src/permissions.ts"
import { resolve } from "../helpers/resolve.ts"

/*
 * Finding F-03: a worker could edit `.git/hooks` or `.git/config` (or the OpenCode config) and the
 * Orchestrator's later git commands would run that code or use that remote config. The worker tiers
 * therefore get `edit` rules for protected paths; the Orchestrator and the setup-needed agent do not.
 *
 * The `edit` resource naming is not verified against the host (see the comment in permissions.ts):
 * these tests use the relative/nested/absolute spellings that the design note (T4) names.
 */

const TIERS = [
  { id: "low", remote: "deny" },
  { id: "medium", remote: "deny" },
  { id: "high", remote: "ask" },
] as const

test("worker tiers deny edits to .git metadata in both resource spellings", () => {
  for (const { id, remote } of TIERS) {
    const rules = tierPermissions(remote)
    for (const path of [".git/hooks/pre-push", ".git/config", "sub/.git/config", "/abs/repo/.git/HEAD"]) {
      assert.equal(resolve(rules, "edit", path), "deny", `${id}: ${path}`)
    }
  }
})

test("worker tiers ask before editing opencode config, plugin dirs and shell startup files", () => {
  for (const { id, remote } of TIERS) {
    const rules = tierPermissions(remote)
    for (const path of [
      ".opencode/plugins/x.ts",
      "opencode.json",
      "opencode.jsonc",
      "~/.config/opencode/opencode.json",
      ".bashrc",
      ".zshrc",
      ".profile",
      ".bash_profile",
      ".zshenv",
      "~/.bashrc",
    ]) {
      assert.equal(resolve(rules, "edit", path), "ask", `${id}: ${path}`)
    }
  }
})

test("ordinary project files stay allowed for every tier", () => {
  for (const { id, remote } of TIERS) {
    const rules = tierPermissions(remote)
    for (const path of [".gitignore", ".gitattributes", ".github/workflows/ci.yml", "src/index.ts", "README.md"]) {
      assert.equal(resolve(rules, "edit", path), "allow", `${id}: ${path}`)
    }
  }
})

test(".gitmodules asks (chosen: ask, it configures submodule URLs); lookalike names stay allowed", () => {
  for (const { id, remote } of TIERS) {
    const rules = tierPermissions(remote)
    assert.equal(resolve(rules, "edit", ".gitmodules"), "ask", id)
    assert.equal(resolve(rules, "edit", "sub/.gitmodules"), "ask", id)
    // A name that merely contains `.git` must not be caught by accident.
    assert.equal(resolve(rules, "edit", ".gitmodules-notes"), "allow", id)
    assert.equal(resolve(rules, "edit", "src/foo.git"), "allow", id)
  }
})

test("the orchestrator edit rule is unchanged and the setup-needed agent gained no edit-path rules", () => {
  // Before this change the orchestrator had exactly one `edit` rule: the broad deny.
  assert.deepEqual(orchestratorPermissions(false).filter((rule) => rule.action === "edit"), [
    { action: "edit", resource: "*", effect: "deny" },
  ])
  // The setup-needed agent stays a tool-less fail-closed `* * deny`.
  assert.deepEqual(setupNeededPermissions().filter((rule) => rule.action === "edit"), [])
  assert.equal(resolve(setupNeededPermissions(), "edit", ".git/config"), "deny")
})
