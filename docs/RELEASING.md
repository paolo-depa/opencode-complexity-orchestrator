# Releasing

A release is a git tag plus an npm publish. The tag is what triggers everything; see
[ADR 0004](adr/0004-ship-sources-release-by-tag.md) for why there is no build step.

## How a release works

Pushing a tag that matches `v*` runs `.github/workflows/release.yml`. The workflow sets
`permissions: {}` at the top, so every job has to grant what it needs explicitly. Jobs run in
order, each needing the one before it.

| Job | Needs | Permissions | What it does |
| --- | --- | --- | --- |
| `verify` | — | `contents: read` | Checks out without persisted credentials, sets up Node 24 with the npm cache, runs the tag/version/changelog guard, then `npm ci`, `npm run typecheck` and `npm test`. Passes `version` and `prerelease` to the later jobs. Dependency installation (which runs install scripts) is isolated here so the privileged release job never executes them. |
| `release` | `verify` | `contents: write`, `id-token: write`, `attestations: write` | Computes the plugin build ID with `src/buildId.ts`, runs `npm pack`, writes `SHA256SUMS` (`sha256sum *.tgz`), attests build provenance for the tarball, and creates the GitHub Release with the tarball and `SHA256SUMS`, `--title` set to the tag, a `Build ID: ...` note, `--generate-notes`, and `--prerelease` when the guard said so. |
| `publish-npm` | `release` | `contents: read`, `id-token: write` | Picks the npm dist-tag and runs `npm publish --provenance --access public` (adding `--tag next` when the guard requires it). A separate job, so an npm failure never blocks the GitHub Release above. |

The workflow also has a `concurrency` group per tag with `cancel-in-progress: false`, so two
pushes of the same tag do not run a release at the same time.

**Tag guard** (the `verify` job):

- The tag must match `^v[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$`.
- Stripping the leading `v` must give exactly the version in `package.json`.
- `CHANGELOG.md` must contain a line starting with `## [X.Y.Z]` for that version.

Any of these failing stops the run before anything is packaged or published.

**Prerelease rule:** if the version starts with `0.` or contains a hyphen, the guard sets
`prerelease=true` and the GitHub Release is created with `--prerelease`.

**npm dist-tag rule:** if the version contains a hyphen, `publish-npm` publishes with
`--tag next`; otherwise it publishes without `--tag`, which means npm's default tag, `latest`.
Note that the two rules are not the same: a `0.x` version is a **prerelease on GitHub** but is
still published to **`latest`** on npm unless it also has a hyphen (for example `0.2.0-beta.1`).

`NPM_TOKEN` is optional when npm trusted publishing is configured for this repository and
workflow; it is required otherwise.

## Releasing a version

Do these in order.

1. **CHANGELOG.** Move the notes under `## [Unreleased]` into a new section for the version:
   replace the `## [Unreleased]` heading with `## [X.Y.Z] - YYYY-MM-DD` (the release date), and
   update the link references at the bottom of the file (`[Unreleased]` compares from the new
   tag, and add/repoint `[X.Y.Z]` to the new `releases/tag/vX.Y.Z` URL).
2. **package.json.** Set `"version"` to `X.Y.Z`.
3. **Local checks.** Run `npm test` and `npm run typecheck`.
4. **Manual end-to-end test.** Run the manual test described in the README. It spends tokens, so
   it is a human gate: do not tag until it passes.
5. **Commit and push main.**
6. **Tag.** `git tag vX.Y.Z` then `git push origin vX.Y.Z`.
7. **Watch the Release workflow** on the repository's Actions tab.
8. **Check the GitHub Release** has the `.tgz` tarball, `SHA256SUMS`, and the `Build ID` in the
   notes.
9. **Confirm the Build ID matches** what `node scripts/reinstall.ts` reports after installing
   that release.

### If a release is bad

A published npm version can never be changed. Fix forward with the next patch version, and
`npm deprecate` the bad one pointing at the fix. The GitHub Release and the tag may be deleted
**only** if npm has not been published yet — once npm has it, leave the tag and Release in place
so the published artifact keeps matching.

## One-time setup (only the repository owner can do these)

### GitHub settings

- **Settings > Code security:** enable Dependabot alerts, Dependabot security updates, secret
  scanning with push protection, code scanning "default setup" (CodeQL), and private
  vulnerability reporting (this is what [SECURITY.md](../SECURITY.md) tells reporters to use).
- **Settings > Actions > General:** set workflow permissions to **read-only by default** (each
  job in the release workflow then opts in to the writes it needs).
- **Rulesets:** add one for `main` that blocks force-push and deletion, and one that restricts
  creation and deletion of `v*` tags to admins (so only trusted maintainers can cut a release).
- **Required status checks** on `main` can be added once a CI workflow exists; the release
  workflow only runs on tags, so it cannot serve as a pull-request check.

### npm

- The package name was checked as unclaimed.
- The first publish needs a credential: create a granular npm access token limited to publishing
  this package, and store it as the repository secret `NPM_TOKEN`
  (**Settings > Secrets and variables > Actions**).
- Afterwards, consider switching to npm trusted publishing (the workflow already grants
  `id-token: write`, which trusted publishing uses) and then delete the secret.

## Not verified

These could not be checked offline and should be confirmed against current documentation:

- The exact npm trusted-publishing flow, and whether the very first publish can use it or still
  needs a token.
- The action versions pinned in the workflow (`actions/checkout`, `actions/setup-node`,
  `actions/attest-build-provenance`). Dependabot will propose updates; treat its suggestions as
  the source of truth.
- That `gh` combines `--notes` with `--generate-notes` by **prepending** the note. The workflow
  comment says so, but it was not verified against `gh` itself.
- The exact `gh attestation verify` usage. To check the attestation, run GitHub's
  `gh attestation verify` on the downloaded tarball with this repository as the owner/repo
  argument, and check its `--help` for the current flags.
