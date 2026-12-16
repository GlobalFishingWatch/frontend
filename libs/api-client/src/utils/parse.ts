import type { ResourceResponseType } from '@globalfishingwatch/api-types'

export const processStatus = async (
  response: Response,
  requestStatus?: ResourceResponseType
): Promise<Response> => {
  const { status, statusText } = response
  if (status >= 200 && status < 400) return response
  if (requestStatus === 'default') throw response
  // Compatibility with v1 `{ message }` and v2 `{ messages }` errors format.
  // 5xx too: the gateway's 503 tells an unavailable captcha verification apart
  let body: { message?: string; error?: string; messages?: unknown[] } | undefined
  try {
    body = JSON.parse(await response.text())
  } catch {
    // Not JSON, or the body could not be read: the status text tells the error
  }
  // The gateway answers `{ error }`, e.g. a rejected captcha
  throw { status, message: body?.message || body?.error || statusText, messages: body?.messages }
}

export const parseJSON = (response: Response) => response.json()
