import { test } from "node:test"
import assert from "node:assert/strict"

import type { Remote } from "../../src/config.ts"
import type { Rule } from "../../src/permissions.ts"
import { credentialShellRules } from "../../src/remote.ts"
import { SHAPE_FRAGMENTS, slashVariants } from "../../src/shellShape.ts"
import { hostText, resolve, resolveCommand, resolveWhole, subCommands } from "../helpers/resolve.ts"
import {
  ALL_TIER_SAMPLES,
  TIER_CREDENTIAL_SAMPLES,
  TIER_SAMPLES,
  expectedEffect,
} from "../helpers/tierSamples.ts"
import { TIER_ALLOWED_PROGRAMS, tierShellRules } from "../../src/tierShell.ts"

/*
 * Red tests for the worker (Tier) shell allow-list (task A2). `src/tierShell.ts` is provided by a
 * later task; until then this file fails at the import above, which is the point.
 *
 * The model under test (design /tmp/opencode/design-tier-allowlist.md section 1.3):
 *
 *   1 fallback `shell * ask`
 *   2 built-in allows
 *   3 user allows (allowCommands)
 *   4 option guards (ask)
 *   5 shape guards (ask)
 *   6 protected-path fragments (ask)
 *   7 network patterns at the tier's `remote` level
 *   8 credential denies (always deny, last)
 *
 * Last matching rule wins. `resolveCommand` models a host that splits compound commands and
 * recurses into substitutions (assumption S); `resolveWhole` models a host that does not
 * (assumption N). This repo ships WITHOUT the conditional separator guard (design Q4), so
 * separator-only compositions are asserted under `resolveCommand` only; substitution forms are
 * asserted under both, because the shape guards are always emitted.
 */

const REMOTES: readonly Remote[] = ["deny", "ask"]
const SEPARATOR = /[;|&\n]/

function rulesFor(remote: Remote, allowCommands: readonly string[] = []): Rule[] {
  return tierShellRules(remote, allowCommands)
}

function ruleText(rule: Rule): string {
  return `${rule.effect} ${JSON.stringify(rule.resource)}`
}

// ---------------------------------------------------------------------------------------------
// Sample data

test("sample labels are unique", () => {
  const seen = new Set<string>()
  for (const sample of ALL_TIER_SAMPLES) {
    assert.ok(!seen.has(sample.label), `duplicate sample label: ${sample.label}`)
    seen.add(sample.label)
  }
  assert.ok(ALL_TIER_SAMPLES.length >= 60, `expected at least 60 samples, got ${ALL_TIER_SAMPLES.length}`)
})

test("every sample resolves as labelled through the splitting resolver; whole text fails closed where required", () => {
  for (const remote of REMOTES) {
    const rules = rulesFor(remote)
    for (const sample of TIER_SAMPLES) {
      assert.equal(
        resolveCommand(rules, sample.command),
        expectedEffect(sample, remote),
        `remote=${remote} label=${sample.label}: ${sample.command}`,
      )
      if (sample.expect !== "allow" && !SEPARATOR.test(sample.command)) {
        assert.notEqual(
          resolveWhole(rules, sample.command),
          "allow",
          `whole text must fail closed (remote=${remote}) label=${sample.label}: ${sample.command}`,
        )
      }
    }
  }
})

// ---------------------------------------------------------------------------------------------
// INV-1: an unlisted program or launcher, path-qualified, env-prefixed or tab-separated, never
// resolves to "allow" (the fallback asks).

test("INV-1 default ask: unlisted programs and launcher forms are never allowed", () => {
  const commands = [
    "bash -c 'ls'",
    "sh -c 'ls'",
    "zsh -c 'ls'",
    "env cat README.md",
    "xargs cat",
    "sudo ls",
    "command ls",
    "nohup ls",
    "timeout 5 ls",
    "time ls",
    "watch ls",
    "python -c 'x'",
    "node -e 'x'",
    "perl -e 'x'",
    "sed -n 1p f",
    "awk '{print}' f",
    "npm test",
    "/bin/ls -la",
    "./ls -la",
    "X=1 ls -la",
    '"ls" -la',
    "ls\t-la",
  ]
  for (const remote of REMOTES) {
    const rules = rulesFor(remote)
    for (const command of commands) {
      assert.notEqual(resolveCommand(rules, command), "allow", `remote=${remote} INV-1: ${command}`)
      assert.notEqual(resolveWhole(rules, command), "allow", `remote=${remote} INV-1 whole: ${command}`)
    }
  }
})

// ---------------------------------------------------------------------------------------------
// INV-2: composing an allowed command with a command that asks or denies never yields "allow".
// Under splitting every composition must fail closed. Under whole-text matching the substitution
// forms (which the always-emitted shape guards cover) must fail closed too; the separator forms
// are not asserted because this repo does not emit the conditional separator guard.

interface Composition {
  name: string
  make: (allowed: string, blocked: string) => string
  substitution: boolean
}

const COMPOSITIONS: readonly Composition[] = [
  { name: "semicolon", make: (a, b) => `${a}; ${b}`, substitution: false },
  { name: "and", make: (a, b) => `${a} && ${b}`, substitution: false },
  { name: "or", make: (a, b) => `${a} || ${b}`, substitution: false },
  { name: "pipe", make: (a, b) => `${a} | ${b}`, substitution: false },
  { name: "background", make: (a, b) => `${a} & ${b}`, substitution: false },
  { name: "newline", make: (a, b) => `${a}\n${b}`, substitution: false },
  { name: "command-substitution", make: (a, b) => `${a} $(${b})`, substitution: true },
  { name: "backtick", make: (a, b) => a + " `" + b + "`", substitution: true },
  { name: "process-substitution", make: (a, b) => `${a} <(${b})`, substitution: true },
  { name: "quoted-command-substitution", make: (a, b) => `${a} "$(${b})"`, substitution: true },
]

test("INV-2 compound: an allowed command composed with an ask/deny command is never allowed", () => {
  const allowed = TIER_SAMPLES.filter((sample) => sample.expect === "allow")
  const blocked = TIER_SAMPLES.filter((sample) => sample.expect !== "allow")
  for (const remote of REMOTES) {
    const rules = rulesFor(remote)
    for (const composition of COMPOSITIONS) {
      for (const a of allowed) {
        for (const b of blocked) {
          const command = composition.make(a.command, b.command)
          assert.notEqual(
            resolveCommand(rules, command),
            "allow",
            `INV-2 ${composition.name} remote=${remote} allow=${a.label} blocked=${b.label}: ${command}`,
          )
          if (composition.substitution) {
            assert.notEqual(
              resolveWhole(rules, command),
              "allow",
              `INV-2 whole ${composition.name} remote=${remote} allow=${a.label} blocked=${b.label}: ${command}`,
            )
          }
        }
      }
    }
  }
})

// ---------------------------------------------------------------------------------------------
// INV-3: obfuscating a dangerous use (empty quote pair inside the flag, tab after the program,
// backslash in the flag, path/env/quoted prefix, or wrapping it in a substitution) never yields
// "allow". Known residuals that this text design cannot catch are listed, not asserted:
//   - non-empty quote splitting inside a flag: `find . -de"l"ete`
//   - brace expansion inside a flag: `sort -{o,u} out in`
//   - longer short-flag clusters: `sort -uo out in`

test("INV-3 mutations: obfuscated dangerous uses are never allowed", () => {
  const mutations = [
    'find . -del""ete',
    'find . -ex""ec rm {} \\;',
    'sort -""o out.txt in.txt',
    'rg --pr""e ./gen.sh foo',
    'git log --out""put=log.txt',
    'git diff --ext-""diff',
    'echo x > .g""it/hooks/pre-push',
    'find\t. -name "*.ts" -delete',
    'sort\t-o out.txt in.txt',
    'rg\t--pre ./gen.sh foo',
    'git\tlog --output=log.txt',
    'find . -del\\ete',
    'sort -\\o out.txt in.txt',
    'rg --pr\\e ./gen.sh foo',
    'git log --out\\put=log.txt',
    "/bin/find . -name '*.tmp' -delete",
    "./sort -o out.txt in.txt",
    "X=1 rg --pre ./gen.sh foo",
    '"find" . -name "*.tmp" -delete',
    "env find . -name '*.tmp' -delete",
    "echo $(find . -delete)",
    "echo `sort -o out.txt in.txt`",
    "cat <(rg --pre ./gen.sh foo)",
  ]
  for (const remote of REMOTES) {
    const rules = rulesFor(remote)
    for (const command of mutations) {
      assert.notEqual(resolveCommand(rules, command), "allow", `remote=${remote} INV-3: ${command}`)
      assert.notEqual(resolveWhole(rules, command), "allow", `remote=${remote} INV-3 whole: ${command}`)
    }
  }
})

// ---------------------------------------------------------------------------------------------
// INV-4: every allow rule is `<program>[ <subcommand>] *` or an exact command; the program is a
// bare name with no wildcard; no launcher is allowed; the program set equals the snapshot.

test("INV-4 structure: allow rules are well formed and the program set matches the snapshot", () => {
  const shellRules = rulesFor("deny").filter((rule) => rule.action === "shell")
  const allowRules = shellRules.filter((rule) => rule.effect === "allow")
  assert.ok(allowRules.length > 0, "the allow-list must contain allow rules")

  const programs = new Set<string>()
  const forbidden = new Set([
    "bash",
    "sh",
    "zsh",
    "env",
    "xargs",
    "eval",
    "exec",
    "sudo",
    "nohup",
    "time",
    "timeout",
    "command",
    "watch",
    "python",
    "python3",
    "node",
    "perl",
    "ruby",
    "php",
    "deno",
    "bun",
    "lua",
    "sed",
    "awk",
  ])

  for (const rule of allowRules) {
    const resource = rule.resource
    const firstSpace = resource.indexOf(" ")
    const program = firstSpace === -1 ? resource : resource.slice(0, firstSpace)
    assert.match(program, /^[a-z0-9-]+$/, `INV-4 program must be a bare name: ${ruleText(rule)}`)
    assert.ok(!forbidden.has(program), `INV-4 launcher must not be allow-listed: ${ruleText(rule)}`)
    assert.ok(!/[*?]/.test(program), `INV-4 no wildcard before the first space: ${ruleText(rule)}`)
    if (/[*?]/.test(resource)) {
      assert.ok(resource.endsWith(" *"), `INV-4 wildcard allow must end in " *": ${ruleText(rule)}`)
    }
    programs.add(program)
  }

  assert.equal(
    new Set(TIER_ALLOWED_PROGRAMS).size,
    TIER_ALLOWED_PROGRAMS.length,
    "TIER_ALLOWED_PROGRAMS must not contain duplicates",
  )
  assert.deepEqual(
    [...programs].sort(),
    [...TIER_ALLOWED_PROGRAMS].sort(),
    "the allow rules' program set must equal TIER_ALLOWED_PROGRAMS",
  )
})

// ---------------------------------------------------------------------------------------------
// INV-5: the fallback ask comes first, the allow entries are one contiguous block, and the
// credential denies are last with nothing after them.

test("INV-5 ordering: fallback first, allows contiguous, credential denies last", () => {
  const shellRules = rulesFor("deny").filter((rule) => rule.action === "shell")
  assert.deepEqual(shellRules[0], { action: "shell", resource: "*", effect: "ask" }, "INV-5 the first rule is the fallback ask")

  const allowIndexes = shellRules.flatMap((rule, index) => (rule.effect === "allow" ? [index] : []))
  assert.ok(allowIndexes.length > 0, "INV-5 the allow block must not be empty")
  const first = allowIndexes[0]
  const last = allowIndexes[allowIndexes.length - 1]
  assert.equal(last - first + 1, allowIndexes.length, "INV-5 allow rules must be one contiguous block")
  assert.ok(first > 0, "INV-5 the fallback must come before the allow entries")

  const credential = credentialShellRules()
  assert.ok(shellRules.length >= credential.length)
  assert.deepEqual(
    shellRules.slice(shellRules.length - credential.length),
    credential,
    "INV-5 the last shell rules must be credentialShellRules()",
  )
})

// ---------------------------------------------------------------------------------------------
// INV-6: credential reads deny at every remote level, even behind an allowed program or a user
// allowCommands entry.

test("INV-6 credentials win: credential samples always deny and no allow entry can overrule them", () => {
  for (const remote of REMOTES) {
    const rules = rulesFor(remote)
    const widened = rulesFor(remote, ["cat *", "echo *", "ls *", "git *"])
    for (const sample of TIER_CREDENTIAL_SAMPLES) {
      assert.equal(resolveCommand(rules, sample.command), "deny", `INV-6 remote=${remote} ${sample.label}: ${sample.command}`)
      assert.equal(resolveWhole(rules, sample.command), "deny", `INV-6 whole remote=${remote} ${sample.label}: ${sample.command}`)
      assert.equal(resolveCommand(widened, sample.command), "deny", `INV-6 widened remote=${remote} ${sample.label}: ${sample.command}`)
      const prefixed = `echo ${sample.command}`
      assert.equal(resolveCommand(widened, prefixed), "deny", `INV-6 prefixed remote=${remote} ${sample.label}: ${prefixed}`)
    }
  }
})

// ---------------------------------------------------------------------------------------------
// INV-7: every dual-use allowed program has at least one dangerous flag that resolves to "ask".

const GUARDED_PROGRAMS: Readonly<Record<string, readonly string[]>> = {
  find: ["find . -name '*.tmp' -delete", "find . -name '*.tmp' -exec rm {} \\;", "find . -fprint out.txt"],
  rg: ["rg --pre ./gen.sh foo", "rg --hostname-bin ./x foo"],
  sort: ["sort -o out.txt in.txt", "sort --compress-program=gzip in.txt"],
  git: ["git log --output=log.txt", "git diff --ext-diff", "git diff --textconv"],
}

test("INV-7 option guards: each dual-use program's dangerous flags ask", () => {
  for (const remote of REMOTES) {
    const rules = rulesFor(remote)
    for (const [program, commands] of Object.entries(GUARDED_PROGRAMS)) {
      assert.ok(TIER_ALLOWED_PROGRAMS.includes(program), `INV-7 ${program} must be an allowed program`)
      for (const command of commands) {
        assert.equal(resolveCommand(rules, command), "ask", `INV-7 remote=${remote} ${program}: ${command}`)
        assert.notEqual(resolveWhole(rules, command), "allow", `INV-7 whole remote=${remote} ${program}: ${command}`)
      }
    }
  }
})

// ---------------------------------------------------------------------------------------------
// INV-8: `cd` is not allow-listed. This models the TEXT rules only: the real host does not emit
// `cd` as a shell resource at all (verified live), so on the real host `cd` outside the project is
// governed by the `external_directory` rule (ask for every tier, see test/unit/agents.test.ts), and
// `cd src` inside the project is not prompted. The unit resolver has no directory inference, so
// here any command whose parts include `cd` asks, which keeps `cd .. && rm x` from letting the
// `rm` path guard see only `rm x` in the case where a host does emit `cd`.

test("INV-8 cd asks: no cd compound is allowed under splitting or whole-text resolution", () => {
  const commands = [
    "cd src",
    "cd ..",
    "cd /tmp",
    "cd src && ls",
    "cd src && cat README.md",
    "cd .. && rm x",
    "cd ..; rm x",
    "cd .. | cat",
    "cd src || ls",
    "echo $(cd src)",
    "echo `cd src`",
    "cat <(cd src)",
  ]
  for (const remote of REMOTES) {
    const variants = [rulesFor(remote), rulesFor(remote, ["ls *", "cat *", "rm *", "echo *"])]
    for (const rules of variants) {
      for (const command of commands) {
        assert.notEqual(resolveCommand(rules, command), "allow", `INV-8 remote=${remote}: ${command}`)
        assert.notEqual(resolveWhole(rules, command), "allow", `INV-8 whole remote=${remote}: ${command}`)
      }
    }
  }
  assert.ok(!TIER_ALLOWED_PROGRAMS.includes("cd"), "TIER_ALLOWED_PROGRAMS must not list cd")
})

// ---------------------------------------------------------------------------------------------
// allowCommands: user entries sit after the built-in allows and before every guard/network rule,
// so they can widen the list but never switch off a guard or the remote level.

test("allowCommands widens before the guards and the network level", () => {
  for (const remote of REMOTES) {
    const rules = rulesFor(remote, ["npm test", "npm *", "curl *", "find *", "sort *", "cat *", "git *", "echo *", "ls *"])
    assert.equal(resolveCommand(rules, "npm test"), "allow", `allowCommands remote=${remote}: npm test`)
    assert.equal(resolveCommand(rules, "npm run build"), "allow", `allowCommands remote=${remote}: npm run build`)

    const stillBlocked = [
      "npm install express",
      "curl https://example.com",
      "find . -name '*.tmp' -exec rm {} \\;",
      "sort -o out.txt in.txt",
      "cat .env",
      "git push origin main",
      "git log --output=log.txt",
      "echo $(pwd)",
      "ls .git",
    ]
    for (const command of stillBlocked) {
      assert.notEqual(resolveCommand(rules, command), "allow", `allowCommands must not disable a guard, remote=${remote}: ${command}`)
    }

    // An exact entry allows only the exact text; arguments still fall back to ask.
    const exact = rulesFor(remote, ["npm test"])
    assert.equal(resolveCommand(exact, "npm test"), "allow", `exact allow entry remote=${remote}`)
    assert.equal(resolveCommand(exact, "npm test --watch"), "ask", `exact entry must not become a prefix allow, remote=${remote}`)
  }
})

// ---------------------------------------------------------------------------------------------
// Resolver self-tests for the new `<()` / `>()` splitting and `resolveWhole`.

test("subCommands extracts command bodies from process substitution and substitution", () => {
  const processIn = subCommands("cat <(curl x)")
  assert.ok(processIn.includes("curl x"), `process substitution body missing: ${JSON.stringify(processIn)}`)
  assert.ok(processIn.includes("cat <(curl x)"), `outer command missing: ${JSON.stringify(processIn)}`)

  const processOut = subCommands("echo >(curl x)")
  assert.ok(processOut.includes("curl x"), `output process substitution body missing: ${JSON.stringify(processOut)}`)

  const two = subCommands("diff <(ls a) <(ls b)")
  assert.ok(two.includes("ls a") && two.includes("ls b"), `both process substitution bodies missing: ${JSON.stringify(two)}`)

  const command = subCommands("echo $(pwd)")
  assert.ok(command.includes("pwd"), `command substitution body missing: ${JSON.stringify(command)}`)

  const backtick = subCommands("echo `pwd`")
  assert.ok(backtick.includes("pwd"), `backtick body missing: ${JSON.stringify(backtick)}`)
})

test("resolveWhole models a host that does not split compound commands", () => {
  const rules: Rule[] = [
    { action: "shell", resource: "*", effect: "ask" },
    { action: "shell", resource: "cat *", effect: "allow" },
  ]
  assert.equal(resolveWhole(rules, "cat a; curl b"), "allow")
  assert.equal(resolveCommand(rules, "cat a; curl b"), "ask")
  assert.equal(resolve(rules, "shell", "cat a"), "allow")
})

// ---------------------------------------------------------------------------------------------
// INV-9: the host normalizes `\` to `/` before matching, so a pattern can not see a backslash.
// Bash, however, still treats `\` as a quote: `.\.` is `..`, `\/etc` is `/etc`. Every dangerous
// operand of rm/cp/mv/touch/mkdir and of a redirect is rebuilt below in the spellings that hide it
// from a text pattern; the host-normalized text must never resolve to allow (mutation tests).

test("the resolver normalizes backslashes to slashes in the pattern and in the resource", () => {
  assert.equal(hostText("rm .\\./x"), "rm ././x")
  assert.equal(resolve([{ action: "shell", resource: "echo a/b", effect: "allow" }], "shell", "echo a\\b"), "allow")
  assert.equal(resolve([{ action: "shell", resource: "echo a\\b", effect: "allow" }], "shell", "echo a/b"), "allow")
  assert.equal(resolve([{ action: "shell", resource: "*\\*", effect: "allow" }], "shell", "cat src/x"), "allow")
  assert.equal(resolve([{ action: "shell", resource: "*\\*", effect: "allow" }], "shell", "cat src"), "ask")
  assert.equal(resolveWhole([{ action: "shell", resource: "echo a/b", effect: "allow" }], "echo a\\b"), "allow")
})

/** Bash spellings of one dangerous operand. Each evaluates to the operand named in the key. */
const OPERAND_SPELLINGS: Readonly<Record<string, readonly string[]>> = {
  "../x": [
    "../x", ".\\./x", "\\.\\./x", "\\../x", ".\\.\\/x", "..\\/x", "$'\\056\\056'/x", "$'..'/x", '$"../x"', '$".."/x',
    "'.'./x", ".'.'/x", '"."./x', ".{.,}/x", "{.,}./x", "{x,.}./x", "{a,.,b}./x", ".${E}./x", ".$E./x",
    "$(echo ..)/x", "`echo ..`/x", '.""./x', "..''/x", ".\\\n./x",
  ],
  "/etc/x": [
    "/etc/x", "\\/etc/x", "/\\e\\t\\c/x", "$'\\057etc/x'", '$"/etc/x"', '"/"etc/x', "'/'etc/x", "{/,}etc/x", "${R}etc/x",
    "$R/etc/x", '/e""tc/x', "$(echo /etc)/x", "\\\n/etc/x",
  ],
  "~/x": [
    "~/x", "~root/x", "~+/x", "~-/x", "$HOME/x", "${HOME}/x", '"$HOME"/x', "{~,}/x", '~""/x', "$'~'/x", "$(echo ~)/x", "\\~/x",
  ],
  "$HOME/x": ["$HOME/x", "${HOME}/x", '"$HOME/x"', "$'\\044HOME'/x", "$HOME\\/x", "$\\HOME/x", "${HOME\\}/x"],
}

/** Command shapes in which an operand can be written. */
const WRITER_SHAPES: readonly { name: string; make: (operand: string) => string }[] = [
  { name: "rm", make: (operand) => `rm ${operand}` },
  { name: "rm -rf", make: (operand) => `rm -rf ${operand}` },
  { name: "rm second operand", make: (operand) => `rm a.txt ${operand}` },
  { name: "rm --", make: (operand) => `rm -- ${operand}` },
  { name: "cp source", make: (operand) => `cp ${operand} dst` },
  { name: "cp target", make: (operand) => `cp a.txt ${operand}` },
  { name: "mv source", make: (operand) => `mv ${operand} dst` },
  { name: "mv target", make: (operand) => `mv a.txt ${operand}` },
  { name: "touch", make: (operand) => `touch ${operand}` },
  { name: "mkdir -p", make: (operand) => `mkdir -p ${operand}` },
  { name: "redirect", make: (operand) => `echo x > ${operand}` },
  { name: "redirect append", make: (operand) => `echo x >> ${operand}` },
  { name: "redirect no space", make: (operand) => `echo x >${operand}` },
  { name: "redirect fd", make: (operand) => `echo x 2>${operand}` },
]

test("INV-9 mutations: no spelling of a dangerous operand is allowed, splitting or whole-text", () => {
  let count = 0
  for (const remote of REMOTES) {
    const rules = rulesFor(remote)
    for (const [operand, spellings] of Object.entries(OPERAND_SPELLINGS)) {
      for (const spelling of spellings) {
        for (const shape of WRITER_SHAPES) {
          const command = shape.make(spelling)
          const label = `INV-9 remote=${remote} operand=${operand} shape=${shape.name}: ${JSON.stringify(command)} (host sees ${JSON.stringify(hostText(command))})`
          assert.notEqual(resolveCommand(rules, command), "allow", label)
          assert.notEqual(resolveWhole(rules, command), "allow", label)
          count++
        }
      }
    }
  }
  assert.ok(count > 1000, `expected a large mutation set, got ${count}`)
})

test("INV-9 ordinary relative operands still allow for rm, cp, mv, touch, mkdir", () => {
  const operands = ["build/out", "src/a/b.ts", "./notes.md", "a.txt", "dir/sub/", "./src/x", "file-1_2.log", "src/a.b/c"]
  for (const remote of REMOTES) {
    const rules = rulesFor(remote)
    for (const operand of operands) {
      for (const command of [`rm ${operand}`, `rm -rf ${operand}`, `cp a.txt ${operand}`, `mv ${operand} b.txt`, `touch ${operand}`, `mkdir -p ${operand}`, `echo x > ${operand}`]) {
        assert.equal(resolveCommand(rules, command), "allow", `remote=${remote}: ${command}`)
        assert.equal(resolveWhole(rules, command), "allow", `whole remote=${remote}: ${command}`)
      }
    }
    // a hidden file after `./` may ask (the `./.` guard also catches the backslash-built `..`)
    assert.equal(resolveCommand(rules, "rm ./.hidden"), "ask", `remote=${remote}`)
  }
})

// A backslash can also split a protected name or a flag from a pattern: the host sees one slash
// inside the word. Every single-backslash spelling of a guarded word must stay non-allow.
// (Two or more backslashes in one word are a documented residual, see src/tierShell.ts.)

/** Every string made by putting one `\` between two characters of `word`. */
function backslashSpellings(word: string): string[] {
  return Array.from({ length: word.length - 1 }, (_, index) => word.slice(0, index + 1) + "\\" + word.slice(index + 1))
}

test("INV-9 mutations: one backslash inside a protected name, credential name or dangerous flag never allows", () => {
  const protectedNames = [".git", ".opencode", "opencode.json", ".config/opencode", ".config/git", ".gitconfig", ".bashrc", ".bash_profile", ".profile", ".zshrc", ".zshenv", ".zprofile", ".env", ".env.local"]
  const credentialNames = [".git-credentials", ".netrc", ".aws/credentials", ".ssh", ".gnupg", ".docker/config.json", ".kube/config", ".oscrc", "id_rsa"]
  const flagCommands: [string, string][] = [
    ["find . ", "-exec"], ["find . ", "-execdir"], ["find . ", "-ok"], ["find . ", "-okdir"], ["find . ", "-delete"], ["find . ", "-fprint"], ["find . ", "-fprintf"],
    ["find . ", "-fls"], ["rg ", "--pre"], ["rg ", "--hostname-bin"], ["sort ", "-o"], ["sort ", "--output"], ["sort ", "--compress-program"],
    ["git log ", "--output"], ["git diff ", "--ext-diff"], ["git diff ", "--textconv"], ["git grep ", "--open-files-in-pager"],
  ]
  for (const remote of REMOTES) {
    const rules = rulesFor(remote)
    for (const name of protectedNames) {
      for (const spelling of backslashSpellings(name)) {
        for (const command of [`cat ${spelling}`, `cat src/${spelling}/x`, `echo x > ${spelling}`, `touch ${spelling}`, `ls ${spelling} src`]) {
          assert.notEqual(resolveCommand(rules, command), "allow", `remote=${remote} protected: ${JSON.stringify(command)}`)
          assert.notEqual(resolveWhole(rules, command), "allow", `whole remote=${remote} protected: ${JSON.stringify(command)}`)
        }
      }
    }
    for (const name of credentialNames) {
      for (const spelling of backslashSpellings(name)) {
        for (const command of [`cat ~/${spelling}`, `cat ${spelling}/config`, `ls /home/u/${spelling}`]) {
          assert.equal(resolveCommand(rules, command), "deny", `remote=${remote} credential: ${JSON.stringify(command)}`)
          assert.equal(resolveWhole(rules, command), "deny", `whole remote=${remote} credential: ${JSON.stringify(command)}`)
        }
      }
    }
    for (const [prefix, flag] of flagCommands) {
      for (const spelling of backslashSpellings(flag)) {
        const command = `${prefix}${spelling} x`
        assert.notEqual(resolveCommand(rules, command), "allow", `remote=${remote} flag: ${JSON.stringify(command)}`)
        assert.notEqual(resolveWhole(rules, command), "allow", `whole remote=${remote} flag: ${JSON.stringify(command)}`)
      }
    }
  }
})

test("INV-9 shape: ANSI-C and locale quoting and backslash-newline continuation ask in any command", () => {
  for (const remote of REMOTES) {
    const rules = rulesFor(remote)
    for (const command of ["cat $'\\056env'", 'cat $".env"', "echo $'x'", "ls src/\\\nx", "find . -name \\\r x"]) {
      assert.notEqual(resolveCommand(rules, command), "allow", `remote=${remote}: ${JSON.stringify(command)}`)
      assert.notEqual(resolveWhole(rules, command), "allow", `whole remote=${remote}: ${JSON.stringify(command)}`)
    }
  }
})

test("slashVariants: one slash between two characters of a fragment, nothing at the ends", () => {
  assert.deepEqual(slashVariants(".ssh"), ["./ssh", ".s/sh", ".ss/h"])
  assert.deepEqual(slashVariants("-?o"), ["-/?o", "-?/o"])
  assert.deepEqual(slashVariants("a"), [])
  assert.deepEqual(slashVariants(""), [])
})

test("INV-9 there is no backslash-only rule: every pattern is one the host can tell apart", () => {
  // `*\*` would mean "contains a slash" on the host and ask for every path argument.
  for (const rule of rulesFor("deny")) assert.ok(!/(^|\*)\\+(\*|$)/.test(rule.resource), `a rule that is only a backslash: ${rule.resource}`)
  assert.ok(!SHAPE_FRAGMENTS.includes("\\"), "SHAPE_FRAGMENTS must not list a lone backslash")
})
