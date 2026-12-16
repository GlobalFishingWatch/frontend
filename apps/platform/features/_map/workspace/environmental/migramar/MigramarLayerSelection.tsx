import { useTranslation } from 'react-i18next'

import type { UrlDataviewInstance } from '@globalfishingwatch/dataviews-client'
import { TagList } from '@globalfishingwatch/ui-components'

import { ALL_ID } from 'features/_reports/tabs/environment/migramar/migramar.utils'

import { useMigramarLayerSelection } from './migramar.hooks'

import styles from 'features/_map/workspace/shared/LayerPanel.module.css'

/** Selected species/indicator as tags, like filters on other layers */
function MigramarLayerSelection({ dataview }: { dataview: UrlDataviewInstance }) {
  const { t } = useTranslation()
  const { species, indicator, allOption, selectSpecies, selectIndicator } =
    useMigramarLayerSelection(dataview)
  const fields = [
    {
      id: 'species',
      label: t((t) => t.analysis.migramar.species),
      option: species,
      onSelect: selectSpecies,
    },
    {
      id: 'indicator',
      label: t((t) => t.analysis.migramar.indicator),
      option: indicator,
      onSelect: selectIndicator,
    },
  ]
  if (!species && !indicator) return null
  return (
    <div className={styles.filters}>
      {fields.map(
        ({ id, label, option, onSelect }) =>
          option && (
            <div key={id} className={styles.filter}>
              <label className={styles.tagListLabel}>{label}</label>
              <TagList
                // TagItem labels are plain text; the species label is JSX (italic scientific name)
                tags={[
                  { id: String(option.id), label: option.labelString ?? String(option.label) },
                ]}
                className={styles.tagList}
                onRemove={option.id !== ALL_ID ? () => onSelect(allOption) : undefined}
              />
            </div>
          )
      )}
    </div>
  )
}

export default MigramarLayerSelection
