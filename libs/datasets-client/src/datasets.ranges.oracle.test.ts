/*
This oracle owns the color steps `getDatasetRangeSteps({ min, max })` spreads over a value range,
checked on the array it returns. It owns `src/datasets.ranges.ts#getDatasetRangeSteps`.

```ts
getDatasetRangeSteps({ min: 0, max: 9 }) // → [0, 1, 2, …, 9]: 10 evenly spaced steps
getDatasetRangeSteps({ min: -2, max: 0 }) // → [-2, …, 0]: the last step is max, even when it is 0
getDatasetRangeSteps({ min: 5 }) // → [5, 5, …, 5]: a missing max is max = min, never NaN
```

Why would `{ min: -2, max: 0 }` end at `-1.99999`? A fallback for a missing `max` written as
`max || min + 0.00001` takes `0` for missing too, so every range that ends at zero, such as a
depth or an elevation, loses its top.

- range steps: for every finite `min ≤ max`, or a finite `min` with `max` missing (read as
  `max = min`), the result has `COLOR_RAMP_DEFAULT_NUM_STEPS` (10) numbers, the first exactly
  `min`, the last exactly `max`, and the i-th `min + (max − min) · i / 9` up to rounding.

Authority: decision by Jose Angel (GitHub j8seangel), 2026-12-17: the steps span the whole range,
`max` included when it is 0. The caller `libs/deck-layer-composer/src/resolvers/user.ts` reads
them as the `steps` of a polygon color filter whose enum is `[min, max]`. Decision by Jose Angel
(GitHub j8seangel), 2026-12-17: an enum with no `max` (a dataset saved with one value) gives flat
steps at `min`, not NaN steps that paint every polygon black; equal ends give flat steps.

How the oracle knows: histories give two numbers and whether `max` is missing; `resolve` orders
them into `min ≤ max`, or drops `max`. Zero, negative, equal and missing ends are constructed. The model computes each step from the
law's formula; the check compares the length, both ends exactly, and every inner step within
1e-9 of the range's span.

Limits: `min` and `max` lie in ±1e12, so the span does not overflow. `min > max` (a reversed
enum) is not generated: the caller reads the enum as `[min, max]`.
*/

import type { Observation, Verdict } from '@tanstack/oracles'
import { differs, oracleProperty, pass, violation } from '@tanstack/oracles'
import fc from 'fast-check'

import { COLOR_RAMP_DEFAULT_NUM_STEPS } from './datasets.config'
import { getDatasetRangeSteps } from './datasets.ranges'

const SEED = 20261215
const BOUND = 1e12

type History = { a: number; b: number; maxMissing: boolean }
type Plan = { min: number; max?: number }

const numberArb = fc.oneof(
  fc.integer({ min: -1000, max: 1000 }),
  fc.double({ min: -BOUND, max: BOUND, noNaN: true })
)
const historyArb: fc.Arbitrary<History> = fc.record({
  a: numberArb,
  b: numberArb,
  maxMissing: fc.boolean(),
})

// Legality: min ≤ max, or max missing
const resolve = ({ a, b, maxMissing }: History): Plan =>
  maxMissing ? { min: a } : { min: Math.min(a, b), max: Math.max(a, b) }

/** the top of the range: a missing max is max = min */
const topOf = ({ min, max }: Plan) => max ?? min

/** range steps: the law's formula, step i of COLOR_RAMP_DEFAULT_NUM_STEPS */
const model = (plan: Plan): number[] => {
  const { min } = plan
  const max = topOf(plan)
  const last = COLOR_RAMP_DEFAULT_NUM_STEPS - 1
  return Array.from({ length: COLOR_RAMP_DEFAULT_NUM_STEPS }, (_, i) =>
    i === last ? max : min + ((max - min) * i) / last
  )
}

const check = (plan: Plan, observations: readonly Observation[], expected: number[]): Verdict => {
  const steps = observations.find((o) => o.checkpoint === 'steps')?.value
  if (!Array.isArray(steps))
    return violation('steps', `got ${JSON.stringify(steps)}`, 'range steps')
  const lengthDiff = differs('steps', 'range steps', steps.length, expected.length)
  if (lengthDiff) return lengthDiff
  // Ends compare as numbers: -0 and 0 are the same end
  const first = steps[0] as number
  const last = steps[steps.length - 1] as number
  const top = topOf(plan)
  const ends =
    first !== plan.min
      ? violation('steps', `first step ${first}, expected ${plan.min}`, 'range steps')
      : last !== top
        ? violation('steps', `last step ${last}, expected ${top}`, 'range steps')
        : undefined
  if (ends) return ends
  // rounding: a few ulps of the ends' magnitude (at least a few subnormals), and a hair of the span
  const magnitude = Math.max(Math.abs(plan.min), Math.abs(top))
  const tolerance = 1e-9 * (top - plan.min) + 8 * Number.EPSILON * magnitude + 4 * Number.MIN_VALUE
  const off = expected.findIndex((e, i) => !(Math.abs((steps[i] as number) - e) <= tolerance))
  return off === -1
    ? pass
    : violation('steps', `step ${off} is ${steps[off]}, expected ${expected[off]}`, 'range steps')
}

const replaceSteps =
  (wrong: (steps: number[]) => number[]) =>
  (trace: readonly Observation[]): readonly Observation[] =>
    trace.map((o) => (o.checkpoint === 'steps' ? { ...o, value: wrong(o.value as number[]) } : o))

oracleProperty({
  id: 'datasets-ranges/range-steps',
  law: {
    statement:
      'For every finite min ≤ max, or a finite min with max missing (read as max = min), getDatasetRangeSteps({ min, max }) returns COLOR_RAMP_DEFAULT_NUM_STEPS (10) numbers, the first exactly min, the last exactly max, and the i-th min + (max − min)·i/9 up to rounding.',
    authority:
      'Decision by Jose Angel (GitHub j8seangel), 2026-12-17: the steps span the whole range, max included when it is 0; a missing max gives flat steps at min. Caller libs/deck-layer-composer/src/resolvers/user.ts.',
    limits: 'min and max lie in ±1e12. min > max is not generated.',
  },
  owns: ['src/datasets.ranges.ts#getDatasetRangeSteps'],
  histories: {
    arbitrary: historyArb,
    runs: 200,
    fixedSeeds: [SEED],
    states: ['max is zero', 'min is zero', 'negative range', 'equal ends', 'max missing'],
    constructed: [
      {
        // The defect: a max of 0 was read as missing
        name: 'max is zero',
        enters: ['max is zero', 'negative range'],
        build: (): History => ({ a: -2, b: 0, maxMissing: false }),
      },
      {
        name: 'min is zero',
        enters: ['min is zero'],
        build: (): History => ({ a: 0, b: 9, maxMissing: false }),
      },
      {
        name: 'equal ends',
        enters: ['equal ends'],
        build: (): History => ({ a: 5, b: 5, maxMissing: false }),
      },
      {
        // The defect: a missing max gave NaN steps
        name: 'max missing',
        enters: ['max missing'],
        build: (): History => ({ a: 5, b: 0, maxMissing: true }),
      },
    ],
  },
  resolve,
  model,
  reached: (plan) =>
    [
      plan.max === 0 && 'max is zero',
      plan.min === 0 && 'min is zero',
      plan.min < 0 && 'negative range',
      plan.max === plan.min && 'equal ends',
      plan.max === undefined && 'max missing',
    ].filter((s): s is string => typeof s === 'string'),
  driver: (plan, observe) => {
    try {
      observe('steps', getDatasetRangeSteps(plan))
    } catch (error) {
      observe('steps', { thrown: error instanceof Error ? error.message : String(error) })
    }
  },
  check,
  calibrations: [
    {
      name: 'a zero max read as missing',
      law: 'range steps',
      history: { constructed: 'max is zero' },
      corrupt: replaceSteps((steps) => [...steps.slice(0, -1), -1.99999]),
    },
    {
      name: 'one step short',
      law: 'range steps',
      history: { constructed: 'min is zero' },
      corrupt: replaceSteps((steps) => steps.slice(1)),
    },
    {
      name: 'a missing max gives NaN steps',
      law: 'range steps',
      history: { constructed: 'max missing' },
      corrupt: replaceSteps((steps) => steps.map(() => Number.NaN)),
    },
  ],
})
