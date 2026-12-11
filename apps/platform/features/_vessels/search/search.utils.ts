import { getVesselDataviewInstanceId } from '@globalfishingwatch/dataviews-client'

import type { IdentityVesselData } from 'features/_vessels/vessel/vessel.slice'
import { getSearchIdentityResolved } from 'features/_vessels/vessel/vessel.utils'

export const getSearchVesselId = (vessel: IdentityVesselData) => `${vessel.dataset.id}-${vessel.id}`

export const isVesselInWorkspace = (
  vessel: IdentityVesselData,
  vesselDataviews: { id: string }[] | undefined
) => {
  const instanceId = getVesselDataviewInstanceId(getSearchIdentityResolved(vessel).id)
  return vesselDataviews?.some((dataview) => dataview.id === instanceId) ?? false
}
