#!/usr/bin/env bash
# Stop hook: typecheck the projects affected by uncommitted .ts/.tsx changes.
# Exit 2 blocks the stop and feeds stderr back to Claude so it fixes the errors.
set -uo pipefail

# Already continuing because of this hook: don't loop on errors that existed before the turn.
if grep -qE '"stop_hook_active"[[:space:]]*:[[:space:]]*true'; then
  exit 0
fi

cd "${CLAUDE_PROJECT_DIR:-$(git rev-parse --show-toplevel)}" || exit 0

# Changed or untracked .ts/.tsx files, skipping deletions; renames keep the new path.
files=$(git status --porcelain --untracked-files=all |
  grep -v '^ *D' |
  sed -E 's/^.{3}//; s/.* -> //' |
  grep -E '\.tsx?$' |
  paste -sd, -)

[ -z "$files" ] && exit 0

if ! output=$(FORCE_COLOR=0 NO_COLOR=1 pnpm nx affected -t typecheck --files="$files" --outputStyle=static 2>&1); then
  echo "Typecheck failed for projects affected by uncommitted changes:" >&2
  echo "$output" | tail -n 60 >&2
  exit 2
fi
exit 0
