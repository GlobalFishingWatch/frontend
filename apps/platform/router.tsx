// import { Spinner } from '@globalfishingwatch/ui-components'
import * as Sentry from '@sentry/tanstackstart-react'
import { createRouter, Navigate } from '@tanstack/react-router'

import { parseWorkspace, stringifyWorkspace } from '@globalfishingwatch/dataviews-client'
import { ROUTE_PATHS } from '@platform/config/routes'

import { PATH_BASENAME } from 'data/map/config'
import { SCROLL_CONTAINER_DOM_ID } from 'features/_map/sidebar/sidebar.utils'
import { RouterErrorBoundary } from 'features/app/ErrorBoundaryRouter'
import { reportRouteError } from 'features/app/sentry'
import { getActiveI18nState } from 'features/i18n/i18n'
import type { QueryParams } from 'types'

import { getLinkErrors } from './router/link-errors'
import { setRouterRef } from './router/router-ref'
import { routeTree } from './routes/routeTree.gen'
import { makeStore } from './store/store'
import { getDehydratedReduxState, serializeReduxState } from './store/store.dehydrated-state'

const parseAppWorkspace = (searchStr: string): QueryParams => {
  const { urlIssues, ...search } = parseWorkspace(searchStr)
  const linkErrors = import.meta.env.SSR ? getLinkErrors(urlIssues) : []
  return (linkErrors.length ? { ...search, linkErrors } : search) as QueryParams
}

const normalizeSearchString = (searchStr: string): string => {
  // This is needed to match how TanStack Router normalizes the search string for SSR requests.
  // https://github.com/TanStack/router/blob/b0024d6310f123736ea18a7f8692b45265cdee74/packages/router-core/src/ssr/ssr-server.ts#L570C1-L570C58
  const params = new URLSearchParams(searchStr)
  params.sort()
  return params.toString()
}

const stringifyAppWorkspace = (search: QueryParams): string => {
  const str = normalizeSearchString(stringifyWorkspace(search))
  return str ? `?${str}` : ''
}

/**
 * Shared router configuration between production and integration tests.
 */
export function getCreateRouterOptions() {
  return {
    routeTree,
    basepath: PATH_BASENAME,
    defaultPreload: 'intent' as const,
    trailingSlash: 'never' as const,
    scrollRestoration: true,
    scrollToTopSelectors: [`#${SCROLL_CONTAINER_DOM_ID}`],
    /* Don't add `defaultPendingComponent`, it was deleted on purpose to avoid initial load flashes. */
    defaultErrorComponent: ({ error }: any) => <RouterErrorBoundary error={error} />,
    defaultOnCatch: (error: unknown) => {
      reportRouteError(error, 'router-render')
    },
    defaultNotFoundComponent: () => <Navigate to={ROUTE_PATHS.MAP} />,
    stringifySearch: stringifyAppWorkspace,
    parseSearch: parseAppWorkspace,
    dehydrate: () => ({ i18nState: getActiveI18nState() }),
  }
}

export function createAppRouter() {
  const store = makeStore(getDehydratedReduxState())
  const router = createRouter({
    ...getCreateRouterOptions(),
    context: { store },
    dehydrate: () => ({
      i18nState: getActiveI18nState(),
      reduxState: serializeReduxState(store),
    }),
  })

  return router
}

export type AppRouter = ReturnType<typeof createAppRouter>

let router: AppRouter
export function getRouter() {
  if (!import.meta.env.SSR && router) {
    return router
  }
  router = createAppRouter()
  setRouterRef(router)

  if (!router.isServer && import.meta.env.PROD) {
    Sentry.addIntegration(
      Sentry.tanstackRouterBrowserTracingIntegration(router, {
        enableLongTask: false,
        enableLongAnimationFrame: false,
        ignoreResourceSpans: ['resource.img', 'resource.other'],
      })
    )
  }

  return router
}
