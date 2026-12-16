#!/usr/bin/env bash
# Runs the @tanstack/oracles gap check on one package and fails when it finds a gap.
# oracle-gaps itself exits 0 whenever the check completes, gaps or not, so the gap count is read
# from its last `oracle-gaps: done` line.
#
# The owned source files are the ones the package's oracles name in their `owns:` entries
# ('src/x.ts#fn'), so the list never drifts from the oracles.
#
# Usage: scripts/oracle-gaps.sh <package dir> [oracle-gaps flags...]
# Extra flags go to oracle-gaps as they are, e.g. --diff-base=<rev> to judge changed lines only.
# The `oracle-gaps` Nx target (scripts/oracle-gaps-plugin.mjs) runs it for each lib with oracles.
set -uo pipefail

package=$1
shift

sources=$(cd "$package" && grep -rhoE "['\"]src/[^'\"#]+\.ts#" src --include='*.oracle.test.ts' |
  tr -d "'\"#" | sort -u | paste -sd, -)
if [ -z "$sources" ]; then
  echo "oracle-gaps.sh: no owns: entries in $package/src/**/*.oracle.test.ts" >&2
  exit 1
fi
echo "oracle-gaps.sh: owned sources $sources"

log=$(mktemp)
trap 'rm -f "$log"' EXIT

pnpm exec oracle-gaps --package "$package" --source "$sources" --seed 20261215 "$@" 2>&1 | tee "$log"
status=${PIPESTATUS[0]}
# 2 refused, 3 internal error, 130/143 stopped
[ "$status" -eq 0 ] || exit "$status"

done_line=$(grep '^oracle-gaps: done' "$log" | tail -1)
gaps=$(sed -n 's/^oracle-gaps: done completed, \([0-9]*\) gaps\{0,1\}[ ,].*/\1/p' <<<"$done_line")
if [ -z "$gaps" ]; then
  echo "oracle-gaps.sh: no completed done line in the output" >&2
  exit 1
fi
# A failing oracle file leaves its mutants blocked, so the count is provisional.
if grep -q '^oracle-gaps: baseline .* failed' "$log"; then
  echo "oracle-gaps.sh: an oracle file failed its baseline run, see above" >&2
  exit 1
fi
if [ "$gaps" -gt 0 ]; then
  echo "oracle-gaps.sh: $gaps gap(s) in $package. Close each one by strengthening its oracle." >&2
  exit 1
fi
