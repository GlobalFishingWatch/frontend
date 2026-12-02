#!/usr/bin/env node
// Explains a fixtures re-recording run: which tests failed, which recordings were kept from the
// last recording because of those failures, and what was added or deleted. Writes the commit
// message and a PR body section.
//
//   node apps/platform/scripts/summarize-recording-changes.mjs --dir <recorded dir> \
//     --record-report <json> [--retry-report <json>] [--replay-report <json>] \
//     [--record-log <jsonl>] [--kept <kept.json>] \
//     --commit-message <out file> --markdown <out file>
//
// Run it after `git add -A <recorded dir>`: added and deleted recordings are read from the index.
//
// Inputs, all written by .github/workflows/record-integration-fixtures.yml:
// - record-report, retry-report, replay-report: vitest `--reporter=json` output of the recording
//   run, of the failed spec files recorded again, and of the offline replay.
// - record-log: VITEST_RECORDING_LOG of both recording runs. Says which test saved each recording.
// - kept: output of keep-failed-test-recordings.mjs.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { parseArgs } from 'node:util'

import {
  failureMatcher,
  label,
  readFailures,
  readRecordingFailures,
  readUses,
  toRecording,
} from './recording-test-report.mjs'

const { values: args } = parseArgs({
  options: {
    dir: { type: 'string' },
    'record-report': { type: 'string' },
    'retry-report': { type: 'string' },
    'replay-report': { type: 'string' },
    'record-log': { type: 'string' },
    kept: { type: 'string' },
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

const { final: recordFailures, flaky } = readRecordingFailures(
  args['record-report'],
  args['retry-report']
)
const replayFailures = readFailures(args['replay-report'])
const recordUses = readUses(args['record-log'])
const keep =
  args.kept && existsSync(args.kept) ? JSON.parse(readFileSync(args.kept, 'utf8')) : undefined
const { added, deleted } = readChanges(args.dir)

// --- Classifying ---------------------------------------------------------------------------------

const isFailed = failureMatcher(recordFailures)
const name = (recording) => recording.split('/').pop()

/** [reason, recordings][], largest group first */
function group(recordings, explain) {
  const groups = new Map()
  for (const recording of recordings) {
    const reason = explain(recording)
    groups.set(reason, [...(groups.get(reason) ?? []), recording])
  }
  return [...groups].sort(([, a], [, b]) => b.length - a.length)
}

// Kept recordings, grouped by the failed tests that read them
const keptGroups = keep?.traced
  ? group(
      keep.kept.map(({ recording }) => recording),
      (recording) => keep.kept.find((k) => k.recording === recording).tests.join(', ')
    )
  : keep?.kept.length
    ? [
        [
          'what the failed tests need is unknown, so every deleted recording was kept',
          keep.kept.map((k) => k.recording),
        ],
      ]
    : []

const addedGroups = group(added, (recording) => {
  const savers = recordUses.get(recording) ?? []
  if (!savers.length) return 'not in the recording log'
  if (savers.some((use) => !isFailed(use))) return 'new request from a passing test'
  return `saved only by a failed test, check it: ${savers.map(label).join(', ')}`
})
const savedOnlyByFailed = addedGroups
  .filter(([reason]) => reason.startsWith('saved only'))
  .reduce((sum, [, recordings]) => sum + recordings.length, 0)

// --- Writing -------------------------------------------------------------------------------------

const keptNote = keep?.traced
  ? 'The failed tests read them from the committed recordings, and the job starts from an empty folder, so they would have been deleted.'
  : recordFailures === undefined
    ? 'The recording run wrote no report (it crashed), so which tests failed and what they need is unknown.'
    : keep?.untracedTests?.length
      ? `These tests also failed against the committed recordings, so what they read after the failure is unknown: ${keep.untracedTests.join(', ')}.`
      : 'The failed specs could not be replayed against the committed recordings, so what they need is unknown.'

function failureLines(failures, heading) {
  if (failures === undefined) return [`${heading}: no report.`]
  if (!failures.length) return [`${heading}: all tests passed.`]
  return [
    `${heading}: ${failures.length} failed`,
    ...failures.map((f) => `- ${label(f)}${f.message ? `\n  ${f.message}` : ''}`),
  ]
}

const commitMessage = [
  SUBJECT,
  '',
  ...failureLines(recordFailures, 'Recording (live dev API)'),
  ...(flaky.length
    ? [`Passed when recorded again: ${flaky.length}`, ...flaky.map((f) => `- ${label(f)}`)]
    : []),
  '',
  ...failureLines(replayFailures, 'Replay (offline)'),
  ...(keep?.kept.length
    ? [
        '',
        `Kept from the last recording: ${keep.kept.length} recordings, because tests failed`,
        ...keptGroups.map(([reason, recordings]) => `- ${recordings.length}: ${reason}`),
        keptNote,
      ]
    : []),
  '',
  `Deleted recordings: ${deleted.length}, no longer requested by any test`,
  `Added recordings: ${added.length}, ${savedOnlyByFailed} saved only by failed tests`,
  ...addedGroups.map(([reason, recordings]) => `- ${recordings.length} ${reason}`),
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
  ...(flaky.length
    ? [
        '',
        `**Passed when their spec file was recorded again** (flaky against the live API): ${flaky.length}`,
        '',
        ...flaky.map(
          (f) =>
            `- \`${label(f)}\`${f.message ? `<br>first run: ${f.message.replaceAll('|', '\\|')}` : ''}`
        ),
      ]
    : []),
  '',
  markdownFailures(replayFailures, 'Replay, offline'),
  ...(keep?.kept.length
    ? [
        '',
        `### Kept from the last recording: ${keep.kept.length}`,
        '',
        `${keptNote} These recordings are not fresh: fix the test and re-run to record them again.`,
        '',
        ...keptGroups.map(([reason, recordings]) =>
          details(`${recordings.length}: ${reason}`, recordings)
        ),
      ]
    : []),
  '',
  `### Deleted recordings: ${deleted.length}`,
  '',
  deleted.length
    ? `No test requested these in this run, so the specs no longer need them (a code change, or a timing-dependent request such as a map tile or a clicked cell).\n\n${details(`${deleted.length} deleted`, deleted)}`
    : 'None.',
  '',
  `### Added recordings: ${added.length}`,
  '',
  ...(added.length
    ? addedGroups.map(([reason, recordings]) =>
        details(`${recordings.length} ${reason}`, recordings)
      )
    : ['None.']),
  '',
].join('\n')

writeFileSync(args['commit-message'], commitMessage)
writeFileSync(args.markdown, markdown)
console.log(commitMessage)
