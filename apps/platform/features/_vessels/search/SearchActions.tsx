import { Fragment } from 'react'
import { useTranslation } from 'react-i18next'
import { useSelector } from 'react-redux'
import { useRouter } from '@tanstack/react-router'
import cx from 'classnames'

import { DatasetTypes } from '@globalfishingwatch/api-types'
import {
  getRelatedDatasetByType,
  getRelatedDatasetsByType,
} from '@globalfishingwatch/datasets-client'
import { Button } from '@globalfishingwatch/ui-components'
import { DEFAULT_WORKSPACE_CATEGORY } from '@platform/config/map/workspaces'
import { ROUTE_PATHS } from '@platform/config/routes'

import { getVesselDataviewInstance } from 'features/_map/dataviews/dataviews.utils'
import { selectVesselsDataviews } from 'features/_map/dataviews/selectors/dataviews.instances.selectors'
import { selectVesselTemplateDataviews } from 'features/_map/dataviews/selectors/dataviews.static.selectors'
import { selectReadOnly } from 'features/_map/workspace/selectors/app.selectors'
import { useDataviewInstancesConnect } from 'features/_map/workspace/workspace.hook'
import {
  selectCurrentWorkspaceId,
  selectWorkspace,
} from 'features/_map/workspace/workspace.selectors'
import { NEW_VESSEL_GROUP_ID } from 'features/_user/vessel-groups/vessel-groups.hooks'
import { setVesselGroupConfirmationMode } from 'features/_user/vessel-groups/vessel-groups-modal.slice'
import VesselGroupAddButton, {
  VesselGroupAddActionButton,
} from 'features/_user/vessel-groups/VesselGroupAddButton'
import { EMPTY_SEARCH_FILTERS } from 'features/_vessels/search/search.config'
import { isVesselInWorkspace } from 'features/_vessels/search/search.utils'
import { getRelatedIdentityVesselIds } from 'features/_vessels/vessel/vessel.utils'
import { TrackCategory, trackEvent } from 'features/app/analytics.hooks'
import { useAppDispatch } from 'features/app/app.hooks'
import { useReplaceQueryParams } from 'router/routes.hook'
import { TimebarVisualisations } from 'types'

import { selectSearchOption } from './search.config.selectors'
import { cleanVesselSearchResults, selectSelectedVessels } from './search.slice'

import styles from './Search.module.css'

function SearchActions() {
  const { t } = useTranslation()
  const dispatch = useAppDispatch()
  const { replaceQueryParams } = useReplaceQueryParams()
  const router = useRouter()
  const workspaceId = useSelector(selectCurrentWorkspaceId)
  const workspace = useSelector(selectWorkspace)
  const vesselTemplateDataviews = useSelector(selectVesselTemplateDataviews)
  const { addNewDataviewInstances } = useDataviewInstancesConnect()
  const vesselsSelected = useSelector(selectSelectedVessels)
  const activeSearchOption = useSelector(selectSearchOption)
  const readOnly = useSelector(selectReadOnly)
  const vesselDataviews = useSelector(selectVesselsDataviews)
  // Pinned vessels can be selected to add them to a vessel group, but are already on the map
  const vesselsToAddToMap = vesselsSelected.filter(
    (vessel) => !isVesselInWorkspace(vessel, vesselDataviews)
  )

  const onSeeVesselsInMapClick = () => {
    const instances = vesselsToAddToMap.flatMap((vessel) => {
      const eventsRelatedDatasets = getRelatedDatasetsByType(vessel.dataset, DatasetTypes.Events)
      const eventsDatasetsId =
        eventsRelatedDatasets && eventsRelatedDatasets?.length
          ? eventsRelatedDatasets.map((d) => d.id)
          : []
      const trackDatasetId = getRelatedDatasetByType(vessel.dataset, DatasetTypes.Tracks)?.id
      const vesselDataviewInstance = getVesselDataviewInstance({
        vessel,
        datasets: {
          track: trackDatasetId,
          info: vessel.dataset.id,
          ...(eventsDatasetsId.length > 0 && { events: eventsDatasetsId }),
          relatedVesselIds: getRelatedIdentityVesselIds(vessel),
        },
        dataviewTemplates: vesselTemplateDataviews,
      })
      return vesselDataviewInstance
    })
    addNewDataviewInstances(instances)
    dispatch(cleanVesselSearchResults())
    replaceQueryParams(EMPTY_SEARCH_FILTERS)
    trackEvent({
      category: TrackCategory.SearchVessel,
      action: 'Click view on map',
      label: `${activeSearchOption} search`,
    })
    if (workspaceId) {
      const category = workspace?.category || DEFAULT_WORKSPACE_CATEGORY
      router.navigate({
        to: ROUTE_PATHS.WORKSPACE,
        params: { category, workspaceId },
        search: (prev) => ({
          ...prev,
          timebarVisualisation: TimebarVisualisations.Vessel,
        }),
      })
    } else {
      router.navigate({
        to: ROUTE_PATHS.MAP,
        search: (prev) => ({
          ...prev,
          timebarVisualisation: TimebarVisualisations.Vessel,
        }),
      })
    }
  }

  const onAddToVesselGroup = (vesselGroupId: string) => {
    dispatch(setVesselGroupConfirmationMode('saveAndSeeInWorkspace'))
    trackEvent({
      category: TrackCategory.VesselGroups,
      action:
        vesselGroupId === NEW_VESSEL_GROUP_ID
          ? 'create_new_vessel_group_from_search'
          : 'add_vessels_to_vessel_group_from_search',
      label: `${activeSearchOption} search`,
      value: `number of vessel added to group: ${vesselsSelected.length}`,
    })
  }

  const hasVesselsToAddToMap = vesselsToAddToMap.length !== 0

  return (
    <Fragment>
      {!readOnly && (
        <VesselGroupAddButton
          vessels={vesselsSelected}
          onAddToVesselGroup={onAddToVesselGroup}
          keepOpenWhileAdding
        >
          <VesselGroupAddActionButton
            className={cx(styles.footerAction, styles.vesselGroupButton)}
          />
        </VesselGroupAddButton>
      )}
      <Button
        className={styles.footerAction}
        onClick={onSeeVesselsInMapClick}
        disabled={!hasVesselsToAddToMap}
        testId="search-vessels-add-vessel"
        tooltip={!hasVesselsToAddToMap ? t((t) => t.search.selectVesselResults) : ''}
      >
        {t((t) => t.search.seeVesselsOnMap, { count: vesselsToAddToMap.length })}
      </Button>
    </Fragment>
  )
}

export default SearchActions
