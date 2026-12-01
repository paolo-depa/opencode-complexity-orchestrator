#!/usr/bin/env bash
# Print the body of the "## [<version>]" section of a Keep-a-Changelog file,
# without the heading line, for use as the GitHub Release body.
#
# Usage: release-notes.sh <version> [changelog-path]
#
# The heading is matched with awk's index(), never as a regex, so dots and
# dashes in the version are literal.
set -euo pipefail

VERSION="${1:-}"
CHANGELOG="${2:-CHANGELOG.md}"

if [[ -z "$VERSION" ]]; then
  echo "usage: $(basename "$0") <version> [changelog-path]" >&2
  exit 1
fi

if [[ ! -f "$CHANGELOG" ]]; then
  echo "error: changelog not found: $CHANGELOG" >&2
  exit 1
fi

# Collect the lines after the "## [<version>]" heading, up to the next "## ["
# heading or the first link-reference line ("[label]: url").
SECTION="$(
  awk -v h="## [$VERSION]" '
    !found {
      if (index($0, h) == 1) found = 1
      next
    }
    index($0, "## [") == 1 { exit }
    $0 ~ /^\[[^]]+\]: /    { exit }
    { print }
    END { if (!found) exit 3 }
  ' "$CHANGELOG"
)" || {
  echo "error: no '## [$VERSION]' section in $CHANGELOG" >&2
  exit 1
}

# Trim leading and trailing blank lines.
NOTES="$(
  printf '%s\n' "$SECTION" | awk '
    {
      if (!started) {
        if ($0 ~ /^[[:space:]]*$/) next
        started = 1
      }
      n++
      line[n] = $0
      if ($0 !~ /^[[:space:]]*$/) last = n
    }
    END { for (i = 1; i <= last; i++) print line[i] }
  '
)"

if [[ -z "$NOTES" ]]; then
  echo "error: '## [$VERSION]' section in $CHANGELOG has no content" >&2
  exit 1
fi

printf '%s\n' "$NOTES"
