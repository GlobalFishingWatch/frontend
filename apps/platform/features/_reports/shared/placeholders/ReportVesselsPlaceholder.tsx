import { Fragment } from 'react'
import cx from 'classnames'

import { ReportBarGraphPlaceholder } from 'features/_reports/shared/placeholders/ReportBarGraphPlaceholder'
import { ReportSlowLoading } from 'features/_reports/shared/placeholders/ReportSlowLoading'

import styles from './placeholders.module.css'

export default function ReportVesselsPlaceholder({
  children,
  showGraph = true,
  showGraphHeader = true,
  showSearch = true,
  animate = true,
  showSlowLoading = false,
  slowLoadingStartedAt,
  className,
}: {
  children?: React.ReactNode
  showGraph?: boolean
  showGraphHeader?: boolean
  showSearch?: boolean
  animate?: boolean
  showSlowLoading?: boolean
  slowLoadingStartedAt?: number | null
  className?: string
}) {
  const tableRows = Array(11).fill('')
  return (
    <Fragment>
      <div className={cx(styles.container, styles.relative, className)}>
        <div className={cx({ [styles.faint]: children !== undefined })}>
          <div className={cx(styles.flex, styles.column)}>
            {/* header */}
            {showGraphHeader && (
              <div style={{ width: '100%' }} className={cx(styles.flex, styles.spaceBetween)}>
                <div
                  style={{ maxWidth: '10rem' }}
                  className={cx(styles.block, styles.grow, { [styles.animate]: animate })}
                />
                <div
                  style={{ maxWidth: '20rem' }}
                  className={cx(styles.block, styles.grow, { [styles.animate]: animate })}
                />
              </div>
            )}
            {showGraph && <ReportBarGraphPlaceholder animate={animate} />}
            {/* search */}
            {showSearch && (
              <div
                style={{ width: '100%', borderRadius: 'var(--border-radius-0)' }}
                className={cx(styles.block, styles.grow, styles.thick, styles.marginV, {
                  [styles.animate]: animate,
                })}
              />
            )}
            {/* table */}
            {tableRows.map((_, index) => (
              <Fragment key={index}>
                <div style={{ width: '100%' }} className={cx(styles.flex, styles.spaceBetween)}>
                  <div className={cx(styles.block, styles.grow, { [styles.animate]: animate })} />
                  <div className={cx(styles.block, styles.grow, { [styles.animate]: animate })} />
                  <div className={cx(styles.block, styles.grow, { [styles.animate]: animate })} />
                  <div className={cx(styles.block, styles.grow, { [styles.animate]: animate })} />
                  <div className={cx(styles.block, styles.grow, { [styles.animate]: animate })} />
                  <div
                    className={cx(styles.block, styles.grow, styles.short, styles.marginL, {
                      [styles.animate]: animate,
                    })}
                  />
                </div>
                {index > 0 && index < tableRows.length - 1 && (
                  <div
                    style={{ width: '100%' }}
                    className={cx(styles.block, styles.grow, styles.line, {
                      [styles.animate]: animate,
                    })}
                  />
                )}
              </Fragment>
            ))}
          </div>
        </div>
        {children}
        {showSlowLoading && <ReportSlowLoading startedAt={slowLoadingStartedAt} />}
      </div>
    </Fragment>
  )
}
