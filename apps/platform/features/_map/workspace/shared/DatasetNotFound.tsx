import { useTranslation } from 'react-i18next'
import { useSelector } from 'react-redux'
import cx from 'classnames'

import type { UrlDataviewInstance } from '@globalfishingwatch/dataviews-client'
import { IconButton, Tooltip } from '@globalfishingwatch/ui-components'

import { selectDatasetsStatus } from 'features/_map/datasets/datasets.slice'
import { selectIsGuestUser } from 'features/_user/selectors/user.selectors'
import { AsyncReducerStatus } from 'utils/async-slice'

import LayerSwitch from './LayerSwitch'
import Remove from './Remove'

import styles from 'features/_map/workspace/shared/LayerPanel.module.css'

function DatasetNotFound({ dataview }: { dataview: UrlDataviewInstance }) {
  const isGuestUser = useSelector(selectIsGuestUser)
  // User datasets load in the background after the workspace, so they are missing for a moment
  const isLoading = useSelector(selectDatasetsStatus) === AsyncReducerStatus.Loading
  const { t } = useTranslation()
  const datasetId = dataview.datasetsConfig?.[0]?.datasetId

  if (isLoading) {
    return (
      <div className={cx(styles.LayerPanel, 'print-hidden')}>
        <div className={styles.header}>
          <LayerSwitch
            disabled
            active={dataview.config?.visible ?? true}
            className={styles.switch}
            dataview={dataview}
          />
          <span className={styles.name} />
          <IconButton loading type="default" size="small" />
        </div>
      </div>
    )
  }

  return (
    <div className={cx(styles.LayerPanel, 'print-hidden')}>
      <div className={styles.header}>
        <Tooltip content={t((t) => t.errors.datasetNotFound)}>
          <h3 className={cx(styles.name, styles.error)}>
            {isGuestUser
              ? t((t) => t.errors.datasetNotFound)
              : datasetId || t((t) => t.errors.datasetNotFound)}
          </h3>
        </Tooltip>
        <div className={styles.actions}>
          <Remove dataview={dataview} />
        </div>
      </div>
    </div>
  )
}

export default DatasetNotFound
