import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useSelector } from 'react-redux'
import cx from 'classnames'
import { uniqBy } from 'es-toolkit'

import { DataviewCategory, DataviewType } from '@globalfishingwatch/api-types'
import { getDatasetConfiguration } from '@globalfishingwatch/datasets-client'
import {
  getVesselIdFromDatasetConfig,
  isHeatmapVectorsDataview,
} from '@globalfishingwatch/dataviews-client'
import type { ChoiceOption } from '@globalfishingwatch/ui-components'
import { Choice, Spinner } from '@globalfishingwatch/ui-components'

import ContentHeader from 'features/_map/content-panel/ContentHeader'
import {
  useScrollToTopOnChange,
  useSidePanel,
} from 'features/_map/content-panel/contentPanel.hooks'
import EmptyContent from 'features/_map/content-panel/EmptyContent'
import DatasetLabel from 'features/_map/datasets/DatasetLabel'
import { fetchDatasetByIdThunk, selectDatasetsStatus } from 'features/_map/datasets/datasets.slice'
import { getDatasetLabel } from 'features/_map/datasets/datasets.utils'
import { selectDataviewInstancesResolved } from 'features/_map/dataviews/selectors/dataviews.resolvers.selectors'
import {
  MIGRAMAR_ANALYSIS_INFO,
  MIGRAMAR_ANALYSIS_SUBCONTENT,
  MIGRAMAR_PLAN_INFO,
} from 'features/_map/workspace/environmental/migramar/migramar.content'
import { isMigramarDataview } from 'features/_map/workspace/environmental/migramar/migramar.hooks'
import { selectWorkspaceStatus } from 'features/_map/workspace/workspace.selectors'
import { useAppDispatch } from 'features/app/app.hooks'
import type { UserGuideSlug } from 'features/cms/user-guide.types'
import ContentMarkdown from 'features/help/markdown/ContentMarkdown'
import UserGuideLink from 'features/help/UserGuideLink'
import type { SidePanelState } from 'types'
import { AsyncReducerStatus } from 'utils/async-slice'
import { htmlSafeParse } from 'utils/html-parser'

import styles from '../ContentPanel.module.css'
import migramarStyles from 'features/_map/workspace/environmental/migramar/Migramar.module.css'

const DatasetInfoContainer = ({
  id: sidePanelId,
  subcontentId: sidePanelSubcontentId,
}: Omit<SidePanelState, 'type'>) => {
  const { t, ready: i18nReady, i18n } = useTranslation()
  const { openSidePanel } = useSidePanel()
  const dispatch = useAppDispatch()
  const scrollContainerRef = useScrollToTopOnChange<HTMLDivElement>(sidePanelId)
  const workspaceStatus = useSelector(selectWorkspaceStatus)

  const dataviews = useSelector(selectDataviewInstancesResolved)
  const datasetsStatus = useSelector(selectDatasetsStatus)
  const dataview = useMemo(
    () => dataviews.find((d) => d.id === sidePanelId),
    [dataviews, sidePanelId]
  )
  const loaded =
    workspaceStatus === AsyncReducerStatus.Finished || workspaceStatus === AsyncReducerStatus.Error
  const loading = datasetsStatus === AsyncReducerStatus.Loading

  const isHeatmapVector = dataview ? isHeatmapVectorsDataview(dataview) : false

  const options = useMemo(() => {
    if (!i18nReady || !dataview) return []
    const uniqDatasets = dataview.datasets ? uniqBy(dataview.datasets, (d) => d.id) : []
    // Vector dataviews need two datasets to render the vector layer; we only show the first one with translations
    const firstVectorDatasetIndex = isHeatmapVector
      ? uniqDatasets.findIndex((d) => getDatasetConfiguration(d)?.translate === true)
      : -1

    return uniqDatasets
      .flatMap((dataset, index) => {
        const labelString = getDatasetLabel(dataset)
        if (isHeatmapVector && index !== firstVectorDatasetIndex) return []
        if (dataview.config?.type === DataviewType.Track) {
          const datasetConfig = dataview.datasetsConfig?.find((dc) => dc.datasetId === dataset.id)
          if (!datasetConfig) return []
          if (!getVesselIdFromDatasetConfig(datasetConfig)) return []
        } else if (
          dataview.config?.datasets &&
          dataview.config.datasets.length > 0 &&
          !dataview.config.datasets.includes(dataset.id)
        ) {
          return []
        }
        return {
          id: dataset.id,
          label: <DatasetLabel dataset={dataset} />,
          labelString,
        }
      })
      .sort((a, b) => a.labelString.localeCompare(b.labelString))
  }, [dataview, isHeatmapVector, i18nReady])

  const [selectedId, setSelectedId] = useState<string | undefined>(sidePanelSubcontentId)
  const activeTab = useMemo(() => {
    const match = selectedId ? options.find((o) => o.id === selectedId) : undefined
    return match ?? options[0]
  }, [options, selectedId])

  // The SSR preload ships datasets without `description`
  const activeDataset = dataview?.datasets?.find((d) => d.id === activeTab?.id)
  const missingDescriptionId =
    activeDataset && activeDataset.description === undefined ? activeDataset.id : undefined
  const requestedDescriptionsRef = useRef(new Set<string>())
  useEffect(() => {
    if (!missingDescriptionId || requestedDescriptionsRef.current.has(missingDescriptionId)) return
    requestedDescriptionsRef.current.add(missingDescriptionId)
    dispatch(fetchDatasetByIdThunk({ id: missingDescriptionId, useApiCache: true }))
  }, [dispatch, missingDescriptionId])

  if (!dataview) {
    return loaded && !loading ? <EmptyContent /> : <Spinner size="small" />
  }

  const isSingleTab = options.length === 1

  let userGuideLink: UserGuideSlug | undefined
  if (dataview.category === DataviewCategory.Activity) {
    userGuideLink = dataview.id.includes('presence')
      ? 'activity-vessel-presence'
      : 'activity-fishing'
  } else if (dataview.category === DataviewCategory.Detections) {
    if (dataview.id.includes('viirs'))
      userGuideLink = 'night-light-detections-visible-infrared-imaging-radiometer-suite'
    else if (dataview.id.includes('sar'))
      userGuideLink = 'radar-detections-synthetic-aperture-radar'
  }

  const updateSubsectionId = (subcontentId?: string) => {
    setSelectedId(subcontentId)
    openSidePanel({ type: 'datasets', id: dataview.id, subcontentId: subcontentId })
  }

  const dataset = dataview.datasets?.find((d) => d.id === activeTab?.id)
  const migramarInfo = isMigramarDataview(dataview)
    ? (sidePanelSubcontentId === MIGRAMAR_ANALYSIS_SUBCONTENT
        ? MIGRAMAR_ANALYSIS_INFO
        : MIGRAMAR_PLAN_INFO)[i18n.language === 'es' ? 'es' : 'en']
    : undefined

  return (
    <div className={cx(styles.container)}>
      <div className={cx(styles.header)}>
        <ContentHeader
          title={
            <>
              {migramarInfo
                ? t((t) => t.analysis.migramar.title)
                : (dataset?.name ?? activeTab?.labelString) || dataview.name}{' '}
              {userGuideLink && <UserGuideLink slug={userGuideLink} />}
            </>
          }
        />
      </div>
      <div ref={scrollContainerRef} className={cx(styles.scrollContainer)}>
        {!isSingleTab && options.length > 0 && (
          <div className={styles.sourceSelector}>
            <Choice
              options={options}
              activeOption={activeTab?.id}
              onSelect={(option) => updateSubsectionId((option as ChoiceOption).id as string)}
              size="medium"
            />
          </div>
        )}
        <div className={cx(styles.content)}>
          {migramarInfo ? (
            <div className={migramarStyles.infoContent}>{htmlSafeParse(migramarInfo)}</div>
          ) : (
            <ContentMarkdown>{dataset?.description}</ContentMarkdown>
          )}
        </div>
      </div>
    </div>
  )
}

export default DatasetInfoContainer
