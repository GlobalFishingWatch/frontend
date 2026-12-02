#!/usr/bin/env node
// Shared by the fixtures re-recording scripts (keep-failed-test-recordings.mjs,
// summarize-recording-changes.mjs): reads vitest JSON reports and VITEST_RECORDING_LOG files.
//
// Also a CLI for the workflow:
//   node apps/platform/scripts/recording-test-report.mjs failed-specs <report> [<retry report>]
//     Prints the spec files with a failure, one per line, relative to apps/platform. With a retry
//     report, the specs that still failed in it.
import { existsSync, readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { stripVTControlCharacters } from 'node:util'

/** 'apps/platform/test/integration/X.spec.tsx' or an absolute path -> 'test/integration/X.spec.tsx' */
export const toSpec = (file) => {
  const normalized = file.replaceAll('\\', '/')
  // The last one: the checkout path itself may contain a /test/ folder
  const at = normalized.lastIndexOf('/test/')
  return at === -1 ? normalized : normalized.slice(at + 1)
}

/** A git path or a logged path, with or without extension -> 'test/fixtures/api/recorded/<name>' */
export const toRecording = (file) => toSpec(`/${file}`).replace(/(\.meta)?\.(json|bin)$/, '')

/** 'test/integration/X.spec.tsx > Describe > test', for messages */
export const label = ({ spec, test }) => (test ? `${spec} > ${test}` : `${spec} (outside a test)`)

/** First line of an error message, as plain text, at most 160 characters */
const firstLine = (message = '') => {
  // Vitest colours its failure messages; the commit message and PR body need plain text
  const line = stripVTControlCharacters(message).trim().split('\n')[0] ?? ''
  return line.length > 160 ? `${line.slice(0, 157)}...` : line
}

/**
 * Failed tests of a vitest JSON report, or undefined when there is no report (the run crashed).
 * A spec file that failed outside any test (an error in beforeAll, a module that did not load) is
 * listed with test ''.
 */
export function readFailures(file) {
  if (!file || !existsSync(file)) return undefined
  const report = JSON.parse(readFileSync(file, 'utf8'))
  return report.testResults.flatMap((result) => {
    const spec = toSpec(result.name)
    const failed = result.assertionResults
      .filter((test) => test.status === 'failed')
      .map((test) => ({
        spec,
        test: [...test.ancestorTitles, test.title].join(' > '),
        message: firstLine(test.failureMessages?.[0]),
      }))
    if (!failed.length && result.status === 'failed') {
      return [{ spec, test: '', message: firstLine(result.message) }]
    }
    return failed
  })
}

/**
 * Failures of a recording run whose failed spec files were recorded again.
 * - final: what still failed. A retried spec counts by its retry; the others by the first run.
 * - flaky: failed in the first run, passed when its spec file was recorded again.
 * Without a retry report (no spec failed, or the retry crashed) the first run is final.
 */
export function readRecordingFailures(recordReport, retryReport) {
  const first = readFailures(recordReport)
  const retry = readFailures(retryReport)
  if (!first || !retry) return { final: first, flaky: [] }
  const retried = new Set(first.map((f) => f.spec))
  // A spec that failed as a whole in the retry still fails every test it had failed
  const stillFailing = failureMatcher(retry)
  const retryFailedSpecs = new Set(retry.map((f) => f.spec))
  return {
    final: [...first.filter((f) => !retried.has(f.spec)), ...retry],
    // ...and a spec that failed as a whole in the first run passed only if nothing in it failed
    flaky: first.filter((f) => (f.test ? !stillFailing(f) : !retryFailedSpecs.has(f.spec))),
  }
}

/** Whether a logged use or a test belongs to one of these failures */
export function failureMatcher(failures = []) {
  const tests = new Set(failures.map((f) => `${f.spec}\u0000${f.test}`))
  // A spec that failed outside a test failed as a whole
  const specs = new Set(failures.filter((f) => !f.test).map((f) => f.spec))
  return ({ spec, test }) => specs.has(spec) || tests.has(`${spec}\u0000${test}`)
}

/** recording -> [{ spec, test }] from a VITEST_RECORDING_LOG file (empty when there is none) */
export function readUses(file) {
  const uses = new Map()
  if (!file || !existsSync(file)) return uses
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue
    const { paths, spec, test } = JSON.parse(line)
    for (const path of paths) {
      const recording = toRecording(path)
      const list = uses.get(recording) ?? []
      if (!list.some((use) => use.spec === spec && use.test === test)) list.push({ spec, test })
      uses.set(recording, list)
    }
  }
  return uses
}

// --- CLI -----------------------------------------------------------------------------------------

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const [command, report, retryReport] = process.argv.slice(2)
  if (command !== 'failed-specs' || !report) {
    console.error('Usage: recording-test-report.mjs failed-specs <report> [<retry report>]')
    process.exit(2)
  }
  const { final = [] } = readRecordingFailures(report, retryReport)
  for (const spec of new Set(final.map((f) => f.spec))) console.log(spec)
}
