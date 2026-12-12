#!/usr/bin/env bash
# Prints the PR number of a merge queue entry (pr-loop AC-13).
# Usage: merge-queue-pr.sh <merge_group.head_ref>
#   e.g. refs/heads/gh-readonly-queue/main/pr-40-<base sha>  ->  40
set -euo pipefail

ref="${1:-}"
pr="$(printf '%s\n' "$ref" | sed -nE 's#^refs/heads/gh-readonly-queue/.+/pr-([0-9]+)-[0-9a-f]+$#\1#p')"
if [ -z "$pr" ]; then
  echo "Can't read the PR number from the merge queue ref: $ref" >&2
  exit 1
fi
echo "$pr"
