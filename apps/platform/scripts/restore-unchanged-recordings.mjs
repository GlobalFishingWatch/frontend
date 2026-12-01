#!/usr/bin/env node
// Restores re-recorded API fixtures whose only changes are noise listed in
// test/fixtures/api/recording-ignore.json, so the fixtures PR shows only real response changes.
//
//   node apps/platform/scripts/restore-unchanged-recordings.mjs <recorded dir>
//     Compares each modified file in <recorded dir> with HEAD. A file that is equal once the rules
//     are applied is checked out from HEAD again. Added and deleted recordings are left as they
//     are: they mean the specs requested something different, which a reviewer has to see.
//
//   node apps/platform/scripts/restore-unchanged-recordings.mjs <recorded dir> --compare <commit>
//     Dry run against a past fixtures commit (<commit>~1 vs <commit>). Writes nothing. Use it to
//     check a rule change against an old PR.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const RULES_FILE = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../test/fixtures/api/recording-ignore.json'
)

const [dir, flag, compareRev] = process.argv.slice(2)
if (!dir || (flag && (flag !== '--compare' || !compareRev))) {
  console.error('Usage: restore-unchanged-recordings.mjs <recorded dir> [--compare <commit>]')
  process.exit(2)
}

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 1 << 30 })
const rules = JSON.parse(readFileSync(RULES_FILE, 'utf8'))

// --- Rules ---------------------------------------------------------------------------------------

const significantDigits = rules.numberPrecision?.significantDigits ?? 12
const ignoredHeaders = new Set(
  rules.headers.ignore.flatMap((r) => r.names.map((n) => n.toLowerCase()))
)
const unorderedHeaders = new Set(
  rules.headers.unorderedLists.flatMap((r) => r.names.map((n) => n.toLowerCase()))
)

// Endpoint patterns: '/v3/vessels/*' — '*' is exactly one path segment.
const endpointMatches = (pattern, pathname) => {
  const p = pattern.split('/')
  const s = pathname.split('/')
  return p.length === s.length && p.every((seg, i) => seg === '*' || seg === s[i])
}

// Field paths: 'entries[].endDate', where '[]' is every element of an array, and a leading '**.'
// matches at any depth. Concrete paths are built the same way (see normalize).
const pathMatches = (rule, concrete) => {
  if (!rule.startsWith('**.')) return rule === concrete
  const rest = rule.slice(3)
  return concrete === rest || concrete.endsWith(`.${rest}`)
}

const bodyRulesFor = (pathname) => {
  const matching = rules.body.filter((r) => r.endpoints.some((e) => endpointMatches(e, pathname)))
  return {
    ignore: matching.flatMap((r) => r.ignore ?? []),
    unordered: matching.flatMap((r) => r.unordered ?? []),
  }
}

// 'GET [user] /v3/vessels/abc?x=1 [x-workspace-password #12ab]' -> '/v3/vessels/abc'
const pathnameOfKey = (key) =>
  key
    .replace(/^GET (\[user\] )?/, '')
    .split(' [')[0]
    .split('?')[0]

// --- Normalization -------------------------------------------------------------------------------

/** Canonical form: ignored fields dropped, unordered arrays sorted, keys sorted, floats rounded. */
function normalize(value, bodyRules, at = '') {
  if (Array.isArray(value)) {
    const items = value.map((item) => normalize(item, bodyRules, `${at}[]`))
    if (!bodyRules.unordered.some((rule) => pathMatches(rule, at))) return items
    return items
      .map((item) => [JSON.stringify(item), item])
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([, item]) => item)
  }
  if (value && typeof value === 'object') {
    const out = {}
    for (const key of Object.keys(value).sort()) {
      const child = at ? `${at}.${key}` : key
      if (bodyRules.ignore.some((rule) => pathMatches(rule, child))) continue
      out[key] = normalize(value[key], bodyRules, child)
    }
    return out
  }
  if (typeof value === 'number' && !Number.isInteger(value)) {
    return Number(value.toPrecision(significantDigits))
  }
  return value
}

function normalizeMeta(meta) {
  if (!meta.headers) return meta // alias: { key, aliasOf }
  const headers = {}
  for (const name of Object.keys(meta.headers).sort()) {
    const lower = name.toLowerCase()
    if (ignoredHeaders.has(lower)) continue
    headers[lower] = unorderedHeaders.has(lower)
      ? meta.headers[name]
          .split(',')
          .map((s) => s.trim())
          .sort()
          .join(',')
      : meta.headers[name]
  }
  return { ...meta, headers }
}

// --- Comparison ----------------------------------------------------------------------------------

const NO_RULES = { ignore: [], unordered: [] }

const before = (file) => git('show', `${compareRev ? `${compareRev}~1` : 'HEAD'}:${file}`)
const after = (file) =>
  compareRev ? git('show', `${compareRev}:${file}`) : readFileSync(file, 'utf8')

/** Key of the recording a body file belongs to, from its .meta.json (new version, else old). */
function keyOf(bodyFile) {
  const metaFile = bodyFile.replace(/\.json$/, '.meta.json')
  for (const read of [after, before]) {
    try {
      return JSON.parse(read(metaFile)).key
    } catch {
      // meta missing on that side
    }
  }
  return undefined
}

function isNoiseOnly(file) {
  if (file.endsWith('.bin')) return false // binary bodies are compared byte for byte by git
  const a = JSON.parse(before(file))
  const b = JSON.parse(after(file))
  if (file.endsWith('.meta.json')) {
    return (
      JSON.stringify(normalize(normalizeMeta(a), NO_RULES)) ===
      JSON.stringify(normalize(normalizeMeta(b), NO_RULES))
    )
  }
  const key = keyOf(file)
  const bodyRules = key ? bodyRulesFor(pathnameOfKey(key)) : NO_RULES
  return JSON.stringify(normalize(a, bodyRules)) === JSON.stringify(normalize(b, bodyRules))
}

const modified = compareRev
  ? git('diff', '--name-only', '--diff-filter=M', `${compareRev}~1`, compareRev, '--', dir)
  : git('diff', '--name-only', '--diff-filter=M', 'HEAD', '--', dir)
const files = modified.split('\n').filter(Boolean)

// git prints paths from the repository root; run from there so they resolve.
process.chdir(git('rev-parse', '--show-toplevel').trim())

const noise = []
const real = []
for (const file of files) {
  if (!compareRev && !existsSync(file)) continue
  ;(isNoiseOnly(file) ? noise : real).push(file)
}

if (!compareRev && noise.length) {
  // Batched to stay under the command-line length limit
  for (let i = 0; i < noise.length; i += 200)
    git('checkout', 'HEAD', '--', ...noise.slice(i, i + 200))
}

const name = (file) => path.basename(file)
console.log(
  `${compareRev ? 'Would restore' : 'Restored'} ${noise.length} of ${files.length} modified recording files (noise only, see recording-ignore.json).`
)
if (real.length) {
  console.log(`${real.length} modified files have real changes:`)
  for (const file of real) console.log(`  ${name(file)}`)
}
