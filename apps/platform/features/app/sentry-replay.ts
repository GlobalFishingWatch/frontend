// Sentry Replay is loaded by client.tsx, the only client-only entry (`lazyLoadIntegration` is not in
// the server build of @sentry/tanstackstart-react), but the app decides when: once the workspace is
// ready, so its scripts stay off the first-load critical path. Whichever side runs second loads it.
let loader: (() => void) | null = null
let requested = false

export function setSentryReplayLoader(load: () => void) {
  loader = load
  if (requested) {
    load()
  }
}

export function requestSentryReplay() {
  if (requested) {
    return
  }
  requested = true
  loader?.()
}
