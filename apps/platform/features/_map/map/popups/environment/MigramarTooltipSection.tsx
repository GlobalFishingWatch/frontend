import { Fragment, useMemo, useState } from 'react'
import { useSelector } from 'react-redux'
import { groupBy } from 'es-toolkit'

import type { UrlDataviewInstance } from '@globalfishingwatch/dataviews-client'
import type { UserLayerPickingObject } from '@globalfishingwatch/deck-layers'

import { getDatasetLabel } from 'features/_map/datasets/datasets.utils'
import { selectDataviewInstancesResolved } from 'features/_map/dataviews/selectors/dataviews.resolvers.selectors'
import {
  useMigramarAreaLabel,
  useMigramarFeaturesValues,
} from 'features/_map/workspace/environmental/migramar/migramar.hooks'
import { COLOR_SECONDARY_BLUE } from 'features/app/app.config'

import { useContextInteractions } from '../context/ContextLayers.hooks'
import ContextTooltipRow from '../context/ContextTooltipRow'
import { getContextLayerId, getUserContextLayerLabel } from '../map-popups.utils'
import PopupSectionLayout from '../shared/PopupSectionLayout'

import MigramarAreaValue from './MigramarAreaValue'

type MigramarTooltipSectionProps = {
  features: UserLayerPickingObject[]
  showFeaturesDetails: boolean
}

function MigramarTooltipSection({
  features,
  showFeaturesDetails = false,
}: MigramarTooltipSectionProps) {
  const dataviews = useSelector(selectDataviewInstancesResolved) as UrlDataviewInstance[]
  const { onReportClick, onDownloadClick } = useContextInteractions()
  const featuresByType = groupBy(features, (f) => f.layerId)

  const entries = useMemo(
    () =>
      showFeaturesDetails
        ? features.map((f) => ({
            id: getContextLayerId(f),
            dataview: dataviews.find((d) => d.id === f.dataviewId),
            area: f.properties?.id as string | undefined,
          }))
        : [],
    [showFeaturesDetails, features, dataviews]
  )
  const values = useMigramarFeaturesValues(entries)
  const getMigramarAreaLabel = useMigramarAreaLabel(dataviews)

  const idsWithData = entries.map((e) => e.id).filter((id) => values[id])
  const idsKey = idsWithData.join(',')
  const [toggle, setToggle] = useState<{ key: string; id: string | null }>({ key: '', id: null })
  const expandedId = toggle.key === idsKey ? toggle.id : (idsWithData[0] ?? null)
  const toggleExpanded = (id: string) =>
    setToggle({ key: idsKey, id: expandedId === id ? null : id })

  return (
    <Fragment>
      {Object.values(featuresByType).map((featureByType, index) => {
        const { layerId, dataviewId, datasetId } = featureByType[0]
        const dataview = dataviews.find((d) => d.id === dataviewId)
        const dataset = dataview?.datasets?.find((d) => d.id === datasetId)
        const rowTitle = dataset ? getDatasetLabel(dataset) : layerId
        return (
          <PopupSectionLayout
            key={`${dataviewId}-${index}`}
            icon="polygons"
            // areas are coloured by category, the layer colour is not used
            iconColor={COLOR_SECONDARY_BLUE}
            title={showFeaturesDetails ? rowTitle : undefined}
          >
            {featureByType.map((feature, index) => {
              const id = getContextLayerId(feature)
              const info = values[id]
              return (
                <ContextTooltipRow
                  id={id}
                  key={`${id}-${index}`}
                  label={
                    getMigramarAreaLabel(feature.properties?.id as string | undefined) ||
                    getUserContextLayerLabel(feature, dataset)
                  }
                  feature={feature}
                  showFeaturesDetails={showFeaturesDetails}
                  canExpand={false}
                  expanded={expandedId === id}
                  onToggleExpand={info ? () => toggleExpanded(id) : undefined}
                  handleDownloadClick={(e) => onDownloadClick(e, feature)}
                  handleReportClick={(e) => onReportClick(e, feature)}
                >
                  {info && <MigramarAreaValue info={info} />}
                </ContextTooltipRow>
              )
            })}
          </PopupSectionLayout>
        )
      })}
    </Fragment>
  )
}

export default MigramarTooltipSection
