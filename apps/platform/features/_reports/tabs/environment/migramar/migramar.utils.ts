import type { MigramarRow, MigramarRowYear } from 'routes/api/migramar/$areaId'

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

/** Rows without P20-P80 thresholds have no category levels (graph dots stay default blue) */
export function hasLevels({ P20, P40, P60, P80 }: MigramarRow): boolean {
  return [P20, P40, P60, P80].every((p) => !isNaN(parseFloat(p)))
}

export function getCategory(value: number, { P20, P40, P60, P80 }: MigramarRow): number | null {
  const p20 = parseFloat(P20)
  const p40 = parseFloat(P40)
  const p60 = parseFloat(P60)
  const p80 = parseFloat(P80)
  if (isNaN(p20) || isNaN(p40) || isNaN(p60) || isNaN(p80)) return null
  if (value < p20) return 1
  if (value < p40) return 2
  if (value < p60) return 3
  if (value < p80) return 4
  return 5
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
  { species, indicator, endYear }: MigramarAreaColorsParams
): Record<string, string> {
  const colors: Record<string, string> = {}
  rows.forEach((row) => {
    if (row.species !== species || row.indicator !== indicator) return
    const value = getMigramarRowValue(row, endYear)
    if (value?.category) colors[row.area] = CATEGORIES[value.category]
  })
  return colors
}

export type MigramarRowValue = { year: number; status: number; category: number | null }

/** Status and category of the latest year with data up to endYear */
export function getMigramarRowValue(row: MigramarRow, endYear: number): MigramarRowValue | null {
  const year = getYearsFromRow(row)
    .filter((y) => y <= endYear && getYearStatus(row, y) !== null)
    .at(-1)
  if (year === undefined) return null
  const status = getYearStatus(row, year)!
  return { year, status, category: getCategory(status, row) }
}

export type MigramarAreaColorsParams = {
  species: string
  indicator: string
  endYear: number
}
