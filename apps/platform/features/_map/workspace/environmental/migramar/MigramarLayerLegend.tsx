import { useTranslation } from 'react-i18next'

import { CATEGORIES } from 'features/_reports/tabs/environment/migramar/migramar.utils'

import styles from './Migramar.module.css'

function MigramarLayerLegend() {
  const { t } = useTranslation()
  return (
    <div className={styles.legend}>
      {Object.entries(CATEGORIES).map(([cat, color]) => (
        <div key={cat} className={styles.legendItem}>
          <span className={styles.dot} style={{ background: color }} />
          {t((t) => (t.analysis.migramar as any)[`category_${cat}`])}
        </div>
      ))}
    </div>
  )
}

export default MigramarLayerLegend
