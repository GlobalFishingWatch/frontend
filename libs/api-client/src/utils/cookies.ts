import { getIsBrowser } from './browser'

// The name is compared as text, never as a pattern, and a malformed escape reads as null: SSR
// reads the request's Cookie header here, so a stray `%` must not throw during a render
export function readCookieString(cookieHeader: string, key: string): string | null {
  for (const pair of cookieHeader.split(';')) {
    const i = pair.indexOf('=')
    if (i === -1 || pair.slice(0, i).trim() !== key) continue
    try {
      // RFC 6265 §5.2: name and value are trimmed of surrounding whitespace
      return decodeURIComponent(pair.slice(i + 1).trim())
    } catch {
      return null
    }
  }
  return null
}

type CookieType = 'string' | 'number' | 'object'
type NumberCookieArgs = { key: string; type: 'number' }
type ObjectCookieArgs = { key: string; type: 'object' }
type StringCookieArgs = { key: string; type?: 'string' }
type ReadCookieArgs = { key: string; type?: CookieType }

// Only decimal text: `Number()` would also read '', '0x1F', '0o17' and '0b101'
const DECIMAL = /^\s*[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?\s*$/i

function parseCookieValue<T>(
  cookie: string,
  key: string,
  type: CookieType
): string | number | T | null {
  const raw = readCookieString(cookie, key)
  if (type === 'number') {
    // Only a whole finite number: parseFloat would read '12abc' as 12
    const parsed = raw !== null && DECIMAL.test(raw) ? Number(raw) : NaN
    return Number.isFinite(parsed) ? parsed : null
  }
  if (type === 'object') {
    try {
      // An absent cookie (null) parses as JSON null
      return JSON.parse(raw as string) as T
    } catch {
      return null
    }
  }
  return raw
}

export function readCookie(args: { cookie: string } & NumberCookieArgs): number | null
export function readCookie<T = unknown>(args: { cookie: string } & ObjectCookieArgs): T | null
export function readCookie(args: { cookie: string } & StringCookieArgs): string | null
export function readCookie<T>({
  cookie,
  key,
  type = 'string',
}: { cookie: string } & ReadCookieArgs): string | number | T | null {
  return parseCookieValue<T>(cookie, key, type)
}

export function readDocumentCookie(args: NumberCookieArgs): number | null
export function readDocumentCookie<T = unknown>(args: ObjectCookieArgs): T | null
export function readDocumentCookie(args: StringCookieArgs): string | null
export function readDocumentCookie<T>({
  key,
  type = 'string',
}: ReadCookieArgs): string | number | T | null {
  if (!getIsBrowser()) return null
  return parseCookieValue<T>(document.cookie, key, type)
}

const COOKIE_MAX_AGE_1_YEAR = 60 * 60 * 24 * 365

export function writeDocumentCookie(
  key: string,
  value: string | number,
  maxAge = COOKIE_MAX_AGE_1_YEAR
) {
  if (!getIsBrowser()) return
  // Every reader decodes, so encode: `;` would end the value and a bare `%` would not decode
  document.cookie = `${key}=${encodeURIComponent(value)};path=/;max-age=${maxAge};samesite=lax`
}

export function writeDocumentCookieJSON(
  key: string,
  value: unknown,
  maxAge = COOKIE_MAX_AGE_1_YEAR
) {
  writeDocumentCookie(key, JSON.stringify(value), maxAge)
}

export function removeDocumentCookie(key: string) {
  if (!getIsBrowser()) return
  document.cookie = `${key}=;path=/;max-age=0;samesite=lax`
}
