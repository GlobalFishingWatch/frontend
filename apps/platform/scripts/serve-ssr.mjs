import { execSync, spawn } from 'node:child_process'
import path from 'node:path'
import { setTimeout } from 'node:timers'
import { fileURLToPath } from 'node:url'

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const serverEntry = path.join(appRoot, '.output/server/index.mjs')

try {
  execSync("pkill -f '.output/server/index.mjs'", { stdio: 'ignore' })
} catch {
  // No stale process to kill.
}

let child = null
let shuttingDown = false
let shutdownExitCode = 0

function exitNow(code) {
  if (child?.pid) {
    try {
      child.kill('SIGKILL')
    } catch {
      // Child already exited.
    }
  }
  process.exit(code)
}

function shutdown(signal) {
  const exitCode = signal === 'SIGINT' ? 130 : 143

  if (shuttingDown) {
    exitNow(exitCode)
    return
  }

  shuttingDown = true
  shutdownExitCode = exitCode

  if (!child?.pid) {
    exitNow(exitCode)
    return
  }

  child.kill('SIGTERM')
  setTimeout(() => exitNow(shutdownExitCode), 3000).unref()
}

process.on('SIGINT', () => shutdown('SIGINT'))
process.on('SIGTERM', () => shutdown('SIGTERM'))

// The dev server reads apps/platform/.env; the built server only reads process.env. Real env wins.
child = spawn(process.execPath, ['--env-file-if-exists=.env', serverEntry], {
  cwd: appRoot,
  stdio: 'inherit',
  // Local builds have no production secrets (server/env.plugin.ts)
  // 3003 = the dev server's port, which platform-e2e expects; PORT=… overrides it
  env: { ALLOW_MISSING_SERVER_ENV: 'true', PORT: '3003', ...process.env },
})

child.on('exit', (code, signal) => {
  if (shuttingDown) {
    if (signal === 'SIGINT') {
      exitNow(130)
      return
    }
    if (signal === 'SIGTERM') {
      exitNow(143)
      return
    }
    exitNow(code ?? shutdownExitCode)
    return
  }

  if (signal) {
    process.kill(process.pid, signal)
    return
  }

  process.exit(code ?? 1)
})
