import { Fragment, useCallback, useEffect } from 'react'
import { useSelector } from 'react-redux'
import { DndContext } from '@dnd-kit/core'
import { restrictToVerticalAxis } from '@dnd-kit/modifiers'
import { arrayMove } from '@dnd-kit/sortable'

import { Spinner } from '@globalfishingwatch/ui-components'
import { WORKSPACE_LOADING_TESTID } from '@platform/config/selectors/workspace'

import { selectDataviewInstancesMergedOrdered } from 'features/_map/dataviews/selectors/dataviews.resolvers.selectors'
import DetectionsSection from 'features/_map/workspace/detections/DetectionsSection'
import { useHideLegacyActivityCategoryDataviews } from 'features/_map/workspace/legacy-activity-category.hook'
import { selectReadOnly } from 'features/_map/workspace/selectors/app.selectors'
import UserSection from 'features/_map/workspace/user/UserSection/UserSection'
import {
  selectIsWorkspacePasswordRequired,
  selectTimeMode,
  selectWorkspace,
  selectWorkspaceStatus,
} from 'features/_map/workspace/workspace.selectors'
import { isPrivateWorkspaceNotAllowed } from 'features/_map/workspace/workspace.utils'
import { useMigrateWorkspaceToast } from 'features/_map/workspace/workspace-migration.hooks'
import { useReadOnlyWorkspaceToast } from 'features/_map/workspace/workspace-read-only.hooks'
import { useUrlTimeRangeAdjustedToast } from 'features/_map/workspace/workspace-time-range.hooks'
import { selectUrlTimeRangeFix } from 'features/_map/workspace/workspace-time-range.selectors'
import WorkspaceError from 'features/_map/workspace/WorkspaceError'
import WorkspaceLinkError from 'features/_map/workspace/WorkspaceLinkError'
import WorkspacePassword from 'features/_map/workspace/WorkspacePassword'
import WorkspaceTimeRangeError from 'features/_map/workspace/WorkspaceTimeRangeError'
import WorkspaceTitle from 'features/_map/workspace/WorkspaceTitle'
import { useUserExpiredToast } from 'features/_user/user-expired.hooks'
import { selectWorkspaceVessselGroupsIds } from 'features/_user/vessel-groups/vessel-groups.selectors'
import {
  fetchWorkspaceVesselGroupsThunk,
  selectWorkspaceVesselGroupsStatus,
} from 'features/_user/vessel-groups/vessel-groups.slice'
import { useAppDispatch } from 'features/app/app.hooks'
import { useFetchDataviewResources } from 'features/data/resources/resources.hooks'
import { useReplaceQueryParams } from 'router/routes.hook'
import { selectLinkErrors } from 'router/routes.selectors'
import { AsyncReducerStatus } from 'utils/async-slice'

import ActivitySection from './activity/ActivitySection'
import ContextAreaSection from './context-areas/ContextAreaSection'
import EnvironmentalSection from './environmental/EnvironmentalSection'
import EventsSection from './events/EventsSection'
import VesselGroupSection from './vessel-groups/VesselGroupsSection'
import VesselsSection from './vessels/VesselsSection'

import styles from './Workspace.module.css'

function Workspace() {
  useHideLegacyActivityCategoryDataviews()
  useUserExpiredToast()
  useMigrateWorkspaceToast()
  useReadOnlyWorkspaceToast()
  useUrlTimeRangeAdjustedToast()
  const dispatch = useAppDispatch()
  const { replaceQueryParams } = useReplaceQueryParams()
  const isWorkspacePasswordRequired = useSelector(selectIsWorkspacePasswordRequired)
  const workspace = useSelector(selectWorkspace)
  const timeMode = useSelector(selectTimeMode)
  const dataviews = useSelector(selectDataviewInstancesMergedOrdered)
  const workspaceStatus = useSelector(selectWorkspaceStatus)
  const workspaceVesselGroupsStatus = useSelector(selectWorkspaceVesselGroupsStatus)
  const workspaceVesselGroupsIds = useSelector(selectWorkspaceVessselGroupsIds)
  const readOnly = useSelector(selectReadOnly)
  const linkErrors = useSelector(selectLinkErrors)
  const urlTimeRangeFix = useSelector(selectUrlTimeRangeFix)

  useFetchDataviewResources()

  const workspaceVesselGroupsIdsHash = workspaceVesselGroupsIds.join(',')
  useEffect(() => {
    if (workspaceVesselGroupsIds.length) {
      dispatch(fetchWorkspaceVesselGroupsThunk(workspaceVesselGroupsIds))
    }
    // eslint-disable-next-line @eslint-react/exhaustive-deps
  }, [workspaceVesselGroupsIdsHash, dispatch])

  const handleDragEnd = useCallback(
    (event: any) => {
      const { active, over } = event
      if (active && over && active.id !== over.id) {
        const oldIndex = dataviews.findIndex((d) => d.id === active.id)
        const newIndex = dataviews.findIndex((d) => d.id === over.id)
        const dataviewInstancesId = arrayMove(dataviews, oldIndex, newIndex).map((d) => d.id)
        replaceQueryParams({ dataviewInstancesOrder: dataviewInstancesId })
      }
    },
    [dataviews, replaceQueryParams]
  )

  if (
    workspaceStatus === AsyncReducerStatus.Idle ||
    workspaceStatus === AsyncReducerStatus.Loading
  ) {
    return (
      <div className={styles.placeholder} data-testid={WORKSPACE_LOADING_TESTID}>
        <Spinner />
      </div>
    )
  }

  if (isWorkspacePasswordRequired) {
    return <WorkspacePassword />
  }

  if (
    isPrivateWorkspaceNotAllowed(workspace) ||
    workspaceStatus === AsyncReducerStatus.Error ||
    workspaceVesselGroupsStatus === AsyncReducerStatus.Error
  ) {
    return <WorkspaceError />
  }

  if (linkErrors?.length) {
    return <WorkspaceLinkError errors={linkErrors} />
  }

  if (urlTimeRangeFix) {
    return <WorkspaceTimeRangeError fix={urlTimeRangeFix} />
  }

  return (
    <DndContext onDragEnd={handleDragEnd} modifiers={[restrictToVerticalAxis]}>
      <WorkspaceTitle />
      <Fragment>
        <ActivitySection />
        {timeMode === 'historical' && <DetectionsSection />}
        <EventsSection />
        <VesselsSection />
        {timeMode === 'historical' && <VesselGroupSection />}
        {timeMode === 'historical' && <EnvironmentalSection />}
        <ContextAreaSection />
        <UserSection />
      </Fragment>
    </DndContext>
  )
}

export default Workspace
