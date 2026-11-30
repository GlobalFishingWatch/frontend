import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import type { UrlDataviewInstance } from '@globalfishingwatch/dataviews-client'
import type { SelectOption } from '@globalfishingwatch/ui-components'
import { Select } from '@globalfishingwatch/ui-components'

import { useMigramarLayerSelection } from './migramar.hooks'

import styles from './Migramar.module.css'

type MigramarSelectorProps = {
  label: string
  placeholder: string
  options: SelectOption[]
  selected?: SelectOption
  onSelect: (option: SelectOption) => void
}

function MigramarSelector({
  label,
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
      <label>{label}</label>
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

function MigramarLayerSelectors({ dataview }: { dataview: UrlDataviewInstance }) {
  const { t } = useTranslation()
  const {
    speciesOptions,
    indicatorOptions,
    species,
    indicator,
    selectSpecies,
    selectIndicator,
    loading,
  } = useMigramarLayerSelection(dataview)

  if (loading || !speciesOptions.length) return null

  return (
    <div className={styles.container}>
      <MigramarSelector
        label={t((t) => t.analysis.migramar.species)}
        placeholder={t((t) => t.analysis.migramar.selectSpecies)}
        options={speciesOptions}
        selected={species}
        onSelect={selectSpecies}
      />
      {indicatorOptions.length > 0 && (
        <MigramarSelector
          label={t((t) => t.analysis.migramar.indicator)}
          placeholder={t((t) => t.analysis.migramar.selectIndicator)}
          options={indicatorOptions}
          selected={indicator}
          onSelect={selectIndicator}
        />
      )}
    </div>
  )
}

export default MigramarLayerSelectors
