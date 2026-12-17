import { Fragment, useMemo } from 'react'
import { useSelector } from 'react-redux'
import { groupBy } from 'es-toolkit'

import type { UrlDataviewInstance } from '@globalfishingwatch/dataviews-client'
import type { ContextPickingObject, UserLayerPickingObject } from '@globalfishingwatch/deck-layers'

import { getDatasetLabel } from 'features/_map/datasets/datasets.utils'
import { selectDataviewInstancesResolved } from 'features/_map/dataviews/selectors/dataviews.resolvers.selectors'
import { useMigramarAreaLabel, useMigramarFeaturesValues } from 'features/migramar/migramar.hooks'
import { isMigramarDataview } from 'features/migramar/migramar.utils'
import MigramarAreaValue from 'features/migramar/MigramarAreaValue'

import { useAreaRowExpansion } from '../context/area-tooltip-timeseries.hooks'
import { useContextInteractions } from '../context/ContextLayers.hooks'
import ContextTooltipRow from '../context/ContextTooltipRow'
import { getContextLayerId, getUserContextLayerLabel } from '../map-popups.utils'
import PopupSectionLayout from '../shared/PopupSectionLayout'

type UserContextTooltipSectionProps = {
  features: (ContextPickingObject | UserLayerPickingObject)[]
  showFeaturesDetails: boolean
}

function UserContextTooltipSection({
  features,
  showFeaturesDetails = false,
}: UserContextTooltipSectionProps) {
  const dataviews = useSelector(selectDataviewInstancesResolved) as UrlDataviewInstance[]
  const { onReportClick, onDownloadClick } = useContextInteractions()
  const featuresByType = groupBy(features, (f) => f.layerId)
  const { canExpand, expandedId, toggleExpanded } = useAreaRowExpansion(
    features.map(getContextLayerId),
    showFeaturesDetails
  )
  // Migramar areas show their indicator value instead of the activity sparkline
  const migramarEntries = useMemo(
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
  const migramarValues = useMigramarFeaturesValues(migramarEntries)
  const getMigramarAreaLabel = useMigramarAreaLabel(dataviews)
  return (
    <Fragment>
      {Object.values(featuresByType).map((featureByType, index) => {
        const { color, layerId, dataviewId, datasetId } = featureByType[0]
        const dataview = dataviews.find((d) => d.id === dataviewId)
        const dataset = dataview?.datasets?.find((d) => d.id === datasetId)
        const rowTitle = dataset ? getDatasetLabel(dataset) : layerId
        const isMigramar = isMigramarDataview(dataview)
        return (
          <PopupSectionLayout
            key={`${dataviewId}-${index}`}
            icon="polygons"
            iconColor={color}
            title={showFeaturesDetails ? rowTitle : undefined}
          >
            {featureByType.map((feature, index) => {
              const id = getContextLayerId(feature)
              const label =
                (isMigramar &&
                  getMigramarAreaLabel(feature.properties?.id as string | undefined)) ||
                getUserContextLayerLabel(feature, dataset)
              const migramarInfo = migramarValues[id]
              return (
                <ContextTooltipRow
                  id={id}
                  key={`${id}-${index}`}
                  label={label}
                  feature={feature}
                  showFeaturesDetails={showFeaturesDetails}
                  canExpand={canExpand && !isMigramar}
                  expanded={expandedId === id}
                  onToggleExpand={isMigramar ? undefined : () => toggleExpanded(id)}
                  handleDownloadClick={(e) => onDownloadClick(e, feature)}
                  handleReportClick={(e) => onReportClick(e, feature)}
                >
                  {migramarInfo && <MigramarAreaValue info={migramarInfo} />}
                </ContextTooltipRow>
              )
            })}
          </PopupSectionLayout>
        )
      })}
    </Fragment>
  )
}

export default UserContextTooltipSection
