import { useMemo } from 'react'
import { useSelector } from 'react-redux'
import { extent } from 'simple-statistics'

import type { VesselLayer } from '@globalfishingwatch/deck-layers'
import { generateVesselGraphSteps } from '@globalfishingwatch/deck-layers'
import type { VesselTrackGraphExtent } from '@globalfishingwatch/deck-loaders'
import { getVesselGraphExtentClamped } from '@globalfishingwatch/deck-loaders'

import { useVesselTracksLayers } from 'features/_map/timebar/timebar-vessel.hooks'
import { selectTimebarGraph } from 'features/_map/workspace/selectors/app.timebar.selectors'

export const useTimebarTracksGraphExtent = () => {
  const vesselsTimebarGraph = useSelector(selectTimebarGraph)
  const vessels = useVesselTracksLayers()
  const areAllVesselsLoaded = vessels.every((vessel) => vessel.loaded)
  const vesselsHash = vessels
    .map(
      (v) =>
        `${v.id}:${v.loaded}:${(v.instance as VesselLayer)?.getVesselTracksLayersLoaded?.() || ''}`
    )
    .join()

  return useMemo(() => {
    if (vesselsTimebarGraph === 'none' || !vessels?.length || !areAllVesselsLoaded) {
      return
    }
    const vesselExtents = vessels.flatMap((v) =>
      (v.instance as VesselLayer).getVesselTrackGraphExtent(vesselsTimebarGraph)
    )
    if (!vesselExtents.length) {
      return
    }
    return getVesselGraphExtentClamped(
      extent(vesselExtents),
      vesselsTimebarGraph
    ) as VesselTrackGraphExtent
    // eslint-disable-next-line @eslint-react/exhaustive-deps
  }, [areAllVesselsLoaded, vesselsHash, vesselsTimebarGraph])
}

export const useTimebarTracksGraphSteps = () => {
  const extent = useTimebarTracksGraphExtent()
  const vesselsTimebarGraph = useSelector(selectTimebarGraph)
  return useMemo(() => {
    if (
      !extent?.length ||
      (vesselsTimebarGraph !== 'speed' && vesselsTimebarGraph !== 'elevation')
    ) {
      return []
    }
    return generateVesselGraphSteps(extent, vesselsTimebarGraph)
  }, [extent, vesselsTimebarGraph])
}
