import { describe, expect, it } from 'vitest'

import type { GearType } from '@globalfishingwatch/api-types'
import { API_LOGIN_REQUIRED } from '@globalfishingwatch/api-types'

// Loaded first to break the data/map/config <-> utils/info import cycle
import 'features/_vessels/vessel/vessel.utils'

import { getVesselGearTypeCode } from './info'

describe('getVesselGearTypeCode', () => {
  it('writes raw lowercase API codes, whatever the input case or shape', () => {
    expect(getVesselGearTypeCode({ geartypes: 'DRIFTING_LONGLINES' })).toBe('drifting_longlines')
    expect(getVesselGearTypeCode({ geartypes: 'trawlers|SET_GILLNETS|trawlers' })).toBe(
      'set_gillnets|trawlers'
    )
    expect(
      getVesselGearTypeCode({ geartypes: ['TRAWLERS', 'FISHING'] as unknown as GearType[] })
    ).toBe('fishing|trawlers')
    expect(getVesselGearTypeCode({ geartypes: undefined })).toBe('')
    expect(getVesselGearTypeCode({ geartypes: API_LOGIN_REQUIRED })).toBe(API_LOGIN_REQUIRED)
  })
})
