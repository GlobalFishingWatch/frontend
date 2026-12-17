import { Fragment } from 'react'
import { useTranslation } from 'react-i18next'

import type { UrlDataviewInstance } from '@globalfishingwatch/dataviews-client'

import { useMigramarShowLevels } from './migramar.hooks'
import { CATEGORIES } from './migramar.utils'

import styles from './Migramar.module.css'

function MigramarLayerLegend({ dataview }: { dataview: UrlDataviewInstance }) {
  const { t } = useTranslation()
  const showLevels = useMigramarShowLevels(dataview)
  if (!showLevels) return null
  return (
    <Fragment>
      <div className={styles.legend}>
        {Object.entries(CATEGORIES).map(([cat, color]) => (
          <div key={cat} className={styles.legendItem}>
            <span className={styles.dot} style={{ background: color }} />
            {t((t) => (t.analysis.migramar as any)[`category_${cat}`])}
          </div>
        ))}
      </div>
      <p className={styles.legendNote}>{t((t) => t.analysis.migramar.mapColorsYear)}</p>
    </Fragment>
  )
}

export default MigramarLayerLegend
