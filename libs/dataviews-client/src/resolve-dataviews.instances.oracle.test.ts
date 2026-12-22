/*
This oracle owns how dataview instances are resolved against their templates, checked on the list
that `resolveDataviews(instances, templates, datasets, vesselGroups)` returns, and how URL instances
merge into a workspace, checked on `mergeWorkspaceUrlDataviewInstances(workspace, url)`. It owns
`src/resolve-dataviews.ts#resolveDataviews` and `#mergeWorkspaceUrlDataviewInstances`.

```ts
resolveDataviews([{ id, dataviewId: 'fishing', config: { color: 'blue', filters: { flag: […] } } }], [template], …)
  // → in input order, only instances with an id, not deleted, naming a template by slug or exact id
  // → config: template config overlaid by the instance; filters merged key by key; visible defaults to true
  // → datasetsConfig: the template's, each overlaid by the instance config with the same endpoint
  // → config.filter and config['vessel-groups'] built from the resolved filters, for filterable types
mergeWorkspaceUrlDataviewInstances(workspace, url) // → new url instances first, then workspace instances overlaid by url
```

Where does a pinned vessel's group, or its related vessel ids, come from? Not from the instance
alone: an instance only names what it changes, so a vessel group set in the template, or related
ids set on the instance, must reach the result through the resolved config, the same config that
builds `config['vessel-groups']`. Reading the instance's own filters gives `vesselGroup` undefined
while `config['vessel-groups']` names the group, and indexing a string id `'g2'` with `[0]` looks up
`'g'`.

Three parts make the result. The selection: which instances survive and which template each
names. The overlay: the instance's config over the template's, shallow except `filters`, which
merge key by key; this resolved config is what every derived field reads. The dataset configs: the
template's list, each entry overlaid by the first instance entry with the same endpoint (for events
also the same dataset id, ignoring its version).

- selection (C1): for every list of instances, the output keeps, in input order, each instance that
  has an id, is not deleted, and names a template: its `dataviewId` equals the template's slug, or
  equals its id as a string or a number (`'12abc'` and an absent `dataviewId` name none). The first
  such template is used. Each instance dropped only because it names no template is reported by one
  console warning, in input order, that contains its id and its `dataviewId`.
- overlay (C2): for every kept instance, `config` is the template's config (none when the
  template, which comes from the API, has no config) overlaid by the instance's, with `filters` merged key by key and `visible` defaulting to true; `id` is the
  instance's, `dataviewId` the template's slug, `category` the instance's if set, else the
  template's; `vesselGroup` is the group whose id is the first id of the resolved `vessel-groups`
  filter, where a non-empty string is one id.
- dataset configs (C3): for every template dataset config, the first instance config with the same
  endpoint overlays it (for events, the dataset id must also match, ignoring the version); in
  `query` and `params` the instance wins by id; the matched config takes its migration id. A
  template config with no match stays, with its migration id, and with each events `vessels` query
  that has no value filled with the vessel id and the resolved config's `relatedVesselIds`. A
  template with no dataset configs takes the instance's. `datasets` are the configs' datasets in
  the same order, missing ones skipped.
- resolved filters (C4): for every filterable type, `config.filter` is the SQL that oracle
  `sql-filters` owns, built from the resolved filters, operators and category; `config['vessel-groups']`
  is the ids joined with `,`, each prefixed with `!` when the operator is exclude, and is absent
  when there are no ids. Other types get neither key.
- workspace and URL merge (C5): for every workspace list (an absent one is empty) and URL list, URL instances whose id is not
  in the workspace come first, in URL order; then workspace instances in their order, each overlaid
  by the URL instance with the same id, where `config` merges shallowly and `datasetsConfig` is the
  URL's, else the workspace's, else `[]`.

Authority: the JSDoc of `resolveDataviews` and `mergeWorkspaceUrlDataviewInstances`; the code
comments on the `uniqBy` order and legacy pinned vessels; `FILTERABLE_GENERATORS`; decisions by
Jose Angel (GitHub j8seangel), 2026-12-18: the vessel group comes from the resolved filters and a
string is one id; related vessel ids come from the resolved config; a template is named only by
its slug or its exact id; `config['vessel-groups']` is absent with no ids, and non-filterable types
get neither `filter` nor `vessel-groups`; a template without config resolves as if its config were
empty; an absent workspace list merges as an empty one.

How the oracle knows: the model rebuilds each expected instance from the plan's templates,
instances, datasets and groups. The driver records each resolved instance as data (datasets and
vessel group by id). Each law compares its own fields: C1 the ids in order and the warnings, C2 the overlay fields,
C3 the dataset configs (query and params as sets by id) and dataset ids, C4 the two derived config
keys, with the filter's clauses as a multiset. Histories draw up to three templates and five
instances over shared pools of ids, slugs, filters, endpoints and versioned dataset ids.

Limits: filter values are plain words and dataset configs carry no filters, so the SQL text itself
is oracle `sql-filters`' law; template and instance fields outside the laws (`origin`, `name`) are
not compared; in the merge, ids are unique and defined within each list, as a parsed URL gives.
*/

import type { Observation, Verdict } from '@tanstack/oracles'
import { differs, oracleProperty, pass, violation } from '@tanstack/oracles'
import fc from 'fast-check'

import type { Dataset, Dataview, VesselGroup } from '@globalfishingwatch/api-types'
import { DataviewCategory, DataviewType, EndpointId } from '@globalfishingwatch/api-types'

import { mergeWorkspaceUrlDataviewInstances, resolveDataviews } from './resolve-dataviews'
import type { UrlDataviewInstance } from './types'

const SEED = 20261215

const json = <T>(value: T): T => JSON.parse(JSON.stringify(value))

// ─── Resolve: history grammar ────────────────────────────────────────────────

const CATEGORIES = [DataviewCategory.Activity, DataviewCategory.User, DataviewCategory.Context]
const TYPES = [
  DataviewType.HeatmapAnimated,
  DataviewType.HeatmapStatic,
  DataviewType.FourwingsTileCluster,
  DataviewType.UserContext,
  DataviewType.UserPoints,
  DataviewType.Track,
  DataviewType.Context,
]
const DATASETS = ['ev-a:v1', 'ev-a:v2', 'ev-b:v1', 'trk:v1', 'info:v1', 'mig:v9'] as const
type DatasetName = (typeof DATASETS)[number]
const MIGRATED = 'mig:v9'
const ENDPOINTS = [EndpointId.Events, EndpointId.Tracks, EndpointId.Vessel]
const INSTANCE_IDS = [
  '',
  'layer-1',
  'layer-2',
  'layer:3',
  'vessel-abc',
  'vessel-abc:v3',
  'vessel-encounter-xyz',
] as const
const REFS = ['slug', 'slug', 'idString', 'idNumber', 'malformed', 'unknown', 'absent'] as const
const SELS = ['unset', 'empty', 'one', 'two'] as const
const VG_SELS = [
  'unset',
  'empty-array',
  'empty-string',
  'g1',
  'g2',
  '[g1]',
  '[g2,g1]',
  '[gX]',
] as const
const OPS = ['unset', 'include', 'exclude'] as const

type QueryH = { id: 'vessels' | 'q1' | 'q2'; value: 'none' | 'a' | 'b' }
type DcH = { endpoint: EndpointId; dataset: DatasetName; query: QueryH[] | null; params: QueryH[] }
type FiltersH = {
  flag: (typeof SELS)[number]
  gear_type: (typeof SELS)[number]
  'vessel-groups': (typeof VG_SELS)[number]
}
type OpsH = { flag: (typeof OPS)[number]; 'vessel-groups': (typeof OPS)[number] }
type TemplateH = {
  slug: boolean
  config: boolean
  category: DataviewCategory
  type: DataviewType
  color: 'none' | 'red'
  visible: 'unset' | 'true' | 'false'
  filters: FiltersH
  operators: OpsH
  related: 'unset' | 'some'
  datasetsConfig: DcH[] | null
}
type InstanceH = {
  id: (typeof INSTANCE_IDS)[number]
  deleted: boolean
  ref: (typeof REFS)[number]
  template: number
  category: 'unset' | '' | DataviewCategory
  color: 'unset' | 'blue'
  visible: 'unset' | 'true' | 'false' | 'null'
  filters: FiltersH
  operators: OpsH
  related: 'unset' | 'some' | 'empty'
  datasetsConfig: DcH[] | null
  migration: 'none' | DatasetName
}
type History = {
  templates: TemplateH[]
  instances: InstanceH[]
  datasets: Record<DatasetName, boolean>
  groups: { g1: boolean; g2: boolean }
}

const queryArb: fc.Arbitrary<QueryH> = fc.record({
  id: fc.constantFrom('vessels', 'q1', 'q2'),
  value: fc.constantFrom('none', 'a', 'b'),
})
const dcArb: fc.Arbitrary<DcH> = fc.record({
  endpoint: fc.constantFrom(...ENDPOINTS),
  dataset: fc.constantFrom(...DATASETS),
  query: fc.option(fc.array(queryArb, { maxLength: 3 }), { nil: null }),
  params: fc.array(queryArb, { maxLength: 2 }),
})
const filtersArb: fc.Arbitrary<FiltersH> = fc.record({
  flag: fc.constantFrom(...SELS),
  gear_type: fc.constantFrom(...SELS),
  'vessel-groups': fc.constantFrom(...VG_SELS),
})
const opsArb: fc.Arbitrary<OpsH> = fc.record({
  flag: fc.constantFrom(...OPS),
  'vessel-groups': fc.constantFrom(...OPS),
})
const templateArb: fc.Arbitrary<TemplateH> = fc.record({
  slug: fc.boolean(),
  config: fc.constantFrom(true, true, true, false),
  category: fc.constantFrom(...CATEGORIES),
  type: fc.constantFrom(...TYPES),
  color: fc.constantFrom('none', 'red'),
  visible: fc.constantFrom('unset', 'true', 'false'),
  filters: filtersArb,
  operators: opsArb,
  related: fc.constantFrom('unset', 'some'),
  datasetsConfig: fc.option(fc.array(dcArb, { maxLength: 3 }), { nil: null }),
})
const instanceArb: fc.Arbitrary<InstanceH> = fc.record({
  id: fc.constantFrom(...INSTANCE_IDS),
  deleted: fc.constantFrom(false, false, false, true),
  ref: fc.constantFrom(...REFS),
  template: fc.nat(2),
  category: fc.constantFrom<InstanceH['category']>('unset', '', ...CATEGORIES),
  color: fc.constantFrom('unset', 'blue'),
  visible: fc.constantFrom('unset', 'true', 'false', 'null'),
  filters: filtersArb,
  operators: opsArb,
  related: fc.constantFrom('unset', 'some', 'empty'),
  datasetsConfig: fc.option(fc.array(dcArb, { maxLength: 3 }), { nil: null }),
  migration: fc.constantFrom('none', ...DATASETS.filter((d) => d !== MIGRATED)),
})
const historyArb: fc.Arbitrary<History> = fc.record({
  templates: fc.array(templateArb, { minLength: 1, maxLength: 3 }),
  instances: fc.array(instanceArb, { maxLength: 5 }),
  datasets: fc.record(
    Object.fromEntries(DATASETS.map((d) => [d, fc.boolean()])) as Record<
      DatasetName,
      fc.Arbitrary<boolean>
    >
  ),
  groups: fc.record({ g1: fc.boolean(), g2: fc.boolean() }),
})

// ─── Resolve: plan ───────────────────────────────────────────────────────────

type Plan = {
  templates: Dataview[]
  instances: UrlDataviewInstance[]
  datasets: Dataset[]
  vesselGroups: VesselGroup[]
}

const SELECTIONS: Record<'flag' | 'gear_type', Record<(typeof SELS)[number], string[] | null>> = {
  flag: { unset: null, empty: [], one: ['ESP'], two: ['ESP', 'FRA'] },
  gear_type: { unset: null, empty: [], one: ['trawl'], two: ['trawl', 'longline'] },
}
const VG_SELECTIONS: Record<(typeof VG_SELS)[number], string | string[] | null> = {
  unset: null,
  'empty-array': [],
  'empty-string': '',
  g1: 'g1',
  g2: 'g2',
  '[g1]': ['g1'],
  '[g2,g1]': ['g2', 'g1'],
  '[gX]': ['gX'],
}

const set = <T>(entries: [string, T | null | undefined][]) =>
  Object.fromEntries(entries.filter(([, v]) => v !== null && v !== undefined)) as Record<string, T>

const filtersOf = (f: FiltersH) =>
  set<string | string[]>([
    ['flag', SELECTIONS.flag[f.flag]],
    ['gear_type', SELECTIONS.gear_type[f.gear_type]],
    ['vessel-groups', VG_SELECTIONS[f['vessel-groups']]],
  ])
const operatorsOf = (o: OpsH) =>
  set<string>([
    ['flag', o.flag === 'unset' ? null : o.flag],
    ['vessel-groups', o['vessel-groups'] === 'unset' ? null : o['vessel-groups']],
  ])
const nonEmpty = <T extends object>(key: string, value: T) =>
  Object.keys(value).length ? { [key]: value } : {}
const queryOf = (q: QueryH) => ({ id: q.id, ...(q.value !== 'none' && { value: q.value }) })
const dcOf = (dc: DcH) => ({
  endpoint: dc.endpoint,
  datasetId: dc.dataset,
  ...(dc.query && { query: dc.query.map(queryOf) }),
  params: dc.params.map(queryOf),
})

const resolve = (h: History): Plan => {
  const templates = h.templates.map(
    (t, i) =>
      ({
        id: 10 + i,
        ...(t.slug && { slug: `tpl-${i}` }),
        name: `Template ${i}`,
        category: t.category,
        ...(t.config && {
          config: {
            type: t.type,
            ...(t.color !== 'none' && { color: t.color }),
            ...(t.visible !== 'unset' && { visible: t.visible === 'true' }),
            ...nonEmpty('filters', filtersOf(t.filters)),
            ...nonEmpty('filterOperators', operatorsOf(t.operators)),
            ...(t.related === 'some' && { relatedVesselIds: ['t1'] }),
          },
        }),
        ...(t.datasetsConfig && { datasetsConfig: t.datasetsConfig.map(dcOf) }),
      }) as unknown as Dataview
  )
  const instances = h.instances.map((i): UrlDataviewInstance => {
    const index = i.template % templates.length
    const template = templates[index]
    const dataviewId = {
      slug: `tpl-${index}`,
      idString: String(template.id),
      idNumber: template.id,
      malformed: `${template.id}x`,
      unknown: 'nope',
      absent: undefined,
    }[i.ref]
    const config = {
      ...(i.color !== 'unset' && { color: i.color }),
      ...(i.visible !== 'unset' && { visible: i.visible === 'null' ? null : i.visible === 'true' }),
      ...nonEmpty('filters', filtersOf(i.filters)),
      ...nonEmpty('filterOperators', operatorsOf(i.operators)),
      ...(i.related !== 'unset' && { relatedVesselIds: i.related === 'some' ? ['r1', 'r2'] : [] }),
    }
    return {
      id: i.id,
      ...(dataviewId !== undefined && { dataviewId }),
      ...(i.deleted && { deleted: true }),
      ...(i.category !== 'unset' && { category: i.category }),
      ...nonEmpty('config', config),
      ...(i.datasetsConfig && { datasetsConfig: i.datasetsConfig.map(dcOf) }),
      ...(i.migration !== 'none' && { datasetsConfigMigration: { [i.migration]: MIGRATED } }),
    } as UrlDataviewInstance
  })
  return {
    templates,
    instances,
    datasets: DATASETS.filter((d) => h.datasets[d]).map((id) => ({ id }) as Dataset),
    vesselGroups: (['g1', 'g2'] as const)
      .filter((g) => h.groups[g])
      .map((id) => ({ id }) as VesselGroup),
  }
}

// ─── Resolve: model ──────────────────────────────────────────────────────────

/** FILTERABLE_GENERATORS: the types whose config gets `filter` and `vessel-groups` (C4). */
const FILTERABLE = new Set<string>([
  DataviewType.HeatmapAnimated,
  DataviewType.HeatmapStatic,
  DataviewType.FourwingsTileCluster,
  DataviewType.UserContext,
  DataviewType.UserPoints,
])

type Query = { id: string; value?: unknown }
type DatasetConfig = {
  endpoint: string
  datasetId: string
  query?: Query[]
  params?: Query[]
}
type AnyConfig = Record<string, any>

/** The observed shape of one resolved instance; the model predicts the same shape. */
type Resolved = {
  id: string
  dataviewId?: string
  category?: string
  config: AnyConfig
  datasetsConfig: DatasetConfig[]
  datasets: string[]
  vesselGroup: string | null
}

/** C1: a template is named by its slug, or by its id as a string or a number. */
const names = (template: Dataview, ref: unknown) =>
  ref !== undefined &&
  ref !== null &&
  (template.slug === ref || String(template.id) === String(ref))

/** C2: the vessel-groups filter as ids; a non-empty string is one id. */
const groupIdsOf = (value: unknown): string[] =>
  typeof value === 'string' ? (value ? [value] : []) : Array.isArray(value) ? value : []

/** The vessel id a pinned vessel instance id carries: after its prefix, before its version. */
const vesselIdOf = (instanceId: string) => {
  const prefix = ['vessel-encounter-', 'vessel-'].find((p) => instanceId.startsWith(p))
  return prefix ? instanceId.slice(prefix.length).split(':')[0] : instanceId
}
const baseId = (datasetId: string) => datasetId.split(':')[0]

/** C3: the instance wins by id, the template's other entries follow. */
const instanceWins = (instance: Query[] = [], template: Query[] = []) => {
  const seen = new Set<string>()
  return [...instance, ...template].filter((q) => !seen.has(q.id) && seen.add(q.id))
}

/** C3: the template's dataset configs, each overlaid by its instance match. */
const datasetConfigsOf = (
  template: Dataview,
  instance: UrlDataviewInstance,
  config: AnyConfig
): DatasetConfig[] => {
  const templateConfigs = (template.datasetsConfig ?? []) as DatasetConfig[]
  const instanceConfigs = (instance.datasetsConfig ?? []) as DatasetConfig[]
  if (!templateConfigs.length) return instanceConfigs
  const migration = (instance.datasetsConfigMigration ?? {}) as Record<string, string>
  return templateConfigs.map((tdc) => {
    const match = instanceConfigs.find(
      (idc) =>
        idc.endpoint === tdc.endpoint &&
        (tdc.endpoint !== EndpointId.Events || baseId(idc.datasetId) === baseId(tdc.datasetId))
    )
    if (match)
      return {
        ...tdc,
        ...match,
        datasetId: migration[match.datasetId] || match.datasetId,
        query: instanceWins(match.query, tdc.query),
        params: instanceWins(match.params, tdc.params),
      }
    const vesselIds = [vesselIdOf(instance.id), ...(config.relatedVesselIds ?? [])]
    return {
      ...tdc,
      datasetId: migration[tdc.datasetId] || tdc.datasetId,
      query:
        tdc.endpoint === EndpointId.Events
          ? (tdc.query ?? []).map((q) =>
              q.id === 'vessels' && !q.value ? { ...q, value: vesselIds } : q
            )
          : tdc.query,
    }
  })
}

/** C4: one membership clause per selected filter, as oracle `sql-filters` states it. */
const clausesOf = (config: AnyConfig, category: string | undefined) =>
  Object.entries(config.filters as Record<string, string[]>)
    .filter(([key, values]) => key !== 'vessel-groups' && values.length)
    .map(([key, values]) => {
      const column = key.includes('_') && category === DataviewCategory.User ? `"${key}"` : key
      const list = values.map((v) => `'${v}'`).join(', ')
      return config.filterOperators?.[key] === 'exclude'
        ? `(${column} IS NULL OR ${column} NOT IN (${list}))`
        : `${column} IN (${list})`
    })

type Expected = {
  resolved: Resolved[]
  clauses: (string[] | null)[]
  /** The id and dataviewId of each instance that names no template */
  unnamed: string[][]
}

const model = (plan: Plan): Expected => {
  const kept = plan.instances.flatMap((instance) => {
    if (!instance.id || instance.deleted) return []
    const template = plan.templates.find((t) => names(t, instance.dataviewId))
    return template ? [{ instance, template }] : []
  })
  const resolved = kept.map(({ instance, template }) => {
    const config: AnyConfig = {
      ...template.config,
      ...instance.config,
      filters: { ...template.config?.filters, ...instance.config?.filters },
    }
    config.visible = config.visible ?? true
    const category = instance.category || template.category
    const datasetsConfig = datasetConfigsOf(template, instance, config)
    const groupIds = groupIdsOf(config.filters['vessel-groups'])
    const clauses = FILTERABLE.has(config.type) ? clausesOf(config, category) : null
    if (clauses) {
      config.filter = clauses.join(' AND ')
      const prefix = config.filterOperators?.['vessel-groups'] === 'exclude' ? '!' : ''
      if (groupIds.length) config['vessel-groups'] = groupIds.map((g) => prefix + g).join(',')
    }
    return {
      item: {
        id: instance.id,
        dataviewId: template.slug,
        category,
        config,
        datasetsConfig,
        datasets: datasetsConfig.flatMap((dc) =>
          plan.datasets.some((d) => d.id === dc.datasetId) ? [dc.datasetId] : []
        ),
        vesselGroup: plan.vesselGroups.find((g) => g.id === groupIds[0])?.id ?? null,
      },
      clauses,
    }
  })
  const unnamed = plan.instances
    .filter((i) => i.id && !i.deleted && !plan.templates.some((t) => names(t, i.dataviewId)))
    .map((i) => [i.id, String(i.dataviewId)])
  return {
    resolved: json(resolved.map((r) => r.item)),
    clauses: resolved.map((r) => r.clauses),
    unnamed,
  }
}

// ─── Resolve: driver ─────────────────────────────────────────────────────────

const driver = (plan: Plan, observe: (checkpoint: string, value: unknown) => void) => {
  const warn = console.warn
  const warnings: string[] = []
  console.warn = (...args: unknown[]) => void warnings.push(args.join(' '))
  try {
    const { templates, instances, datasets, vesselGroups } = structuredClone(plan)
    const result = resolveDataviews(instances, templates, datasets, vesselGroups)
    observe(
      'resolved',
      json(
        result.map((d: AnyConfig) => ({
          id: d.id,
          dataviewId: d.dataviewId,
          category: d.category,
          config: d.config,
          datasetsConfig: d.datasetsConfig,
          datasets: (d.datasets ?? []).map((dataset: Dataset) => dataset.id),
          vesselGroup: d.vesselGroup?.id ?? null,
        }))
      )
    )
  } catch (error) {
    observe('resolved', { thrown: error instanceof Error ? error.message : String(error) })
  } finally {
    console.warn = warn
  }
  observe('warnings', warnings)
}

// ─── Resolve: check ──────────────────────────────────────────────────────────

const observed = (observations: readonly Observation[]) =>
  observations.find((o) => o.checkpoint === 'resolved')?.value

// A wrong result can hold a null entry: sort it too, so the law rejects it instead of throwing
const byId = (list?: (Query | null)[]) => {
  const idOf = (q: Query | null) => q?.id ?? ''
  return list && [...list].sort((a, b) => (idOf(a) < idOf(b) ? -1 : idOf(a) > idOf(b) ? 1 : 0))
}
const datasetConfigView = (configs: DatasetConfig[] = []) =>
  configs.map((dc) => ({ ...dc, query: byId(dc.query), params: byId(dc.params) }))

const views: Record<
  'overlay' | 'dataset configs' | 'resolved filters',
  (r: Resolved) => Record<string, unknown>
> = {
  overlay: (r: Resolved) => {
    const { filter: _filter, 'vessel-groups': _groups, ...config } = r.config ?? {}
    return {
      id: r.id,
      dataviewId: r.dataviewId,
      category: r.category,
      config,
      vesselGroup: r.vesselGroup,
    }
  },
  'dataset configs': (r: Resolved) => ({
    datasetsConfig: datasetConfigView(r.datasetsConfig),
    datasets: r.datasets,
  }),
  'resolved filters': (r: Resolved) => ({
    filter: r.config?.filter ?? null,
    'vessel-groups': r.config?.['vessel-groups'] ?? null,
  }),
}

/** One warning per instance that names no template, with its id and dataviewId; the wording is free. */
const checkWarnings = (observations: readonly Observation[], unnamed: string[][]) => {
  const warnings = observations.find((o) => o.checkpoint === 'warnings')?.value as string[]
  const matches =
    warnings.length === unnamed.length &&
    unnamed.every((parts, i) => parts.every((part) => warnings[i].includes(part)))
  return matches
    ? undefined
    : violation(
        'warnings',
        `got ${JSON.stringify(warnings)}, expected one naming each of ${JSON.stringify(unnamed)}`,
        'selection'
      )
}

/**
 * Selection owns the list itself: a throw, and the ids in order. The other laws compare their own
 * fields of each instance, and leave a list that selection rejects to selection.
 */
const checkSelection = (
  _plan: Plan,
  observations: readonly Observation[],
  expected: Expected
): Verdict => {
  const value = observed(observations)
  if (!Array.isArray(value))
    return violation('resolved', `got ${JSON.stringify(value)}`, 'selection')
  return (
    differs(
      'resolved',
      'selection',
      value.map((r: Resolved) => r.id),
      expected.resolved.map((r) => r.id)
    ) ??
    checkWarnings(observations, expected.unnamed) ??
    pass
  )
}

const checkFields =
  (law: keyof typeof views) =>
  (_plan: Plan, observations: readonly Observation[], expected: Expected): Verdict => {
    const value = observed(observations)
    if (!Array.isArray(value) || value.length !== expected.resolved.length) return pass
    const actual = (value as Resolved[]).map(views[law])
    const owed = expected.resolved.map(views[law])
    if (law === 'resolved filters') {
      // The filter's clauses are a multiset: their order is free
      const split = (filter: unknown) =>
        typeof filter === 'string' ? (filter ? filter.split(' AND ').sort() : []) : filter
      return (
        differs(
          'resolved',
          law,
          actual.map((v) => ({ ...v, filter: split(v.filter) })),
          owed.map((v, i) => ({ ...v, filter: expected.clauses[i]?.slice().sort() ?? null }))
        ) ?? pass
      )
    }
    return differs('resolved', law, actual, owed) ?? pass
  }

// ─── Resolve: reach ──────────────────────────────────────────────────────────

const STATES = [
  'deleted dropped',
  'no id dropped',
  'unknown template dropped',
  'malformed id dropped',
  'absent dataviewId dropped',
  'matched by slug',
  'matched by id string',
  'matched by id number',
  'template without slug',
  'instance config overlays',
  'filters merged',
  'visible defaulted',
  'visible false kept',
  'category overridden',
  'template without config',
  'vessel group from the template',
  'vessel group from a string',
  'vessel group not found',
  'events matched across versions',
  'events of another dataset not matched',
  'non-events matched',
  'query instance wins',
  'unmatched template config',
  'migration of a matched config',
  'migration of an unmatched config',
  'vessels query filled',
  'related ids from the instance',
  'template without dataset configs',
  'template without the datasetsConfig key',
  'dataset missing',
  'filter built',
  'exclude operator',
  'user column quoted',
  'vessel-groups excluded',
  'vessel-groups without ids',
  'non-filterable',
] as const

const reached = (plan: Plan): string[] => {
  const states = new Set<string>()
  const add = (state: (typeof STATES)[number], when: unknown) => when && states.add(state)
  const { resolved } = model(plan)
  for (const instance of plan.instances) {
    const ref = instance.dataviewId
    if (instance.deleted) states.add('deleted dropped')
    if (!instance.id) states.add('no id dropped')
    if (!instance.id || instance.deleted) continue
    const template = plan.templates.find((t) => names(t, ref))
    add('absent dataviewId dropped', ref === undefined)
    add('malformed id dropped', typeof ref === 'string' && /^\d+x$/.test(ref))
    add('unknown template dropped', ref === 'nope' || (ref !== undefined && !template))
    if (!template) continue
    add('matched by slug', template.slug === ref)
    add('matched by id string', typeof ref === 'string' && ref === String(template.id))
    add('matched by id number', typeof ref === 'number')
    add('template without slug', !template.slug)
    const iConfig: AnyConfig = instance.config ?? {}
    const tConfig: AnyConfig = template.config ?? {}
    add(
      'instance config overlays',
      Object.keys(iConfig).some((k) => k !== 'filters' && k in tConfig)
    )
    add(
      'filters merged',
      Object.keys(iConfig.filters ?? {}).length && Object.keys(tConfig.filters ?? {}).length
    )
    add('visible defaulted', (iConfig.visible ?? tConfig.visible) == null)
    add('visible false kept', (iConfig.visible ?? tConfig.visible) === false)
    add('category overridden', instance.category && instance.category !== template.category)
    add('template without config', !template.config)
    const groups = { ...tConfig.filters, ...iConfig.filters }['vessel-groups']
    add(
      'vessel group from the template',
      iConfig.filters?.['vessel-groups'] === undefined && groupIdsOf(groups).length
    )
    add('vessel group from a string', typeof groups === 'string' && groups)
    add(
      'vessel group not found',
      groupIdsOf(groups).length && !plan.vesselGroups.some((g) => g.id === groupIdsOf(groups)[0])
    )
    const tdcs = (template.datasetsConfig ?? []) as DatasetConfig[]
    const idcs = (instance.datasetsConfig ?? []) as DatasetConfig[]
    const migration = (instance.datasetsConfigMigration ?? {}) as Record<string, string>
    add('template without dataset configs', template.datasetsConfig && !tdcs.length && idcs.length)
    add('template without the datasetsConfig key', !template.datasetsConfig && idcs.length)
    for (const tdc of tdcs) {
      const sameEndpoint = idcs.filter((idc) => idc.endpoint === tdc.endpoint)
      const events = tdc.endpoint === EndpointId.Events
      const match = sameEndpoint.find(
        (idc) => !events || baseId(idc.datasetId) === baseId(tdc.datasetId)
      )
      add('events matched across versions', events && match && match.datasetId !== tdc.datasetId)
      add('events of another dataset not matched', events && sameEndpoint.length && !match)
      add('non-events matched', !events && match)
      add(
        'query instance wins',
        match?.query?.some((q) => tdc.query?.some((t) => t.id === q.id && t.value !== q.value))
      )
      add('unmatched template config', !match)
      add('migration of a matched config', match && migration[match.datasetId])
      add('migration of an unmatched config', !match && migration[tdc.datasetId])
      const fills = !match && events && tdc.query?.some((q) => q.id === 'vessels' && !q.value)
      add('vessels query filled', fills)
      add('related ids from the instance', fills && iConfig.relatedVesselIds?.length)
    }
  }
  for (const r of resolved) {
    add(
      'dataset missing',
      r.datasetsConfig.some((dc) => !plan.datasets.some((d) => d.id === dc.datasetId))
    )
    if (!FILTERABLE.has(r.config.type)) {
      states.add('non-filterable')
      continue
    }
    add('filter built', r.config.filter)
    add('exclude operator', /NOT IN/.test(r.config.filter))
    add('user column quoted', /"gear_type"/.test(r.config.filter))
    add('vessel-groups excluded', r.config['vessel-groups']?.startsWith('!'))
    add(
      'vessel-groups without ids',
      r.config.filters['vessel-groups'] !== undefined && !r.config['vessel-groups']
    )
  }
  return [...states]
}

// ─── Resolve: constructed histories ──────────────────────────────────────────

const NO_FILTERS: FiltersH = { flag: 'unset', gear_type: 'unset', 'vessel-groups': 'unset' }
const NO_OPS: OpsH = { flag: 'unset', 'vessel-groups': 'unset' }
const ALL_DATASETS = Object.fromEntries(DATASETS.map((d) => [d, true])) as Record<
  DatasetName,
  boolean
>
const template = (t: Partial<TemplateH> = {}): TemplateH => ({
  slug: true,
  config: true,
  category: DataviewCategory.Activity,
  type: DataviewType.HeatmapAnimated,
  color: 'none',
  visible: 'unset',
  filters: NO_FILTERS,
  operators: NO_OPS,
  related: 'unset',
  datasetsConfig: [],
  ...t,
})
const instance = (i: Partial<InstanceH> = {}): InstanceH => ({
  id: 'layer-1',
  deleted: false,
  ref: 'slug',
  template: 0,
  category: 'unset',
  color: 'unset',
  visible: 'unset',
  filters: NO_FILTERS,
  operators: NO_OPS,
  related: 'unset',
  datasetsConfig: null,
  migration: 'none',
  ...i,
})
const history = (
  templates: TemplateH[],
  instances: InstanceH[],
  h: Partial<Pick<History, 'datasets' | 'groups'>> = {}
): History => ({
  templates,
  instances,
  datasets: ALL_DATASETS,
  groups: { g1: true, g2: true },
  ...h,
})
const dc = (
  endpoint: EndpointId,
  dataset: DatasetName,
  query: QueryH[] | null = [],
  params: QueryH[] = []
): DcH => ({ endpoint, dataset, query, params })

const constructed: { name: string; enters: string[]; build: () => History }[] = [
  {
    name: 'dropped',
    enters: [
      'deleted dropped',
      'no id dropped',
      'unknown template dropped',
      'malformed id dropped',
      'absent dataviewId dropped',
    ],
    build: () =>
      history(
        [template(), template({ slug: false })],
        [
          instance({ deleted: true }),
          instance({ id: '' }),
          instance({ id: 'layer-2', ref: 'unknown' }),
          instance({ id: 'layer:3', ref: 'malformed' }),
          instance({ id: 'vessel-abc', ref: 'absent', template: 1 }),
        ]
      ),
  },
  {
    name: 'matched',
    enters: [
      'matched by slug',
      'matched by id string',
      'matched by id number',
      'template without slug',
    ],
    build: () =>
      history(
        [template(), template({ slug: false })],
        [
          instance({ ref: 'slug' }),
          instance({ id: 'layer-2', ref: 'idString', template: 1 }),
          instance({ id: 'vessel-abc', ref: 'idNumber' }),
        ]
      ),
  },
  {
    name: 'overlay',
    enters: [
      'instance config overlays',
      'filters merged',
      'visible defaulted',
      'visible false kept',
      'category overridden',
      'template without config',
    ],
    build: () =>
      history(
        [
          template({
            color: 'red',
            filters: { ...NO_FILTERS, flag: 'one', gear_type: 'two' },
          }),
          template({ config: false }),
        ],
        [
          instance({
            color: 'blue',
            category: DataviewCategory.Context,
            filters: { ...NO_FILTERS, flag: 'two' },
          }),
          instance({ id: 'layer-2', visible: 'false' }),
          instance({ id: 'layer:3', visible: 'null' }),
          instance({
            id: 'vessel-abc',
            template: 1,
            color: 'blue',
            filters: { ...NO_FILTERS, flag: 'one' },
          }),
        ]
      ),
  },
  {
    name: 'vessel groups',
    enters: [
      'vessel group from the template',
      'vessel group from a string',
      'vessel group not found',
      'vessel-groups excluded',
      'vessel-groups without ids',
    ],
    build: () =>
      history(
        [template({ filters: { ...NO_FILTERS, 'vessel-groups': '[g1]' } })],
        [
          instance(),
          instance({ id: 'layer-2', filters: { ...NO_FILTERS, 'vessel-groups': 'g2' } }),
          instance({
            id: 'layer:3',
            filters: { ...NO_FILTERS, 'vessel-groups': '[gX]' },
            operators: { ...NO_OPS, 'vessel-groups': 'exclude' },
          }),
          instance({
            id: 'vessel-abc',
            filters: { ...NO_FILTERS, 'vessel-groups': 'empty-string' },
          }),
        ]
      ),
  },
  {
    name: 'dataset configs',
    enters: [
      'events matched across versions',
      'events of another dataset not matched',
      'non-events matched',
      'query instance wins',
      'unmatched template config',
      'migration of a matched config',
      'migration of an unmatched config',
      'vessels query filled',
      'related ids from the instance',
      'template without dataset configs',
      'template without the datasetsConfig key',
      'dataset missing',
    ],
    build: () =>
      history(
        [
          template({
            type: DataviewType.Track,
            category: DataviewCategory.Activity,
            related: 'some',
            datasetsConfig: [
              dc(EndpointId.Events, 'ev-a:v1', [
                { id: 'vessels', value: 'none' },
                { id: 'q1', value: 'a' },
              ]),
              dc(EndpointId.Vessel, 'info:v1'),
              dc(EndpointId.Events, 'ev-b:v1', [{ id: 'vessels', value: 'none' }]),
            ],
          }),
          template({ type: DataviewType.Track, datasetsConfig: null }),
          template({ type: DataviewType.Track }),
        ],
        [
          instance({
            id: 'vessel-abc:v3',
            related: 'some',
            migration: 'info:v1',
            datasetsConfig: [
              dc(EndpointId.Events, 'ev-a:v2', [
                { id: 'q1', value: 'b' },
                { id: 'q2', value: 'a' },
              ]),
              dc(EndpointId.Vessel, 'info:v1', null, [{ id: 'q1', value: 'a' }]),
            ],
          }),
          instance({ id: 'vessel-encounter-xyz', migration: 'ev-b:v1' }),
          instance({
            id: 'layer-2',
            template: 1,
            datasetsConfig: [dc(EndpointId.Tracks, 'trk:v1')],
          }),
          instance({
            id: 'layer:3',
            template: 2,
            datasetsConfig: [dc(EndpointId.Vessel, 'info:v1')],
          }),
        ],
        { datasets: { ...ALL_DATASETS, 'ev-b:v1': false } }
      ),
  },
  {
    name: 'filters',
    enters: ['filter built', 'exclude operator', 'user column quoted', 'non-filterable'],
    build: () =>
      history(
        [
          template({
            type: DataviewType.UserContext,
            category: DataviewCategory.User,
            filters: { ...NO_FILTERS, gear_type: 'two' },
          }),
          template({ type: DataviewType.Track, filters: { ...NO_FILTERS, flag: 'one' } }),
        ],
        [
          instance({
            filters: { ...NO_FILTERS, flag: 'one' },
            operators: { ...NO_OPS, flag: 'exclude' },
          }),
          instance({ id: 'layer-2', template: 1 }),
        ]
      ),
  },
]

const resolveHistories = {
  arbitrary: historyArb,
  runs: 100,
  fixedSeeds: [SEED],
  states: [...STATES],
  constructed,
}

const mapResolved =
  (wrong: (r: Resolved, index: number) => Resolved) =>
  (trace: readonly Observation[]): readonly Observation[] =>
    trace.map((o) =>
      o.checkpoint === 'resolved' && Array.isArray(o.value)
        ? { ...o, value: (o.value as Resolved[]).map(wrong) }
        : o
    )

// ─── Resolve: laws ───────────────────────────────────────────────────────────

const AUTHORITY =
  'The JSDoc of resolveDataviews; the code comments on the uniqBy order and legacy pinned vessels; FILTERABLE_GENERATORS. Decisions by Jose Angel (GitHub j8seangel), 2026-12-18.'

oracleProperty({
  id: 'resolve-instances/selection',
  law: {
    statement:
      "For every list of instances, the output keeps, in input order, each instance that has an id, is not deleted, and names a template: its dataviewId equals the template's slug, or its id as a string or a number; the first such template is used. Each instance with an id, not deleted, that names no template is reported by one console warning, in input order, that contains its id and its dataviewId.",
    authority: `${AUTHORITY} A template is named only by its slug or its exact id: '12abc' and an absent dataviewId name none. The warning is the one resolveDataviews writes.`,
    limits:
      'Template ids are integers; slugs never look like another template id. The wording of the warning is free.',
  },
  owns: ['src/resolve-dataviews.ts#resolveDataviews'],
  histories: resolveHistories,
  resolve,
  model,
  reached,
  driver,
  check: checkSelection,
  calibrations: [
    {
      name: 'an id changed',
      law: 'selection',
      history: { constructed: 'matched' },
      corrupt: mapResolved((r, i) => (i === 0 ? { ...r, id: 'layer-9' } : r)),
    },
    {
      name: 'an instance dropped',
      law: 'selection',
      history: { constructed: 'matched' },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'resolved' ? { ...o, value: (o.value as Resolved[]).slice(1) } : o
        ),
    },
    {
      name: 'a warning lost',
      law: 'selection',
      history: { constructed: 'dropped' },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'warnings' ? { ...o, value: (o.value as string[]).slice(1) } : o
        ),
    },
  ],
})

oracleProperty({
  id: 'resolve-instances/overlay',
  law: {
    statement:
      "For every kept instance, config is the template's config (none when the template has no config) overlaid by the instance's, with filters merged key by key and visible defaulting to true; id is the instance's, dataviewId the template's slug, category the instance's if set, else the template's; vesselGroup is the group whose id is the first id of the resolved vessel-groups filter, where a non-empty string is one id.",
    authority: `${AUTHORITY} The vessel group comes from the resolved filters, and a string is one id. A template without config resolves as if its config were empty: templates come from the API.`,
    limits:
      'Fields outside the law (origin, name) are not compared. A template without config is generated although Dataview types config as required.',
  },
  owns: ['src/resolve-dataviews.ts#resolveDataviews'],
  histories: resolveHistories,
  resolve,
  model,
  reached,
  driver,
  check: checkFields('overlay'),
  calibrations: [
    {
      name: 'the template color wins',
      law: 'overlay',
      history: { constructed: 'overlay' },
      corrupt: mapResolved((r, i) =>
        i === 0 ? { ...r, config: { ...r.config, color: 'red' } } : r
      ),
    },
    {
      name: 'vessel group from the instance only',
      law: 'overlay',
      history: { constructed: 'vessel groups' },
      corrupt: mapResolved((r, i) => (i === 0 ? { ...r, vesselGroup: null } : r)),
    },
  ],
})

oracleProperty({
  id: 'resolve-instances/dataset-configs',
  law: {
    statement:
      "For every template dataset config, the first instance config with the same endpoint (for events also the same dataset id, ignoring the version) overlays it, the instance winning by id in query and params, and the matched config takes its migration id; a template config with no match stays, with its migration id and each events vessels query without a value filled with the vessel id and the resolved config's relatedVesselIds; a template with no dataset configs takes the instance's; datasets are the configs' datasets in the same order, missing ones skipped.",
    authority: `${AUTHORITY} Related vessel ids come from the resolved config.`,
    limits:
      'Dataset configs carry no filters. Query and params are compared as sets by id; their order is free.',
  },
  owns: ['src/resolve-dataviews.ts#resolveDataviews'],
  histories: resolveHistories,
  resolve,
  model,
  reached,
  driver,
  check: checkFields('dataset configs'),
  calibrations: [
    {
      name: 'the template query wins',
      law: 'dataset configs',
      history: { constructed: 'dataset configs' },
      corrupt: mapResolved((r, i) =>
        i === 0
          ? {
              ...r,
              datasetsConfig: r.datasetsConfig.map((d, j) =>
                j === 0
                  ? { ...d, query: d.query?.map((q) => (q.id === 'q1' ? { ...q, value: 'a' } : q)) }
                  : d
              ),
            }
          : r
      ),
    },
    {
      name: 'a missing dataset kept',
      law: 'dataset configs',
      history: { constructed: 'dataset configs' },
      corrupt: mapResolved((r, i) =>
        i === 0 ? { ...r, datasets: [...r.datasets, 'ev-b:v1'] } : r
      ),
    },
  ],
})

oracleProperty({
  id: 'resolve-instances/resolved-filters',
  law: {
    statement:
      "For every filterable type, config.filter is the SQL of the resolved filters, operators and category, as oracle sql-filters states it, and config['vessel-groups'] is the ids joined with ',', each prefixed with '!' when the operator is exclude, absent when there are no ids; other types get neither key.",
    authority: `${AUTHORITY} vessel-groups is absent with no ids; non-filterable types get neither key.`,
    limits:
      'Filter values are plain words, so only membership clauses occur; the SQL text itself is oracle sql-filters.',
  },
  owns: ['src/resolve-dataviews.ts#resolveDataviews'],
  histories: resolveHistories,
  resolve,
  model,
  reached,
  driver,
  check: checkFields('resolved filters'),
  calibrations: [
    {
      name: 'the instance filters only',
      law: 'resolved filters',
      history: { constructed: 'filters' },
      corrupt: mapResolved((r, i) =>
        i === 0
          ? { ...r, config: { ...r.config, filter: `(flag IS NULL OR flag NOT IN ('ESP'))` } }
          : r
      ),
    },
    {
      name: 'exclude prefix lost',
      law: 'resolved filters',
      history: { constructed: 'vessel groups' },
      corrupt: mapResolved((r, i) =>
        i === 2 ? { ...r, config: { ...r.config, 'vessel-groups': 'gX' } } : r
      ),
    },
    {
      name: 'a filter on a track',
      law: 'resolved filters',
      history: { constructed: 'filters' },
      corrupt: mapResolved((r, i) =>
        i === 1 ? { ...r, config: { ...r.config, filter: "flag IN ('ESP')" } } : r
      ),
    },
  ],
})

// ─── Merge: grammar, model, driver, check ────────────────────────────────────

const MERGE_IDS = ['a', 'b', 'c', 'd'] as const
type MergeId = (typeof MERGE_IDS)[number]
type MergeInstanceH = {
  dataviewId: 'unset' | 'x' | 'y'
  category: 'unset' | 'activity' | 'user'
  config: { k1: 'unset' | 1 | 2; k2: 'unset' | 1 | 2 } | null
  datasetsConfig: 'unset' | 'A' | 'B'
}
type MergeHistory = {
  workspace: MergeId[] | null
  url: MergeId[]
  workspaceFields: Record<MergeId, MergeInstanceH>
  urlFields: Record<MergeId, MergeInstanceH>
}
type MergePlan = { workspace: UrlDataviewInstance[] | undefined; url: UrlDataviewInstance[] }

const mergeInstanceArb: fc.Arbitrary<MergeInstanceH> = fc.record({
  dataviewId: fc.constantFrom('unset', 'x', 'y'),
  category: fc.constantFrom('unset', 'activity', 'user'),
  config: fc.option(
    fc.record({
      k1: fc.constantFrom<'unset' | 1 | 2>('unset', 1, 2),
      k2: fc.constantFrom<'unset' | 1 | 2>('unset', 1, 2),
    }),
    { nil: null }
  ),
  datasetsConfig: fc.constantFrom('unset', 'A', 'B'),
})
const fieldsArb = fc.record(
  Object.fromEntries(MERGE_IDS.map((id) => [id, mergeInstanceArb])) as Record<
    MergeId,
    fc.Arbitrary<MergeInstanceH>
  >
)
const mergeHistoryArb: fc.Arbitrary<MergeHistory> = fc.record({
  workspace: fc.option(fc.uniqueArray(fc.constantFrom(...MERGE_IDS), { maxLength: 4 }), {
    nil: null,
    freq: 8,
  }),
  url: fc.uniqueArray(fc.constantFrom(...MERGE_IDS), { maxLength: 4 }),
  workspaceFields: fieldsArb,
  urlFields: fieldsArb,
})

const mergeInstanceOf = (id: MergeId, f: MergeInstanceH) =>
  ({
    id,
    ...(f.dataviewId !== 'unset' && { dataviewId: f.dataviewId }),
    ...(f.category !== 'unset' && { category: f.category }),
    ...(f.config && {
      config: set<number>([
        ['k1', f.config.k1 === 'unset' ? null : f.config.k1],
        ['k2', f.config.k2 === 'unset' ? null : f.config.k2],
      ]),
    }),
    ...(f.datasetsConfig !== 'unset' && {
      datasetsConfig: [{ datasetId: f.datasetsConfig, endpoint: 'x', params: [] }],
    }),
  }) as UrlDataviewInstance

const mergeResolve = (h: MergeHistory): MergePlan => ({
  workspace: h.workspace?.map((id) => mergeInstanceOf(id, h.workspaceFields[id])),
  url: h.url.map((id) => mergeInstanceOf(id, h.urlFields[id])),
})

/** C5: new URL instances first, then workspace instances overlaid by their URL instance. */
const mergeModel = (plan: MergePlan) => {
  const workspace = plan.workspace ?? []
  const inWorkspace = new Set(workspace.map((w) => w.id))
  const overlaid = workspace.map((w) => {
    const u = plan.url.find((x) => x.id === w.id)
    if (!u) return w
    return {
      ...w,
      ...u,
      config: { ...w.config, ...u.config },
      datasetsConfig: u.datasetsConfig ?? w.datasetsConfig ?? [],
    }
  })
  return json([...plan.url.filter((u) => !inWorkspace.has(u.id)), ...overlaid])
}

const mergeDriver = (plan: MergePlan, observe: (checkpoint: string, value: unknown) => void) => {
  try {
    const { workspace, url } = structuredClone(plan)
    observe('merged', json(mergeWorkspaceUrlDataviewInstances(workspace, url) ?? null))
  } catch (error) {
    observe('merged', { thrown: error instanceof Error ? error.message : String(error) })
  }
}

const mergeCheck = (
  _plan: MergePlan,
  observations: readonly Observation[],
  expected: ReturnType<typeof mergeModel>
): Verdict =>
  differs(
    'merged',
    'workspace and url merge',
    observations.find((o) => o.checkpoint === 'merged')?.value,
    expected
  ) ?? pass

const MERGE_STATES = [
  'new url instance',
  'url overlays workspace',
  'workspace untouched',
  'config merged',
  'datasetsConfig from url',
  'datasetsConfig from workspace',
  'datasetsConfig defaulted',
  'url field wins',
  'absent workspace',
] as const

const mergeReached = (plan: MergePlan): string[] => {
  const states = new Set<string>()
  if (!plan.workspace) states.add('absent workspace')
  const workspace = plan.workspace ?? []
  const ws = new Set(workspace.map((w) => w.id))
  if (plan.url.some((u) => !ws.has(u.id))) states.add('new url instance')
  for (const w of workspace) {
    const u = plan.url.find((x) => x.id === w.id)
    if (!u) {
      states.add('workspace untouched')
      continue
    }
    states.add('url overlays workspace')
    if (w.config && u.config) states.add('config merged')
    states.add(
      u.datasetsConfig
        ? 'datasetsConfig from url'
        : w.datasetsConfig
          ? 'datasetsConfig from workspace'
          : 'datasetsConfig defaulted'
    )
    if (
      (u.category && u.category !== w.category) ||
      (u.dataviewId && u.dataviewId !== w.dataviewId)
    )
      states.add('url field wins')
  }
  return [...states]
}

const mergeField = (f: Partial<MergeInstanceH> = {}): MergeInstanceH => ({
  dataviewId: 'unset',
  category: 'unset',
  config: null,
  datasetsConfig: 'unset',
  ...f,
})
const mergeFields = (fields: Partial<Record<MergeId, Partial<MergeInstanceH>>>) =>
  Object.fromEntries(MERGE_IDS.map((id) => [id, mergeField(fields[id])])) as Record<
    MergeId,
    MergeInstanceH
  >

const mergeConstructed: { name: string; enters: string[]; build: () => MergeHistory }[] = [
  {
    name: 'merge',
    enters: [
      'url overlays workspace',
      'workspace untouched',
      'config merged',
      'datasetsConfig from url',
      'datasetsConfig from workspace',
      'url field wins',
    ],
    build: () => ({
      workspace: ['a', 'b', 'c', 'd'],
      url: ['d', 'b', 'c'],
      workspaceFields: mergeFields({
        b: { config: { k1: 1, k2: 1 }, datasetsConfig: 'A', category: 'activity' },
        c: { datasetsConfig: 'B' },
      }),
      urlFields: mergeFields({
        b: { config: { k1: 'unset', k2: 2 }, category: 'user', dataviewId: 'y' },
        c: {},
        d: { datasetsConfig: 'A' },
      }),
    }),
  },
  {
    name: 'new first',
    enters: ['new url instance', 'url overlays workspace', 'datasetsConfig defaulted'],
    build: () => ({
      workspace: ['a'],
      url: ['a', 'b', 'c'],
      workspaceFields: mergeFields({}),
      urlFields: mergeFields({ b: { dataviewId: 'x' }, c: { dataviewId: 'y' } }),
    }),
  },
  {
    name: 'absent workspace',
    enters: ['absent workspace', 'new url instance'],
    build: () => ({
      workspace: null,
      url: ['b', 'a'],
      workspaceFields: mergeFields({}),
      urlFields: mergeFields({ a: { config: { k1: 1, k2: 'unset' } } }),
    }),
  },
]

oracleProperty({
  id: 'resolve-instances/workspace-url-merge',
  law: {
    statement:
      "For every workspace list (an absent one is empty) and URL list, URL instances whose id is not in the workspace come first, in URL order; then workspace instances in their order, each overlaid by the URL instance with the same id, where config merges shallowly and datasetsConfig is the URL's, else the workspace's, else [].",
    authority:
      'The JSDoc and code comments of mergeWorkspaceUrlDataviewInstances. Decision by Jose Angel (GitHub j8seangel), 2026-12-18: the workspace list may be absent, and then behaves as empty.',
    limits:
      'Ids are unique and defined within each list, and no field holds an explicit undefined, as a parsed URL gives.',
  },
  owns: ['src/resolve-dataviews.ts#mergeWorkspaceUrlDataviewInstances'],
  histories: {
    arbitrary: mergeHistoryArb,
    runs: 100,
    fixedSeeds: [SEED],
    states: [...MERGE_STATES],
    constructed: mergeConstructed,
  },
  resolve: mergeResolve,
  model: mergeModel,
  reached: mergeReached,
  driver: mergeDriver,
  check: mergeCheck,
  calibrations: [
    {
      name: 'workspace first',
      law: 'workspace and url merge',
      history: { constructed: 'new first' },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'merged' && Array.isArray(o.value)
            ? { ...o, value: [...o.value].reverse() }
            : o
        ),
    },
    {
      name: 'url config replaces the workspace config',
      law: 'workspace and url merge',
      history: { constructed: 'merge' },
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === 'merged' && Array.isArray(o.value)
            ? {
                ...o,
                value: (o.value as AnyConfig[]).map((d) =>
                  d.id === 'b' ? { ...d, config: { k2: 2 } } : d
                ),
              }
            : o
        ),
    },
  ],
})
