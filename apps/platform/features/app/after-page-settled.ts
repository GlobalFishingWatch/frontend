const INTERACTION_EVENTS = ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const
const SETTLE_TIMEOUT_MS = 4000
const IDLE_TIMEOUT_MS = 2000

type Cancel = () => void

function onIdle(callback: () => void): Cancel {
  if (typeof window.requestIdleCallback === 'function') {
    const id = window.requestIdleCallback(callback, { timeout: IDLE_TIMEOUT_MS })
    return () => window.cancelIdleCallback(id)
  }
  // Safari 15 has no requestIdleCallback
  const id = setTimeout(callback, 0)
  return () => clearTimeout(id)
}

export function afterPageSettled(callback: () => void): Cancel {
  let cancelIdle: Cancel | undefined
  const timeoutId = setTimeout(settle, SETTLE_TIMEOUT_MS)
  INTERACTION_EVENTS.forEach((event) =>
    window.addEventListener(event, settle, { capture: true, passive: true })
  )

  function stopWaiting() {
    clearTimeout(timeoutId)
    INTERACTION_EVENTS.forEach((event) => window.removeEventListener(event, settle, true))
  }
  function settle() {
    stopWaiting()
    cancelIdle ??= onIdle(callback)
  }

  return () => {
    stopWaiting()
    cancelIdle?.()
  }
}
