import type { MigramarRow } from 'routes/api/migramar/$areaId'
import type { MigramarIndicator, MigramarSpecies } from 'routes/api/migramar/options'

import { serverEnv } from '../env.server'

import { loadSpreadsheetDoc } from './utils/spreadsheets'

type MigramarSheetData = {
  rows: MigramarRow[]
  species: MigramarSpecies[]
  indicators: MigramarIndicator[]
}

// The sheet changes rarely, and every uncached request costs several Google Sheets API reads
const CACHE_TTL_MS = 5 * 60 * 1000
let cache: { expiresAt: number; data: Promise<MigramarSheetData | null> } | undefined

async function loadMigramarSheetData(): Promise<MigramarSheetData | null> {
  const doc = await loadSpreadsheetDoc(serverEnv.MIGRAMAR_SPREADSHEET_ID)
  const dataSheet = doc.sheetsByTitle['data']
  const speciesSheet = doc.sheetsByTitle['species']
  const indicatorsSheet = doc.sheetsByTitle['indicators']
  if (!dataSheet || !speciesSheet || !indicatorsSheet) {
    return null
  }
  const [dataRows, speciesRows, indicatorsRows] = await Promise.all([
    dataSheet.getRows(),
    speciesSheet.getRows(),
    indicatorsSheet.getRows(),
  ])
  return {
    rows: dataRows.map((row) => row.toObject() as MigramarRow),
    species: speciesRows
      .map((row) => row.toObject() as MigramarSpecies)
      .sort((a, b) => a.label_en.localeCompare(b.label_en)),
    indicators: indicatorsRows
      .map((row) => row.toObject() as MigramarIndicator)
      .sort((a, b) => a.label_en_long.localeCompare(b.label_en_long)),
  }
}

function getMigramarSheetData() {
  if (!cache || cache.expiresAt < Date.now()) {
    const data = loadMigramarSheetData()
    cache = { expiresAt: Date.now() + CACHE_TTL_MS, data }
    data.then(
      (result) => {
        if (!result && cache?.data === data) cache = undefined
      },
      () => {
        if (cache?.data === data) cache = undefined
      }
    )
  }
  return cache.data
}

export async function getMigramarRows(areaId?: string): Promise<MigramarRow[] | null> {
  const data = await getMigramarSheetData()
  if (!data) return null
  return areaId ? data.rows.filter((row) => row.area === areaId) : data.rows
}

export async function getMigramarOptions() {
  const data = await getMigramarSheetData()
  return data && { species: data.species, indicators: data.indicators }
}
