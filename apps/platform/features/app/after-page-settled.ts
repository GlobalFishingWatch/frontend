const INTERACTION_EVENTS = ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const
const SETTLE_TIMEOUT_MS = 4000

/**
 * Runs `callback` once the first load is over: on the first user interaction or after
 * SETTLE_TIMEOUT_MS, whichever comes first, then at the next idle moment.
 */
export function afterPageSettled(callback: () => void): () => void {
  let settled = false
  let idleId: number | undefined
  let fallbackId: ReturnType<typeof setTimeout> | undefined
  const timeoutId = setTimeout(settle, SETTLE_TIMEOUT_MS)
  INTERACTION_EVENTS.forEach((event) =>
    window.addEventListener(event, settle, { capture: true, passive: true })
  )

  function removeListeners() {
    INTERACTION_EVENTS.forEach((event) => window.removeEventListener(event, settle, true))
    clearTimeout(timeoutId)
  }

  function settle() {
    if (settled) return
    settled = true
    removeListeners()
    if (typeof window.requestIdleCallback === 'function') {
      idleId = window.requestIdleCallback(callback, { timeout: 2000 })
    } else {
      // No requestIdleCallback in Safari 15
      fallbackId = setTimeout(callback, 0)
    }
  }

  return () => {
    settled = true
    removeListeners()
    if (idleId !== undefined) window.cancelIdleCallback(idleId)
    clearTimeout(fallbackId)
  }
}
