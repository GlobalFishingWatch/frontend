import { Fragment } from 'react'
import { useTranslation } from 'react-i18next'
import { useSelector } from 'react-redux'
import { groupBy } from 'es-toolkit'

import type { UrlDataviewInstance } from '@globalfishingwatch/dataviews-client'
import type { ContextPickingObject, UserLayerPickingObject } from '@globalfishingwatch/deck-layers'

import { getDatasetLabel } from 'features/_map/datasets/datasets.utils'
import { selectDataviewInstancesResolved } from 'features/_map/dataviews/selectors/dataviews.resolvers.selectors'
import { getMigramarAreaValue } from 'features/migramar/migramar.filters'
import {
  selectMigramarAreas,
  selectMigramarEndYear,
  selectMigramarSelectionByDataviewId,
} from 'features/migramar/migramar.selectors'
import { getMigramarAreaLabel } from 'features/migramar/migramar.utils'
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
  const { i18n } = useTranslation()
  // Migramar areas show their indicator value instead of the activity sparkline
  const migramarSelections = useSelector(selectMigramarSelectionByDataviewId)
  const migramarAreas = useSelector(selectMigramarAreas)
  const migramarEndYear = useSelector(selectMigramarEndYear)
  return (
    <Fragment>
      {Object.values(featuresByType).map((featureByType, index) => {
        const { color, layerId, dataviewId, datasetId } = featureByType[0]
        const dataview = dataviews.find((d) => d.id === dataviewId)
        const dataset = dataview?.datasets?.find((d) => d.id === datasetId)
        const rowTitle = dataset ? getDatasetLabel(dataset) : layerId
        const migramarSelection = migramarSelections[dataviewId]
        const isMigramar = !!migramarSelection
        return (
          <PopupSectionLayout
            key={`${dataviewId}-${index}`}
            icon="polygons"
            iconColor={color}
            title={showFeaturesDetails ? rowTitle : undefined}
          >
            {featureByType.map((feature, index) => {
              const id = getContextLayerId(feature)
              const areaId = feature.properties?.id as string | undefined
              const label =
                (isMigramar && getMigramarAreaLabel(migramarAreas, areaId, i18n.language)) ||
                getUserContextLayerLabel(feature, dataset)
              const migramarInfo =
                isMigramar && showFeaturesDetails && areaId
                  ? getMigramarAreaValue(migramarSelection, areaId, migramarEndYear)
                  : null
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
