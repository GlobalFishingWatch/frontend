/*
This oracle owns the frame window each heatmap tile is read with: the frames
`FourwingsHeatmapLayer` aggregates for a tile's cells, and the frames the color domain
and the positions check read from every loaded tile, while the timebar moves across
chunks and intervals and tiles load. It owns `getIntervalFrames` in `fourwings.utils.ts`
and `getCellLayerFrames` in `fourwings-tile.utils.ts`.

```ts
// timebar 2026-12-11 03:00 → 2026-12-12 03:00, HOUR
render(tile requested for any chunk) // → draws the hours that start in [03:00 Dec 11, 03:00 Dec 12)
render(tile parsed in DAY frames) // → reads no value until it reloads
render(any tile) // → draws nothing when availableIntervals is []
_calculateColorDomain() // → the domain of the window's frames over the tiles in its interval
getIsPositionsAvailable() // → the same, for the positions switch
```

Why would a tile draw cells from the day before? Deck keeps a tile's content until it
replaces it: while the tiles reload after the cache moves, and for good when the
window's start crosses midnight inside the cached range and a pan loads a new tile
under a newer chunk while the cache keeps the old one. If a cell's frames counted from
the chunk its tile was requested for, and the window's frames from the cache's chunk,
the two would differ by whole chunk units: 24 frames on HOUR, a month on DAY. After an
interval change the old content is in the other interval's frames.

Three parts make the behavior. The window is `[startTime, endTime)` and its interval.
A cell's frames are absolute: `startOffsets[s]` is the frame since the epoch of the
sublayer's first value, in the interval the tile was parsed in, so no chunk enters the
count. The cache's chunk (`tilesCache.bufferedStart`) moves on its own schedule
(debounced, and only when the window leaves the cached range) and decides only which
days a request asks for.

Window law: for every sequence of timebar moves, cache debounces and tile loads, every
tile parsed in the window's interval draws exactly the frames that start inside the
window, and its picks report that interval; a tile parsed in another interval reads no
value of its cells. Color domain law and positions law: for the same sequences,
`_calculateColorDomain` (sum and bivariate ramps) and `getIsPositionsAvailable` give
what they give over the loaded tiles in the window's interval, read with the window's
frames, tiles in another interval left out. Decision by j8seangel (GitHub j8seangel),
2026-12-15: frames outside the window are a bug, every cell aggregates the window's
frames whatever chunk its tile was requested for, and a tile parsed in another interval
is neither drawn nor read until it reloads. A break shows cells from another day
flashing on the map or staying there, or a ramp and a positions switch computed from
the wrong days.

No-interval law: for every loaded tile, a layer whose `availableIntervals` is empty
draws nothing, since no interval means no window (decision by j8seangel, 2026-12-15).
The driver renders each tile a second time with `availableIntervals: []`. Domains
compare with fields set to `undefined` left out, a representation their users cannot
tell apart.

The window model reads only the plan: the window after the last move, its interval
(the history fixes the available intervals; with HOUR and DAY both available, windows
of at most 2.5 days are HOUR and windows of 5 days or more are DAY, either side of the
3-day HOUR limit in `LIMITS_BY_INTERVAL`), and the interval length in milliseconds. Its
owed frames are `ceil(startTime / unit)` and `ceil(endTime / unit)` in frames since the
epoch, the plain reading of "the intervals that start inside the window".

The histories start a real `FourwingsHeatmapTileLayer` on a window, then move it, let
the cache debounce fire, and load tiles through the layer's own `_fetchTileData` and
the real `fetchFourwingsTileData`. The network answers empty buffers; the parser is
replaced by one cell per tile built with `getFourwingsCellTotals` from the history's
values on absolute frames, in the `interval` the parser is given. An aborted request
gives the tile no cells. After every action the driver renders each loaded tile the way
deck's `TileLayer` does (the tile layer's props, its per-tile props, the tile's
content) through `FourwingsHeatmapLayer.renderLayers`, and records whether it drew,
its frames, its cells' frame spans, and the interval a pick on it reports. A tile in
another interval passes when it is not drawn or its frames miss every span. It then
computes the color domain and the positions check twice on the same layer: over the
tiles as loaded, and over the tiles in the window's interval with `getIntervalFrames`
answering the model's frames, so a frame code wrong for every tile still differs. The
check compares each pair. A tile without cells has nothing to draw or pick, so it owes
only a render that returns.

Limits: HOUR and DAY only (MONTH and YEAR have no chunks). Zoom never changes. The
parser is replaced: its own oracle owns how cells take `startOffsets`, and the stand-in
returns every value of the tile whatever days the request covers. Deck's choice of
which tiles count as loaded is replaced by "every tile loaded so far". Time compare
reads no frames.
*/
import type { Observation, Verdict } from '@tanstack/oracles'
import { differs, oracleProperty, pass, violation } from '@tanstack/oracles'
import fc from 'fast-check'
import { afterEach, beforeEach, vi } from 'vitest'

import { GFWAPI } from '@globalfishingwatch/api-client'
import type { FourwingsFeature } from '@globalfishingwatch/deck-loaders'
import { CONFIG_BY_INTERVAL, getFourwingsCellTotals } from '@globalfishingwatch/deck-loaders'

import type * as FourwingsUtils from '#layers/fourwings/fourwings.utils'
import { makeLayer, setProps } from '#test-utils/layers'

import { FourwingsComparisonMode } from './fourwings-heatmap.types'
import { FourwingsHeatmapLayer } from './FourwingsHeatmapLayer'
import { FourwingsHeatmapTileLayer } from './FourwingsHeatmapTileLayer'

// ---------------------------------------------------------------------------
// Histories: a starting window, then moves, cache debounces and tile loads, plus the
// values the server holds for each tile, on absolute frames.
// ---------------------------------------------------------------------------

type Interval = 'HOUR' | 'DAY'
type Mode = Interval | 'MIXED'
type Action =
  | { kind: 'move'; shift: number; length: number }
  | { kind: 'debounce' }
  | { kind: 'load'; tile: number; aborted: boolean }
/** A value the server holds for a tile: `at` frames after the initial window's start frame */
type Point = { tile: number; sublayer: number; interval: Interval; at: number; value: number }
type History = {
  mode: Mode
  start: number
  length: number
  actions: Action[]
  bivariate: boolean
  maxPositions: number
  points: Point[]
}

const UNIT_MS: Record<Interval, number> = { HOUR: 3_600_000, DAY: 86_400_000 }
// Times are whole minutes after the anchor, so a window can start at 02:47. Every
// window stays between the anchor and the clock the driver sets, so `now` never clamps
const MINUTE = 60_000
const ANCHOR = Date.UTC(2020, 0, 1)
const NOW = Date.UTC(2026, 11, 15)
const TILES = 3
const MAX_ACTIONS = 8
const DAY_MINUTES = 1440

// Per mode, in minutes: window lengths and move sizes. HOUR moves cross chunk days both
// ways, DAY moves cross chunk months, MIXED lengths fall clearly on either side of the
// 3-day HOUR limit so the interval changes with them
const BOUNDS: Record<Mode, { lengths: [number, number][]; shift: number }> = {
  HOUR: { lengths: [[60, 3 * DAY_MINUTES]], shift: 3 * DAY_MINUTES },
  DAY: { lengths: [[DAY_MINUTES, 60 * DAY_MINUTES]], shift: 60 * DAY_MINUTES },
  MIXED: {
    lengths: [
      [60, 2.5 * DAY_MINUTES],
      [5 * DAY_MINUTES, 80 * DAY_MINUTES],
    ],
    shift: 40 * DAY_MINUTES,
  },
}
// Data points sit around the initial window, in frames of their interval
const POINT_RANGE: Record<Interval, [number, number]> = { HOUR: [-48, 96], DAY: [-60, 120] }

const availableIntervals = (mode: Mode): Interval[] => (mode === 'MIXED' ? ['HOUR', 'DAY'] : [mode])

/** The window's interval: HOUR below the 3-day limit when both are available */
const windowInterval = (mode: Mode, lengthMinutes: number): Interval =>
  mode !== 'MIXED' ? mode : lengthMinutes <= 3 * DAY_MINUTES ? 'HOUR' : 'DAY'

const historyFor = (mode: Mode) => {
  const b = BOUNDS[mode]
  const length = fc.oneof(...b.lengths.map(([min, max]) => fc.integer({ min, max })))
  const action: fc.Arbitrary<Action> = fc.oneof(
    {
      arbitrary: fc.record({
        kind: fc.constant('move' as const),
        shift: fc.integer({ min: -b.shift, max: b.shift }),
        length,
      }),
      weight: 3,
    },
    { arbitrary: fc.record({ kind: fc.constant('debounce' as const) }), weight: 2 },
    {
      arbitrary: fc.record({
        kind: fc.constant('load' as const),
        tile: fc.integer({ min: 0, max: TILES - 1 }),
        // an aborted request leaves the tile without cells
        aborted: fc.oneof(
          { arbitrary: fc.constant(false), weight: 4 },
          { arbitrary: fc.constant(true), weight: 1 }
        ),
      }),
      weight: 3,
    }
  )
  const point = (interval: Interval) =>
    fc.record({
      tile: fc.integer({ min: 0, max: TILES - 1 }),
      sublayer: fc.integer({ min: 0, max: 1 }),
      interval: fc.constant(interval),
      at: fc.integer({ min: POINT_RANGE[interval][0], max: POINT_RANGE[interval][1] }),
      value: fc.integer({ min: 1, max: 1000 }),
    })
  return fc.record({
    mode: fc.constant(mode),
    // moves never take the window before the anchor: the start leaves room for them
    start: fc.integer({
      min: MAX_ACTIONS * b.shift,
      max: MAX_ACTIONS * b.shift + 40 * DAY_MINUTES,
    }),
    length,
    actions: fc.array(action, { minLength: 1, maxLength: MAX_ACTIONS }),
    bivariate: fc.boolean(),
    maxPositions: fc.integer({ min: 1, max: 3000 }),
    points: fc.array(fc.oneof(point('HOUR'), point('DAY')), { maxLength: 30 }),
  })
}
const histories = fc.oneof(historyFor('HOUR'), historyFor('DAY'), historyFor('MIXED'))

// ---------------------------------------------------------------------------
// Model: the window after each action, its interval, and the frames that start inside.
// ---------------------------------------------------------------------------

type Window = { startTime: number; endTime: number; interval: Interval }
type Owed = { interval: Interval; first: number; end: number }

/** The window in force after each action, plus the starting one at index 0 */
function windows(h: History): Window[] {
  let start = h.start
  let length = h.length
  const at = (): Window => ({
    startTime: ANCHOR + start * MINUTE,
    endTime: ANCHOR + (start + length) * MINUTE,
    interval: windowInterval(h.mode, length),
  })
  const result = [at()]
  for (const action of h.actions) {
    if (action.kind === 'move') {
      start += action.shift
      length = action.length
    }
    result.push(at())
  }
  return result
}

/** Frames since the epoch of the intervals that start inside the window: [first, end) */
const model = (h: History): Owed[] =>
  windows(h).map((w) => ({
    interval: w.interval,
    first: Math.ceil(w.startTime / UNIT_MS[w.interval]),
    end: Math.ceil(w.endTime / UNIT_MS[w.interval]),
  }))

// ---------------------------------------------------------------------------
// Driver: a real heatmap tile layer and the real tile fetch, with the network and the
// parser replaced at their edges.
// ---------------------------------------------------------------------------

type Cell = FourwingsFeature

// The history the parser stand-in reads its values from, and the interval each tile was
// parsed in
let network: { h: History; parsed: Map<number, Interval> } | undefined

/** The parser's contract: one value per absolute frame of `interval`, from the epoch */
function parseTile(options: {
  fourwings: { interval: Interval; tile: { index: { x: number } } }
}): Cell[] {
  const { h, parsed } = network!
  const { interval, tile } = options.fourwings
  parsed.set(tile.index.x, interval)
  const origin = Math.floor(windows(h)[0].startTime / UNIT_MS[interval])
  const sublayers = h.bivariate ? 2 : 1
  const values: ((number | null)[] | undefined)[] = []
  const startOffsets: (number | undefined)[] = []
  for (let s = 0; s < sublayers; s++) {
    const frames = h.points
      .filter((p) => p.tile === tile.index.x && p.sublayer === s && p.interval === interval)
      .map((p) => ({ frame: origin + p.at, value: p.value }))
    if (!frames.length) continue
    const first = Math.min(...frames.map((p) => p.frame))
    const last = Math.max(...frames.map((p) => p.frame))
    const series: (number | null)[] = Array(last - first + 1).fill(null)
    for (const p of frames) series[p.frame - first] = (series[p.frame - first] ?? 0) + p.value
    values[s] = series
    startOffsets[s] = first
  }
  if (!values.some(Boolean)) return []
  return [
    {
      coordinates: [10, 10, 11, 10, 11, 11, 10, 11, 10, 10],
      properties: {
        ...getFourwingsCellTotals(Array.from({ length: sublayers }, (_, s) => values[s])),
        startOffsets,
        cellNum: tile.index.x,
        col: 0,
        row: 0,
      },
    } as unknown as Cell,
  ]
}

vi.mock('@loaders.gl/core', async (original) => ({
  ...(await original<object>()),
  parse: async (_buffers: unknown, _loader: unknown, options: Parameters<typeof parseTile>[0]) =>
    parseTile(options),
}))

/** Set only during the reference read: the window's frames, from the model */
let referenceFrames: { startFrame: number; endFrame: number } | undefined
vi.mock('#layers/fourwings/fourwings.utils', async (original) => {
  const actual = await original<typeof FourwingsUtils>()
  const getIntervalFrames: typeof actual.getIntervalFrames = (params) => {
    const frames = actual.getIntervalFrames(params)
    return frames && referenceFrames ? { ...frames, ...referenceFrames } : frames
  }
  return { ...actual, getIntervalFrames }
})

beforeEach(() => {
  vi.useFakeTimers({ now: NOW })
  vi.stubGlobal('requestAnimationFrame', (callback: () => void) => callback())
  vi.spyOn(GFWAPI, 'fetch').mockImplementation(
    async () =>
      ({
        status: 200,
        statusText: '',
        headers: new Headers(),
        arrayBuffer: async () => new ArrayBuffer(0),
      }) as never
  )
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  network = undefined
})

type Drawn = {
  tile: number
  // null for a tile without cells
  parseInterval: Interval | null
  // the chunk the tile was requested for and the cache's chunk, in frames of the window
  // interval: they tell the reach states apart
  requestBase: number
  cacheBase: number
  drew: boolean
  // the same tile drawn with no available interval: there is no window to draw
  drewWithoutInterval: boolean
  startFrame: number
  endFrame: number
  // [first frame, end frame) of each sublayer series of the tile's cell
  spans: [number, number][]
  // the interval a pick on the tile reports, the one its frames count in
  interval: string | null
}
/** A field set to `undefined` reads as one left out: either is the same domain to its users */
const definedFields = (value: object) =>
  Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined))

type Read = { colorDomain: unknown; positionsAvailable: boolean }

async function drive(h: History, observe: (checkpoint: string, value: unknown) => void) {
  network = { h, parsed: new Map() }
  const all = windows(h)
  const layer = makeLayer(
    FourwingsHeatmapTileLayer,
    {
      startTime: all[0].startTime,
      endTime: all[0].endTime,
      availableIntervals: availableIntervals(h.mode),
      comparisonMode: h.bivariate
        ? FourwingsComparisonMode.Bivariate
        : FourwingsComparisonMode.Compare,
      maxPositionsPerTile: h.maxPositions,
      sublayers: (h.bivariate ? ['ais', 'vms'] : ['ais']).map((id, i) => ({
        id,
        visible: true,
        datasets: [`ds-${i}`],
        colorRamp: i ? 'magenta' : 'teal',
      })),
    },
    { viewport: { zoom: 3, getBounds: () => [-180, -85, 180, 85] } }
  )
  const tiles = Array.from({ length: TILES }, (_, i) => ({
    index: { x: i, y: 0, z: 3 },
    isVisible: true,
  }))
  const contents = new Map<number, Cell[]>()
  const requestedAt = new Map<number, number>()

  const render = (step: number) => {
    const { interval } = all[step]
    const frameOf = CONFIG_BY_INTERVAL[interval].getIntervalFrame
    const cacheBase = frameOf(layer.state.tilesCache.bufferedStart)
    const tileLayer = layer.renderLayers()
    const drawn: Drawn[] = []
    for (const [index, content] of contents) {
      const tile = tiles[index]
      const cellLayer = makeLayer(FourwingsHeatmapLayer, {
        ...tileLayer.props,
        ...tileLayer.getSubLayerPropsByTile(tile),
        id: `cells-${index}`,
        tile,
        data: content,
      })
      const layers = cellLayer.renderLayers()
      const withoutInterval = makeLayer(FourwingsHeatmapLayer, {
        ...cellLayer.props,
        availableIntervals: [],
      }).renderLayers()
      drawn.push({
        tile: index,
        parseInterval: content.length ? network!.parsed.get(index)! : null,
        requestBase: frameOf(requestedAt.get(index)!),
        cacheBase,
        drew: layers.length > 0,
        drewWithoutInterval: withoutInterval.length > 0,
        startFrame: cellLayer.startFrame,
        endFrame: cellLayer.endFrame,
        spans: (content[0]?.properties.values ?? []).flatMap((v, s) =>
          v
            ? [
                [
                  content[0].properties.startOffsets[s],
                  content[0].properties.startOffsets[s] + v.length,
                ] as [number, number],
              ]
            : []
        ),
        // a hover on the drawn cell, with a visible value as the accessors leave it
        interval:
          content[0] && layers.length
            ? cellLayer.getPickingInfo({
                info: { object: { ...content[0], aggregatedValues: [1, 1] } },
              }).object.interval
            : null,
      })
    }
    observe('render', { step, drawn })

    // the tiles in the window's interval, read with the model's frames
    const inInterval = [...contents.entries()].flatMap(([index, content]) =>
      content.length && network!.parsed.get(index) !== interval ? [] : [content]
    )
    const read = (data: Cell[][], frames?: typeof referenceFrames): Read => {
      layer.getTilesData = () => data
      referenceFrames = frames
      try {
        return {
          colorDomain: definedFields(layer._calculateColorDomain()),
          positionsAvailable: layer.getIsPositionsAvailable(),
        }
      } finally {
        referenceFrames = undefined
      }
    }
    const owed = model(h)[step]
    observe('read', {
      step,
      loaded: read([...contents.values()]),
      reference: read(inInterval, { startFrame: owed.first, endFrame: owed.end }),
    })
  }

  try {
    render(0)
    for (const [i, action] of h.actions.entries()) {
      if (action.kind === 'move') {
        const { startTime, endTime } = all[i + 1]
        layer.updateState(setProps(layer, { startTime, endTime }))
      } else if (action.kind === 'debounce') {
        vi.runAllTimers()
      } else {
        // the fetch requests the chunk of the props, which the cache may lag behind
        requestedAt.set(action.tile, layer.getChunk().bufferedStart)
        contents.set(
          action.tile,
          await layer._fetchTileData({
            ...tiles[action.tile],
            signal: { aborted: action.aborted },
          })
        )
      }
      render(i + 1)
    }
  } catch (error) {
    observe('error', String(error))
  }
  // the debounce timer of a move with no debounce action after it
  vi.clearAllTimers()
}

// ---------------------------------------------------------------------------
// Checks
// ---------------------------------------------------------------------------

type Rendered = { step: number; drawn: Drawn[] }
type ReadPair = { step: number; loaded: Read; reference: Read }

const byCheckpoint = <T>(trace: readonly Observation[], checkpoint: string) =>
  trace.filter((o) => o.checkpoint === checkpoint).map((o) => o.value as T)

const errorOf = (trace: readonly Observation[], law: string): Verdict | undefined => {
  const error = trace.find((o) => o.checkpoint === 'error')
  return error ? violation('error', `production threw: ${String(error.value)}`, law) : undefined
}

function checkWindow(_h: History, trace: readonly Observation[], expected: Owed[]): Verdict {
  const error = errorOf(trace, 'window')
  if (error) return error
  for (const { step, drawn } of byCheckpoint<Rendered>(trace, 'render')) {
    const owed = expected[step]
    for (const d of drawn) {
      // a tile without cells has nothing to draw: its render owes only that it returned
      if (d.parseInterval === null) continue
      if (d.parseInterval !== owed.interval) {
        const read =
          d.drew && d.spans.find(([first, end]) => d.startFrame < end && first < d.endFrame)
        if (read)
          return violation(
            'render',
            `step ${step}, tile ${d.tile}: parsed in ${d.parseInterval} frames [${read[0]}, ${read[1]}), read with the ${owed.interval} window's [${d.startFrame}, ${d.endFrame})`,
            'window'
          )
        continue
      }
      if (!d.drew) return violation('render', `step ${step}, tile ${d.tile}: not drawn`, 'window')
      const actual = { first: d.startFrame, end: d.endFrame }
      const verdict =
        differs(
          'render',
          'window',
          d.interval,
          owed.interval,
          `step ${step}, tile ${d.tile}: picks report the ${d.interval} interval, owed ${owed.interval}`
        ) ??
        differs(
          'render',
          'window',
          actual,
          { first: owed.first, end: owed.end },
          `step ${step}, tile ${d.tile}: drew frames [${actual.first}, ${actual.end}), owed [${owed.first}, ${owed.end})`
        )
      if (verdict) return verdict
    }
  }
  return pass
}

function checkNoInterval(_h: History, trace: readonly Observation[]): Verdict {
  const error = errorOf(trace, 'no interval')
  if (error) return error
  for (const { step, drawn } of byCheckpoint<Rendered>(trace, 'render')) {
    const d = drawn.find((t) => t.drewWithoutInterval)
    if (d)
      return violation(
        'render',
        `step ${step}, tile ${d.tile}: drawn with no available interval`,
        'no interval'
      )
  }
  return pass
}

const checkRead =
  (law: string, field: keyof Read) =>
  (_h: History, trace: readonly Observation[]): Verdict => {
    const error = errorOf(trace, law)
    if (error) return error
    for (const { step, loaded, reference } of byCheckpoint<ReadPair>(trace, 'read')) {
      const verdict = differs(
        'read',
        law,
        loaded[field],
        reference[field],
        `step ${step}: ${field} over the tiles as loaded differs from the tiles in the window interval read with the window's frames`
      )
      if (verdict) return verdict
    }
    return pass
  }

// Reach: how each loaded tile's parse relates to the cache and the window
function reached(h: History, trace: readonly Observation[]): string[] {
  const states = new Set<string>()
  const owed = model(h)
  for (const { step, drawn } of byCheckpoint<Rendered>(trace, 'render')) {
    for (const d of drawn) {
      if (d.parseInterval === null) states.add('tile without cells')
      else if (d.parseInterval !== owed[step].interval)
        states.add('tile parsed in another interval')
      else if (d.requestBase === d.cacheBase) states.add('tile parsed with the cache base')
      else states.add('tile parsed with another base than the cache')
    }
  }
  return [...states]
}

// Constructed histories, in minutes after the anchor
const HOUR_FLOOR = MAX_ACTIONS * BOUNDS.HOUR.shift
const MIXED_FLOOR = MAX_ACTIONS * BOUNDS.MIXED.shift
const build = (b: History, patch: Partial<History>): History => ({
  ...b,
  bivariate: false,
  maxPositions: 50,
  ...patch,
})
// one value early in the window's first day and one in its second day, for every tile
const hourPoints = (values: [number, number]): Point[] =>
  [0, 1, 2].flatMap((tile) => [
    { tile, sublayer: 0, interval: 'HOUR' as const, at: 4, value: values[0] },
    { tile, sublayer: 0, interval: 'HOUR' as const, at: 28, value: values[1] },
  ])

const constructed = [
  {
    // the flash: a 24h window crosses the chunk end, the cache moves, the tile has not reloaded
    name: 'tile drawn while the tiles reload',
    enters: ['tile parsed with the cache base', 'tile parsed with another base than the cache'],
    build: (b: History): History =>
      build(b, {
        mode: 'HOUR',
        start: HOUR_FLOOR + 3 * 60,
        length: DAY_MINUTES,
        points: hourPoints([5, 900]),
        actions: [
          { kind: 'load', tile: 0, aborted: false },
          { kind: 'move', shift: DAY_MINUTES, length: DAY_MINUTES },
          { kind: 'debounce' },
        ],
      }),
  },
  {
    // a 6h window's start crosses midnight inside the cached range, then a pan loads a tile
    name: 'tile loaded after the start crosses midnight',
    enters: ['tile parsed with the cache base', 'tile parsed with another base than the cache'],
    build: (b: History): History =>
      build(b, {
        mode: 'HOUR',
        start: HOUR_FLOOR + 22 * 60,
        length: 6 * 60,
        points: hourPoints([5, 900]),
        actions: [
          { kind: 'load', tile: 0, aborted: false },
          { kind: 'move', shift: 3 * 60, length: 6 * 60 },
          { kind: 'load', tile: 1, aborted: false },
        ],
      }),
  },
  {
    // the request of a tile is aborted, so deck draws it with no cells
    name: 'tile without cells',
    enters: ['tile parsed with the cache base', 'tile without cells'],
    build: (b: History): History =>
      build(b, {
        mode: 'HOUR',
        start: HOUR_FLOOR + 3 * 60,
        length: DAY_MINUTES,
        points: hourPoints([5, 900]),
        actions: [
          { kind: 'load', tile: 0, aborted: false },
          { kind: 'load', tile: 1, aborted: true },
        ],
      }),
  },
  {
    // a 2-day HOUR window grows to 10 days: DAY interval, the HOUR tile is still loaded
    name: 'tile parsed in another interval',
    enters: ['tile parsed with the cache base', 'tile parsed in another interval'],
    build: (b: History): History =>
      build(b, {
        mode: 'MIXED',
        start: MIXED_FLOOR + 3 * 60,
        length: 2 * DAY_MINUTES,
        points: [
          ...hourPoints([5, 900]),
          { tile: 1, sublayer: 0, interval: 'DAY', at: 1, value: 40 },
        ],
        actions: [
          { kind: 'load', tile: 0, aborted: false },
          { kind: 'move', shift: 0, length: 10 * DAY_MINUTES },
          { kind: 'load', tile: 1, aborted: false },
        ],
      }),
  },
]

const states = [
  'tile parsed with the cache base',
  'tile parsed with another base than the cache',
  'tile parsed in another interval',
  'tile without cells',
]
const generated = { arbitrary: histories, runs: 50, fixedSeeds: [20261215], states, constructed }

const LIMITS =
  'HOUR and DAY only; zoom fixed; the parser replaced by cells built from absolute frames, every value whatever days the request covers; every tile loaded so far counts as loaded. Time compare is not judged.'
const AUTHORITY =
  'Decision by j8seangel (GitHub j8seangel), 2026-12-15: frames outside the window are a bug, every cell aggregates the window frames whatever chunk its tile was requested for, and a tile parsed in another interval is neither drawn nor read until it reloads.'

const mapRendered = (trace: readonly Observation[], f: (d: Drawn) => Drawn) =>
  trace.map((o) =>
    o.checkpoint === 'render'
      ? { ...o, value: { ...(o.value as Rendered), drawn: (o.value as Rendered).drawn.map(f) } }
      : o
  )
const mapLoaded = (trace: readonly Observation[], f: (r: Read) => Read) =>
  trace.map((o) =>
    o.checkpoint === 'read'
      ? { ...o, value: { ...(o.value as ReadPair), loaded: f((o.value as ReadPair).loaded) } }
      : o
  )

oracleProperty({
  id: 'frame-window',
  owns: [
    'src/layers/fourwings/fourwings.utils.ts#getIntervalFrames',
    'src/layers/fourwings/fourwings-tile.utils.ts#getCellLayerFrames',
  ],
  law: {
    statement:
      'For every sequence of timebar moves, cache debounces and tile loads, every tile parsed in the window interval draws exactly the absolute frames that start inside [startTime, endTime), and its picks report that interval; a tile parsed in another interval reads no value of its cells.',
    authority: AUTHORITY,
    limits: LIMITS,
  },
  histories: generated,
  model: (h) => model(h),
  reached,
  driver: drive,
  check: checkWindow,
  calibrations: [
    {
      name: 'stale tile counted from the cache chunk',
      law: 'window',
      history: { constructed: 'tile drawn while the tiles reload' },
      corrupt: (trace) =>
        mapRendered(trace, (d) => ({
          ...d,
          startFrame: d.startFrame + 24,
          endFrame: d.endFrame + 24,
        })),
    },
    {
      name: 'tile in another interval drawn',
      law: 'window',
      history: { constructed: 'tile parsed in another interval' },
      // drawn over its own series
      corrupt: (trace) =>
        mapRendered(trace, (d) =>
          d.spans.length
            ? { ...d, drew: true, startFrame: d.spans[0][0], endFrame: d.spans[0][1] }
            : d
        ),
    },
  ],
})

oracleProperty({
  id: 'frame-window-color-domain',
  owns: ['src/layers/fourwings/fourwings.utils.ts#getIntervalFrames'],
  law: {
    statement:
      'For every sequence of timebar moves, cache debounces and tile loads, the color domain (sum and bivariate) is the one computed over the loaded tiles in the window interval read with the window frames, tiles in another interval left out.',
    authority: AUTHORITY,
    limits: LIMITS,
  },
  histories: generated,
  model: () => undefined,
  reached,
  driver: drive,
  check: checkRead('color domain', 'colorDomain'),
  calibrations: [
    {
      name: 'a domain read from shifted frames',
      law: 'color domain',
      history: { constructed: 'tile loaded after the start crosses midnight' },
      corrupt: (trace) => mapLoaded(trace, (r) => ({ ...r, colorDomain: { domain: [1, 2, 3] } })),
    },
  ],
})

oracleProperty({
  id: 'frame-window-positions',
  owns: ['src/layers/fourwings/fourwings.utils.ts#getIntervalFrames'],
  law: {
    statement:
      'For every sequence of timebar moves, cache debounces and tile loads, getIsPositionsAvailable is what it is over the loaded tiles in the window interval read with the window frames, tiles in another interval left out.',
    authority: AUTHORITY,
    limits: LIMITS,
  },
  histories: generated,
  model: () => undefined,
  reached,
  driver: drive,
  check: checkRead('positions', 'positionsAvailable'),
  calibrations: [
    {
      name: 'positions switch flipped',
      law: 'positions',
      history: { constructed: 'tile loaded after the start crosses midnight' },
      corrupt: (trace) =>
        mapLoaded(trace, (r) => ({ ...r, positionsAvailable: !r.positionsAvailable })),
    },
  ],
})

oracleProperty({
  id: 'frame-window-no-interval',
  owns: [
    'src/layers/fourwings/fourwings.utils.ts#getIntervalFrames',
    'src/layers/fourwings/fourwings-tile.utils.ts#getCellLayerFrames',
  ],
  law: {
    statement:
      'For every loaded tile, with or without cells, a layer whose availableIntervals is empty draws nothing: there is no interval, so no window.',
    authority:
      'Decision by j8seangel (GitHub j8seangel), 2026-12-15: a layer with no available interval draws nothing.',
    limits: LIMITS,
  },
  histories: generated,
  model: () => undefined,
  reached,
  driver: drive,
  check: checkNoInterval,
  calibrations: [
    {
      name: 'tile drawn with no interval',
      law: 'no interval',
      history: { constructed: 'tile drawn while the tiles reload' },
      corrupt: (trace) => mapRendered(trace, (d) => ({ ...d, drewWithoutInterval: true })),
    },
  ],
})
