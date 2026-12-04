export const TAGS = {
  SMOKE: '@smoke',
  EXTENDED: '@extended',
  REGRESSION: '@regression',
} as const

/**
 * Links a test to a line of `.claude/skills/release-qa/platform-features-list.md`, by its full
 * path (`Section → Subsection → Line`). `pnpm nx features-list platform-e2e -c write` marks the
 * covered lines with 🧪 and fails when a path names no line.
 */
export const feature = (path: string) => ({ type: 'feature', description: path })
