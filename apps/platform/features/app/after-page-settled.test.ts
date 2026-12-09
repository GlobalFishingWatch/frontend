import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { afterPageSettled } from './after-page-settled'

describe('afterPageSettled', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    // Faked here because fake-timers' own cancelIdleCallback rejects its requestIdleCallback ids
    vi.stubGlobal('requestIdleCallback', (callback: () => void) => setTimeout(callback, 0))
    vi.stubGlobal('cancelIdleCallback', (id: number) => clearTimeout(id))
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('runs once, after the settle timeout and an idle moment', () => {
    const callback = vi.fn()
    afterPageSettled(callback)
    vi.advanceTimersByTime(3999)
    expect(callback).not.toHaveBeenCalled()
    vi.runAllTimers()
    window.dispatchEvent(new Event('pointerdown'))
    vi.runAllTimers()
    expect(callback).toHaveBeenCalledTimes(1)
  })

  it('runs early on the first interaction', () => {
    const callback = vi.fn()
    afterPageSettled(callback)
    window.dispatchEvent(new Event('keydown'))
    vi.advanceTimersByTime(2000)
    expect(callback).toHaveBeenCalledTimes(1)
  })

  it('never runs once cancelled', () => {
    const callback = vi.fn()
    const cancel = afterPageSettled(callback)
    window.dispatchEvent(new Event('wheel'))
    cancel()
    vi.runAllTimers()
    expect(callback).not.toHaveBeenCalled()
  })
})
