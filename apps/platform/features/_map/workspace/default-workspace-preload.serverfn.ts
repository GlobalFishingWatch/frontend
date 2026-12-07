import { createServerFn } from '@tanstack/react-start'

import { Locale } from '@globalfishingwatch/api-types'

import { getDefaultWorkspaceDataviewsCached } from 'features/_map/workspace/default-workspace-preload.server'

const LOCALES = Object.values(Locale) as string[]

export const getDefaultWorkspaceDataviews = createServerFn({ method: 'GET' })
  // Unknown locales (e.g. `source`/`val` in dev) fall back to English, keeping the cache keys bounded
  .validator((params: { locale: string }) => ({
    locale: (LOCALES.includes(params.locale) ? params.locale : Locale.en) as Locale,
  }))
  .handler(({ data: { locale } }) => getDefaultWorkspaceDataviewsCached(locale))
