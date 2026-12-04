import type { MigramarRow } from 'routes/api/migramar/$areaId'

import { serverEnv } from '../env.server'

import { loadSpreadsheetDoc } from './utils/spreadsheets'

export async function getMigramarRows(areaId?: string): Promise<MigramarRow[] | null> {
  const doc = await loadSpreadsheetDoc(serverEnv.MIGRAMAR_SPREADSHEET_ID)
  const sheet = doc.sheetsByTitle['data']
  if (!sheet) return null
  const rows = await sheet.getRows()
  return rows
    .filter((row) => !areaId || row.get('area') === areaId)
    .map((row) => {
      // contact_info holds personal names/emails: never send it to the browser
      const { contact_info: _contactInfo, ...rest } = row.toObject()
      return rest as MigramarRow
    })
}
