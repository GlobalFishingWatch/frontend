import { Fragment, lazy, Suspense } from 'react'
import { useTranslation } from 'react-i18next'
import { useSelector } from 'react-redux'
import cx from 'classnames'

import { DatasetTypes, DataviewCategory } from '@globalfishingwatch/api-types'
import {
  isHeatmapVectorsDataview,
  isTrackDataview,
  type UrlDataviewInstance,
} from '@globalfishingwatch/dataviews-client'
import { Button } from '@globalfishingwatch/ui-components'

import { getFiltersInDataview } from 'features/_map/dataviews/dataviews.filters'
import { selectDataviewInstancesByCategory } from 'features/_map/dataviews/selectors/dataviews.categories.selectors'
import {
  useLayerFilterHandlers,
  useLayerFilterState,
} from 'features/_map/workspace/shared/LayerFilters.hooks'
import LayerFiltersGap from 'features/_map/workspace/shared/LayerFiltersGap'
import LayerFiltersSource from 'features/_map/workspace/shared/LayerFiltersSource'
import LayerSchemaFilter from 'features/_map/workspace/shared/LayerSchemaFilter'
import { showSchemaFilter } from 'features/_map/workspace/shared/LayerSchemaFilter.utils'
import { selectIsGuestUser } from 'features/_user/selectors/user.selectors'
import { useVesselGroupsOptions } from 'features/_user/vessel-groups/vessel-groups.hooks'
import { selectDebugOptions } from 'features/debug/debug.slice'
import UserGuideLink from 'features/help/UserGuideLink'
import { selectMigramarData } from 'features/migramar/migramar.slice'
import { usePorts } from 'utils/ports'
import { listAsSentence } from 'utils/shared'

import { getSourcesOptionsInDataview } from '../activity/activity.utils'

import { isHistogramDataviewSupported } from './layer-properties.utils'

import styles from './LayerFilters.module.css'

type LayerFiltersProps = {
  dataview: UrlDataviewInstance
  showApplyToAll?: boolean
  onConfirmCallback?: () => void
}

const HistogramRangeFilter = lazy(
  () => import('features/_map/workspace/environmental/HistogramRangeFilter')
)

function LayerFilters({
  showApplyToAll,
  dataview: baseDataview,
  onConfirmCallback,
}: LayerFiltersProps): React.ReactElement<any> {
  const { t } = useTranslation()
  const isGuestUser = useSelector(selectIsGuestUser)
  const migramarData = useSelector(selectMigramarData)
  const categoryDataviews = useSelector(selectDataviewInstancesByCategory(baseDataview?.category))
  const vesselGroupsOptions = useVesselGroupsOptions()

  const { vesselGapsThresholdFilter } = useSelector(selectDebugOptions)

  const {
    dataview,
    handleIsOpenChange,
    onConfirmFilters,
    onDataviewFilterChange,
    setNewDataviewInstanceConfig,
  } = useLayerFilterState({ baseDataview, categoryDataviews, onConfirmCallback })

  const {
    onCleanFilterClick,
    onRemoveFilterClick,
    onSelectFilterClick,
    onSelectFilterOperationClick,
    onSelectHistogramRangeFilterClick,
  } = useLayerFilterHandlers({
    dataview,
    onDataviewFilterChange,
    setNewDataviewInstanceConfig,
  })

  const sourceOptions = getSourcesOptionsInDataview(dataview, [DatasetTypes.Fourwings])
  const showSourceFilter =
    sourceOptions &&
    sourceOptions?.length > 1 &&
    !isHeatmapVectorsDataview(dataview) &&
    // The sources of a vessel group come from its vessels
    dataview.category !== DataviewCategory.VesselGroups
  const showGapsFilter = isTrackDataview(dataview) && vesselGapsThresholdFilter
  const showHistogramFilter = isHistogramDataviewSupported(dataview)

  const { filtersAllowed, filtersDisabled } = getFiltersInDataview(dataview, {
    vesselGroups: vesselGroupsOptions,
    migramarData,
    isGuestUser,
  })

  // The sources can't be selected in a vessel group
  const showDisabledFilters =
    filtersDisabled.length >= 1 && dataview.category !== DataviewCategory.VesselGroups

  usePorts(filtersAllowed.some((f) => f.id === 'next_port_id'))

  const showSchemaFilters =
    showHistogramFilter || showSourceFilter || filtersAllowed.some(showSchemaFilter)

  if (!showSchemaFilters) {
    return <p className={styles.placeholder}>{t((t) => t.dataset.emptyFilters)}</p>
  }

  return (
    <Fragment>
      {showSourceFilter && (
        <LayerFiltersSource
          dataview={dataview}
          onSourceChange={onDataviewFilterChange}
          onIsOpenChange={handleIsOpenChange}
        />
      )}
      {showGapsFilter && (
        <LayerFiltersGap dataview={dataview} onGapChange={onDataviewFilterChange} />
      )}
      {filtersAllowed.map((schemaFilter) => {
        if (!showSchemaFilter(schemaFilter)) {
          return null
        }
        return (
          <LayerSchemaFilter
            key={schemaFilter.id}
            schemaFilter={schemaFilter}
            onSelect={onSelectFilterClick}
            onSelectOperation={onSelectFilterOperationClick}
            onIsOpenChange={handleIsOpenChange}
            onRemove={onRemoveFilterClick}
            onClean={onCleanFilterClick}
          />
        )
      })}
      {showHistogramFilter && (
        <Suspense fallback={null}>
          <HistogramRangeFilter dataview={dataview} onSelect={onSelectHistogramRangeFilterClick} />
        </Suspense>
      )}
      <div className={cx(styles.footer, { [styles.spaceBetween]: showApplyToAll })}>
        {showApplyToAll && (
          <Button type="secondary" onClick={() => onConfirmFilters({ applyToAll: true })}>
            {t((t) => t.common.applyToAll)}
          </Button>
        )}
        <Button onClick={() => onConfirmFilters()} testId="confirm-filters-button">
          {t((t) => t.common.confirm)}
        </Button>
      </div>
      {showDisabledFilters && (
        <p className={styles.filtersDisabled}>
          {t((t) => t.layer.filtersDisabled, {
            filters: listAsSentence(filtersDisabled.map((filter) => filter.label)) ?? '',
          })}
        </p>
      )}
      {dataview.category === DataviewCategory.Activity && (
        <UserGuideLink slug="filtering-activity-layers" className={styles.userGuideLink} />
      )}
    </Fragment>
  )
}

export default LayerFilters
