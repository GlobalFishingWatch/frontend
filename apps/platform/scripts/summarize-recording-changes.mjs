#!/usr/bin/env node
// Explains a fixtures re-recording run: which tests failed, and whether each added or deleted
// recording is a consequence of those failures. Writes the commit message and a PR body section.
//
//   node apps/platform/scripts/summarize-recording-changes.mjs \
//     --dir <recorded dir> --record-report <vitest json> --record-log <jsonl> \
//     [--head-log <jsonl>] [--replay-report <vitest json>] \
//     --commit-message <out file> --markdown <out file>
//
// Run it after `git add -A <recorded dir>`: added and deleted recordings are read from the index.
//
// Inputs, all written by the workflow (.github/workflows/record-integration-fixtures.yml):
// - record-report / replay-report: vitest `--reporter=json` output of the recording run and of the
//   offline replay.
// - record-log: VITEST_RECORDING_LOG of the recording run. Says which test saved each recording.
// - head-log: VITEST_RECORDING_LOG of a replay of the failed spec files against the committed
//   recordings. Says which tests read each recording before this run, so a deleted recording can be
//   traced to the failed test that never got far enough to request it.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { parseArgs, stripVTControlCharacters } from 'node:util'

const { values: args } = parseArgs({
  options: {
    dir: { type: 'string' },
    'record-report': { type: 'string' },
    'record-log': { type: 'string' },
    'head-log': { type: 'string' },
    'replay-report': { type: 'string' },
    'commit-message': { type: 'string' },
    markdown: { type: 'string' },
  },
})
for (const required of ['dir', 'commit-message', 'markdown']) {
  if (!args[required]) {
    console.error(`Missing --${required}`)
    process.exit(2)
  }
}

const SUBJECT = 'test(platform): re-record integration API responses'

// --- Reading the inputs --------------------------------------------------------------------------

/** 'apps/platform/test/integration/X.spec.tsx' or an absolute path -> 'test/integration/X.spec.tsx' */
const toSpec = (file) => {
  const normalized = file.replaceAll('\\', '/')
  const at = normalized.indexOf('/test/')
  return at === -1 ? normalized : normalized.slice(at + 1)
}
/** A git path or a logged path, with or without extension -> 'test/fixtures/api/recorded/<name>' */
const toRecording = (file) => toSpec(`/${file}`).replace(/(\.meta)?\.(json|bin)$/, '')

/** First line of an error message, as plain text, at most 160 characters */
const firstLine = (message = '') => {
  // Vitest colours its failure messages; the commit message and PR body need plain text
  const line = stripVTControlCharacters(message).trim().split('\n')[0] ?? ''
  return line.length > 160 ? `${line.slice(0, 157)}...` : line
}

/**
 * Failed tests of a vitest JSON report. A spec file that failed outside any test (an error in
 * beforeAll, a module that did not load) is listed with test ''.
 */
function readFailures(file) {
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

/** recording -> [{ spec, test }] from a VITEST_RECORDING_LOG file */
function readUses(file) {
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

/** Added and deleted recordings in the index, by their .meta.json (bodies follow their meta) */
function readChanges(dir) {
  const status = execFileSync(
    'git',
    ['diff', '--cached', '--name-status', '--no-renames', 'HEAD', '--', dir],
    { encoding: 'utf8', maxBuffer: 1 << 28 }
  )
  const added = []
  const deleted = []
  for (const line of status.split('\n')) {
    const [code, file] = line.split('\t')
    if (!file?.endsWith('.meta.json')) continue
    if (code === 'A') added.push(toRecording(file))
    if (code === 'D') deleted.push(toRecording(file))
  }
  return { added, deleted }
}

const recordFailures = readFailures(args['record-report'])
const replayFailures = readFailures(args['replay-report'])
const recordUses = readUses(args['record-log'])
const headUses = readUses(args['head-log'])
const { added, deleted } = readChanges(args.dir)

// --- Classifying ---------------------------------------------------------------------------------

const failedTests = new Set((recordFailures ?? []).map((f) => `${f.spec}\u0000${f.test}`))
const failedSpecs = new Set((recordFailures ?? []).filter((f) => !f.test).map((f) => f.spec))
const isFailed = ({ spec, test }) =>
  failedSpecs.has(spec) || failedTests.has(`${spec}\u0000${test}`)
const label = ({ spec, test }) => (test ? `${spec} > ${test}` : `${spec} (outside a test)`)

/** Groups recordings under the failed test that explains them, or under a reason */
function group(recordings, explain) {
  const groups = new Map()
  for (const recording of recordings) {
    const reason = explain(recording)
    groups.set(reason, [...(groups.get(reason) ?? []), recording])
  }
  return [...groups].sort(([, a], [, b]) => b.length - a.length)
}

const NOT_CAUSED_DELETED = 'not caused by a failure: no failed test read it'
const NO_FAILURES_DELETED = 'no longer requested by any test'
const deletedGroups = group(deleted, (recording) => {
  if (!failedTests.size && !failedSpecs.size) return NO_FAILURES_DELETED
  const failedReaders = (headUses.get(recording) ?? []).filter(isFailed)
  return failedReaders.length
    ? `failed before requesting it: ${failedReaders.map(label).join(', ')}`
    : NOT_CAUSED_DELETED
})

const NEW_REQUEST = 'new request from a passing test'
const UNKNOWN_ADDED = 'not in the recording log'
const addedGroups = group(added, (recording) => {
  const savers = recordUses.get(recording) ?? []
  if (!savers.length) return UNKNOWN_ADDED
  if (savers.some((use) => !isFailed(use))) return NEW_REQUEST
  return `saved only by a failed test, check it: ${savers.map(label).join(', ')}`
})

const causedCount = (groups) =>
  groups
    .filter(([reason]) => reason.startsWith('failed before') || reason.startsWith('saved only'))
    .reduce((sum, [, recordings]) => sum + recordings.length, 0)
const name = (recording) => recording.split('/').pop()

// --- Writing -------------------------------------------------------------------------------------

function failureLines(failures, heading) {
  if (failures === undefined) return [`${heading}: no report.`]
  if (!failures.length) return [`${heading}: all tests passed.`]
  return [
    `${heading}: ${failures.length} failed`,
    ...failures.map((f) => `- ${label(f)}${f.message ? `\n  ${f.message}` : ''}`),
  ]
}

const headLogMissing = (failedTests.size || failedSpecs.size) && !headUses.size
const commitMessage = [
  SUBJECT,
  '',
  ...failureLines(recordFailures, 'Recording (live dev API)'),
  '',
  ...failureLines(replayFailures, 'Replay (offline)'),
  '',
  `Deleted recordings: ${deleted.length}, ${causedCount(deletedGroups)} because a test failed before requesting them`,
  ...deletedGroups.map(([reason, recordings]) => `- ${recordings.length} ${reason}`),
  `Added recordings: ${added.length}, ${causedCount(addedGroups)} saved only by failed tests`,
  ...addedGroups.map(([reason, recordings]) => `- ${recordings.length} ${reason}`),
  ...(headLogMissing
    ? [
        '',
        'The failed specs could not be replayed against the committed recordings, so deleted recordings are not traced to tests.',
      ]
    : []),
  '',
].join('\n')

const details = (summary, recordings) =>
  `<details><summary>${summary}</summary>\n\n${recordings.map((r) => `- \`${name(r)}\``).join('\n')}\n\n</details>`
const markdownFailures = (failures, heading) => {
  if (failures === undefined) return `**${heading}:** no report.`
  if (!failures.length) return `**${heading}:** all tests passed.`
  return [
    `**${heading}:** ${failures.length} failed`,
    '',
    ...failures.map(
      (f) => `- \`${label(f)}\`${f.message ? `<br>${f.message.replaceAll('|', '\\|')}` : ''}`
    ),
  ].join('\n')
}
const markdown = [
  '### Test failures',
  '',
  markdownFailures(recordFailures, 'Recording, live dev API'),
  '',
  markdownFailures(replayFailures, 'Replay, offline'),
  '',
  `### Deleted recordings: ${deleted.length}`,
  '',
  ...(deleted.length
    ? [
        `${causedCount(deletedGroups)} were deleted because a test failed before requesting them. The job starts from an empty folder, so a recording no test requested this run is deleted. Restore those before merging, or fix the test and re-run. The others are no longer requested by the specs (a code change, or a timing-dependent request such as a map tile or a clicked cell).`,
        '',
        ...deletedGroups.map(([reason, recordings]) =>
          details(`${recordings.length} ${reason}`, recordings)
        ),
      ]
    : ['None.']),
  '',
  `### Added recordings: ${added.length}`,
  '',
  ...(added.length
    ? addedGroups.map(([reason, recordings]) =>
        details(`${recordings.length} ${reason}`, recordings)
      )
    : ['None.']),
  ...(headLogMissing
    ? [
        '',
        '> The failed specs could not be replayed against the committed recordings, so deleted recordings are not traced to tests.',
      ]
    : []),
  '',
].join('\n')

writeFileSync(args['commit-message'], commitMessage)
writeFileSync(args.markdown, markdown)
console.log(commitMessage)
