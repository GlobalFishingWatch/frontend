import type { JSX } from 'react'

// Copied from ui-components to avoid circular dependencies
export type MultiSelectOption<ID = any, Label = string | JSX.Element> = {
  id: ID
  label: Label
  alias?: string[]
  tooltip?: string
}

export const ADVANCED_SEARCH_QUERY_FIELDS = [
  'id' as const,
  'shipname' as const,
  'ssvid' as const,
  'imo' as const,
  'mmsi' as const,
  'callsign' as const,
  'flag' as const,
  'fleet' as const,
  'geartypes' as const,
  'shiptypes' as const,
  'transmissionDateFrom' as const,
  'transmissionDateTo' as const,
  'owner' as const,
  // VMS pipe 3
  'origin' as const,
  'externalId' as const,
  'nationalId' as const,
  'codMarinha' as const,
  'targetSpecies' as const,
  'selfReportedInfo.codMarinha' as const,
  'selfReportedInfo.nationalId' as const,
  // VMS pipe 4
  'selfReportedInfo.externalId' as const,
  'selfReportedInfo.sourceFleet' as const,
  // VMS-PER
  'selfReportedInfo.hull' as const,
  'selfReportedInfo.origin' as const,
  // VMS-BRA
  'selfReportedInfo.fishingLicenseCode' as const,
  'selfReportedInfo.fleetCode' as const,
  'selfReportedInfo.vesselRegistrationCode' as const,
] as const
export type AdvancedSearchQueryFieldKey = (typeof ADVANCED_SEARCH_QUERY_FIELDS)[number]

export type AdvancedSearchQueryField = {
  key: AdvancedSearchQueryFieldKey
  value: string | string[] | undefined
  operator?: AdvancedSearchOperator
  combinedWithOR?: boolean
}

type AdvancedSearchOperator = '=' | '>' | '<' | 'LIKE'
type AdvancedSearchRootObject = 'registryInfo' | 'selfReportedInfo'

// The API's `where` grammar has no escape for `'` (sql-where-parser ends a literal at the next
// `'`, and the raw text goes on to Elasticsearch SQL), so a typed `'` never reaches the query:
// it becomes `*` in a LIKE wildcard literal (still matching O'BRIEN) and is removed elsewhere.
// A typed `\` is removed from every literal: before the closing quote it would escape it.
// A typed `"` follows the `'` rule: the API turns every `"` in the query into `'`.
const typed = (value: string) => value.replaceAll('\\', '').replaceAll('"', "'")
const LITERALS = {
  wildcard: (value: string) => `'*${typed(value).replaceAll("'", '*')}*'`.toUpperCase(),
  upper: (value: string) => `'${typed(value).replaceAll("'", '')}'`.toUpperCase(),
  plain: (value: string) => `'${typed(value).replaceAll("'", '')}'`,
}
type AdvancedSearchQueryFieldParams = {
  operator: AdvancedSearchOperator
  literal: keyof typeof LITERALS
  // A field compared whatever the rootObject
  path?: string
}

const LIKE = { operator: 'LIKE', literal: 'wildcard' } as const
const UPPER = { operator: '=', literal: 'upper' } as const
const PLAIN = { operator: '=', literal: 'plain' } as const

const FIELDS_PARAMS: Record<AdvancedSearchQueryFieldKey, AdvancedSearchQueryFieldParams> = {
  // The search API rejects a bare `id` (422)
  id: { ...PLAIN, path: 'selfReportedInfo.id' },
  shipname: LIKE,
  ssvid: UPPER,
  mmsi: UPPER,
  imo: UPPER,
  callsign: UPPER,
  owner: { ...LIKE, path: 'registryOwners.name' },
  geartypes: PLAIN,
  shiptypes: { ...PLAIN, path: 'combinedSourcesInfo.shiptypes.name' },
  flag: PLAIN,
  // The platform stores its "Active before" date in transmissionDateFrom and "Active after" in
  // transmissionDateTo, so these compare the transmission range with the search range
  transmissionDateFrom: { operator: '<', literal: 'upper' },
  transmissionDateTo: { operator: '>', literal: 'upper' },
  // VMS pipe 3
  externalId: PLAIN,
  nationalId: LIKE,
  codMarinha: PLAIN,
  'selfReportedInfo.externalId': PLAIN,
  'selfReportedInfo.codMarinha': PLAIN,
  'selfReportedInfo.nationalId': LIKE,
  targetSpecies: PLAIN,
  fleet: PLAIN,
  origin: PLAIN,
  // VMS pipe 4
  'selfReportedInfo.sourceFleet': PLAIN,
  // VMS-PER
  'selfReportedInfo.hull': PLAIN,
  'selfReportedInfo.origin': PLAIN,
  // VMS-BRA
  'selfReportedInfo.fishingLicenseCode': PLAIN,
  'selfReportedInfo.fleetCode': PLAIN,
  'selfReportedInfo.vesselRegistrationCode': PLAIN,
}

const getFieldPath = (key: AdvancedSearchQueryFieldKey, rootObject?: AdvancedSearchRootObject) => {
  if (key === 'geartypes' && rootObject === 'selfReportedInfo') {
    return 'combinedSourcesInfo.geartypes.name'
  }
  // A key that already names its root (selfReportedInfo.hull) keeps it under any rootObject
  return (
    FIELDS_PARAMS[key].path ?? (rootObject && !key.includes('.') ? `${rootObject}.${key}` : key)
  )
}

/** One clause per value; an array is the OR of its non-empty items; '' when nothing is left */
const getFieldQuery = (field: AdvancedSearchQueryField, rootObject?: AdvancedSearchRootObject) => {
  const { operator, literal } = FIELDS_PARAMS[field.key]
  const toClause = (value: string) =>
    `${getFieldPath(field.key, rootObject)} ${field.operator || operator} ${LITERALS[literal](value)}`
  if (!Array.isArray(field.value)) return field.value ? toClause(field.value) : ''
  const clauses = field.value.filter(Boolean).map(toClause)
  return clauses.length ? `(${clauses.join(' OR ')})` : ''
}

export const getAdvancedSearchQuery = (
  fields: AdvancedSearchQueryField[],
  { rootObject } = {} as { rootObject?: AdvancedSearchRootObject }
) => {
  const orClauses: string[] = []
  const andClauses: string[] = []
  for (const field of fields) {
    const clause = getFieldQuery(field, rootObject)
    if (clause) (field.combinedWithOR ? orClauses : andClauses).push(clause)
  }
  return [...(orClauses.length ? [`(${orClauses.join(' OR ')})`] : []), ...andClauses].join(' AND ')
}
