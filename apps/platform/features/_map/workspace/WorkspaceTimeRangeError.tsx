import { useTranslation } from 'react-i18next'
import { useSelector } from 'react-redux'

import { Button } from '@globalfishingwatch/ui-components'

import type { TimeRange } from 'features/_map/timebar/timebar.slice'
import { useSetTimerange } from 'features/_map/timebar/timerange.hooks'
import I18nDate from 'features/i18n/i18nDate'
import { selectUrlTimeRange } from 'router/routes.selectors'

import ErrorPlaceholder from './ErrorPlaceholder'

import styles from './Workspace.module.css'

export default function WorkspaceTimeRangeError({ fix }: { fix: TimeRange }) {
  const { t } = useTranslation()
  const setTimerange = useSetTimerange()
  // null when the dates in the link cannot be read
  const urlTimeRange = useSelector(selectUrlTimeRange)

  return (
    <ErrorPlaceholder title={t((t) => t.errors.urlTimeRange)}>
      {urlTimeRange && (
        <p className={styles.wrongDates}>
          <del>
            <I18nDate date={urlTimeRange.start} /> - <I18nDate date={urlTimeRange.end} />
          </del>
        </p>
      )}
      <p data-testid="url-time-range-fix">
        {t((t) => t.errors.urlTimeRangeSuggestion)}: <br />
        <I18nDate date={fix.start} /> - <I18nDate date={fix.end} />
      </p>
      <Button className={styles.fixDatesButton} onClick={() => setTimerange(fix)}>
        {t((t) => t.errors.urlTimeRangeFix)}
      </Button>
    </ErrorPlaceholder>
  )
}
