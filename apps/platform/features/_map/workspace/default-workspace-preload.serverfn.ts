import { createServerFn } from '@tanstack/react-start'

import { GUEST_USER_TYPE } from '@globalfishingwatch/api-client'
import { Locale } from '@globalfishingwatch/api-types'

import { getDefaultWorkspaceDataviewsCached } from 'features/_map/workspace/default-workspace-preload.server'
import { resolveUserStateFromRequest } from 'server/user.server'

const LOCALES = Object.values(Locale) as string[]

export const getDefaultWorkspaceDataviews = createServerFn({ method: 'GET' })
  // Unknown locales (e.g. `source`/`val` in dev) fall back to English, keeping the cache keys bounded
  .validator((params: { locale: string }) => ({
    locale: (LOCALES.includes(params.locale) ? params.locale : Locale.en) as Locale,
  }))
  .handler(async ({ data: { locale } }) => {
    // Memoized per request: the root loader already resolved the user, so this costs nothing
    const [response, { user }] = await Promise.all([
      getDefaultWorkspaceDataviewsCached(locale),
      resolveUserStateFromRequest(),
    ])
    return { ...response, isGuest: !user || user.type === GUEST_USER_TYPE }
  })
