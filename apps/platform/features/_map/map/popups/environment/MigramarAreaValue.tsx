import { useTranslation } from 'react-i18next'

import type { MigramarAreaInfo } from 'features/_map/workspace/environmental/migramar/migramar.hooks'
import { CATEGORIES } from 'features/_reports/tabs/environment/migramar/migramar.utils'

import styles from '../Popup.module.css'

type MigramarAreaValueProps = {
  info: MigramarAreaInfo
}

function MigramarAreaValue({ info }: MigramarAreaValueProps) {
  const { t } = useTranslation()
  const { species, indicator, value } = info
  return (
    <div className={styles.rowText}>
      <p className={styles.rowTextSecondary}>
        {species.label} - {indicator.label}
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
