import { groupBy, uniq, uniqBy } from 'es-toolkit'

import type {
  Dataset,
  DatasetTypes,
  IdentityVessel,
  VesselGroup,
  VesselGroupVessel,
} from '@globalfishingwatch/api-types'
import { SelfReportedSource, VesselIdentitySourceEnum } from '@globalfishingwatch/api-types'
import {
  resolveVesselPropertyColumn,
  type VesselPropertyGuessColumn,
} from '@globalfishingwatch/data-transforms/schema'
import { getRelatedDatasetByType } from '@globalfishingwatch/datasets-client'
import type { SelectOption } from '@globalfishingwatch/ui-components'

import { PRIVATE_ICON, PUBLIC_SUFIX } from 'data/map/config'
import type { IdentityVesselData } from 'features/_vessels/vessel/vessel.slice'
import {
  getVesselId,
  getVesselIdentities,
  getVesselProperty,
} from 'features/_vessels/vessel/vessel.utils'

import {
  ID_COLUMNS_OPTIONS,
  ID_FIELD_SEARCH_CANDIDATES,
  VESSEL_GROUPS_REPORT_RELEASE_DATE,
  VMS_PROPERTY_PREFIX,
} from './vessel-groups.config'
import type { IdField } from './vessel-groups.slice'
import type { AddVesselGroupVessel, VesselGroupVesselIdentity } from './vessel-groups.types'

export const getVesselGroupLabel = (vesselGroup: VesselGroup) => {
  const isPrivate = !vesselGroup.id.endsWith(`-${PUBLIC_SUFIX}`)
  return `${isPrivate ? `${PRIVATE_ICON} ` : ''}${vesselGroup.name}`
}

const ID_FIELD_API_SEARCH_RENAMES = {
  vesselId: 'id',
  mmsi: 'ssvid',
} as const

export type VesselPropertyApiSearch =
  | Exclude<VesselPropertyGuessColumn | IdField, keyof typeof ID_FIELD_API_SEARCH_RENAMES>
  | (typeof ID_FIELD_API_SEARCH_RENAMES)[keyof typeof ID_FIELD_API_SEARCH_RENAMES]

export const vesselPropertyToApiSearch = (
  col: VesselPropertyGuessColumn | IdField
): VesselPropertyApiSearch => {
  if (col === 'vesselId' || col === 'mmsi') {
    return ID_FIELD_API_SEARCH_RENAMES[col]
  }
  return col
}

const isIdFieldSupportedByDataset = (filterIds: Set<string>, id: IdField) => {
  const property = vesselPropertyToApiSearch(id)
  return (
    filterIds.has(id) ||
    filterIds.has(property) ||
    filterIds.has(`${VMS_PROPERTY_PREFIX}${property}`)
  )
}

// Only offer the id fields that EVERY selected source dataset supports filtering by
export const getDatasetsIdFieldOptions = (datasets: Dataset[]): SelectOption<IdField, string>[] => {
  const datasetsFilterIds = datasets.map(
    (dataset) =>
      new Set(
        (dataset.filters?.vessels || []).flatMap((filter) => (filter.enabled ? filter.id : []))
      )
  )
  const options = ID_FIELD_SEARCH_CANDIDATES.flatMap((id) => {
    const isSupported =
      datasetsFilterIds.length > 0 &&
      datasetsFilterIds.every((filterIds) => isIdFieldSupportedByDataset(filterIds, id))
    return isSupported ? [{ id, label: id.toUpperCase() }] : []
  })
  return options.length ? options : ID_COLUMNS_OPTIONS
}

export const normaliseCsvColumns = (columns: string[] | null): VesselPropertyApiSearch[] => {
  if (!columns) return []
  return columns.flatMap((column) => {
    const resolved = resolveVesselPropertyColumn(column)
    return resolved ? [vesselPropertyToApiSearch(resolved)] : []
  })
}

export const isOutdatedVesselGroup = (vesselGroup: VesselGroup) => {
  return (
    vesselGroup?.updatedAt !== undefined &&
    vesselGroup?.updatedAt < VESSEL_GROUPS_REPORT_RELEASE_DATE
  )
}

export const getVesselGroupVesselsCount = (vesselGroup: VesselGroup) => {
  if (vesselGroup.vesselsSummary?.distinctRelationIds != null) {
    return vesselGroup.vesselsSummary.distinctRelationIds
  }
  return uniq((vesselGroup.vessels || []).map((v) => v.relationId || v.vesselId)).filter(Boolean)
    .length
}

export const removeDuplicatedVesselGroupvessels = (vessels: VesselGroupVesselIdentity[]) => {
  return uniqBy(vessels, (vessel) => [vessel.vesselId, vessel.dataset].join(','))
}
export const removeVesselGroupvesselIdentity = (vessels: VesselGroupVesselIdentity[]) => {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  return vessels.map(({ identity, ...vessel }) => vessel)
}
export const prepareVesselGroupVesselsUpdate = (vessels: VesselGroupVesselIdentity[]) => {
  return removeDuplicatedVesselGroupvessels(removeVesselGroupvesselIdentity(vessels))
}

export const getVesselGroupUniqVessels = (
  vessels: VesselGroupVesselIdentity[] | null,
  { allIdentities = false } = {}
): VesselGroupVesselIdentity[] => {
  if (!vessels) {
    return []
  }
  return uniqBy(
    vessels.flatMap((vessel) => {
      const identities = getVesselIdentities(vessel.identity!, {
        identitySource: VesselIdentitySourceEnum.SelfReported,
      })
      if (!identities.length) {
        return []
      }
      return identities
        .filter((identity) => allIdentities || vessel.relationId === identity.id)
        .map((identity) => ({
          vesselId: identity.id,
          dataset: identity.dataset as string,
          relationId: vessel.relationId as string,
          identity: vessel.identity as IdentityVessel,
        }))
    }),
    (v) => v.vesselId
  )
}

export const getVesselGroupVesselsWithRelated = (
  vessels: VesselGroupVesselIdentity[]
): VesselGroupVesselIdentity[] =>
  vessels.flatMap((vessel) => {
    const identities = getVesselGroupUniqVessels([vessel], { allIdentities: true })
    return identities.length ? identities : vessel
  })

export const groupVesselGroupVessels = (
  vessels: VesselGroupVesselIdentity[],
  { property = 'ssvid' } = {} as { property: VesselPropertyApiSearch }
): Record<string, VesselGroupVesselIdentity[]> => {
  if (!vessels) {
    return {} as Record<string, VesselGroupVesselIdentity[]>
  }
  return groupBy(vessels, (vessel) => {
    const selfReportedValue = getVesselProperty(vessel.identity!, property, {
      identitySource: VesselIdentitySourceEnum.SelfReported,
    })
    const propertyValue =
      selfReportedValue ||
      getVesselProperty(vessel.identity!, property, {
        identitySource: VesselIdentitySourceEnum.Registry,
      })
    return propertyValue
  })
}

export const mergeVesselGroupVesselIdentities = (
  vesselGroupVessels: VesselGroupVessel[],
  vesselIdentities: IdentityVessel[]
): VesselGroupVesselIdentity[] => {
  const vesselIdentityIds = vesselIdentities.map((vesselIdentity) =>
    getVesselIdentities(vesselIdentity, {
      identitySource: VesselIdentitySourceEnum.SelfReported,
    })?.map((v) => v.id)
  )
  const groupVesselIds = new Set(vesselGroupVessels.map((v) => v.vesselId))
  const orphanRelationIdsUsed = new Set<string>()
  return vesselGroupVessels
    .flatMap((v) => {
      const vesselIdentity = vesselIdentities.find((_, index) => {
        return vesselIdentityIds[index]?.includes(v.vesselId)
      })
      if (!vesselIdentity) {
        return []
      }
      const relationId = getVesselId(vesselIdentity)
      let identity: IdentityVessel | undefined
      if (relationId === v.vesselId) {
        identity = vesselIdentity
      } else if (!groupVesselIds.has(relationId) && !orphanRelationIdsUsed.has(relationId)) {
        identity = vesselIdentity
        orphanRelationIdsUsed.add(relationId)
      }
      return {
        ...v,
        relationId,
        identity: identity as IdentityVessel,
      }
    })
    .toSorted((a, b) => {
      const aValue = getVesselProperty(a.identity!, 'shipname')
      const bValue = getVesselProperty(b.identity!, 'shipname')
      if (aValue === bValue) {
        return 0
      }
      return aValue > bValue ? 1 : -1
    })
}

export const flatVesselGroupSearchVessels = (
  vesselIdentities: IdentityVessel[]
): VesselGroupVesselIdentity[] => {
  return vesselIdentities.flatMap((vessel) => {
    const identities = getVesselIdentities(vessel, {
      identitySource: VesselIdentitySourceEnum.SelfReported,
    })
    if (!identities?.length) {
      return []
    }
    const relationId = getVesselId(vessel)
    const primaryIdentity = identities.find((i) => i.id === relationId) || identities[0]
    return {
      vesselId: primaryIdentity.id,
      dataset: primaryIdentity.dataset as string,
      relationId,
      identity: vessel,
    }
  })
}

export function parseVesselGroupVessels(
  vessels: AddVesselGroupVessel[]
): VesselGroupVesselIdentity[] {
  return vessels?.flatMap((vessel) => {
    if ((vessel as IdentityVesselData).identities?.length) {
      const identityVessel = vessel as IdentityVesselData
      const selfReportedIdentities = identityVessel.identities?.filter(
        (i) => i.identitySource === VesselIdentitySourceEnum.SelfReported
      )
      if (selfReportedIdentities?.length) {
        const relationId = identityVessel.id
        return {
          vesselId: identityVessel.id,
          dataset: identityVessel.datasetId || (identityVessel.dataset?.id as string),
          relationId: relationId,
          identity:
            relationId === identityVessel.id
              ? {
                  dataset: identityVessel.datasetId || identityVessel.dataset?.id,
                  selfReportedInfo: selfReportedIdentities,
                }
              : undefined,
        } as VesselGroupVesselIdentity
      }
      return []
    }
    return vessel as VesselGroupVesselIdentity
  })
}

export const getVesselsWithoutDuplicates = (vessels: VesselGroupVesselIdentity[]) => {
  return uniqBy(
    vessels.filter((v) => v.identity !== undefined),
    (v) => v.relationId || v.vesselId
  )
}

export const getIsVMSVessel = (vessel: VesselGroupVesselIdentity) => {
  const selfReportedInfo = vessel.identity?.selfReportedInfo
  if (!Array.isArray(selfReportedInfo)) return false

  return selfReportedInfo.some(
    (info) => Array.isArray(info.sourceCode) && !info.sourceCode.includes(SelfReportedSource.Ais)
  )
}

export function calculateVMSVesselsPercentage(vessels: VesselGroupVesselIdentity[] | null): string {
  if (!vessels || vessels.length === 0) return '0% of vessels with VMS'

  const vesselsWithVMS = vessels.filter(getIsVMSVessel)

  const uniqueSources = Array.from(
    new Set(
      vesselsWithVMS
        .flatMap((vessel) => vessel.identity?.selfReportedInfo?.flatMap((info) => info.sourceCode))
        .flat()
        .filter(Boolean)
    )
  )

  return (
    Math.round((vesselsWithVMS.length / vessels.length) * 100) +
    '% of vessels with VMS | ' +
    'source(s):' +
    uniqueSources.join(', ')
  )
}

export function getVesselDatasetsWithoutRelated({
  vessels,
  vesselDatasets,
  relatedType,
}: {
  vessels: VesselGroupVesselIdentity[] | null
  vesselDatasets: Dataset[]
  relatedType: DatasetTypes
}) {
  if (!vessels?.length) {
    return []
  }
  const datasets = new Set<Dataset>()
  vessels?.forEach((vessel) => {
    const infoDataset = vesselDatasets?.find((dataset) => dataset.id === vessel.dataset)
    if (!infoDataset || datasets.has(infoDataset)) return
    const relatedDataset = getRelatedDatasetByType(infoDataset, relatedType)
    if (!relatedDataset) {
      datasets.add(infoDataset)
    }
  })
  return Array.from(datasets)
}
