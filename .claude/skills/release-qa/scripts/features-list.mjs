#!/usr/bin/env node
// Keeps .claude/skills/release-qa/platform-features-list.md in step with the code.
//
// 1. 🧪 marks: a list line gets 🧪 when a platform-e2e test annotates it with
//    feature('Section → Subsection → Line'). Every annotation must name a real list line.
// 2. Coverage: every feature folder in apps/platform/features must appear in a
//    `<!-- code: … -->` comment of the list, or in its `<!-- code-ignore: … -->` comment.
//
// 3. Board: with --board <index.html>, every `feature: '…'` of a release-qa board names a real
//    list line.
//
// Specs under src/tests/release-qa/ are the release-qa-e2e skill's temporary tests: they never
// count as coverage.
//
// Usage: node .claude/skills/release-qa/scripts/features-list.mjs [--write] [--board <file>]
//   default: check only, exit 1 when the list is out of date
//   --write: rewrite the 🧪 marks in place (coverage errors still exit 1)
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'

const ROOT = new URL('../../../../', import.meta.url).pathname
const LIST = join(ROOT, '.claude/skills/release-qa/platform-features-list.md')
const E2E_SRC = join(ROOT, 'apps/platform-e2e/src')
const FEATURES = join(ROOT, 'apps/platform/features')
const TESTED = '🧪'
const MARKERS = /^(?:(?:🧪|🆕)\s*)+/u
const SEP = ' → '

const write = process.argv.includes('--write')
const boardIndex = process.argv.indexOf('--board')
const board = boardIndex > -1 ? process.argv[boardIndex + 1] : undefined
const errors = []

// --- parse the list: the path of every bullet line ---------------------------------------------
const lines = readFileSync(LIST, 'utf8').split('\n')
const headings = [] // headings[level - 2] = text, for ## and deeper
const bullets = [] // stack of { indent, text }
const linePaths = new Map() // line index → path
const codePaths = []
const ignorePaths = []
const clean = (text) => text.replace(MARKERS, '').trim()

lines.forEach((line, i) => {
  const comment = line.match(/^<!--\s*code(-ignore)?:\s*(.+?)\s*-->$/)
  if (comment) {
    const paths = comment[2].split(',').map((p) => p.trim())
    ;(comment[1] ? ignorePaths : codePaths).push(...paths)
    return
  }
  const heading = line.match(/^(#{2,6})\s+(.*)$/)
  if (heading) {
    const level = heading[1].length
    headings.length = level - 2
    headings[level - 2] = clean(heading[2])
    bullets.length = 0
    return
  }
  const bullet = line.match(/^(\s*)- (.*)$/)
  if (!bullet || !headings.length) return // the intro above the first ## is not part of the list
  const indent = bullet[1].length
  while (bullets.length && bullets.at(-1).indent >= indent) bullets.pop()
  bullets.push({ indent, text: clean(bullet[2]) })
  linePaths.set(i, [...headings.filter(Boolean), ...bullets.map((b) => b.text)].join(SEP))
})

const knownPaths = new Set(linePaths.values())

if (board) {
  for (const [, , path] of readFileSync(board, 'utf8').matchAll(/feature:\s*(['"])(.+?)\1/g)) {
    if (!knownPaths.has(path))
      errors.push(`${board}: feature '${path}' matches no line in the list`)
  }
}

// --- collect feature('…') annotations from platform-e2e ----------------------------------------
const walk = (dir) =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    return statSync(path).isDirectory() ? walk(path) : [path]
  })

const tested = new Set()
const TEMPORARY = join(E2E_SRC, 'tests/release-qa/')
for (const file of walk(E2E_SRC).filter(
  (f) => /\.spec\.tsx?$/.test(f) && !f.startsWith(TEMPORARY)
)) {
  for (const [, , path] of readFileSync(file, 'utf8').matchAll(/feature\(\s*(['"])(.+?)\1\s*\)/g)) {
    if (knownPaths.has(path)) tested.add(path)
    else errors.push(`${relative(ROOT, file)}: feature('${path}') matches no line in the list`)
  }
}

// --- rewrite 🧪 marks ----------------------------------------------------------------------------
let changed = 0
const next = lines.map((line, i) => {
  const path = linePaths.get(i)
  if (path === undefined) return line
  const [, prefix, rest] = line.match(/^(\s*- )(.*)$/)
  const body = rest.replace(new RegExp(`${TESTED}\\s*`, 'gu'), '')
  const updated = prefix + (tested.has(path) ? `${TESTED} ` : '') + body
  if (updated !== line) changed++
  return updated
})

// --- feature folder coverage -------------------------------------------------------------------
const units = readdirSync(FEATURES)
  .filter((d) => statSync(join(FEATURES, d)).isDirectory())
  .flatMap((d) =>
    d.startsWith('_')
      ? readdirSync(join(FEATURES, d))
          .filter((s) => statSync(join(FEATURES, d, s)).isDirectory())
          .map((s) => `features/${d}/${s}`)
      : [`features/${d}`]
  )
const covers = (unit, path) =>
  unit === path || unit.startsWith(`${path}/`) || path.startsWith(`${unit}/`)
for (const unit of units) {
  if (![...codePaths, ...ignorePaths].some((p) => covers(unit, p))) {
    errors.push(
      `${unit} is in no <!-- code: … --> comment: add a list section or a code-ignore entry`
    )
  }
}
for (const path of codePaths) {
  if (!statSync(join(ROOT, 'apps/platform', path), { throwIfNoEntry: false })) {
    errors.push(`<!-- code: ${path} --> does not exist in apps/platform`)
  }
}

// --- report --------------------------------------------------------------------------------------
if (write && changed) writeFileSync(LIST, next.join('\n'))
console.log(
  `${tested.size} list lines covered by platform-e2e, ${changed} 🧪 marks ${write ? 'updated' : 'out of date'}`
)
for (const error of errors) console.error(`ERROR ${error}`)
if (errors.length || (!write && changed)) {
  if (!write && changed) {
    console.error(
      `Run \`pnpm nx features-list platform-e2e -c write\` and commit ${relative(ROOT, LIST)}.`
    )
  }
  process.exit(1)
}
