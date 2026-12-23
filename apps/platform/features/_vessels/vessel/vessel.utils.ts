import { isEqual, uniq, uniqBy } from 'es-toolkit'
import { get } from 'es-toolkit/compat'
import type { TFunction } from 'i18next'

import type {
  Dataset,
  DatasetsMigration,
  GearType,
  IdentityVessel,
  SelfReportedInfo,
  VesselInfo,
  VesselRegistryInfo,
  VesselRegistryProperty,
  VesselType,
} from '@globalfishingwatch/api-types'
import {
  API_LOGIN_REQUIRED,
  DataviewCategory,
  EndpointId,
  VesselIdentitySourceEnum,
} from '@globalfishingwatch/api-types'
import type { UrlDataviewInstance } from '@globalfishingwatch/dataviews-client'
import {
  getVesselDataviewInstanceId,
  getVesselIdFromInstanceId,
} from '@globalfishingwatch/dataviews-client'

import { PRIVATE_ICON } from 'data/map/config'
import { LEGACY_TO_LATEST_DATAVIEWS } from 'data/map/dataviews'
import { isPrivateDataset } from 'features/_map/datasets/datasets.utils'
import type { ExtendedFeatureVessel } from 'features/_map/map/map.slice'
import type { TimeRange } from 'features/_map/timebar/timebar.slice'
import type { IdField } from 'features/_user/vessel-groups/vessel-groups.slice'
import type { VesselPropertyApiSearch } from 'features/_user/vessel-groups/vessel-groups.utils'
import type { VesselLastIdentity } from 'features/_vessels/search/search.slice'
import type { ActivityEvent } from 'features/_vessels/vessel/activity/vessels-activity.selectors'
import { getVesselLatestDatasetId } from 'features/_vessels/vessel/vessel.config'
import type { IdentityVesselData, VesselDataIdentity } from 'features/_vessels/vessel/vessel.slice'
import { formatI18nDate } from 'features/i18n/i18nDate.utils'
import { getUTCDateTime } from 'utils/dates'
import { EMPTY_FIELD_PLACEHOLDER } from 'utils/info'

type VesselsParamsSupported = IdentityVessel | IdentityVesselData | ExtendedFeatureVessel
type GetVesselIdentityParams = { identityId?: string; identitySource?: VesselIdentitySourceEnum }

function getVesselCombinedSource(
  vessel: VesselsParamsSupported | null,
  { vesselId } = {} as { vesselId: string }
) {
  return vessel?.combinedSourcesInfo?.find((i) => i.vesselId === vesselId)
}

function getVesselCombinedSourceProperty(
  vessel: VesselsParamsSupported | null,
  { vesselId, property } = {} as {
    vesselId: string
    property: keyof Pick<VesselInfo, 'shiptypes' | 'geartypes'>
  }
) {
  const combinedSource = getVesselCombinedSource(vessel, { vesselId })
  const source = combinedSource?.[property]
  if (source) {
    return [...source].sort((a, b) => (a.yearTo < b.yearTo ? 1 : -1))
  }
}

const getVesselIdentitiesBySource = (
  vessel: IdentityVessel,
  { identitySource } = {} as Pick<GetVesselIdentityParams, 'identitySource'>
): VesselDataIdentity[] => {
  if (!identitySource) {
    return [] as VesselDataIdentity[]
  }
  return (vessel?.[identitySource] || []).map((identity) => {
    if (identitySource === VesselIdentitySourceEnum.Registry) {
      return {
        ...identity,
        identitySource,
        dataset: vessel.dataset,
      } as VesselDataIdentity
    }
    const combinedSourceGearTypes = getVesselCombinedSourceProperty(vessel, {
      vesselId: identity.id,
      property: 'geartypes',
    })?.map((i) => i.name as GearType)
    // Fallback with identity.geartypes as VMS data doesn't contain combinedSourceInfo
    const geartypes = combinedSourceGearTypes?.length ? combinedSourceGearTypes : identity.geartypes
    const combinedSourceShiptypes = getVesselCombinedSourceProperty(vessel, {
      vesselId: identity.id,
      property: 'shiptypes',
    })?.map((i) => i.name as VesselType)
    // Fallback with identity.shiptypes as VMS data doesn't contain combinedSourceInfo
    const shiptypes = combinedSourceShiptypes?.length ? combinedSourceShiptypes : identity.shiptypes
    return {
      ...identity,
      identitySource,
      geartypes,
      shiptypes,
      dataset: vessel.dataset,
    } as VesselDataIdentity
  })
}

export const getVesselIdentities = (
  vessel: VesselsParamsSupported,
  { identitySource } = {} as Pick<GetVesselIdentityParams, 'identitySource'>
): VesselDataIdentity[] => {
  if (!vessel) {
    return [] as VesselDataIdentity[]
  }

  const allIdentities = (vessel as IdentityVesselData).identities?.length
    ? (vessel as IdentityVesselData).identities
    : [
        ...getVesselIdentitiesBySource(vessel as IdentityVessel, {
          identitySource: VesselIdentitySourceEnum.Registry,
        }),
        ...getVesselIdentitiesBySource(vessel as IdentityVessel, {
          identitySource: VesselIdentitySourceEnum.SelfReported,
        }),
      ].sort((a, b) => (a.transmissionDateTo > b.transmissionDateTo ? -1 : 1))

  const uniqueIdentities = allIdentities.reduce((acc, current) => {
    const isDuplicate = acc.some((item) => isEqual(item, current))

    if (!isDuplicate) {
      acc.push(current)
    }

    return acc
  }, [] as VesselDataIdentity[])

  return identitySource
    ? uniqueIdentities.filter((i) => i.identitySource === identitySource)
    : uniqueIdentities
}

export function getVesselIdentityId(identity: VesselDataIdentity) {
  return identity.identitySource === VesselIdentitySourceEnum.SelfReported
    ? identity.id
    : (identity as VesselRegistryInfo).vesselInfoReference
}

export const getVesselIdentity = (
  vessel: VesselsParamsSupported,
  { identityId, identitySource } = {} as GetVesselIdentityParams
) => {
  const allIdentitiesInfo = getVesselIdentities(vessel, { identitySource })
  return (
    allIdentitiesInfo.find((i) => getVesselIdentityId(i) === identityId) || allIdentitiesInfo[0]
  )
}

export type VesselIdentityProperty =
  keyof SelfReportedInfo | keyof VesselRegistryInfo | 'owner' | 'id' | 'image'

type VesselProperty<P extends VesselIdentityProperty> = P extends 'shiptypes'
  ? VesselType[]
  : P extends 'geartypes'
    ? GearType[]
    : P extends number
      ? number
      : P extends string
        ? string
        : undefined
export function getVesselProperty<P extends VesselIdentityProperty>(
  vessel: VesselsParamsSupported | null,
  property: P,
  { identityId, identitySource } = {} as GetVesselIdentityParams
): VesselProperty<P> {
  if (!vessel) return '' as VesselProperty<P>
  const identity = identitySource
    ? getVesselIdentity(vessel, { identityId, identitySource })
    : getLatestIdentityPrioritised(vessel)
  if (property === 'owner') {
    const ssvid = getVesselProperty(vessel, 'ssvid', { identityId, identitySource })
    return uniq(
      vessel.registryOwners?.filter((owner) => owner.ssvid === ssvid)?.map(({ name }) => name) || []
    ).join(', ') as VesselProperty<P>
  }
  if (
    identitySource !== VesselIdentitySourceEnum.Registry &&
    (property === 'geartypes' || property === 'shiptypes')
  ) {
    const vesselId = getVesselProperty(vessel, 'id', {
      identityId,
      identitySource: VesselIdentitySourceEnum.SelfReported,
    })
    const combinedSourcesInfoData = getVesselCombinedSourceProperty(vessel, {
      vesselId,
      property,
    })?.filter((i) => i !== null)
    if (combinedSourcesInfoData?.length) {
      return combinedSourcesInfoData.flatMap((i) => i.name ?? []) as VesselProperty<P>
    }
  }
  return get<VesselProperty<P>>(identity, property as any)
}

export function getLatestIdentityPrioritised(vessel: VesselsParamsSupported) {
  const latestRegistryIdentity = getVesselIdentity(vessel, {
    identitySource: VesselIdentitySourceEnum.Registry,
  })
  const latestSelfReportesIdentity = getVesselIdentity(vessel, {
    identitySource: VesselIdentitySourceEnum.SelfReported,
  })
  const identity = latestSelfReportesIdentity || latestRegistryIdentity
  const identitySource = latestSelfReportesIdentity
    ? VesselIdentitySourceEnum.SelfReported
    : VesselIdentitySourceEnum.Registry
  const geartypes = getVesselProperty(vessel, 'geartypes', {
    identitySource,
    identityId: identity?.id,
  })
  const shiptypes = getVesselProperty(vessel, 'shiptypes', {
    identitySource,
    identityId: identity?.id,
  })
  return { ...identity, geartypes, shiptypes }
}

function getMatchCriteriaPrioritised(matchCriteria: IdentityVessel['matchCriteria']) {
  const registryMatchCriteria = matchCriteria?.find(
    (m) => m.source === VesselIdentitySourceEnum.Registry
  )
  if (registryMatchCriteria) {
    return registryMatchCriteria
  }
  return matchCriteria?.[0]
}

export function getBestMatchCriteriaIdentity(vessel: VesselsParamsSupported) {
  const identities = getVesselIdentities(vessel)
  const bestMatchCriteria = getMatchCriteriaPrioritised(vessel.matchCriteria)
  if (bestMatchCriteria) {
    const bestIdentityMatch = identities.find((i) => {
      const idToMatch =
        bestMatchCriteria.source === VesselIdentitySourceEnum.Registry
          ? (i as VesselRegistryInfo).vesselInfoReference
          : i.id
      return idToMatch === bestMatchCriteria.reference
    })
    if (bestIdentityMatch) {
      return bestIdentityMatch
    }
  }
}

export function getVesselId(vessel: VesselsParamsSupported | null) {
  const selfReportedId = getVesselProperty(vessel, 'id', {
    identitySource: VesselIdentitySourceEnum.SelfReported,
  })
  const identityId = getVesselProperty(vessel, 'id', {
    identitySource: VesselIdentitySourceEnum.Registry,
  })
  return selfReportedId || identityId
}

export function getRelatedIdentityVesselIds(vessel: VesselsParamsSupported): string[] {
  if (!vessel) return [] as string[]
  const vesselId = (vessel as IdentityVesselData).id || getVesselId(vessel)
  const identities = getVesselIdentities(vessel, {
    identitySource: VesselIdentitySourceEnum.SelfReported,
  })
  return identities
    .filter((i) => i.matchFields === 'SEVERAL_FIELDS' && i.id !== vesselId)
    .flatMap((i) => i.id || [])
}

type SearchIdentityResolvedParams = {
  prioritizedProperty?: IdField | VesselPropertyApiSearch
}

// Vessel transmission dates span from the earliest transmissionDateFrom
// to the latest transmissionDateTo of all the self reported identities
export function getVesselTransmissionDates(vessel: VesselsParamsSupported | null) {
  const isBefore = (date: string, than: string) =>
    getUTCDateTime(date).toMillis() < getUTCDateTime(than).toMillis()
  const identities = vessel
    ? getVesselIdentities(vessel, { identitySource: VesselIdentitySourceEnum.SelfReported })
    : []
  return identities.reduce(
    (acc, { transmissionDateFrom: from, transmissionDateTo: to }) => ({
      transmissionDateFrom:
        from && (!acc.transmissionDateFrom || isBefore(from, acc.transmissionDateFrom))
          ? from
          : acc.transmissionDateFrom,
      transmissionDateTo:
        to && (!acc.transmissionDateTo || isBefore(acc.transmissionDateTo, to))
          ? to
          : acc.transmissionDateTo,
    }),
    { transmissionDateFrom: '', transmissionDateTo: '' }
  )
}

export function getSearchIdentityResolved(
  vessel: VesselsParamsSupported,
  { prioritizedProperty } = {} as SearchIdentityResolvedParams
) {
  const vesselSelfReportedIdentities = getVesselIdentities(vessel, {
    identitySource: VesselIdentitySourceEnum.SelfReported,
  })
  let vesselData = getLatestIdentityPrioritised(vessel)
  if (vessel?.matchCriteria) {
    const bestMatchIdentity = getBestMatchCriteriaIdentity(vessel)
    if (bestMatchIdentity) {
      vesselData = bestMatchIdentity
    }
  }
  if (prioritizedProperty) {
    const identities = getVesselIdentities(vessel)
    const prioritizedIdentity =
      identities.find(
        (i) =>
          i.identitySource === VesselIdentitySourceEnum.SelfReported && get(i, prioritizedProperty)
      ) ||
      identities.find(
        (i) => i.identitySource === VesselIdentitySourceEnum.Registry && get(i, prioritizedProperty)
      )

    if (prioritizedIdentity) {
      vesselData = prioritizedIdentity
    }
  }
  const { transmissionDateFrom, transmissionDateTo } = getVesselTransmissionDates(vessel)

  const positionsCounter = vesselSelfReportedIdentities.reduce((acc, identity) => {
    return identity.positionsCounter ? acc + identity.positionsCounter : acc
  }, 0)

  return {
    ...vesselData,
    id: getVesselId(vessel),
    dataset: vessel?.dataset,
    geartypes: getVesselProperty(vessel, 'geartypes'),
    shiptypes: getVesselProperty(vessel, 'shiptypes'),
    transmissionDateFrom,
    transmissionDateTo,
    positionsCounter,
  } as VesselLastIdentity
}

function sortVesselRegistryProperties(properties: VesselRegistryProperty[]) {
  return [...properties].sort((a: any, b: any) => {
    if (a.sourceCode[0] > b.sourceCode[0]) {
      return 1
    }
    if (a.sourceCode[0] < b.sourceCode[0]) {
      return -1
    }
    return a.dateTo > b.dateTo ? -1 : 1
  })
}

export function getCurrentIdentityVessel(
  vessel: VesselsParamsSupported,
  { identityId, identitySource } = {} as GetVesselIdentityParams
) {
  const vesselData =
    getVesselIdentity(vessel, { identityId, identitySource }) || ({} as VesselDataIdentity)
  const { dataset, registryPublicAuthorizations, registryOwners } = vessel
  return {
    ...vesselData,
    // TODO:VV3 review if we could have more than one extra field
    ...(vesselData?.extraFields?.length && vesselData.extraFields[0]),
    dataset,
    shiptypes: getVesselProperty(vessel, 'shiptypes', { identityId, identitySource }),
    geartypes: getVesselProperty(vessel, 'geartypes', { identityId, identitySource }),
    combinedSourcesInfo: getVesselCombinedSource(vessel, { vesselId: vesselData?.id }),
    registryPublicAuthorizations: registryPublicAuthorizations
      ? sortVesselRegistryProperties(registryPublicAuthorizations)
      : [],
    registryOwners: registryOwners ? sortVesselRegistryProperties(registryOwners) : [],
  } as VesselLastIdentity
}

export function getVoyageTimeRange(events: ActivityEvent[]) {
  return { start: events?.[events.length - 1]?.start, end: events?.[0]?.end }
}

export function filterRegistryInfoByDateAndSSVID(
  registryInfo: VesselRegistryProperty[],
  timerange: TimeRange,
  ssvid?: string
): VesselRegistryProperty[] {
  if (!registryInfo?.length) return []
  return sortVesselRegistryProperties(
    registryInfo.filter((info) => {
      // Registry-only (unmatched) vessels have no dates: a missing date is an open bound
      let conditions = [
        !info.dateFrom || !timerange.end || info.dateFrom <= timerange.end,
        !info.dateTo || !timerange.start || info.dateTo >= timerange.start,
      ]
      if (ssvid) {
        conditions = [...conditions, info.ssvid === ssvid]
      }
      return conditions.every((c) => Boolean(c))
    })
  )
}

export const getOtherVesselNames = (vessel: VesselsParamsSupported, currentName?: string) => {
  const currentNShipname =
    currentName !== undefined ? currentName : getSearchIdentityResolved(vessel)?.nShipname
  const uniqIdentitiesByNormalisedName = uniqBy(getVesselIdentities(vessel), (i) => i.nShipname)
  const otherIdentities = uniqIdentitiesByNormalisedName.filter(
    (i) => i.nShipname && i.nShipname !== currentNShipname
  )

  return otherIdentities?.length ? otherIdentities.map((i) => i.shipname) : ([] as string[])
}

export const isFieldLoginRequired = (field: string) => {
  return typeof field === 'string' && field.toUpperCase() === API_LOGIN_REQUIRED
}

export function formatTransmissionDate(
  vesselIdentity: VesselLastIdentity,
  format: boolean = false
) {
  if (!vesselIdentity) return ''
  if (format) {
    return `${formatI18nDate(vesselIdentity.transmissionDateFrom)} - ${formatI18nDate(vesselIdentity.transmissionDateTo)}`
  }
  return `${vesselIdentity.transmissionDateFrom} - ${vesselIdentity.transmissionDateTo}`
}

export function getIdentitySourceLabel(
  registryIdentities: VesselDataIdentity[],
  selfReportedIdentities: VesselDataIdentity[],
  dataset: Dataset,
  t: TFunction
): string {
  const selfReportedIdentitiesSources = uniq(
    selfReportedIdentities.flatMap(({ sourceCode }) => sourceCode || [])
  )

  if (registryIdentities.length && selfReportedIdentities.length)
    return `${t((t) => t.vessel.infoSources.both)} (${selfReportedIdentitiesSources.join(', ')})`
  if (registryIdentities.length) return t((t) => t.vessel.infoSources.registry)
  if (selfReportedIdentities.length)
    return `${t((t) => t.vessel.infoSources.selfReported)} (${isPrivateDataset(dataset) ? `${PRIVATE_ICON} ` : ''}${selfReportedIdentitiesSources.join(', ')})`
  return EMPTY_FIELD_PLACEHOLDER
}

export function isTimerangeOutsideTransmissions(
  timerange: TimeRange | null | undefined,
  transmissionDateFrom?: string,
  transmissionDateTo?: string
) {
  if (!timerange?.start || !timerange?.end || !transmissionDateFrom || !transmissionDateTo) {
    return false
  }
  const start = getUTCDateTime(timerange.start).toMillis()
  const end = getUTCDateTime(timerange.end).toMillis()
  const from = getUTCDateTime(transmissionDateFrom).toMillis()
  const to = getUTCDateTime(transmissionDateTo).toMillis()
  return to < start || from > end
}

export function getSkylightLink({ skylightId }: { skylightId: string }): string {
  return `https://app.skylight.earth/vesseldetails/${skylightId}`
}

// Vessels pinned without config.info (ie: only { visible } in the url) take the info dataset from
// their template, which is only available in datasetsConfig. Ignoring it migrated them as activity
// layers, creating a dataview instance without the vessel id
export const getIsVesselDataviewOutdated = (
  dataview: Pick<UrlDataviewInstance, 'category' | 'config' | 'datasets' | 'datasetsConfig'>,
  deprecatedDatasets: DatasetsMigration
) => {
  const infoDatasetId =
    dataview.config?.info ||
    dataview.datasetsConfig?.find(({ endpoint }) => endpoint === EndpointId.Vessel)?.datasetId
  return (
    !!infoDatasetId &&
    dataview.category === DataviewCategory.Vessels &&
    !!getVesselLatestDatasetId(infoDatasetId, deprecatedDatasets, dataview.datasets)
  )
}

// Deprecated vessels can already have the latest id (ie: pinned with old datasets in the url),
// so the copy needs a different one to not overwrite the deprecated layer
const getLatestVesselDataviewInstanceId = (dataview: Pick<UrlDataviewInstance, 'id'>) => {
  const latestId = getVesselDataviewInstanceId(getVesselIdFromInstanceId(dataview.id))
  return latestId === dataview.id ? `${latestId}-${Date.now()}` : latestId
}

// Same as getIsDataviewMigrated for activity: the copy is found by its content, not by its id
export const getIsVesselDataviewMigrated = (
  dataview: Pick<UrlDataviewInstance, 'id'>,
  dataviewInstances: Pick<
    UrlDataviewInstance,
    'id' | 'category' | 'config' | 'datasets' | 'datasetsConfig'
  >[],
  deprecatedDatasets: DatasetsMigration
) => {
  const vesselId = getVesselIdFromInstanceId(dataview.id)
  return dataviewInstances.some(
    (instance) =>
      instance.id !== dataview.id &&
      instance.category === DataviewCategory.Vessels &&
      getVesselIdFromInstanceId(instance.id) === vesselId &&
      !getIsVesselDataviewOutdated(instance, deprecatedDatasets)
  )
}

// Same as the activity layers: the latest version is added as a new layer and the deprecated one
// is hidden, so both can be compared before removing the deprecated one
export function getLatestVesselDataviewInstances(
  dataview: UrlDataviewInstance,
  deprecatedDatasets: DatasetsMigration
): Partial<UrlDataviewInstance>[] {
  const { config, dataviewId } = dataview
  const getLatest = (datasetId: string) => deprecatedDatasets[datasetId] || datasetId
  return [
    {
      id: getLatestVesselDataviewInstanceId(dataview),
      ...(dataviewId && { dataviewId: LEGACY_TO_LATEST_DATAVIEWS[dataviewId] || dataviewId }),
      config: {
        visible: true,
        ...(config?.color && { color: config.color }),
        ...(config?.ssvid && { ssvid: config.ssvid }),
        ...(config?.relatedVesselIds?.length && { relatedVesselIds: config.relatedVesselIds }),
        ...(config?.filters && { filters: config.filters }),
        ...(config?.info && { info: getLatest(config.info) }),
        ...(config?.track && { track: getLatest(config.track) }),
        ...(config?.trackRealTime && { trackRealTime: getLatest(config.trackRealTime) }),
        ...(config?.events?.length && { events: config.events.map(getLatest) }),
      },
    },
    { id: dataview.id, config: { visible: false } },
  ]
}
