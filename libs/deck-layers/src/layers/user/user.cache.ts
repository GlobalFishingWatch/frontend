type ResponseCacheEntry = {
  response: ArrayBuffer
  timestamp: number
}

export function cloneArrayBuffer(buffer: ArrayBuffer): ArrayBuffer {
  try {
    return buffer.slice(0)
  } catch {
    // Fallback for detached ArrayBuffers
    const cloned = new ArrayBuffer(buffer.byteLength)
    new Uint8Array(cloned).set(new Uint8Array(buffer))
    return cloned
  }
}

const responseCache = new Map<string, ResponseCacheEntry>()
const CACHE_EXPIRY_MS = 20 * 60 * 1000 // 20 minutes

const isExpired = (entry: ResponseCacheEntry, now = Date.now()) =>
  now - entry.timestamp >= CACHE_EXPIRY_MS

export function generateCacheKey(url: string): string {
  const urlObj = new URL(url)
  urlObj.searchParams.delete('filters')
  return urlObj.toString()
}

/** A copy of the cached response, or null when missing or expired */
export function getCachedResponse(cacheKey: string): ArrayBuffer | null {
  const entry = responseCache.get(cacheKey)
  if (!entry) {
    return null
  }
  if (isExpired(entry)) {
    responseCache.delete(cacheKey)
    return null
  }
  return cloneArrayBuffer(entry.response)
}

/**
 * Stores a copy, so the caller can hand the original to a parser that detaches it. Drops every
 * expired entry on the way: no timer, so nothing runs at import time (SSR, tests).
 */
export function setCachedResponse(cacheKey: string, response: ArrayBuffer) {
  const now = Date.now()
  for (const [key, entry] of responseCache) {
    if (isExpired(entry, now)) {
      responseCache.delete(key)
    }
  }
  responseCache.set(cacheKey, { response: cloneArrayBuffer(response), timestamp: now })
}

export function clearCache(): void {
  responseCache.clear()
}
