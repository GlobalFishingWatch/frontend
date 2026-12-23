import { createSelector } from '@reduxjs/toolkit'

import { DEFAULT_TIME_RANGE } from 'data/map/config'
import { selectAvailableEnd, selectAvailableStart } from 'features/_map/timebar/timebar.selectors'
import {
  getUrlTimeRangeAdjustment,
  getUrlTimeRangeFix,
} from 'features/_map/timebar/timerange-url.utils'
import {
  selectIsWorkspaceLocation,
  selectOpenedTimeRange,
  selectUrlEndQuery,
  selectUrlStartQuery,
} from 'router/routes.selectors'

import { selectIsRealTimeMode, selectWorkspaceTimeRange } from './workspace.selectors'

/**
 * The range to offer when the dates in the link the app was opened with can't be shown.
 * Only for the routes with the workspace panel: the others have no place to fix it.
 */
export const selectUrlTimeRangeFix = createSelector(
  [
    selectIsWorkspaceLocation,
    selectIsRealTimeMode,
    selectOpenedTimeRange,
    selectUrlStartQuery,
    selectUrlEndQuery,
    selectAvailableStart,
    selectAvailableEnd,
    selectWorkspaceTimeRange,
  ],
  (
    isWorkspaceLocation,
    isRealTimeMode,
    opened,
    start,
    end,
    availableStart,
    availableEnd,
    workspaceTimeRange
  ) => {
    // Real time keeps the exact timestamps of the latest update
    if (!isWorkspaceLocation || isRealTimeMode) return null
    // In-app changes can go past the available data, e.g. fitting a vessel: only the link is checked
    if (start !== opened?.start || end !== opened?.end) return null
    return getUrlTimeRangeFix({
      start,
      end,
      available: { start: availableStart, end: availableEnd },
      fallback: {
        start: workspaceTimeRange.start || DEFAULT_TIME_RANGE.start,
        end: workspaceTimeRange.end || DEFAULT_TIME_RANGE.end,
      },
    })
  }
)

/** The change to explain when the dates in the link are aligned to full months or years */
export const selectUrlTimeRangeAdjustment = createSelector(
  [
    selectIsWorkspaceLocation,
    selectIsRealTimeMode,
    selectOpenedTimeRange,
    selectUrlStartQuery,
    selectUrlEndQuery,
    selectUrlTimeRangeFix,
  ],
  (isWorkspaceLocation, isRealTimeMode, opened, start, end, fix) => {
    if (!isWorkspaceLocation || isRealTimeMode || fix) {
      return null
    }
    if (start !== opened?.start || end !== opened?.end) {
      return null
    }
    return getUrlTimeRangeAdjustment(start, end)
  }
)
