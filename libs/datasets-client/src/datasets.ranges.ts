import { scaleLinear } from 'd3-scale'

import { COLOR_RAMP_DEFAULT_NUM_STEPS } from './datasets.config'

// A missing max (an enum saved with one value) gives flat steps at min, never NaN steps
export const getDatasetRangeSteps = ({ min, max }: { min: number; max?: number }) => {
  const rampScale = scaleLinear()
    .range([min, max ?? min])
    .domain([0, 1])
  const numSteps = COLOR_RAMP_DEFAULT_NUM_STEPS
  const steps = [...Array(numSteps)]
    .map((_, i) => i / (numSteps - 1))
    .map((value) => rampScale(value) as number)
  return steps
}
