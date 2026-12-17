import { useTranslation } from 'react-i18next'

import type { MigramarAreaInfo } from './migramar.filters'
import { CATEGORIES, getMigramarIndicatorLabel } from './migramar.utils'
import { getMigramarSpeciesOption } from './migramarSpeciesOption'

import styles from 'features/_map/map/popups/Popup.module.css'

type MigramarAreaValueProps = {
  info: MigramarAreaInfo
}

function MigramarAreaValue({ info }: MigramarAreaValueProps) {
  const { t, i18n } = useTranslation()
  const { species, indicator, value } = info
  return (
    <div className={styles.rowText}>
      <p className={styles.rowTextSecondary}>
        {getMigramarSpeciesOption(species, i18n.language).label} -{' '}
        {getMigramarIndicatorLabel(indicator, i18n.language)}
      </p>
      <p>
        {value.category !== null && (
          <span
            style={{
              display: 'inline-block',
              width: '1rem',
              height: '1rem',
              borderRadius: '50%',
              marginRight: 'var(--space-XS)',
              verticalAlign: 'middle',
              background: CATEGORIES[value.category],
            }}
          />
        )}
        {value.category !== null &&
          `${t((t) => (t.analysis.migramar as any)[`category_${value.category}`])}: `}
        {value.status.toFixed(2)} ({value.year})
      </p>
    </div>
  )
}

export default MigramarAreaValue
