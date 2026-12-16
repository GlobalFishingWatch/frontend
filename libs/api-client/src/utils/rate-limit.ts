import type { RateLimit } from '@globalfishingwatch/api-types'

/** Path only, track urls carry long query strings */
export const getRateLimitLogUrl = (url: string) => {
  try {
    return new URL(url, 'http://localhost').pathname
  } catch {
    return url
  }
}

export const parseRateLimit = (response: Response): RateLimit => ({
  remaining: parseInt(response.headers?.get('Ratelimit-Remaining') || ''),
  limit: parseInt(response.headers?.get('Ratelimit-Limit') || '10'),
  retryAfter: parseInt(response.headers?.get('Retry-After') || '0'),
  reset: response.headers?.get('Ratelimit-Reset') ?? undefined,
})

// ponytail: matched by url, switch to a RateLimit-Policy header if the API adds one
// Only GET …/vessels/:vesselId/tracks, on the path (before any `?` or `#`), with Express's optional `/`
const VISUALIZATION_RATE_LIMITED_URL = /^[^?#]*\/vessels\/[^/?#]+\/tracks\/?(?:[?#]|$)/

export const isVisualizationRateLimitedUrl = (url: string) =>
  VISUALIZATION_RATE_LIMITED_URL.test(url)

/**
 * Dataset the reset endpoint requires, as the API reads it: a non-empty `dataset`, else the first
 * `datasets` item (`datasets[0]`, `datasets[]`, repeated or comma-separated)
 */
export const getRateLimitDataset = (url: string) => {
  const params = new URLSearchParams(/^[^?#]*\?([^#]*)/.exec(url)?.[1])
  const datasets = [...params].find(([key]) => /^datasets(?:\[0?\])?$/.test(key))?.[1]
  return params.get('dataset') || datasets?.split(',')[0] || undefined
}
