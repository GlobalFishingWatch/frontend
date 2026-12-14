/// <reference types="vite/client" />

export function getEnv(key: string, fallback?: string): string | undefined {
  const val = (import.meta.env as Record<string, string | undefined>)?.[key]
  if (val !== undefined) return val
  if (typeof process !== 'undefined') {
    const val = process.env?.[key]
    if (val !== undefined) return val
  }
  return fallback
}

const DEFAULT_PATH_BASENAME = getEnv('VITE_PUBLIC_URL') || getEnv('NEXT_PUBLIC_URL') || '/platform/'
export const PATH_BASENAME = DEFAULT_PATH_BASENAME.endsWith('/')
  ? DEFAULT_PATH_BASENAME
  : DEFAULT_PATH_BASENAME + '/'

export function getWorkerUrl(filename: string): string {
  const buildId = getEnv('VITE_BUILD_ID')
  return `${PATH_BASENAME}workers/${filename}${buildId ? `?v=${buildId}` : ''}`
}
