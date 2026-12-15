# Ship unbuilt TypeScript sources; a release is a tag plus an npm publish

Status: accepted.

## Decision

Ship the TypeScript sources unbuilt. A release is a git tag `vX.Y.Z` that must equal the version in `package.json`. A tag-triggered GitHub workflow runs the typecheck and tests, then publishes a GitHub Release with a tarball, checksums and a build attestation. A separate job publishes the same sources to npm with provenance.

## Why

OpenCode loads the plugin's TypeScript directly (no host version recorded, unverified), so there is no build step. What users run is exactly what is in the repo, and a build ID can hash those sources. A build step would be an extra moving part.

## Alternatives rejected

- Bundling to JavaScript with a build step: an extra moving part, and the sources users run should be the sources in the repo, which the build ID hashes.
- Distributing through git only: a bare git install never updates by itself, while `name@latest` from npm does.
- `npx`: not applicable, the plugin is not a command-line program.

## Consequences

- A published npm version can never be changed, only deprecated and superseded by a new one, so a bad release is fixed by releasing the next patch version.
