import { appendFile, readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import type { BrowserCommand } from 'vitest/node'

export type RecordingIndexEntry = {
  /** The normalized request key the recording answers (see getRecordingKey in mock-network.ts) */
  key: string
  /** Path without extension, relative to apps/platform, as getRecordingPath returns it */
  path: string
}

/**
 * Lists the recordings in `dir` (relative to apps/platform). Runs in Node: the browser can read a
 * file it knows the name of, but cannot list a folder, and the network stub needs the keys of
 * every recording for its near-match fallbacks. Aliases are left out; they point at a recording
 * that is listed itself.
 */
export const listRecordings: BrowserCommand<[dir: string], RecordingIndexEntry[]> = async (
  _context,
  dir
) => {
  const absoluteDir = path.resolve(import.meta.dirname, '../../..', dir)
  const metaFiles = (await readdir(absoluteDir)).filter((file) => file.endsWith('.meta.json'))
  const entries = await Promise.all(
    metaFiles.map(async (file) => {
      const meta = JSON.parse(await readFile(path.join(absoluteDir, file), 'utf-8'))
      if ('aliasOf' in meta) return null
      return { key: meta.key as string, path: `${dir}/${file.slice(0, -'.meta.json'.length)}` }
    })
  )
  return entries.filter((entry): entry is RecordingIndexEntry => entry !== null)
}

export type RecordingUse = {
  mode: 'record' | 'replay'
  /** Recording paths without extension, relative to apps/platform (an alias and its target) */
  paths: string[]
  /** Spec file relative to apps/platform, e.g. test/integration/Vessels.spec.tsx */
  spec: string
  /** 'Describe > test title', or '' for a request made outside a test (beforeAll, setup) */
  test: string
}

/**
 * Appends one JSON line per recording a test saved or was answered with, to the file named by
 * VITEST_RECORDING_LOG. The fixtures workflow uses it to tell which tests deleted or added
 * recordings depend on (scripts/summarize-recording-changes.mjs). Spec files run one at a time
 * (fileParallelism: false), so lines from different specs never interleave mid-line.
 */
export const logRecordingUse: BrowserCommand<[use: RecordingUse], void> = async (_context, use) => {
  const file = process.env.VITEST_RECORDING_LOG
  if (file) await appendFile(file, `${JSON.stringify(use)}\n`)
}
