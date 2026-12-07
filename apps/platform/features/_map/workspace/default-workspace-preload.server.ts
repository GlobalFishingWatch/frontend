import { defineCachedFunction } from 'nitro/cache'
import { stringify } from 'qs'

import { getGuestUser, GFWAPI } from '@globalfishingwatch/api-client'
import type {
  APIPagination,
  Dataset,
  Dataview,
  DataviewInstance,
  Locale,
} from '@globalfishingwatch/api-types'
import { parseLegacyDataviewInstanceConfig } from '@globalfishingwatch/dataviews-client'

import { DEFAULT_PAGINATION_PARAMS } from 'data/map/config'
import { getAPILocale, getDatasetsInDataviews } from 'features/_map/datasets/datasets.utils'
import {
  getDefaultWorkspace,
  getWorkspaceDataviewIds,
  isUserDatasetId,
} from 'features/_map/workspace/workspace.slice'

const DEFAULT_WORKSPACE_CACHE_MAX_AGE_SECONDS = 60 * 60

export type DefaultWorkspaceDataviewsResponse = { dataviews: Dataview[]; datasets: Dataset[] }

// Stateless and anonymous on purpose: one cached response is served to every user, so it must
// never be fetched with a user's token. See the ssr-preload-public-dataviews rule.
const fetchPublic = <T>(url: string) => GFWAPI.fetch<T>(url, { token: '' })

/**
 * The dataviews and datasets fetchWorkspaceThunk requests for a guest on the default workspace,
 * with the same params. Logged users get the same base set; the thunk fetches only their extras.
 */
const fetchDefaultWorkspaceDataviews = async (
  locale: Locale
): Promise<DefaultWorkspaceDataviewsResponse> => {
  const [workspace, { LIBRARY_LAYERS }] = await Promise.all([
    getDefaultWorkspace(),
    import('data/map/layer-library'),
  ])
  const workspaceDataviewInstances = (workspace.dataviewInstances || []).map(
    (dv) => parseLegacyDataviewInstanceConfig(dv) as DataviewInstance
  )
  const dataviewIds = getWorkspaceDataviewIds({
    workspaceId: workspace.id,
    workspaceDataviewInstances,
    libraryLayers: LIBRARY_LAYERS,
    userPermissions: getGuestUser().permissions,
    privateUserGroupsWithDatasetPermission: [],
  })
  const { entries: dataviews } = await fetchPublic<APIPagination<Dataview>>(
    `/dataviews?${stringify({ ids: dataviewIds, cache: false, ...DEFAULT_PAGINATION_PARAMS }, { arrayFormat: 'comma' })}`
  )
  const datasetIds = getDatasetsInDataviews(
    dataviews,
    [...workspaceDataviewInstances, ...LIBRARY_LAYERS],
    true
  ).filter((id) => !isUserDatasetId(id))
  if (!datasetIds.length) return { dataviews, datasets: [] }

  const { entries: datasets } = await fetchPublic<APIPagination<Dataset>>(
    `/datasets?${stringify(
      { ids: datasetIds, cache: true, locale: getAPILocale(locale), ...DEFAULT_PAGINATION_PARAMS },
      { arrayFormat: 'comma' }
    )}&${stringify({ includes: ['I18N', 'DESCRIPTION'] }, { arrayFormat: 'indices' })}`
  )
  return {
    dataviews,
    datasets: datasets.map(({ description: _description, ...dataset }) => dataset as Dataset),
  }
}

export const getDefaultWorkspaceDataviewsCached = defineCachedFunction(
  fetchDefaultWorkspaceDataviews,
  {
    name: 'default-workspace-dataviews',
    maxAge: DEFAULT_WORKSPACE_CACHE_MAX_AGE_SECONDS,
    swr: true,
    getKey: (locale: Locale) => locale,
  }
)
