import { invert, isPlainObject } from 'es-toolkit'
import { isObject, isString, transform } from 'es-toolkit/compat'
import { parse, stringify } from 'qs'

import { VESSEL_DATAVIEW_INSTANCE_PREFIX } from '../config'
import type { AnyDataviewInstance, UrlDataviewInstance } from '../types'

import {
  migrateEventsLegacyDatasets,
  removeLegacyEndpointPrefix,
  runDatasetMigrations,
} from './migrations'

export type Dictionary<Value> = Record<string, Value>

/**
 * A generic workspace to be extended by apps
 */
export type BaseUrlWorkspace = {
  activityCategory?: string // legacy
  dataviewInstances?: Partial<AnyDataviewInstance[]>
  dataviewInstancesOrder?: AnyDataviewInstance['id'][]
  latitude?: number
  longitude?: number
  zoom?: number
  start?: string
  end?: string
  /** Repairs parseWorkspace made to the URL; never written back by stringifyWorkspace */
  urlIssues?: UrlIssue[]
}

export type UrlIssueReason = 'not-a-number' | 'not-a-list' | 'invalid-item'
/** One repair: `param` is the full key path, with the URL index of a list item (`mapRulers[1].id`) */
export type UrlIssue = { param: string; reason: UrlIssueReason }
type Report = (path: string, reason: UrlIssueReason) => void

const PARAMS_TO_ABBREVIATED = {
  activityVisualizationMode: 'aVM',
  bivariateDataviews: 'bDV',
  clickedCoordinates: 'cCo',
  color: 'clr',
  config: 'cfg',
  collapsedSections: 'cS',
  datasetId: 'dsId',
  datasets: 'dss',
  datasetsConfig: 'dsC',
  dataviewId: 'dvId',
  dataviewInstances: 'dvIn',
  dataviewInstancesOrder: 'dvInOr',
  deleted: 'dT',
  detectionsVisualizationMode: 'dVM',
  endpoint: 'ept',
  environmentVisualizationMode: 'eVM',
  featureFlag: 'fF',
  firstTransmissionDate: 'fTD',
  highlightedSceneId: 'hSI',
  lastTransmissionDate: 'lTD',
  mapAnnotations: 'mA',
  mapAnnotationsVisible: 'mAV',
  mapRulers: 'mR',
  mapRulersVisible: 'mRV',
  params: 'pms',
  query: 'qry',
  searchOption: 'sO',
  sidebarOpen: 'sbO',
  timebarGraph: 'tG',
  timebarSelectedEnvId: 'tSEI',
  timebarVisualisation: 'tV',
  value: 'val',
  visible: 'vis',
  visibleEvents: 'vE',
  //Vessel Profile
  relatedVesselIds: 'rVIs',
  vesselDatasetId: 'vDi',
  vesselRegistryId: 'vRi',
  vesselSelfReportedId: 'vSRi',
  vesselSection: 'vS',
  vesselArea: 'vA',
  vesselRelated: 'vR',
  vesselIdentitySource: 'vIs',
  vesselActivityMode: 'vAm',
  viewOnlyVessel: 'vVO',
  // Vessel Group Report
  'vessel-groups': 'vGs',
  vGRActivitySubsection: 'vGRAS',
  vGREventsResultsPerPage: 'vGRERPP',
  vGREventsSubsection: 'vGRES',
  vGREventsVesselFilter: 'vGREVF',
  vGREventsVesselPage: 'vGREVP',
  vGREventsVesselsProperty: 'vGREVProp',
  vGRSection: 'vGRS',
  vGRVesselFilter: 'vGRVF',
  vGRVesselPage: 'vGRVP',
  vGRVesselsOrderDirection: 'vGRVOD',
  vGRVesselsOrderProperty: 'vGRVOP',
  vGRVesselsResultsPerPage: 'vGRRPP',
  vGRVesselsSubsection: 'vGRSS',
  viewOnlyVesselGroup: 'vOVG',
  // Area report
  reportActivityGraph: 'rAG',
  reportAreaBounds: 'rAB',
  reportBufferOperation: 'rBO',
  reportBufferUnit: 'rBU',
  reportBufferValue: 'rBV',
  reportCategory: 'rC',
  reportResultsPerPage: 'rRPP',
  reportTimeComparison: 'rTC',
  reportVesselFilter: 'rVF',
  reportVesselGraph: 'rVG',
  reportVesselPage: 'rVP',
  reportLoadVessels: 'rLV',
  // Vessel filters
  selfReportedInfo: 'sRI',
  // Global
  skipColorDomainSampling: 'sCDS',
}
const ABBREVIATED_TO_PARAMS = invert(PARAMS_TO_ABBREVIATED)

const hasParamToBeAbbreviatedDuplicated = () => {
  const paramsToBeAbbreviatedDuplicated = new Set(Object.values(PARAMS_TO_ABBREVIATED))
  return paramsToBeAbbreviatedDuplicated.size !== Object.keys(PARAMS_TO_ABBREVIATED).length
}
if (hasParamToBeAbbreviatedDuplicated()) {
  throw new Error('Duplicated abbreviated params')
}

const TOKEN_PREFIX = '~'
export const TOKEN_REGEX = /~(\d+)/
const TOKEN_VALUE_REGEX = /^~(\d+)$/
/** The strings the decoder reads as keywords when written as they are */
const KEYWORD_STRINGS = ['true', 'false', 'null']
/** As long as a dataset id: a `tk` entry costs ~11 characters, so a shorter value used twice makes the URL longer */
const MIN_TOKEN_LENGTH = 20
const NUMBER_TEXT_REGEX = /^-?\d+(\.\d+)?(e[+-]?\d+)?$/i
/** An integer field never truncates: `2.5` or `1e+21` is not a page or an id */
const INTEGER_TEXT_REGEX = /^-?\d+$/

type NumberKind = 'float' | 'integer'
type NumberParams = { value: unknown; path: string; report: Report; kind?: NumberKind }

/**
 * A number field: the decimal text `String(n)` writes for a finite number. null and undefined
 * are kept; anything else is left out (undefined) and reported, so the app can show the link
 * is invalid instead of carrying NaN.
 */
const toNumber = ({ value, path, report, kind = 'float' }: NumberParams) => {
  if (value === null || value === undefined || typeof value === 'number') return value
  const textRegex = kind === 'integer' ? INTEGER_TEXT_REGEX : NUMBER_TEXT_REGEX
  if (typeof value === 'string' && textRegex.test(value) && Number.isFinite(Number(value)))
    return Number(value)
  report(path, 'not-a-number')
  return undefined
}

/** A list of numbers is only meaningful whole: one bad item leaves the list out */
const toNumbers = ({ value, path, report }: Omit<NumberParams, 'kind'>) => {
  if (value === null || value === undefined) return value
  if (!Array.isArray(value)) {
    report(path, 'not-a-number')
    return undefined
  }
  let valid = true
  const numbers = value.map((item, i) => {
    const itemPath = `${path}[${i}]`
    const number = item === null ? undefined : toNumber({ value: item, path: itemPath, report })
    if (item === null) report(itemPath, 'not-a-number')
    if (number === undefined) valid = false
    return number
  })
  return valid ? numbers : undefined
}

/** Sets `key` to `value`, or removes it when the value was left out */
const assign = (target: Dictionary<any>, key: string, value: unknown) => {
  if (value === undefined) delete target[key]
  else target[key] = value
}

type NumberFieldsParams = {
  obj: Dictionary<any>
  /** each number field of `obj`, with its kind */
  fields: Record<string, NumberKind>
  path: string
  report: Report
}

/**
 * Reads the number fields of `obj`. A field that is absent stays absent, and one that is
 * `undefined` stays `undefined`: `key=undefined` is how a URL removes a value.
 */
const withNumbers = ({ obj, fields, path, report }: NumberFieldsParams) => {
  const out = { ...obj }
  for (const [key, kind] of Object.entries(fields)) {
    if (obj[key] !== undefined) {
      assign(out, key, toNumber({ value: obj[key], path: `${path}.${key}`, report, kind }))
    }
  }
  return out
}

const isItem = (value: unknown): value is Dictionary<any> =>
  isObject(value) && !Array.isArray(value)

/** A list param: a value that is not a list reads as [], an item that is not an object is dropped */
const parseList = (
  value: unknown,
  report: Report,
  parseItem: (item: Dictionary<any>, path: string) => unknown
) => {
  if (!Array.isArray(value)) {
    report('', 'not-a-list')
    return []
  }
  return value.flatMap((item, i) => {
    const parsed = isItem(item) ? parseItem(item, `[${i}]`) : undefined
    if (parsed === undefined) {
      report(`[${i}]`, 'invalid-item')
      return []
    }
    return [parsed]
  })
}

export const parseLegacyDataviewInstanceConfig = (
  dataviewInstance: AnyDataviewInstance
): UrlDataviewInstance => {
  return {
    ...dataviewInstance,
    config: {
      ...dataviewInstance.config,
      ...(Array.isArray(dataviewInstance?.config?.datasets) && {
        datasets: dataviewInstance.config.datasets.map(runDatasetMigrations),
      }),
      ...(dataviewInstance?.config?.info && {
        info: runDatasetMigrations(dataviewInstance?.config?.info),
      }),
      ...(Array.isArray(dataviewInstance?.config?.events) && {
        events: dataviewInstance?.config?.events.map((d) => migrateEventsLegacyDatasets(d)),
      }),
    },
    ...(Array.isArray(dataviewInstance.datasetsConfig) && {
      datasetsConfig: dataviewInstance.datasetsConfig.map((dc) => ({
        ...dc,
        datasetId: runDatasetMigrations(dc?.datasetId),
        endpoint: removeLegacyEndpointPrefix(dc?.endpoint),
      })),
    }),
  }
}

const parseDataviewInstance = (dataview: UrlDataviewInstance, path: string, report: Report) => {
  const dataviewId = dataview.dataviewId?.toString()
  const config = { ...dataview.config }
  const at = `${path}.config`
  const parsedConfig = withNumbers({
    obj: config,
    fields: {
      maxVisibleValue: 'float',
      minVisibleValue: 'float',
      gapSegmentThreshold: 'float',
      thickness: 'integer',
    },
    path: at,
    report,
  })
  if (config.breaks !== undefined) {
    assign(
      parsedConfig,
      'breaks',
      toNumbers({ value: config.breaks, path: `${at}.breaks`, report })
    )
  }
  return parseLegacyDataviewInstanceConfig({
    ...dataview,
    ...(dataviewId && { dataviewId }),
    config: parsedConfig,
  })
}

type Transformation = (value: any, report: Report) => any

const toInt: Transformation = (value, report) =>
  toNumber({ value, path: '', report, kind: 'integer' })
const toFloat: Transformation = (value, report) => toNumber({ value, path: '', report })
const COORDINATES: Record<string, NumberKind> = { latitude: 'float', longitude: 'float' }
const toCoordinates = (point: unknown, path: string, report: Report) =>
  isItem(point) ? withNumbers({ obj: point, fields: COORDINATES, path, report }) : point

const BASE_URL_TO_OBJECT_TRANSFORMATION: Record<string, Transformation> = {
  latitude: toFloat,
  longitude: toFloat,
  zoom: toFloat,
  reportVesselPage: toInt,
  reportResultsPerPage: toInt,
  reportEventsPortsPage: toInt,
  vGRVesselPage: toInt,
  vGRVesselsResultsPerPage: toInt,
  vGREventsVesselPage: toInt,
  vGREventsResultsPerPage: toInt,
  vesselIdentityIndex: toInt,
  reportTimeComparison: (reportTimeComparison, report) =>
    isItem(reportTimeComparison)
      ? withNumbers({
          obj: reportTimeComparison,
          fields: { duration: 'integer' },
          path: '',
          report,
        })
      : reportTimeComparison,
  mapRulers: (rulers, report) =>
    parseList(rulers, report, (ruler, path) => {
      const parsed = withNumbers({ obj: ruler, fields: { id: 'integer' }, path, report })
      if ('start' in parsed) parsed.start = toCoordinates(parsed.start, `${path}.start`, report)
      if ('end' in parsed) parsed.end = toCoordinates(parsed.end, `${path}.end`, report)
      return parsed
    }),
  mapAnnotations: (annotations, report) =>
    parseList(annotations, report, (annotation, path) =>
      withNumbers({
        obj: annotation,
        fields: { id: 'integer', lon: 'float', lat: 'float' },
        path,
        report,
      })
    ),
  reportAreaBounds: (value, report) => toNumbers({ value, path: '', report }),
  clickedCoordinates: (value, report) => toNumbers({ value, path: '', report }),
  dataviewInstances: (dataviewInstances, report) => {
    // qs turns an array with an index over its arrayLimit into an object: read its values
    const instances = isItem(dataviewInstances)
      ? Object.values(dataviewInstances)
      : dataviewInstances
    return parseList(instances, report, (dv, path) => {
      // The app always writes a string id, but a hand-edited or truncated URL can drop it, the
      // decoder turns `id=true|false|null` into non-strings and qs nests `id[x]=…` into an
      // object. Every instance needs a string id (`dv.id.includes(…)`, FRONTEND-10F).
      const { id } = dv as UrlDataviewInstance
      if (isString(id)) {
        return id ? parseDataviewInstance(dv as UrlDataviewInstance, path, report) : undefined
      }
      if (typeof id === 'number' || typeof id === 'boolean') {
        return parseDataviewInstance({ ...dv, id: String(id) } as UrlDataviewInstance, path, report)
      }
      return undefined
    })
  },
}

const deepReplaceKeys = (obj: Dictionary<any>, keysMap: Dictionary<string>) => {
  return transform(obj, (result: any, value, key) => {
    const newKey = keysMap[key] || key
    if (Array.isArray(value) || isPlainObject(value)) {
      result[newKey] = deepReplaceKeys(value, keysMap)
    } else if (!isObject(value) || value instanceof Date) {
      result[newKey] = value
    } else {
      console.warn(`url-workspace: dropped non-serializable value at "${key}"`)
    }
  })
}

const SKIPPED_TOKEN_KEYS = ['start', 'end']

/** Every string value, except under start and end, which stay readable */
const getObjectTokens = (obj: Dictionary<any>): string[] =>
  Object.entries(obj).flatMap(([key, value]) => {
    if (SKIPPED_TOKEN_KEYS.includes(key)) return []
    if (isObject(value)) return getObjectTokens(value)
    return isString(value) ? [value] : []
  })

const splitVesselPrefix = (value: string) =>
  value.startsWith(VESSEL_DATAVIEW_INSTANCE_PREFIX)
    ? [VESSEL_DATAVIEW_INSTANCE_PREFIX, value.slice(VESSEL_DATAVIEW_INSTANCE_PREFIX.length)]
    : ['', value]

/**
 * A user string that the reader would take for a token (`~N`, `vessel-~N`) or a keyword
 * (`true`, `false`, `null`) gets one more `~`, which the reader removes again.
 */
const escapeString = (value: string) => {
  const [prefix, rest] = splitVesselPrefix(value)
  if (rest.startsWith(TOKEN_PREFIX)) return `${prefix}${TOKEN_PREFIX}${rest}`
  return KEYWORD_STRINGS.includes(value) ? `${TOKEN_PREFIX}${value}` : value
}

const unescapeString = (value: string, tokens: unknown[]) => {
  const [prefix, rest] = splitVesselPrefix(value)
  if (rest.startsWith(`${TOKEN_PREFIX}${TOKEN_PREFIX}`)) return `${prefix}${rest.slice(1)}`
  const token = rest.match(TOKEN_VALUE_REGEX)
  if (token) {
    const tokenValue = tokens[parseInt(token[1])]
    return isString(tokenValue) ? `${prefix}${tokenValue}` : value
  }
  if (!prefix && rest.startsWith(TOKEN_PREFIX) && KEYWORD_STRINGS.includes(rest.slice(1)))
    return rest.slice(1)
  return value
}

/**
 * Writes each string of at least MIN_TOKEN_LENGTH characters that occurs more than once in `tk`, and
 * replaces it with `~N` (`vessel-~N` for a vessel id that repeats one), escapes every other
 * string, and writes null as `null` so it survives the URLSearchParams sort the router applies.
 * Tokens are numbered in sorted order, so the URL does not depend on the order of the keys.
 */
const deepTokenizeValues = (obj: Dictionary<any>) => {
  const tokensCount = new Map<string, number>()
  getObjectTokens(obj).forEach((token) => tokensCount.set(token, (tokensCount.get(token) ?? 0) + 1))
  const repeatedTokens = [...tokensCount]
    // `undefined` would read back as a keyword from `tk`, so it is never a token
    .filter(
      ([token, count]) => count > 1 && token.length >= MIN_TOKEN_LENGTH && token !== 'undefined'
    )
    .map(([token]) => token)
    .sort()
  const tokenIndex = new Map(repeatedTokens.map((token, i) => [token, i]))

  const tokenizeValue = (value: string, key: string) => {
    if (SKIPPED_TOKEN_KEYS.includes(key)) return escapeString(value)
    const index = tokenIndex.get(value)
    if (index !== undefined) return `${TOKEN_PREFIX}${index}`
    const [prefix, rest] = splitVesselPrefix(value)
    const vesselIndex = prefix ? tokenIndex.get(rest) : undefined
    if (vesselIndex !== undefined) return `${prefix}${TOKEN_PREFIX}${vesselIndex}`
    return escapeString(value)
  }
  const tokenizeValues = (obj: Dictionary<any>): Dictionary<any> =>
    transform(obj, (result: any, value, key) => {
      if (value === null) result[key] = 'null'
      else if (isObject(value) && !(value instanceof Date)) result[key] = tokenizeValues(value)
      else if (isString(value)) result[key] = tokenizeValue(value, key as string)
      else result[key] = value
    })
  const tokenized = tokenizeValues(obj)
  if (repeatedTokens.length) tokenized.tk = repeatedTokens
  return tokenized
}

const deepDetokenizeValues = (obj: Dictionary<any>, tokens: unknown[]): Dictionary<any> =>
  transform(obj, (result: any, value, key) => {
    if (isObject(value)) result[key] = deepDetokenizeValues(value, tokens)
    else result[key] = isString(value) ? unescapeString(value, tokens) : value
  })

// Extended logic from qs utils decoder to have some keywords parsed
const decoder = (str: string, decoder?: any, charset?: string) => {
  const strWithoutPlus = str.replace(/\+/g, ' ')
  if (charset === 'iso-8859-1') {
    // unescape never throws, no try...catch needed:
    return strWithoutPlus.replace(/%[0-9a-f]{2}/gi, unescape)
  }
  const keywords: any = {
    true: true,
    false: false,
    null: null,
    undefined,
  }
  if (str in keywords) {
    return keywords[str]
  }

  // utf-8
  try {
    return decodeURIComponent(strWithoutPlus)
  } catch {
    return strWithoutPlus
  }
}

export const URL_STRINGIFY_CONFIG = {
  strictNullHandling: true,
  allowEmptyArrays: true,
}

export const parseWorkspace = (
  queryString: string,
  customUrlTransformations: Dictionary<(value: any) => any> = {}
): BaseUrlWorkspace => {
  const parsed = parse(queryString, {
    arrayLimit: 1000,
    depth: 20,
    decoder,
    ignoreQueryPrefix: true,
    ...URL_STRINGIFY_CONFIG,
  })
  // urlIssues is only ever ours: a URL cannot set it
  delete parsed.urlIssues
  const parsedWithAbbr = deepReplaceKeys(parsed, ABBREVIATED_TO_PARAMS)
  const { tk, ...rest } = parsedWithAbbr
  const parsedDetokenized = deepDetokenizeValues(rest, Array.isArray(tk) ? tk : [])
  const urlToObjectTransformation: Record<string, Transformation> = {
    ...BASE_URL_TO_OBJECT_TRANSFORMATION,
    ...customUrlTransformations,
  }

  const urlIssues: UrlIssue[] = []
  Object.keys(parsedDetokenized).forEach((param: string) => {
    const value = parsedDetokenized[param]
    const transformationFn = urlToObjectTransformation[param]
    if (value !== undefined && value !== null && transformationFn) {
      const report: Report = (path, reason) => urlIssues.push({ param: `${param}${path}`, reason })
      assign(parsedDetokenized, param, transformationFn(value, report))
    }
  })
  if (urlIssues.length) parsedDetokenized.urlIssues = urlIssues

  return parsedDetokenized
}

export const stringifyWorkspace = (object: BaseUrlWorkspace) => {
  const { urlIssues: _urlIssues, ...workspace } = object
  const objectWithAbbr = deepReplaceKeys(workspace, PARAMS_TO_ABBREVIATED)
  const tokenized = deepTokenizeValues(objectWithAbbr)
  const stringified = stringify(tokenized, URL_STRINGIFY_CONFIG)
  return stringified
}
