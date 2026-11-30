#!/usr/bin/env bash
# Encrypts the Playwright HTML report before CI uploads it, and decrypts a downloaded one.
# Artifacts of a public repo are public, and the report (traces, snapshots, videos) holds the
# test user's credentials. The key is the PLAYWRIGHT_REPORT_KEY secret, shared with the team
# through the password manager. CI and local runs must use the same parameters, so they live here.
#
#   report-crypt.sh encrypt <out.enc>   # packs apps/platform-e2e/playwright-report
#   report-crypt.sh decrypt <in.enc>    # replaces apps/platform-e2e/playwright-report
set -euo pipefail

: "${PLAYWRIGHT_REPORT_KEY:?PLAYWRIGHT_REPORT_KEY is not set}"
E2E_DIR="$(cd "$(dirname "$0")/.." && pwd)"
CIPHER=(-aes-256-cbc -pbkdf2 -iter 600000 -md sha256 -pass env:PLAYWRIGHT_REPORT_KEY)

case "${1:-}" in
  encrypt)
    tar -czf - -C "$E2E_DIR" playwright-report | openssl enc -e -salt "${CIPHER[@]}" -out "$2"
    ;;
  decrypt)
    # Decrypt and unpack aside first, so a wrong key leaves the local report as it was
    tmp="$(mktemp -d)"
    trap 'rm -rf "$tmp"' EXIT
    openssl enc -d "${CIPHER[@]}" -in "$2" | tar -xzf - -C "$tmp"
    rm -rf "$E2E_DIR/playwright-report"
    mv "$tmp/playwright-report" "$E2E_DIR/playwright-report"
    ;;
  *)
    echo "usage: $0 encrypt|decrypt <file>" >&2
    exit 1
    ;;
esac
