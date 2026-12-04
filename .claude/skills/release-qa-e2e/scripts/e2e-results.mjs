#!/usr/bin/env node
// Writes the E2E column of a release-qa board: replaces its one-line `const E2E = …` with the
// results of a Playwright JSON report plus the triage of items that cannot be automated.
//
// A test reports on a board item through its annotations:
//   { type: 'qa', description: '<item id>' }       temporary spec in src/tests/release-qa/
//   feature('Section → … → Line')                    durable spec, matched on the item's `feature`
// An item with several tests fails if any of them fails. A result overrides the triage.
//
// Usage: node e2e-results.mjs --board <index.html> --report <e2e.json> --triage <triage.json> --run '<label>'
//   triage.json: { "<item id>": "why it cannot be automated", … }
import { readFileSync, writeFileSync } from 'node:fs'

const arg = (name) => {
  const i = process.argv.indexOf(`--${name}`)
  if (i < 0 || !process.argv[i + 1]) throw new Error(`Missing --${name}`)
  return process.argv[i + 1]
}
const boardFile = arg('board')
const report = JSON.parse(readFileSync(arg('report'), 'utf8'))
const triage = JSON.parse(readFileSync(arg('triage'), 'utf8'))
const run = arg('run')

const html = readFileSync(boardFile, 'utf8')
const E2E_LINE = /^(\s*)const E2E = .*$/m
if (!E2E_LINE.test(html)) throw new Error(`${boardFile} has no "const E2E = …" line`)

// Board items are one object per line: { id: '…', text: '…', feature: '…', … }
const ids = new Set()
const idsByFeature = new Map()
for (const [, id, rest] of html.matchAll(/\{ id: '([^']+)',(.*)$/gm)) {
  ids.add(id)
  const feature = rest.match(/feature: '([^']+)'/)?.[1]
  if (feature) idsByFeature.set(feature, [...(idsByFeature.get(feature) || []), id])
}

const items = {}
for (const [id, note] of Object.entries(triage)) {
  if (!ids.has(id)) throw new Error(`triage: no board item "${id}"`)
  items[id] = { status: 'skip', note }
}

const clip = (s) => (s.length > 160 ? s.slice(0, 159) + '…' : s)
const firstLine = (message = '') =>
  message
    // eslint-disable-next-line no-control-regex
    .replace(/\u001b\[[0-9;]*m/g, '')
    .split('\n')
    .find((l) => l.trim()) || 'failed'

const results = {} // id → { fail: [notes], pass: [notes] }
const walk = (suite) => {
  for (const spec of suite.specs || []) {
    for (const test of spec.tests) {
      if (test.status === 'skipped') continue
      const ok = test.status === 'expected' || test.status === 'flaky'
      const targets = test.annotations.flatMap((a) =>
        a.type === 'qa'
          ? [a.description]
          : a.type === 'feature'
            ? idsByFeature.get(a.description) || []
            : []
      )
      for (const id of targets) {
        if (!ids.has(id))
          throw new Error(`${spec.file}: annotation qa('${id}') names no board item`)
        const r = (results[id] ||= { pass: [], fail: [] })
        if (ok) r.pass.push(spec.title + (test.status === 'flaky' ? ' (flaky)' : ''))
        else r.fail.push(`${spec.title}: ${firstLine(test.results.at(-1)?.error?.message)}`)
      }
    }
  }
  for (const child of suite.suites || []) walk(child)
}
for (const suite of report.suites) walk(suite)

for (const [id, r] of Object.entries(results)) {
  items[id] = r.fail.length
    ? { status: 'fail', note: clip(r.fail.join(' · ')) }
    : { status: 'pass', note: clip(r.pass.join(' · ')) }
}

// Escaping < as \u003c keeps a note such as "</script>" from closing the board's script tag.
const json = JSON.stringify({ run, items }).replace(/</g, '\\u003c')
writeFileSync(
  boardFile,
  html.replace(E2E_LINE, (_, indent) => `${indent}const E2E = ${json}`)
)

const count = (s) => Object.values(items).filter((r) => r.status === s).length
console.log(
  `${count('pass')} passed, ${count('fail')} failed, ${count('skip')} not automatable, ${ids.size - Object.keys(items).length} not assessed`
)
