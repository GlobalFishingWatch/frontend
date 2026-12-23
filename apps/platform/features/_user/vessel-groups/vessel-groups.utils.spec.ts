import { describe, expect, it } from 'vitest'

import { VesselIdentitySourceEnum } from '@globalfishingwatch/api-types'

import type { IdentityVesselData } from 'features/_vessels/vessel/vessel.slice'

import type { VesselGroupVesselIdentity } from './vessel-groups.types'
import { getVesselGroupVesselsWithRelated, parseVesselGroupVessels } from './vessel-groups.utils'

const DATASET = 'public-global-vessel-identity:v4.0'

const VESSEL = {
  id: 'main',
  datasetId: DATASET,
  identities: [
    { id: 'main', identitySource: VesselIdentitySourceEnum.SelfReported },
    { id: 'related', identitySource: VesselIdentitySourceEnum.SelfReported },
    { id: 'registry', identitySource: VesselIdentitySourceEnum.Registry },
  ],
} as unknown as IdentityVesselData

describe('getVesselGroupVesselsWithRelated', () => {
  it('adds every self reported identity linked to the main one', () => {
    const vessels = getVesselGroupVesselsWithRelated(parseVesselGroupVessels([VESSEL]))
    expect(
      vessels.map(({ vesselId, relationId, dataset }) => ({ vesselId, relationId, dataset }))
    ).toEqual([
      { vesselId: 'main', relationId: 'main', dataset: DATASET },
      { vesselId: 'related', relationId: 'main', dataset: DATASET },
    ])
  })

  it('keeps the vessels without identity information', () => {
    const vessel: VesselGroupVesselIdentity = { vesselId: 'a', dataset: DATASET, relationId: 'a' }
    expect(getVesselGroupVesselsWithRelated([vessel])).toEqual([vessel])
  })
})
