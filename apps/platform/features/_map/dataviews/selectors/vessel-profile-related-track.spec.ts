import { describe, expect, it } from 'vitest'

import { VesselIdentitySourceEnum } from '@globalfishingwatch/api-types'
import type { UrlDataviewInstance } from '@globalfishingwatch/dataviews-client'
import { getVesselDataviewInstanceId } from '@globalfishingwatch/dataviews-client'

import { selectVesselProfileDataviewInstancesInjected } from './dataviews.injected.selectors'
import {
  findVesselProfileDataviewInstance,
  selectActiveTrackDataviews,
} from './dataviews.instances.selectors'

const INFO = 'public-global-vessel-identity:v4.0'
const A = '5f4926deb-bc8d-a725-ec00-727cb71d7b20'
const B = '6f24dd5d7-7cc0-260a-7293-8fd5edf711e1'

const trackA: UrlDataviewInstance = {
  id: getVesselDataviewInstanceId(A),
  config: { info: INFO, relatedVesselIds: [B], visible: true },
}
const trackB: UrlDataviewInstance = {
  id: getVesselDataviewInstanceId(B),
  config: { info: INFO, relatedVesselIds: [A], visible: true },
}

const vesselB = {
  id: B,
  dataset: { id: INFO },
  info: INFO,
  track: 'public-global-all-tracks:v4.0',
  identities: [B, A].map((id) => ({
    id,
    identitySource: VesselIdentitySourceEnum.SelfReported,
    matchFields: 'SEVERAL_FIELDS',
  })),
}

const getInjectedIds = (instances: UrlDataviewInstance[], includeRelatedIdentities = true) =>
  (selectVesselProfileDataviewInstancesInjected.resultFunc as any)(
    instances,
    [],
    true,
    false,
    undefined,
    B,
    vesselB,
    [],
    includeRelatedIdentities
  ).map(({ id }: UrlDataviewInstance) => id)

describe('profile of a vessel that is a related identity of a track on the map', () => {
  it('does not inject a second track', () => {
    expect(getInjectedIds([trackA])).toEqual([])
  })

  it('injects its track when no other track has the vessel', () => {
    expect(getInjectedIds([])).toEqual([trackB.id])
    expect(getInjectedIds([{ ...trackA, config: { info: INFO } }])).toEqual([trackB.id])
  })

  it('injects its track when the other one is deleted or from another dataset', () => {
    expect(getInjectedIds([{ ...trackA, deleted: true }])).toEqual([trackB.id])
    expect(
      getInjectedIds([{ ...trackA, config: { ...trackA.config, info: 'private-vessels:v4.0' } }])
    ).toEqual([trackB.id])
  })

  it('injects its track when related identities are excluded', () => {
    expect(getInjectedIds([trackA], false)).toEqual([trackB.id])
  })

  it('uses the track on the map as the one of the profile, its own one first', () => {
    expect(findVesselProfileDataviewInstance([trackA], B, INFO)).toBe(trackA)
    expect(findVesselProfileDataviewInstance([trackA, trackB], B, INFO)).toBe(trackB)
  })

  it('keeps that track active in the timebar', () => {
    const active = (selectActiveTrackDataviews.resultFunc as any)([trackA], true, B, trackA)
    expect(active).toEqual([trackA])
  })
})
