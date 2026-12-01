#!/usr/bin/env bash
# Downloads the encrypted Playwright report a CI run uploaded (see
# .github/actions/upload-playwright-report), decrypts it and opens it.
#
#   pnpm nx ci-report platform-e2e --run=<run id>
#
# The run id is the number in the Actions run URL: .../actions/runs/<run id>.
# Passphrase: PLAYWRIGHT_REPORT_PASSPHRASE if set, otherwise gpg prompts for it.
set -euo pipefail

run_id=${1:?usage: ci-report.sh <run id>}
dir=$(mktemp -d)

# gh unzips the artifact, leaving playwright-report.tar.gz.gpg in $dir
gh run download "$run_id" --repo GlobalFishingWatch/frontend \
  --name "playwright-report-$run_id" --dir "$dir"

decrypt() {
  if [[ -n ${PLAYWRIGHT_REPORT_PASSPHRASE:-} ]]; then
    gpg --batch --quiet --pinentry-mode loopback --passphrase-fd 3 --decrypt "$1" \
      3<<<"$PLAYWRIGHT_REPORT_PASSPHRASE"
  else
    gpg --quiet --decrypt "$1"
  fi
}

decrypt "$dir/playwright-report.tar.gz.gpg" | tar -xzf - -C "$dir"
pnpm exec playwright show-report "$dir/playwright-report"
