import type { SelectOption } from '@globalfishingwatch/ui-components'

import type { MigramarSpecies } from './migramar.types'

/** Common name in the UI language followed by the scientific name in italics */
export function getMigramarSpeciesOption(
  species: MigramarSpecies,
  language: string
): SelectOption & { labelString: string } {
  const common = (language === 'es' ? species.label_es : species.label_en) || species.id
  const scientific = species.label_scientific?.trim()
  return {
    id: species.id,
    label: scientific ? (
      <span>
        {/* inline style: the base reset `* { font: inherit }` makes a bare <i> upright */}
        {common} <i style={{ fontStyle: 'italic' }}>{scientific}</i>
      </span>
    ) : (
      common
    ),
    // plain text: common name only (layer panel tags, Select search)
    labelString: common,
  }
}
