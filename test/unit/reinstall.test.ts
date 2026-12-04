import { test } from "node:test"
import assert from "node:assert/strict"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { isOurs, leftoverPaths, removeIfConfirmed, writeFileAtomic } from "../../scripts/lib.ts"

function scratch(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix))
}

test("leftoverPaths matches only the exact names this plugin creates", () => {
  const root = scratch("cx-reinstall-")
  try {
    const configHome = join(root, "config", "opencode")
    const directory = join(root, "project")
    mkdirSync(join(configHome, "agents", "nested"), { recursive: true })
    mkdirSync(join(configHome, "commands"), { recursive: true })
    mkdirSync(join(configHome, "plugins"), { recursive: true })
    mkdirSync(join(directory, ".opencode", "agents"), { recursive: true })
    mkdirSync(join(directory, ".opencode", "commands"), { recursive: true })

    const ours = [
      join(configHome, "agents", "complexity-orchestrator.md"),
      join(configHome, "agents", "complexity-low.md"),
      join(configHome, "commands", "complexity-high.md"),
      join(configHome, "plugins", "opencode-complexity-orchestrator.ts"),
      join(directory, ".opencode", "agents", "complexity-medium.md"),
      join(directory, ".opencode", "commands", "complexity-orchestrator.md"),
    ]
    for (const path of ours) writeFileSync(path, "plugin")

    const userFiles = [
      join(configHome, "agents", "code-complexity-reviewer.md"),
      join(configHome, "agents", "complexity-orchestrator.md.bak"),
      join(configHome, "agents", "nested", "complexity-medium.md"),
      join(configHome, "plugins", "opencode-complexity-orchestrator-fork.ts"),
      join(configHome, "plugins", "my-opencode-complexity-orchestrator.ts"),
      join(directory, ".opencode", "agents", "code-complexity-high.md"),
    ]
    for (const path of userFiles) writeFileSync(path, "user")

    assert.deepEqual(leftoverPaths(configHome, directory).sort(), ours.sort())
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("leftoverPaths returns nothing when the plugin folders are absent", () => {
  const root = scratch("cx-reinstall-")
  try {
    assert.deepEqual(leftoverPaths(join(root, "missing"), root), [])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("removeIfConfirmed deletes only after confirmation, leaving user files with similar names", () => {
  const root = scratch("cx-reinstall-")
  try {
    const configHome = join(root, "config", "opencode")
    mkdirSync(join(configHome, "agents"), { recursive: true })

    const pluginFile = join(configHome, "agents", "complexity-orchestrator.md")
    const userFile = join(configHome, "agents", "code-complexity-reviewer.md")
    writeFileSync(pluginFile, "plugin")
    writeFileSync(userFile, "user")

    const paths = leftoverPaths(configHome, root)
    assert.deepEqual(paths, [pluginFile])

    let asked = 0
    assert.deepEqual(
      removeIfConfirmed(paths, (proposed) => {
        asked++
        assert.deepEqual(proposed, [pluginFile])
        return false
      }),
      [],
    )
    assert.equal(asked, 1)
    assert.ok(existsSync(pluginFile), "nothing is removed when the confirmation is declined")
    assert.ok(existsSync(userFile))

    assert.deepEqual(removeIfConfirmed(paths, () => true), [pluginFile])
    assert.equal(existsSync(pluginFile), false)
    assert.ok(existsSync(userFile), "the user file is left alone")

    let confirmCalls = 0
    assert.deepEqual(
      removeIfConfirmed([], () => {
        confirmCalls++
        return true
      }),
      [],
    )
    assert.equal(confirmCalls, 0, "an empty list never prompts")
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("writeFileAtomic writes the new config, keeps the old one as .bak and leaves no temp file", () => {
  const root = scratch("cx-reinstall-")
  try {
    const configFile = join(root, "opencode.jsonc")
    const previous = '{\n  "plugins": ["opencode-complexity-orchestrator"]\n}\n'
    const next = '{\n  "plugins": ["/work/checkout"]\n}\n'
    writeFileSync(configFile, previous)

    writeFileAtomic(configFile, next)

    assert.equal(readFileSync(configFile, "utf8"), next)
    assert.equal(readFileSync(`${configFile}.bak`, "utf8"), previous)
    assert.deepEqual(readdirSync(root).sort(), ["opencode.jsonc", "opencode.jsonc.bak"])
    assert.ok(readdirSync(root).every((name) => !name.endsWith(".tmp")))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("isOurs matches this package exactly and rejects similarly named forks", () => {
  assert.ok(isOurs("opencode-complexity-orchestrator"))
  assert.ok(isOurs("opencode-complexity-orchestrator@latest"))
  assert.ok(isOurs("github:paolo-depa/opencode-complexity-orchestrator#v0.1.0"))
  assert.ok(isOurs({ package: "/work/opencode-complexity-orchestrator/", options: {} }, "/work/opencode-complexity-orchestrator"))
  assert.ok(isOurs("/elsewhere/checkout", "/elsewhere/checkout/"))

  for (const other of [
    "some-other-plugin",
    "opencode-complexity-orchestrator-fork",
    "my-opencode-complexity-orchestrator",
    "@someone/opencode-complexity-orchestrator",
    "github:someone/opencode-complexity-orchestrator-fork",
  ]) {
    assert.equal(isOurs(other), false, other)
  }
})
