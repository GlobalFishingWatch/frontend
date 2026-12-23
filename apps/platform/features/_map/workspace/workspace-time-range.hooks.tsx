import { useEffect } from 'react'
import { useSelector } from 'react-redux'
import { toast } from 'react-toastify'

import { useSetTimerange } from 'features/_map/timebar/timerange.hooks'
import WorkspaceTimeRangeToast from 'features/_map/workspace/WorkspaceTimeRangeToast'

import { selectIsWorkspaceReady } from './workspace.selectors'
import { selectUrlTimeRangeAdjustment } from './workspace-time-range.selectors'

const TIME_RANGE_TOAST_ID = 'urlTimeRangeAdjusted'

export const useUrlTimeRangeAdjustedToast = () => {
  const adjustment = useSelector(selectUrlTimeRangeAdjustment)
  const isWorkspaceReady = useSelector(selectIsWorkspaceReady)
  const setTimerange = useSetTimerange()

  useEffect(() => {
    if (!isWorkspaceReady || !adjustment) {
      return
    }
    toast(<WorkspaceTimeRangeToast adjustment={adjustment} />, {
      toastId: TIME_RANGE_TOAST_ID,
      autoClose: false,
      closeButton: true,
      closeOnClick: false,
      draggable: false,
    })
    // The map already shows the adjusted dates: writes them in the url too, which the reports read.
    // The selector returns null from then on, so the toast is not shown again
    setTimerange(adjustment.adjusted)
  }, [adjustment, isWorkspaceReady, setTimerange])

  useEffect(() => () => toast.dismiss(TIME_RANGE_TOAST_ID), [])
}
