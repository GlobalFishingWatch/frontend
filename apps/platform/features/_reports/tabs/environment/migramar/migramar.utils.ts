import type { MigramarRow, MigramarRowYear } from 'routes/api/migramar/$areaId'
import type { MigramarIndicator } from 'routes/api/migramar/options'

export const MIGRAMAR_DATASET_PREFIX = 'public-migramar-areas'

/** Migramar areas are analysed by themselves: their report needs no other layer */
export const isMigramarDatasetId = (datasetIds?: string) =>
  !!datasetIds?.split(',').some((id) => id.startsWith(MIGRAMAR_DATASET_PREFIX))

// Layer option id to not filter by species or indicator: the map areas have no colours and the
// report graph has nothing selected
export const ALL_ID = 'all'

export const YEAR_REGEX = /^\d{4}$/

// end is exclusive: a range ending on Jan 1st does not include that year
export const getEndYear = (end: string) => new Date(new Date(end).getTime() - 1).getUTCFullYear()

export const CATEGORIES: Record<number, string> = {
  1: '#B40001',
  2: '#E98101',
  3: '#EED200',
  4: '#C6EE00',
  5: '#7EFF86',
}

export type MigramarYearCell = {
  value: number | null
  dispersion: number | null
  model: number | null
}

const parseSlot = (slot?: string): number | null => {
  // NA (or anything else non-numeric, e.g. an empty slot) means no value
  const value = parseFloat(slot ?? '')
  return isNaN(value) ? null : value
}

/** A year cell is `value;dispersion;model`, with NA for an empty slot (`NA;NA;NA` = no data) */
export function parseYearCell(raw?: string): MigramarYearCell {
  const [value, dispersion, model] = (raw ?? '').split(';')
  return { value: parseSlot(value), dispersion: parseSlot(dispersion), model: parseSlot(model) }
}

export function hasYearData(row: MigramarRow): boolean {
  return getYearsFromRow(row).some((year) => getYearStatus(row, year) !== null)
}

export const isInverseIndicator = (indicator?: MigramarIndicator) =>
  indicator?.inverse?.trim().toUpperCase() === 'TRUE'

/** Spreadsheet text in the UI language, falling back to the other one (only en/es exist) */
export function getMigramarText(
  item: Partial<Record<string, string>> | undefined,
  field: string,
  language: string
): string | undefined {
  const en = item?.[`${field}_en`]?.trim()
  const es = item?.[`${field}_es`]?.trim()
  return (language === 'es' ? es || en : en || es) || undefined
}

/**
 * Rows need baseline years and P10-P75 thresholds to have category levels; without either the
 * graph dots stay default blue and the area is not coloured
 */
export function hasLevels({ baseline_years, P10, P25, P50, P75 }: MigramarRow): boolean {
  return !!baseline_years?.trim() && [P10, P25, P50, P75].every((p) => !isNaN(parseFloat(p)))
}

/** 1 (critical) to 5 (very good); inverse indicators flip the scale, a high value is critical */
export function getCategory(value: number, row: MigramarRow, inverse = false): number | null {
  if (!hasLevels(row)) return null
  const thresholds = [row.P10, row.P25, row.P50, row.P75].map((p) => parseFloat(p))
  const category = thresholds.filter((t) => value >= t).length + 1
  return inverse ? 6 - category : category
}

export type MigramarModelSummary = {
  pValue: string | null
  estimatedInitial: string | null
  estimatedFinal: string | null
  netChange: string | null
}

const parseNumber = (raw?: string): number | null => {
  const value = parseFloat(raw ?? '')
  return isNaN(value) ? null : value
}

/**
 * Model summary values, formatted as the build list asks: p-values run from 0.001 to 1 and
 * anything smaller shows as <0.001; estimated values have two decimals; net change (a percent)
 * has a minus sign for a fall and no sign for a rise. null when the row has no value.
 */
export function getMigramarModelSummary(row: MigramarRow): MigramarModelSummary | null {
  const p = parseNumber(row.significance_p)
  const initial = parseNumber(row.Estimated_initial_value)
  const final = parseNumber(row.Estimated_final_value)
  const net = parseNumber(row.Net_percent_range)
  if (p === null && initial === null && final === null && net === null) return null
  // round first so a tiny fall does not show as -0.00%
  const netRounded = net === null ? null : Number(net.toFixed(2)) || 0
  return {
    pValue: p === null ? null : p < 0.001 ? '<0.001' : String(Number(Math.min(p, 1).toFixed(3))),
    estimatedInitial: initial === null ? null : initial.toFixed(2),
    estimatedFinal: final === null ? null : final.toFixed(2),
    netChange: netRounded === null ? null : `${netRounded.toFixed(2)}%`,
  }
}

export function getYearsFromRow(row: MigramarRow): number[] {
  return Object.keys(row)
    .filter((key) => YEAR_REGEX.test(key))
    .map(Number)
    .sort((a, b) => a - b)
}

/** Status (AVP) is the indicator value, the first slot of a year cell */
export function getYearStatus(row: MigramarRow, year: number): number | null {
  return parseYearCell(row[String(year) as MigramarRowYear]).value
}

/**
 * Category colour per area slug, from the latest year with data up to endYear.
 * Areas with no data up to then or no category levels are left out (drawn outline-only).
 */
export function getMigramarAreaColors(
  rows: MigramarRow[],
  { species, indicator, endYear, inverse }: MigramarAreaColorsParams
): Record<string, string> {
  const colors: Record<string, string> = {}
  rows.forEach((row) => {
    if (row.species !== species || row.indicator !== indicator) return
    const value = getMigramarRowValue(row, endYear, inverse)
    if (value?.category) colors[row.area] = CATEGORIES[value.category]
  })
  return colors
}

export type MigramarRowValue = { year: number; status: number; category: number | null }

/** Status and category of the latest year with data up to endYear */
export function getMigramarRowValue(
  row: MigramarRow,
  endYear: number,
  inverse = false
): MigramarRowValue | null {
  const year = getYearsFromRow(row)
    .filter((y) => y <= endYear && getYearStatus(row, y) !== null)
    .at(-1)
  if (year === undefined) return null
  const status = getYearStatus(row, year)!
  return { year, status, category: getCategory(status, row, inverse) }
}

export type MigramarAreaColorsParams = {
  species: string
  indicator: string
  endYear: number
  inverse?: boolean
}
