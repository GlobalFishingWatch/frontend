import type { MigramarRow, MigramarRowYear } from 'routes/api/migramar/$areaId'
import type { MigramarIndicator } from 'routes/api/migramar/options'

// ponytail: identified by dataset id prefix while the dataset is a user upload; swap for the
// official dataset id when it exists
export const MIGRAMAR_DATASET_PREFIX = 'public-migramar-areas'

export const YEAR_REGEX = /^\d{4}$/

export const CATEGORIES: Record<number, string> = {
  1: '#c82c2c',
  2: '#ffa333',
  3: '#eac806',
  4: '#73fb73',
  5: '#077f07',
}

export function hasYearData(row: MigramarRow): boolean {
  return Object.keys(row).some(
    (key) =>
      YEAR_REGEX.test(key) &&
      (row as Record<string, string>)[key] != null &&
      (row as Record<string, string>)[key] !== ''
  )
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

/** Rows without P10-P75 thresholds have no category levels (graph dots stay default blue) */
export function hasLevels({ P10, P25, P50, P75 }: MigramarRow): boolean {
  return [P10, P25, P50, P75].every((p) => !isNaN(parseFloat(p)))
}

/** 1 (critical) to 5 (very good); inverse indicators flip the scale, a high value is critical */
export function getCategory(
  value: number,
  { P10, P25, P50, P75 }: MigramarRow,
  inverse = false
): number | null {
  const thresholds = [P10, P25, P50, P75].map((p) => parseFloat(p))
  if (thresholds.some(isNaN)) return null
  const category = thresholds.filter((t) => value >= t).length + 1
  return inverse ? 6 - category : category
}

export function getYearsFromRow(row: MigramarRow): number[] {
  return Object.keys(row)
    .filter((key) => YEAR_REGEX.test(key))
    .map(Number)
    .sort((a, b) => a - b)
}

/** Status (AVP) is the first `;`-separated value of a year cell, GAMM the second */
export function getYearStatus(row: MigramarRow, year: number): number | null {
  const raw = row[String(year) as MigramarRowYear]?.trim()
  if (!raw) return null
  const status = parseFloat(raw.split(';')[0])
  return isNaN(status) ? null : status
}

/**
 * Category colour per area slug, from the latest year with data up to endYear.
 * Areas with no data up to then are left out (drawn outline-only).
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
