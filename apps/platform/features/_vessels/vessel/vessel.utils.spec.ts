import { describe, expect, it } from 'vitest'

import type { IdentityVessel } from '@globalfishingwatch/api-types'
import {
  DataviewCategory,
  EndpointId,
  VesselIdentitySourceEnum,
} from '@globalfishingwatch/api-types'
import type { UrlDataviewInstance } from '@globalfishingwatch/dataviews-client'
import {
  getVesselDataviewInstanceId,
  getVesselIdFromInstanceId,
} from '@globalfishingwatch/dataviews-client'

import {
  getIsVesselDataviewMigrated,
  getIsVesselDataviewOutdated,
  getLatestVesselDataviewInstances,
  getVesselTransmissionDates,
  isTimerangeOutsideTransmissions,
} from './vessel.utils'

const vessel = {
  dataset: 'public-global-vessel-identity:v4.0',
  [VesselIdentitySourceEnum.SelfReported]: [
    { id: 'a', transmissionDateFrom: '2018-05-01', transmissionDateTo: '2019-03-01' },
    { id: 'b', transmissionDateFrom: '2016-01-01', transmissionDateTo: '2017-06-01' },
  ],
  [VesselIdentitySourceEnum.Registry]: [
    {
      vesselInfoReference: 'c',
      transmissionDateFrom: '2010-01-01',
      transmissionDateTo: '2022-11-01',
    },
  ],
} as unknown as IdentityVessel

describe('getVesselTransmissionDates', () => {
  it('spans the earliest and latest dates of the self reported identities, ignoring registry', () => {
    expect(getVesselTransmissionDates(vessel)).toEqual({
      transmissionDateFrom: '2016-01-01',
      transmissionDateTo: '2019-03-01',
    })
  })

  it('returns empty dates without a vessel', () => {
    expect(getVesselTransmissionDates(null)).toEqual({
      transmissionDateFrom: '',
      transmissionDateTo: '',
    })
  })
})

describe('isTimerangeOutsideTransmissions', () => {
  const { transmissionDateFrom, transmissionDateTo } = getVesselTransmissionDates(vessel)
  const check = (start: string, end: string) =>
    isTimerangeOutsideTransmissions({ start, end }, transmissionDateFrom, transmissionDateTo)

  it('is false when the timerange overlaps the transmissions', () => {
    expect(check('2015-01-01', '2016-06-01')).toBe(false)
    expect(check('2019-01-01', '2019-02-01')).toBe(false)
    expect(check('2019-02-01', '2024-01-01')).toBe(false)
  })

  it('is true when the timerange is fully before or after the transmissions', () => {
    expect(check('2010-01-01', '2015-12-31')).toBe(true)
    expect(check('2019-04-01', '2024-01-01')).toBe(true)
  })

  it('is false when dates are missing', () => {
    expect(isTimerangeOutsideTransmissions(null, transmissionDateFrom, transmissionDateTo)).toBe(
      false
    )
    expect(
      isTimerangeOutsideTransmissions({ start: '2023-01-01', end: '2024-01-01' }, '', '')
    ).toBe(false)
  })
})

describe('vessel dataview migration without config.info', () => {
  const OLD_INFO = 'public-global-vessel-identity:v4.0'
  const LATEST_INFO = 'public-global-vessel-identity:v5.0'
  const deprecatedDatasets = { [OLD_INFO]: LATEST_INFO }
  const getDataview = (vesselId: string, version: string, datasetId: string) =>
    ({
      id: getVesselDataviewInstanceId(vesselId, version),
      dataviewId: 'fishing-map-vessel-track-v-4',
      category: DataviewCategory.Vessels,
      config: { visible: false },
      datasetsConfig: [{ endpoint: EndpointId.Vessel, datasetId, params: [] }],
    }) as UrlDataviewInstance
  const outdated = getDataview('f904c1e60-0b19', 'v4.0', OLD_INFO)

  it('detects the outdated info dataset from datasetsConfig', () => {
    expect(getIsVesselDataviewOutdated(outdated, deprecatedDatasets)).toBe(true)
    const latest = getDataview('f904c1e60-0b19', 'v5.0', LATEST_INFO)
    expect(getIsVesselDataviewOutdated(latest, deprecatedDatasets)).toBe(false)
  })

  it('keeps the vessel id in the latest copy', () => {
    const [copy] = getLatestVesselDataviewInstances(outdated, deprecatedDatasets)
    expect(getVesselIdFromInstanceId(copy.id)).toBe('f904c1e60-0b19')
    expect(copy.dataviewId).not.toBe(outdated.dataviewId)
  })

  it('is only migrated by a latest copy of the same vessel', () => {
    const sameVessel = getDataview('f904c1e60-0b19', 'v5.0', LATEST_INFO)
    const otherVessel = getDataview('a1b2c3d4e-5f60', 'v5.0', LATEST_INFO)
    const otherOutdated = { ...outdated, id: `${outdated.id}-1` }
    const isMigrated = (instances: UrlDataviewInstance[]) =>
      getIsVesselDataviewMigrated(outdated, instances, deprecatedDatasets)
    expect(isMigrated([outdated, sameVessel])).toBe(true)
    expect(isMigrated([outdated, otherVessel])).toBe(false)
    expect(isMigrated([outdated, otherOutdated])).toBe(false)
  })
})
