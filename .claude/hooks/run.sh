#!/bin/sh
# Runs a hook script with the repo's Node version.
# Claude Code starts hooks in a bare /bin/sh without the user's profile, so a
# Node installed by fnm is not on PATH. Use node from PATH only if its major
# version matches .nvmrc, otherwise ask fnm for the version in .nvmrc.
# Usage: sh run.sh <path/to/script.ts>   (stdin is passed through to the script)
root=${CLAUDE_PROJECT_DIR:-$(cd "$(dirname "$0")/../.." && pwd)}
script=$1

want=$(sed 's/^v//; s/\..*//' "$root/.nvmrc" 2>/dev/null | tr -d ' \r\n')
if command -v node >/dev/null 2>&1; then
  have=$(node --version 2>/dev/null | sed 's/^v//; s/\..*//')
  if [ -n "$want" ] && [ "$have" = "$want" ]; then
    exec node "$script"
  fi
fi

for fnm in "$(command -v fnm 2>/dev/null)" "${FNM_DIR:-$HOME/.local/share/fnm}/fnm" "$HOME/.fnm/fnm"; do
  if [ -n "$fnm" ] && [ -x "$fnm" ]; then
    exec "$fnm" exec --using="$(cat "$root/.nvmrc")" node "$script"
  fi
done

echo "run.sh: node not found on PATH or through fnm; cannot run $1" >&2
exit 2
