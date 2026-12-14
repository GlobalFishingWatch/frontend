import { useTranslation } from 'react-i18next'
import { useSelector } from 'react-redux'
import cx from 'classnames'

import { Button } from '@globalfishingwatch/ui-components'

import downloadPopupImage from 'assets/images/download-popup.jpg'
import { useTimerangeConnect } from 'features/_map/timebar/timerange.hooks'
import { selectIsGlobalReport } from 'features/_reports/report-area/area-reports.selectors'

import { getDownloadReportSupported } from './download.utils'

import styles from './DownloadModal.module.css'

function DownloadActivityProductsBanner() {
  const { t } = useTranslation()
  const { start, end } = useTimerangeConnect()
  const isGlobalReport = useSelector(selectIsGlobalReport)
  const isDownloadReportSupported = getDownloadReportSupported(start, end, isGlobalReport)

  return (
    <div
      className={cx(styles.downloadFooterContainer, styles.open)}
      style={{ backgroundImage: `url(${downloadPopupImage})` }}
    >
      {!isDownloadReportSupported ? (
        <div className={styles.downloadFooter}>
          <p className={styles.downloadLabel}>{t((t) => t.download.fullDataset)}</p>
          <Button
            className={styles.downloadBtn}
            href="https://globalfishingwatch.org/data-download/datasets/public-fishing-effort"
            target="_blank"
          >
            {t((t) => t.download.dataPortal)}
          </Button>
        </div>
      ) : (
        <div className={styles.downloadFooter}>
          <p className={styles.downloadLabel}>{t((t) => t.download.doYouNeedAnAPI)}</p>
          <Button
            className={styles.downloadBtn}
            href="https://globalfishingwatch.org/our-apis/documentation?utm_source=map&utm_medium=banner&utm_campaign=download_activity#create-a-report-of-a-specified-region"
            target="_blank"
          >
            {t((t) => t.download.apiPortal)}
          </Button>
        </div>
      )}
    </div>
  )
}

export default DownloadActivityProductsBanner
