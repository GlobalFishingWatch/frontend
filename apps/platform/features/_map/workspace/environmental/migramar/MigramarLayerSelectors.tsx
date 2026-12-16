import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import type { UrlDataviewInstance } from '@globalfishingwatch/dataviews-client'
import type { SelectOption } from '@globalfishingwatch/ui-components'
import { Button, IconButton, Select } from '@globalfishingwatch/ui-components'

import { useLayerFilterState } from 'features/_map/workspace/shared/LayerFilters.hooks'
import { getMigramarText } from 'features/_reports/tabs/environment/migramar/migramar.utils'

import {
  getMigramarIndicatorUpdate,
  getMigramarSpeciesUpdate,
  useMigramarLayerSelection,
} from './migramar.hooks'

import filterStyles from '../../shared/LayerFilters.module.css'
import styles from './Migramar.module.css'

type MigramarSelectorProps = {
  label: string
  info?: string
  placeholder: string
  options: SelectOption[]
  selected?: SelectOption
  onSelect: (option: SelectOption) => void
}

function MigramarSelector({
  label,
  info,
  placeholder,
  options,
  selected,
  onSelect,
}: MigramarSelectorProps) {
  const ref = useRef<HTMLDivElement>(null)
  const [direction, setDirection] = useState<'top' | 'bottom'>('bottom')
  // Open upwards when the options list (max-height 24rem) would overflow the viewport bottom,
  // e.g. when the layer is at the bottom of the sidebar. Measured on pointer down, before the
  // click opens the list: Select's onToggleButtonClick would replace its open handler instead
  const updateDirection = () => {
    const rect = ref.current?.getBoundingClientRect()
    if (!rect) return
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 10
    const spaceBelow = window.innerHeight - rect.bottom
    setDirection(spaceBelow < 24 * rem && rect.top > spaceBelow ? 'top' : 'bottom')
  }
  return (
    <div className={styles.selectors} ref={ref} onPointerDownCapture={updateDirection}>
      <div className={styles.labelRow}>
        <label>{label}</label>
        {info && (
          <span className={styles.labelInfo}>
            <IconButton icon="info" size="tiny" tooltip={info} tooltipPlacement="top" />
          </span>
        )}
      </div>
      {options.length === 1 ? (
        <p className={styles.singleOption}>{selected?.label}</p>
      ) : (
        <Select
          className={styles.select}
          options={options}
          selectedOption={selected}
          onSelect={onSelect}
          placeholder={placeholder}
          direction={direction}
        />
      )}
    </div>
  )
}

const NO_CATEGORY_DATAVIEWS: UrlDataviewInstance[] = []

type MigramarLayerSelectorsProps = {
  dataview: UrlDataviewInstance
  onConfirmCallback: () => void
}

function MigramarLayerSelectors({
  dataview: baseDataview,
  onConfirmCallback,
}: MigramarLayerSelectorsProps) {
  const { t, i18n } = useTranslation()
  // dataview has the changes not confirmed yet
  const { dataview, onDataviewFilterChange, onConfirmFilters } = useLayerFilterState({
    baseDataview,
    // only used by "apply to all", not available here
    categoryDataviews: NO_CATEGORY_DATAVIEWS,
    onConfirmCallback,
  })
  const { speciesOptions, indicatorOptions, species, indicator, indicatorData, loading } =
    useMigramarLayerSelection(dataview)

  if (loading || !speciesOptions.length) return null

  return (
    <div className={styles.container}>
      <MigramarSelector
        label={t((t) => t.analysis.migramar.species)}
        placeholder={t((t) => t.analysis.migramar.selectSpecies)}
        options={speciesOptions}
        selected={species}
        onSelect={(option: SelectOption) =>
          onDataviewFilterChange(getMigramarSpeciesUpdate(dataview, option))
        }
      />
      {indicatorOptions.length > 0 && (
        <MigramarSelector
          label={t((t) => t.analysis.migramar.indicator)}
          info={getMigramarText(indicatorData, 'description', i18n.language)}
          placeholder={t((t) => t.analysis.migramar.selectIndicator)}
          options={indicatorOptions}
          selected={indicator}
          onSelect={(option: SelectOption) =>
            onDataviewFilterChange(getMigramarIndicatorUpdate(dataview, option))
          }
        />
      )}
      <div className={filterStyles.footer}>
        <Button onClick={() => onConfirmFilters()} testId="confirm-filters-button">
          {t((t) => t.common.confirm)}
        </Button>
      </div>
    </div>
  )
}

export default MigramarLayerSelectors
