import type { Dataview } from '@globalfishingwatch/api-types'
import { DataviewCategory } from '@globalfishingwatch/api-types'
import { BATHYMETRY_CONTOUR_DATAVIEW_SLUG } from '@platform/config/map/dataviews'

import { PATH_BASENAME } from 'data/map/config'
import type { LibraryLayer } from 'data/map/layer-library'
import { LIBRARY_LAYERS } from 'data/map/layer-library'
import { BATHYMETRY_CONTOUR_DATAVIEW_PREFIX } from 'features/_map/dataviews/dataviews.utils'
import { getNextColor } from 'features/_map/workspace/workspace.utils'
import { t } from 'features/i18n/i18n'

export const resolveLibraryLayers = (
  dataviews: Dataview<any, DataviewCategory>[],
  { avoidColors = [] }: { avoidColors?: string[] } = {}
): LibraryLayer[] => {
  const layers = LIBRARY_LAYERS.flatMap((layer) => {
    const dataview = dataviews.find((d) => d.slug === layer.dataviewId)
    if (!dataview) {
      // Gated layers' dataviews are only fetched for users allowed to see them (workspace.slice)
      if (!layer.onlyGFWUser && !layer.datasetPermission) {
        console.warn('Dataview not found for layer library dataview', layer.dataviewId)
      }
      return []
    }
    const nextColor = getNextColor('fill', avoidColors)
    return {
      ...layer,
      config: {
        ...(layer.config && { ...layer.config }),
        ...(avoidColors.includes(layer.config?.color as string) && {
          color: nextColor.value,
          colorRamp: nextColor.id,
        }),
      },
      name: t((t) => t[layer.id].name, {
        ns: 'layer-library',
      }),
      description: t((t) => t[layer.id].description, {
        ns: 'layer-library',
      }),
      moreInfoLink: t((t) => t[layer.id].moreInfoLink, {
        ns: 'layer-library',
        defaultValue: '', // no link
      }),
      category: (layer.category || dataview.category) as DataviewCategory,
      dataview: {
        ...dataview,
        datasetsConfig: [...(dataview.datasetsConfig || []), ...(layer.datasetsConfig || [])],
      },
    }
  })

  layers.push({
    id: BATHYMETRY_CONTOUR_DATAVIEW_PREFIX,
    dataviewId: BATHYMETRY_CONTOUR_DATAVIEW_SLUG,
    config: {},
    category: DataviewCategory.Environment,
    name: t((t) => t['bathymetry-contour'].name, {
      ns: 'layer-library',
    }),
    description: t((t) => t['bathymetry-contour'].description, {
      ns: 'layer-library',
    }),
    moreInfoLink: '',
    previewImageUrl: `${PATH_BASENAME}/images/layer-library/bathymetry-contour.jpg`,
    dataview: {} as any,
  })
  return layers
}

export const scrollToLayerLibrarySection = (id: string, smooth = true) => {
  document.getElementById(id)?.scrollIntoView({ behavior: smooth ? 'smooth' : 'instant' })
}
