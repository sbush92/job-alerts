#!/usr/bin/env bash
# Migration review gate (docs/specs/guardrails.md, AC-6 and AC-7).
#   BASE    base ref to compare against (required)
#   HEAD    head ref (default HEAD)
#   LABELS  PR label names, comma or newline separated
# Fails when a .sql file or snapshot that exists on the base is modified, renamed or deleted,
# and when anything under packages/db/migrations changes without the migration-reviewed label.
set -euo pipefail

: "${BASE:?BASE is required}"
HEAD_REF="${HEAD:-HEAD}"
LABELS="${LABELS:-}"
DIR="packages/db/migrations"
LABEL="migration-reviewed"

changed="$(git diff --name-only --no-renames "$BASE...$HEAD_REF" -- "$DIR")"
if [ -z "$changed" ]; then
  echo "No migration changes."
  exit 0
fi

# Added files have status A; anything else on a .sql file or snapshot rewrites history.
rewritten="$(git diff --name-status --no-renames "$BASE...$HEAD_REF" -- "$DIR" |
  awk -F'\t' '$1 != "A" && ($2 ~ /\.sql$/ || $2 ~ /_snapshot\.json$/) { print $1 "\t" $2 }')"
if [ -n "$rewritten" ]; then
  echo "An existing migration file was modified, renamed or deleted. Never edit a migration that may have been applied; add a new one:" >&2
  echo "$rewritten" >&2
  exit 1
fi

has_label=0
while IFS= read -r name; do
  name="${name#"${name%%[![:space:]]*}"}"
  name="${name%"${name##*[![:space:]]}"}"
  if [ "$name" = "$LABEL" ]; then has_label=1; fi
done < <(printf '%s\n' "$LABELS" | tr ',' '\n')

if [ "$has_label" -ne 1 ]; then
  echo "Every migration needs human review: read the SQL, then add the $LABEL label." >&2
  echo "$changed" >&2
  exit 1
fi

# A push to an already-labeled PR must not slip in unreviewed SQL (AC-13).
action=""; before=""; after=""
if [ -n "${GITHUB_EVENT_PATH:-}" ] && [ -r "$GITHUB_EVENT_PATH" ]; then
  payload="$(python3 -I -c '
import json, sys
try:
    d = json.load(open(sys.argv[1]))
except Exception:
    d = {}
if not isinstance(d, dict):
    d = {}
for k in ("action", "before", "after"):
    v = d.get(k)
    print(v if isinstance(v, str) else "")
' "$GITHUB_EVENT_PATH")"
  { IFS= read -r action; IFS= read -r before; IFS= read -r after; } <<<"$payload" || true
fi

if [ "$action" = "synchronize" ] && [ -n "$after" ]; then
  stale="New migration changes since the last review: a human must re-check the SQL and re-apply the $LABEL label"
  if [ -z "$before" ] || ! git cat-file -e "$before^{commit}" 2>/dev/null; then
    if [ -n "${GITHUB_OUTPUT:-}" ]; then echo "void_label=true" >>"$GITHUB_OUTPUT"; fi
    echo "$stale (the previous head is unknown, for example after a force-push)." >&2
    echo "$changed" >&2
    exit 1
  fi
  pushed="$(git diff --name-only "$before" "$after" -- "$DIR")"
  if [ -n "$pushed" ]; then
    if [ -n "${GITHUB_OUTPUT:-}" ]; then echo "void_label=true" >>"$GITHUB_OUTPUT"; fi
    echo "$stale" >&2
    echo "$pushed" >&2
    exit 1
  fi
fi

echo "Migration changes found and the $LABEL label is present."
