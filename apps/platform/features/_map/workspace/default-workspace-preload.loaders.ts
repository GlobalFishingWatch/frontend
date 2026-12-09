import { clientEnv } from 'data/env'
import { IS_DEVELOPMENT_ENV } from 'data/map/config'
import { upsertDatasets } from 'features/_map/datasets/datasets.slice'
import { upsertDataviews } from 'features/_map/dataviews/dataviews.slice'
import { getDefaultWorkspaceDataviews } from 'features/_map/workspace/default-workspace-preload.serverfn'
import {
  getDefaultWorkspace,
  setServerRenderedWorkspace,
} from 'features/_map/workspace/workspace.slice'
import { getActiveI18nLanguage } from 'features/i18n/i18n'
import type { AppRouterContext } from 'router/app-router-context'
import { getAppRouterStore } from 'router/app-router-context'

/**
 * Server only: puts the default workspace's public dataviews and datasets in the store, so they
 * reach the client through the dehydrated `dataviews` and `datasets` slices and fetchWorkspaceThunk
 * skips both requests. Client navigations keep the regular client fetch.
 */
// fetchDataviewsByIdsThunk / fetchDatasetsByIdsThunk merge local mocks only when they hit the API
const USES_LOCAL_MOCKS =
  IS_DEVELOPMENT_ENV || clientEnv.VITE_USE_LOCAL_DATAVIEWS || clientEnv.VITE_USE_LOCAL_DATASETS

export const preloadDefaultWorkspaceDataviews = async (context: unknown) => {
  if (!import.meta.env.SSR || USES_LOCAL_MOCKS) {
    return
  }
  const store = getAppRouterStore(context as AppRouterContext)
  if (!store) {
    return
  }
  try {
    const [workspace, { dataviews, datasets }] = await Promise.all([
      getDefaultWorkspace(),
      getDefaultWorkspaceDataviews({ data: { locale: getActiveI18nLanguage() } }),
    ])
    store.dispatch(setServerRenderedWorkspace(workspace))
    store.dispatch(upsertDataviews(dataviews))
    store.dispatch(upsertDatasets(datasets))
  } catch (error) {
    // The client thunk fetches them as before
    console.warn('Default workspace: could not preload dataviews', error)
  }
}
