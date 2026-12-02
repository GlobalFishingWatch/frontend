#!/usr/bin/env node
// Puts back the committed recordings a failed test needs, so a test that fails while recording (a
// slow live API, a timeout) does not delete them. The re-recording job starts from an empty folder:
// without this, every recording a failed test would have requested after the failure is deleted,
// and the next replay of that test fails on the missing responses.
//
//   node apps/platform/scripts/keep-failed-test-recordings.mjs --dir <recorded dir> \
//     --record-report <json> [--retry-report <json>] --head-log <jsonl> --head-report <json> \
//     --out <kept.json>
//
// Which recordings a failed test needs comes from --head-log: the failed spec files replayed against
// the committed recordings, logging what each test read. That is complete only when the failed test
// passed in that replay. When it failed there too, it stopped before reading the rest, so every
// deleted recording is kept: one deleted by mistake would fail the replay, one kept by mistake only
// stays until a run where every test passes deletes it.
//
// Writes --out for summarize-recording-changes.mjs:
//   { traced: boolean, untracedTests: string[], kept: [{ recording, tests: string[] }] }
import { execFileSync } from 'node:child_process'
import { existsSync, writeFileSync } from 'node:fs'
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
    'head-log': { type: 'string' },
    'head-report': { type: 'string' },
    out: { type: 'string' },
  },
})
for (const required of ['dir', 'record-report', 'out']) {
  if (!args[required]) {
    console.error(`Missing --${required}`)
    process.exit(2)
  }
}

const git = (...gitArgs) => execFileSync('git', gitArgs, { encoding: 'utf8', maxBuffer: 1 << 28 })
process.chdir(git('rev-parse', '--show-toplevel').trim())

const write = (result) => {
  writeFileSync(args.out, JSON.stringify(result, null, 2))
  return result
}

const { final } = readRecordingFailures(args['record-report'], args['retry-report'])
// No report: the recording run crashed, so which tests failed is unknown and every deleted
// recording is kept (traced stays false below)
const crashed = final === undefined
const failures = final ?? []
if (!crashed && !failures.length) {
  write({ traced: true, untracedTests: [], kept: [] })
  console.log('No test failed: nothing to keep.')
  process.exit(0)
}

// --- What the failed tests need ------------------------------------------------------------------

const isFailed = failureMatcher(failures)
const headFailures = readFailures(args['head-report'])
// A failed test that also failed against the committed recordings never read what comes after
// its failure point, so the head log cannot say what it needs.
const failedAtHead = failureMatcher(headFailures ?? failures)
const untracedTests = failures.filter(failedAtHead).map(label)
const traced = !crashed && headFailures !== undefined && untracedTests.length === 0
const headUses = readUses(args['head-log'])

// Recordings deleted in the working tree, by their .meta.json; root is the prefix to apps/platform
const root = args.dir.replaceAll('\\', '/').replace(/test\/fixtures\/api\/recorded\/?$/, '')
const deleted = git(
  'diff',
  '--name-only',
  '--diff-filter=D',
  '--no-renames',
  'HEAD',
  '--',
  args.dir
)
  .split('\n')
  .filter((file) => file.endsWith('.meta.json'))
  .map(toRecording)

const kept = deleted.flatMap((recording) => {
  if (!traced) return [{ recording, tests: [] }]
  const readers = (headUses.get(recording) ?? []).filter(isFailed)
  return readers.length ? [{ recording, tests: readers.map(label) }] : []
})

// --- Restoring -----------------------------------------------------------------------------------

const committed = new Set(git('ls-tree', '-r', '--name-only', 'HEAD', '--', args.dir).split('\n'))
const files = kept.flatMap(({ recording }) =>
  ['.meta.json', '.json', '.bin']
    .map((extension) => `${root}${recording}${extension}`)
    .filter((file) => committed.has(file) && !existsSync(file))
)
for (let i = 0; i < files.length; i += 200)
  git('checkout', 'HEAD', '--', ...files.slice(i, i + 200))

write({ traced, untracedTests, kept })
console.log(
  traced
    ? `Kept ${kept.length} of ${deleted.length} deleted recordings: the failed tests read them from the committed recordings.`
    : `Kept all ${kept.length} deleted recordings: ${crashed ? 'the recording run wrote no report' : untracedTests.length ? 'some failed tests also failed against the committed recordings' : 'the failed specs could not be replayed against the committed recordings'}, so what they need is unknown.`
)
