#!/usr/bin/env bash
# Tests for release-notes.sh, run against this repository's real CHANGELOG.md.
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
NOTES="$SCRIPT_DIR/release-notes.sh"
CHANGELOG="$ROOT/CHANGELOG.md"

TMPDIR_BASE="${TMPDIR:-/tmp}"
TMP="$(mktemp -d "$TMPDIR_BASE/release-notes-test.XXXXXX")" || exit 1
trap 'rm -rf "$TMP"' EXIT

pass=0
fail=0

ok() {
  printf 'PASS %s\n' "$1"
  pass=$((pass + 1))
}

bad() {
  printf 'FAIL %s\n' "$1"
  fail=$((fail + 1))
}

# A phrase that appears only in the 0.1.0-rc.3 section, never in 0.1.0.
RC3_ONLY='Regression test that the plugin loads from a copy'

for version in 0.1.0 0.1.0-rc.3 0.1.0-rc.2 0.1.0-rc.1; do
  out="$TMP/$version.md"

  if bash "$NOTES" "$version" "$CHANGELOG" > "$out" 2> "$TMP/$version.err"; then
    ok "$version: exit 0"
  else
    bad "$version: exit 0 ($(tr '\n' ' ' < "$TMP/$version.err"))"
  fi

  if [[ -s "$out" ]]; then
    ok "$version: non-empty output"
  else
    bad "$version: non-empty output"
  fi

  if grep -q '^## \[' "$out"; then
    bad "$version: no heading line"
  else
    ok "$version: no heading line"
  fi

  if grep -Eq '^\[[^]]+\]: ' "$out"; then
    bad "$version: no link-reference line"
  else
    ok "$version: no link-reference line"
  fi
done

if grep -qF "$RC3_ONLY" "$TMP/0.1.0.md"; then
  bad "0.1.0: does not contain text unique to the 0.1.0-rc.3 section"
else
  ok "0.1.0: does not contain text unique to the 0.1.0-rc.3 section"
fi

if bash "$NOTES" 9.9.9 "$CHANGELOG" > /dev/null 2> "$TMP/9.9.9.err"; then
  bad "9.9.9: exits non-zero when the section is missing"
else
  ok "9.9.9: exits non-zero when the section is missing"
fi

printf '\n%d passed, %d failed\n' "$pass" "$fail"
[[ "$fail" -eq 0 ]]
