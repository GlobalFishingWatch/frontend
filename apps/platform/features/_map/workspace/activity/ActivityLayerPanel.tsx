import { Fragment, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useSelector } from 'react-redux'
import cx from 'classnames'

import { DatasetTypes, DataviewCategory } from '@globalfishingwatch/api-types'
import { type UrlDataviewInstance } from '@globalfishingwatch/dataviews-client'
import type { DeckLayerAtom } from '@globalfishingwatch/deck-layer-composer'
import { useDeckLayerValue } from '@globalfishingwatch/deck-layer-composer'
import { type FourwingsLayer, POSITIONS_ID } from '@globalfishingwatch/deck-layers'
import type { ColorBarOption } from '@globalfishingwatch/ui-components'
import { IconButton } from '@globalfishingwatch/ui-components'
import { AIS_DATAVIEW_INSTANCE_ID, SAR_DATAVIEW_SLUG } from '@platform/config/map/dataviews'
import { getActivityLayerSwitchTestId } from '@platform/config/selectors/map'

import { TURNING_TIDES_DESCRIPTION_PREFIX } from 'features/_map/bigquery/turning-tides.config'
import { getDatasetTitleByDataview } from 'features/_map/datasets/datasets.utils'
import { getFiltersInDataview } from 'features/_map/dataviews/dataviews.filters'
import { useMigrateToLatestDataview } from 'features/_map/dataviews/dataviews.hooks'
import { useActivityDataviewId } from 'features/_map/map/map-layers.hooks'
import ActivityAuxiliaryLayerPanel from 'features/_map/workspace/activity/ActivityAuxiliaryLayer'
import TurningTidesTags from 'features/_map/workspace/activity/TurningTidesTags'
import DetectionSceneTag from 'features/_map/workspace/detections/DetectionSceneTag'
import {
  selectBivariateDataviews,
  selectDetectionsVisualizationMode,
  selectReadOnly,
} from 'features/_map/workspace/selectors/app.selectors'
import ExpandedContainer from 'features/_map/workspace/shared/ExpandedContainer'
import {
  getLayerMoreIcon,
  getLayerStatusIcon,
} from 'features/_map/workspace/shared/layer-status-icon.utils'
import LayerProperties from 'features/_map/workspace/shared/LayerProperties'
import MapLegend from 'features/_map/workspace/shared/MapLegend'
import { useDataviewInstancesConnect } from 'features/_map/workspace/workspace.hook'
import {
  selectIsRealTimeMode,
  selectIsTurningTidesWorkspace,
  selectIsWorkspaceOwnerOrDefault,
} from 'features/_map/workspace/workspace.selectors'
import { selectIsGFWUser } from 'features/_user/selectors/user.selectors'
import { TrackCategory, trackEvent } from 'features/app/analytics.hooks'
import { useAppDispatch } from 'features/app/app.hooks'
import Hint from 'features/hints/Hint'
import { selectHintsDismissed, setHintDismissed } from 'features/hints/hints.slice'
import { useReplaceQueryParams } from 'router/routes.hook'
import { getActivityFilters, getActivitySources, getEventLabel } from 'utils/analytics'

import DatasetSchemaField from '../shared/DatasetSchemaField'
import DatasetFilterSource from '../shared/DatasetSourceField'
import InfoButton from '../shared/InfoButton'
import LayerFilters from '../shared/LayerFilters'
import LayerSwitch from '../shared/LayerSwitch'
import OutOfTimerangeDisclaimer from '../shared/OutOfBoundsDisclaimer'
import Remove from '../shared/Remove'
import Title from '../shared/Title'

import { isDefaultActivityDataview, isDefaultDetectionsDataview } from './activity.utils'
import TurningTidesFilters from './TurningTidesFilters'

import activityStyles from './ActivitySection.module.css'
import styles from 'features/_map/workspace/shared/LayerPanel.module.css'

type LayerPanelProps = {
  isOpen: boolean
  showBorder: boolean
  dataview: UrlDataviewInstance
  onToggle?: () => void
}

const selectLayerLoaded = (layer?: DeckLayerAtom<FourwingsLayer>) => layer?.loaded
const selectLayerError = (layer?: DeckLayerAtom<FourwingsLayer>) => layer?.instance?.getError?.()

function ActivityLayerPanel({
  dataview,
  showBorder,
  isOpen,
  onToggle,
}: LayerPanelProps): React.ReactElement<any> {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const { replaceQueryParams } = useReplaceQueryParams()
  const [filterOpen, setFiltersOpen] = useState(isOpen === undefined ? false : isOpen)
  const [colorOpen, setColorOpen] = useState(false)

  const { deleteDataviewInstance, upsertDataviewInstance } = useDataviewInstancesConnect()
  const isGFWUser = useSelector(selectIsGFWUser)
  const isWorkspaceOwner = useSelector(selectIsWorkspaceOwnerOrDefault)
  const bivariateDataviews = useSelector(selectBivariateDataviews)
  const hintsDismissed = useSelector(selectHintsDismissed)
  const isTurningTidesWorkspace = useSelector(selectIsTurningTidesWorkspace)
  const isRealTimeMode = useSelector(selectIsRealTimeMode)
  const detectionsVisualizationMode = useSelector(selectDetectionsVisualizationMode)
  const readOnly = useSelector(selectReadOnly)
  const layerActive = dataview?.config?.visible ?? true
  const dataviewId = useActivityDataviewId(dataview)
  const layerLoaded = useDeckLayerValue(dataviewId, selectLayerLoaded)
  const layerError = useDeckLayerValue(dataviewId, selectLayerError)
  const {
    onMigrateDataviewClick,
    getIsDataviewMigrated,
    isLoading: isMigrating,
  } = useMigrateToLatestDataview()

  // TODO remove when final decission on stats display is taken
  // const urlTimeRange = useSelector(selectUrlTimeRange)
  // const guestUser = useSelector(selectIsGuestUser)
  // const datasetStatsFields = dataview.datasets!?.flatMap((d) =>
  //   Object.entries(d.schema || {}).flatMap(([id, schema]) =>
  //     (schema as DatasetSchemaItem).stats ? id.toUpperCase() : []
  //   )
  // )
  // const fields = datasetStatsFields?.length > 0 ? datasetStatsFields : DEFAULT_STATS_FIELDS
  // const { data: stats, isFetching } = useGetStatsByDataviewQuery(
  //   {
  //     dataview,
  //     timerange: urlTimeRange as any,
  //     fields: fields as any,
  //   },
  //   {
  //     skip: guestUser || !urlTimeRange || !layerActive,
  //   }
  // )
  // const statsValue = stats && (stats.vesselIds || stats.id)
  const disableBivariate = () => {
    replaceQueryParams({ bivariateDataviews: null })
  }

  const onSplitLayers = () => {
    if (bivariateDataviews) {
      trackEvent({
        category: TrackCategory.ActivityData,
        action: 'Click on bivariate option',
        label: getEventLabel([
          'split',
          dataview.name ?? dataview.id ?? bivariateDataviews[0],
          getActivitySources(dataview),
          ...getActivityFilters(dataview.config?.filters),
          bivariateDataviews[1],
        ]),
      })
    }
    disableBivariate()
  }

  const onLayerSwitchToggle = () => {
    if (onToggle) {
      onToggle()
    }
    disableBivariate()
  }

  const onRemoveLayerClick = () => {
    if (bivariateDataviews && bivariateDataviews.includes(dataview.id)) {
      disableBivariate()
    }
    deleteDataviewInstance(dataview.id)
  }

  const onToggleFilterOpen = () => {
    setFiltersOpen(!filterOpen)
    if (!hintsDismissed?.filterActivityLayers) {
      dispatch(setHintDismissed('filterActivityLayers'))
    }
  }

  const changeColor = (color: ColorBarOption) => {
    upsertDataviewInstance({
      id: dataview.id,
      config: {
        color: color.value,
        colorRamp: color.id,
      },
    })
    setColorOpen(false)
  }

  const onToggleColorOpen = () => {
    setColorOpen(!colorOpen)
  }

  const closeExpandedContainer = () => {
    setFiltersOpen(false)
    setColorOpen(false)
  }

  const datasetTitle = getDatasetTitleByDataview(dataview, { showPrivateIcon: false })
  const dataset = dataview.datasets?.find((d) => d.type === DatasetTypes.Fourwings)
  const isTurningTidesDataset =
    dataset?.subcategory === 'user-interactive' &&
    dataset.description?.startsWith(TURNING_TIDES_DESCRIPTION_PREFIX)
  const showTurningTidesFilters = isTurningTidesDataset && isTurningTidesWorkspace
  const showDeprecatedWarning = isWorkspaceOwner && dataview.deprecated

  const showFilters = isDefaultActivityDataview(dataview) || isDefaultDetectionsDataview(dataview)
  const { filtersAllowed } = getFiltersInDataview(dataview)
  // Every detection position has value 1, so the legend and visible values filter are meaningless.
  // Only hidden here, the config is kept so it applies again when switching back to heatmap
  const isDetectionsPositions =
    dataview.category === DataviewCategory.Detections &&
    detectionsVisualizationMode === POSITIONS_ID
  const isBivariateMain = bivariateDataviews?.[0] === dataview.id

  return (
    <div
      data-test={`activity-layer-panel-${dataview.id}`}
      className={cx(styles.LayerPanel, activityStyles.layerPanel, {
        [styles.expandedContainerOpen]: filterOpen || colorOpen,
        [styles.noBorder]: !showBorder || bivariateDataviews?.[0] === dataview.id,
        'print-hidden': !layerActive,
      })}
    >
      <Fragment>
        <div className={cx(styles.header)}>
          <LayerSwitch
            onToggle={onLayerSwitchToggle}
            active={layerActive}
            className={styles.switch}
            dataview={dataview}
            testId={getActivityLayerSwitchTestId(dataview.id)}
          />
          <Title
            title={datasetTitle}
            className={styles.name}
            classNameActive={styles.active}
            dataview={dataview}
            onToggle={onLayerSwitchToggle}
          />
          <div
            className={cx(
              'print-hidden',
              styles.actions,
              { [styles.active]: layerActive },
              styles.hideUntilHovered
            )}
          >
            {layerActive && (
              <LayerProperties
                dataview={dataview}
                open={colorOpen}
                onColorClick={changeColor}
                onToggleClick={onToggleColorOpen}
                onClickOutside={closeExpandedContainer}
                colorType="fill"
              />
            )}
            {layerActive && showFilters && (
              <ExpandedContainer
                onClickOutside={closeExpandedContainer}
                visible={filterOpen}
                component={
                  <Fragment>
                    {showTurningTidesFilters && (
                      <TurningTidesFilters
                        dataview={dataview}
                        onConfirmCallback={onToggleFilterOpen}
                      />
                    )}
                    <LayerFilters dataview={dataview} onConfirmCallback={onToggleFilterOpen} />
                  </Fragment>
                }
              >
                <div className={styles.filterButtonWrapper}>
                  <IconButton
                    testId={`activity-layer-panel-btn-filter-${dataview.id}`}
                    icon={filterOpen ? 'filter-on' : 'filter-off'}
                    size="small"
                    onClick={onToggleFilterOpen}
                    tooltip={
                      filterOpen ? t((t) => t.layer.filterClose) : t((t) => t.layer.filterOpen)
                    }
                    tooltipPlacement="top"
                  />
                </div>
              </ExpandedContainer>
            )}
            <InfoButton
              dataview={dataview}
              // Workaround to always show the auxiliar dataset too
              showAllDatasets={dataview.dataviewId === SAR_DATAVIEW_SLUG}
            />
            {!readOnly && (
              <Remove
                onClick={onRemoveLayerClick}
                loading={layerActive && !layerLoaded}
                testId={`activity-layer-panel-remove-${dataview.id}`}
              />
            )}
            {!readOnly && layerActive && (layerError || showDeprecatedWarning) && (
              <IconButton
                {...getLayerStatusIcon({ deprecated: showDeprecatedWarning, error: !!layerError })}
                loading={showDeprecatedWarning && isMigrating}
                disabled={showDeprecatedWarning && isMigrating}
                onClick={showDeprecatedWarning ? () => onMigrateDataviewClick(dataview) : undefined}
                tooltip={
                  showDeprecatedWarning
                    ? getIsDataviewMigrated(dataview)
                      ? t((t) => t.workspace.deprecatedActivityLayerMigrated)
                      : t((t) => t.workspace.deprecatedActivityLayer)
                    : isGFWUser
                      ? `${t((t) => t.errors.layerLoading)} (${layerError})`
                      : t((t) => t.errors.layerLoading)
                }
                size="small"
              />
            )}
          </div>
          {dataview.id === AIS_DATAVIEW_INSTANCE_ID && (
            <Hint id="filterActivityLayers" className={styles.helpHint} />
          )}
          <IconButton
            {...getLayerMoreIcon({
              layerActive,
              deprecated: showDeprecatedWarning,
              error: !!layerError,
            })}
            loading={!showDeprecatedWarning && layerActive && !layerLoaded}
            className={cx('print-hidden', styles.shownUntilHovered)}
            size="small"
          />
        </div>
        {layerActive && (
          <div className={styles.properties}>
            {/* TODO remove when final decission on stats display is taken
              {stats && (
                <div
                  className={cx(
                    activityStyles.stats,
                    {
                      [activityStyles.statsLoading]: isFetching,
                    },
                    'print-hidden'
                  )}
                >
                  <Tooltip
                    content={
                      stats.type === 'vessels'
                        ? t(
                            'layer.statsHelp'                          )
                        : t(
                            'layer.statsHelpDetection'                          )
                    }
                  >
                    <div className={activityStyles.help}>
                      {statsValue && statsValue > 0 ? (
                        <span>
                          <I18nNumber number={statsValue} />{' '}
                          {stats.type === 'vessels'
                            ? t((t) => t.common.vessel, {
                                count: statsValue,
                                }).toLocaleLowerCase()
                            : t((t) => t.common.detection, {
                                count: statsValue,
                                }).toLocaleLowerCase()}
                        </span>
                      ) : stats.type === 'vessels' ? (
                        t((t) => t.workspace.noVesselInFilters)
                      ) : (
                        t((t) => t.workspace.noDetectionInFilters)
                      )}
                      {stats.type === 'vessels' &&
                        stats.flags > 0 &&
                        (!dataview.config?.filters?.flag ||
                          dataview.config?.filterOperators?.flag === EXCLUDE_FILTER_ID ||
                          dataview.config?.filters?.flag.length > 1) && (
                          <Fragment>
                            <span> {t((t) => t.common.from)} </span>
                            <span>
                              <I18nNumber number={stats.flags} />{' '}
                              {t((t) => t.layer.flagState, {
                                count: stats.flags,
                                }).toLocaleLowerCase()}
                            </span>
                          </Fragment>
                        )}{' '}
                      {t((t) => t.analysis.globally)}
                    </div>
                  </Tooltip>
                </div>
              )} */}
            <div className={styles.filters}>
              <div className={styles.filters}>
                {!isRealTimeMode && <OutOfTimerangeDisclaimer dataview={dataview} />}
                {dataview.category === DataviewCategory.Activity && (
                  <DatasetFilterSource dataview={dataview} />
                )}
                {filtersAllowed.map(({ id, label }) => (
                  <DatasetSchemaField key={id} dataview={dataview} field={id} label={label} />
                ))}
                {!isDetectionsPositions &&
                  (dataview.config?.minVisibleValue !== undefined ||
                    dataview.config?.maxVisibleValue !== undefined) && (
                    <DatasetSchemaField
                      key="visibleValues"
                      dataview={dataview}
                      field="visibleValues"
                      label={t((t) => t.common.visibleValues)}
                    />
                  )}
                {showTurningTidesFilters && <TurningTidesTags dataview={dataview} />}
                <DetectionSceneTag dataview={dataview} />
              </div>
            </div>
            {(!isDetectionsPositions || isBivariateMain) && (
              <div className={activityStyles.legendContainer}>
                {!isDetectionsPositions && (
                  <div className={activityStyles.legend}>
                    <MapLegend
                      dataview={dataview}
                      showPlaceholder={!bivariateDataviews?.includes(dataview.id)}
                      brushClassName={styles.brushIdle}
                    />
                  </div>
                )}
                {isBivariateMain && (
                  <IconButton
                    size="medium"
                    type="border"
                    icon="split"
                    tooltip={t((t) => t.layer.toggleCombinationMode.split)}
                    tooltipPlacement="left"
                    className={cx(activityStyles.bivariateSplit, 'print-hidden')}
                    onClick={onSplitLayers}
                  />
                )}
              </div>
            )}
          </div>
        )}
        {layerActive && <ActivityAuxiliaryLayerPanel dataview={dataview} />}
      </Fragment>
    </div>
  )
}

export default ActivityLayerPanel
