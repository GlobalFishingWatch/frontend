import { Trans, useTranslation } from 'react-i18next'
import type { DateTimeFormatOptions } from 'luxon'

import type { TimeRange } from 'features/_map/timebar/timebar.slice'
import type { UrlTimeRangeAdjustment } from 'features/_map/timebar/timerange-url.utils'
import I18nDate from 'features/i18n/i18nDate'

import styles from './Workspace.module.css'

const FORMAT_BY_INTERVAL: Record<UrlTimeRangeAdjustment['interval'], DateTimeFormatOptions> = {
  MONTH: { month: 'short', year: 'numeric' },
  YEAR: { year: 'numeric' },
}

// Trans drops the children of self-closing tags, so the dates go in props
const RequestedDates = ({ start, end }: TimeRange) => (
  <del>
    <I18nDate date={start} /> - <I18nDate date={end} />
  </del>
)

type AdjustedDatesProps = TimeRange & { format: DateTimeFormatOptions }

const AdjustedDates = ({ start, end, format }: AdjustedDatesProps) => (
  <strong>
    <I18nDate date={start} format={format} /> - {/* The end is exclusive */}
    <I18nDate date={Date.parse(end) - 1} format={format} />
  </strong>
)

type WorkspaceTimeRangeToastProps = {
  adjustment: UrlTimeRangeAdjustment
}

export default function WorkspaceTimeRangeToast({ adjustment }: WorkspaceTimeRangeToastProps) {
  const { t } = useTranslation()
  const { interval, requested, adjusted } = adjustment

  return (
    <div className={styles.timeRangeToast} data-testid="url-time-range-adjusted">
      <p>
        {interval === 'YEAR'
          ? t((t) => t.workspace.linkDatesAdjustedYears)
          : t((t) => t.workspace.linkDatesAdjustedMonths)}
      </p>
      <p>
        <Trans
          i18nKey={(t) => t.workspace.linkDatesAdjusted}
          components={{
            requested: <RequestedDates {...requested} />,
            adjustedDate: <AdjustedDates {...adjusted} format={FORMAT_BY_INTERVAL[interval]} />,
          }}
        />
      </p>
    </div>
  )
}
