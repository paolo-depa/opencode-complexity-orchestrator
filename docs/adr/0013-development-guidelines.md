# Development guidelines are ranked, and the code points to the docs behind non-obvious choices

Status: accepted.

CONTRIBUTING.md gets a numbered "Development guidelines" section, listed in precedence order, so the earlier guideline wins when two conflict: 1 human readability and security; 2 clear separation of concerns; 3 minimization and code reuse; 4 pointers in the code to the dev docs behind non-obvious choices; 5 no redundancy with what the current OpenCode release already bundles (check the current release first; the ADR or PR names the OpenCode version checked and the finding). A code pointer is a one-line comment of the form `// Why: ADR 00NN (<short title>).`, placed only where a reader would ask why, never a copy of the ADR text and never a reference to a superseded ADR; `test/unit/adrPointers.test.ts` fails on a reference to a missing or superseded ADR. The existing CONTRIBUTING.md bullets that overlapped (readable code, fail closed) are folded into the guidelines so each rule is stated once. Pointers were retrofitted into `src/` once, one line per module where the choice is non-obvious.

Considered options: an equal-weight checklist (rejected: reviewers get no tie-breaker when guidelines conflict); putting the rules in AGENTS.md (rejected: OpenCode loads it into every agent's context, so every worker dispatch would pay tokens for rules that matter mainly to human contributors); a separate docs/DEVELOPMENT.md (rejected: CONTRIBUTING.md is where contributors, the PR template and the README already point); pointers only in module headers, or at every ADR-driven decision (rejected: the first is less precise, the second is noisy and quick to go stale); auditing existing features against guideline 5 in the same change (deferred: a separate job).

Consequences: reviewers have a tie-breaker when guidelines conflict; contributors must record the OpenCode version they checked for guideline 5, and that record can go stale as OpenCode changes; pointers add maintenance, limited by the test that rejects missing or superseded references; guideline 5 may later lead to removing features that OpenCode now provides, which would be a breaking change recorded in the CHANGELOG.

### ADR format

From now on every ADR has this structure; older ADRs are brought to it when they are next edited.
- One title line, then a `Status:` line.
- Sections in this order: `Decision`, `Why`, `Alternatives rejected`, `Consequences`.
- Short sentences, one claim per sentence. No text is duplicated between ADRs; cross-reference by number instead.
- Every statement about OpenCode behaviour names the version it was verified on. Anything unverified is marked as such.
- Target length: under 40 non-blank lines per ADR.
- Use `amended by` or `narrowed by` in `Status:` when a later ADR changes part of an ADR. Use `superseded` only when the whole ADR is replaced, because the pointer test rejects code pointers to a superseded ADR.
