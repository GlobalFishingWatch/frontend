/** An `http(s)://` URL in any case, or a protocol-relative `//host` one */
export function isUrlAbsolute(url: string) {
  return /^(https?:)?\/\//i.test(url)
}

/** The first value of `paramName` in the URL's query, `null` when absent or not a URL */
export function getURLParameterByName(paramName: string, url: string = window.location.href) {
  try {
    return new URL(url).searchParams.get(paramName)
  } catch {
    return null
  }
}

export function removeUrlParameterByName(paramName: string) {
  if (!paramName) return
  const regex = new RegExp(`[?&]${paramName}=[^&]+`, 'g')
  if (window.history.replaceState) {
    window.history.replaceState(
      null,
      '',
      window.location.pathname +
        window.location.search.replace(regex, '').replace(/^&/, '?') +
        window.location.hash
    )
  }
}

export const ACCESS_TOKEN_STRING = 'access-token'

export function getAccessTokenFromUrl() {
  return getURLParameterByName(ACCESS_TOKEN_STRING)
}

export function removeAccessTokenFromUrl() {
  return removeUrlParameterByName(ACCESS_TOKEN_STRING)
}
