import { createHash, randomUUID } from 'node:crypto'
import { open, readFile, stat, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TestInfo } from 'playwright/test'

/**
 * A lock file that lets only one test on this machine be logged in as the shared test user at a
 * time. The API keeps one session per user, so a login signs the user out of any other test
 * logged in at that moment. Playwright's own `lock` option only covers one `playwright test`
 * run, while `nx e2e-ci` starts a run per spec file, so the lock lives on disk where every
 * process sees it.
 */

const POLL_MS = 500
// How long a test waits for the lock before failing. Waiting does not use up the test's timeout.
const MAX_WAIT_MS = 15 * 60_000
// A test holds the lock for at most its timeout (180s) plus fixture teardown. A lock older than
// this belongs to a run that died without its pid being reused.
const STALE_MS = 15 * 60_000

type LockOwner = { pid: number; token: string; title: string }

function lockFilePath() {
  // One lock per test user, shared by every checkout and environment on this machine.
  const user = process.env.TEST_USER_EMAIL || 'test-user'
  const hash = createHash('sha256').update(user).digest('hex').slice(0, 12)
  return join(tmpdir(), `gfw-platform-e2e-test-user-${hash}.lock`)
}

function isProcessAlive(pid: number) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // EPERM: the process exists but belongs to another user.
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

async function readOwner(path: string): Promise<LockOwner | undefined> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as LockOwner
  } catch {
    // Gone, or created but not yet written.
    return undefined
  }
}

/** Removes the lock if its owner died. Returns whether the caller should retry at once. */
async function removeIfStale(path: string) {
  const owner = await readOwner(path)
  let stale = owner ? !isProcessAlive(owner.pid) : false
  if (!stale) {
    try {
      stale = Date.now() - (await stat(path)).mtimeMs > STALE_MS
    } catch {
      return true // released meanwhile
    }
  }
  if (!stale) return false
  // Only unlink the lock we judged stale, not one a faster waiter took in between. A narrow race
  // remains between this read and the unlink, and only after a run was killed.
  const current = await readOwner(path)
  if (current?.token === owner?.token) {
    await unlink(path).catch(() => undefined)
  }
  return true
}

async function tryCreate(path: string, owner: LockOwner) {
  try {
    const file = await open(path, 'wx')
    try {
      await file.writeFile(JSON.stringify(owner))
    } finally {
      await file.close()
    }
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false
    throw error
  }
}

export class TestUserLock {
  private readonly path = lockFilePath()
  private readonly testInfo: TestInfo
  private token: string | undefined

  constructor(testInfo: TestInfo) {
    this.testInfo = testInfo
  }

  /** Waits until no other test is logged in as the test user. Safe to call more than once. */
  async acquire() {
    if (this.token) return
    const owner: LockOwner = {
      pid: process.pid,
      token: randomUUID(),
      title: this.testInfo.titlePath.join(' › '),
    }
    const startTimeout = this.testInfo.timeout
    const startedAt = Date.now()
    // Waiting for another test must not count against this one's timeout (0 = no timeout).
    if (startTimeout) this.testInfo.setTimeout(startTimeout + MAX_WAIT_MS)
    try {
      while (!(await tryCreate(this.path, owner))) {
        if (await removeIfStale(this.path)) continue
        if (Date.now() - startedAt > MAX_WAIT_MS) {
          const holder = await readOwner(this.path)
          throw new Error(
            `Waited ${MAX_WAIT_MS / 1000}s for the test user lock ${this.path}, held by pid ` +
              `${holder?.pid} (${holder?.title}). Delete the file if no e2e run is active.`
          )
        }
        await new Promise((resolve) => setTimeout(resolve, POLL_MS))
      }
      this.token = owner.token
    } finally {
      if (startTimeout) this.testInfo.setTimeout(startTimeout + (Date.now() - startedAt))
    }
  }

  async release() {
    if (!this.token) return
    const current = await readOwner(this.path)
    if (current?.token === this.token) {
      await unlink(this.path).catch(() => undefined)
    }
    this.token = undefined
  }
}
