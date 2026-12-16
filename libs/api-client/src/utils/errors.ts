import { CONCURRENT_ERROR_STATUS } from '../config'

export type V2MetadataError = Record<string, any>
export interface V2MessageError {
  detail: string
  title: string
  metadata?: V2MetadataError
}
export interface ResponseError {
  status: number
  message: string
  messages?: V2MessageError[]
}

// 401 and 402 on purpose
export const getIsUnauthorizedError = (error?: ResponseError | { status?: number } | null) =>
  error?.status === 401 || error?.status === 402

export const getIsRateLimitExceeded = (error?: ResponseError | { status?: number } | null) =>
  error?.status === CONCURRENT_ERROR_STATUS

// The 524 timeout from cloudfare is not handled properly
// and rejects with a typeError
export const crossBrowserTypeErrorMessages = [
  'Load failed', // Safari
  'Failed to fetch', // Chromium
]
// Browsers and Cloudflare may wrap the message, so it is contained, not equal
export const getIsTimeoutError = (error?: ResponseError | { message?: string } | null) => {
  const message = error?.message
  return (
    typeof message === 'string' && crossBrowserTypeErrorMessages.some((m) => message.includes(m))
  )
}

// Every reader accepts any rejection value: null, undefined, strings, abort reasons
type AnyError = Partial<ResponseError> & { code?: number; refreshError?: boolean }

const isHttpStatus = (s: unknown): s is number =>
  Number.isInteger(s) && (s as number) >= 100 && (s as number) <= 599

// An HTTP status (integer in 100–599) from `status`, else `code`; anything else (an abort
// reason's code 20, an opaque response's 0) is null. `any` as before: callers store it as `number`
export const parseAPIErrorStatus = (error: unknown): any =>
  [(error as AnyError)?.status, (error as AnyError)?.code].find(isHttpStatus) ?? null

// A v2 message without detail falls back to the v1 message
export const parseAPIErrorMessage = (error: unknown) =>
  (error as AnyError)?.messages?.[0]?.detail || (error as AnyError)?.message || ''

export const parseAPIErrorMetadata = (error: unknown): V2MetadataError =>
  (error as AnyError)?.messages?.[0]?.metadata || {}

export type ParsedAPIError = {
  status: number
  message: string
  metadata: V2MetadataError
  refreshError?: boolean
}
export const parseAPIError = (error: unknown): ParsedAPIError => ({
  status: parseAPIErrorStatus(error),
  message: parseAPIErrorMessage(error),
  metadata: parseAPIErrorMetadata(error),
  ...((error as AnyError)?.refreshError && { refreshError: true }),
})

/** The report holding the user's single report slot, from the tiler's concurrent report 429 */
export type ConcurrentReport = { url: string; origin?: string }

// Only the tiler's "one report at a time" 429 says which report runs. The gateway's 429s (blocked
// token, anonymous per-IP limit) and the tracks limit carry no `currentReportUrl` and never clear.
// Reads a ParsedAPIError (top-level metadata) or the raw rejection (first message's metadata)
export function getConcurrentReport(error: unknown): ConcurrentReport | null {
  if (parseAPIErrorStatus(error) !== CONCURRENT_ERROR_STATUS) {
    return null
  }
  const metadata = (error as { metadata?: unknown }).metadata ?? parseAPIErrorMetadata(error)
  const { currentReportUrl: url, currentReportOrigin: origin } = (metadata ?? {}) as Record<
    string,
    unknown
  >
  if (typeof url !== 'string' || !url) return null
  return { url, ...(typeof origin === 'string' && origin && { origin }) }
}

export const getIsConcurrentReportError = (error: unknown) => getConcurrentReport(error) !== null

export function isUnauthorized(error = {} as Partial<ParsedAPIError> | null) {
  return error?.status === 401
}

export function isForbidden(error = {} as Partial<ParsedAPIError> | null) {
  return error?.status === 403
}

export function isAuthError(error = {} as Partial<ParsedAPIError> | null) {
  return isUnauthorized(error) || isForbidden(error)
}

// Answers of the captcha protected requests: 401 rejected token, 503 Turnstile unavailable.
// App servers verifying a captcha must throw these same messages
export const CAPTCHA_ERRORS = {
  invalid: 'invalid captcha',
  unavailable: 'captcha verification unavailable',
} as const
const CAPTCHA_ERROR_MESSAGES = Object.values(CAPTCHA_ERRORS)

// Matched by message, it survives server-fn deserialization like the session messages below
export const isCaptchaError = (error?: { message?: string } | null) =>
  CAPTCHA_ERROR_MESSAGES.some((m) => error?.message?.includes(m))

const NO_SESSION_MESSAGES = [
  'No refresh token',
  'No login token provided',
  'Invalid refresh token',
  'Invalid access token',
] as const

// Auth/session rejection — incl. server-fn errors that lose `status` after deserialization.
// A rejected captcha is a 401 too, but the session is still valid
export function isSessionError(error?: { status?: number; message?: string } | null) {
  if (!error || isCaptchaError(error)) {
    return false
  }
  if (isAuthError(error) || getIsUnauthorizedError(error)) {
    return true
  }
  const message = error.message ?? ''
  return NO_SESSION_MESSAGES.some((m) => message.includes(m))
}

export const isTransientError = (error?: ResponseError | { status?: number; message?: string }) =>
  !isSessionError(error) &&
  (getIsTimeoutError(error) ||
    !(error as { status?: number })?.status ||
    (error as any).status >= 500)
