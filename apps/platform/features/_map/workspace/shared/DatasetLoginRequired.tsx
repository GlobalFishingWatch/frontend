import { useTranslation } from 'react-i18next'
import cx from 'classnames'

import type { UrlDataviewInstance } from '@globalfishingwatch/dataviews-client'
import { IconButton, Spinner, Tooltip } from '@globalfishingwatch/ui-components'

import { removeUserDatasetIdSuffix } from 'features/_map/datasets/datasets.utils'
import LoginButtonWrapper from 'features/_user/LoginButtonWrapper'

import styles from 'features/_map/workspace/shared/LayerPanel.module.css'

function DatasetLoginRequired({
  dataview,
  isLoading,
}: {
  dataview: UrlDataviewInstance
  isLoading?: boolean
}) {
  const { t } = useTranslation()

  return (
    <div className={cx(styles.LayerPanel, 'print-hidden')}>
      <div className={styles.header}>
        <Tooltip content={t((t) => t.dataset.login)}>
          <h3 className={cx(styles.name, styles.error)}>
            {removeUserDatasetIdSuffix(dataview.datasetsConfig?.[0]?.datasetId) ||
              t((t) => t.errors.datasetLoginRequired)}
          </h3>
        </Tooltip>
        {isLoading ? (
          <Spinner size="tiny" />
        ) : (
          <div className={styles.actions}>
            <LoginButtonWrapper>
              <IconButton
                icon="user"
                size="small"
                tooltip={t((t) => t.dataset.login)}
                tooltipPlacement="top"
              />
            </LoginButtonWrapper>
          </div>
        )}
      </div>
    </div>
  )
}

export default DatasetLoginRequired
