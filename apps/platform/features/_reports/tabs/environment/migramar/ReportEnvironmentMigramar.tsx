import { Fragment, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { useSelector } from 'react-redux'
import cx from 'classnames'

import { IconButton, Select } from '@globalfishingwatch/ui-components'

import { useSidePanel } from 'features/_map/content-panel/contentPanel.hooks'
import { MIGRAMAR_ANALYSIS_SUBCONTENT } from 'features/_map/workspace/environmental/migramar/migramar.content'
import { selectReportArea } from 'features/_reports/report-area/area-reports.selectors'
import ReportGraphScreenshot from 'features/_reports/shared/download/ReportGraphScreenshot'
import { ReportGraphSummaryArea } from 'features/_reports/shared/download/ReportGraphSummary'
import ReportActivityPlaceholder from 'features/_reports/shared/placeholders/ReportActivityPlaceholder'

import { getMigramarText } from './migramar.utils'
import { useMigramar } from './reportEnvironmentMigramar.hooks'
import ReportEnvironmentMigramarGraph from './ReportEnvironmentMigramarGraph'

import styles from '../ReportEnvironment.module.css'

function ReportEnvironmentMigramar() {
  const { t, i18n } = useTranslation()
  const reportArea = useSelector(selectReportArea)
  const {
    speciesOptions,
    indicatorOptions,
    effectiveSpecies,
    effectiveIndicator,
    selectSpecies,
    selectIndicator,
    graphData,
    indicatorData,
    migramarDataviewId,
    loading,
  } = useMigramar(reportArea?.properties?.id)
  const graphRef = useRef<HTMLDivElement>(null)
  const { openSidePanel } = useSidePanel()
  const indicatorDescription = getMigramarText(indicatorData, 'description', i18n.language)
  const dataOwnerUrl = graphData?.data_owner_website?.trim()
  const dataSource = graphData?.data_owner && (
    <span>
      {t((t) => t.analysis.dataSource)}:{' '}
      {dataOwnerUrl && /^https?:\/\//.test(dataOwnerUrl) ? (
        <a href={dataOwnerUrl} target="_blank" rel="noopener noreferrer">
          {graphData.data_owner}
        </a>
      ) : (
        graphData.data_owner
      )}
    </span>
  )

  return (
    <div className={cx('card', styles.container)}>
      <p className={styles.summary}>
        {t((t) => t.analysis.migramar.title)}
        {migramarDataviewId && (
          <IconButton
            icon="info"
            size="small"
            tooltip={t((t) => t.layer.seeDescription)}
            tooltipPlacement="top"
            onClick={() =>
              openSidePanel({
                type: 'datasets',
                id: migramarDataviewId,
                subcontentId: MIGRAMAR_ANALYSIS_SUBCONTENT,
              })
            }
          />
        )}
        {graphData && (
          <ReportGraphScreenshot
            graphRef={graphRef}
            name="migramar"
            summary={
              <Fragment>
                <p>
                  <strong>{t((t) => t.analysis.migramar.title)}</strong>
                  <ReportGraphSummaryArea />
                </p>
                <p>
                  {t((t) => t.analysis.migramar.species)}: {effectiveSpecies?.label}
                  {'  -  '}
                  {t((t) => t.analysis.migramar.indicator)}: {effectiveIndicator?.label}
                </p>
                {dataSource && <p>{dataSource}</p>}
              </Fragment>
            }
            legendDataviews={[]}
            disabled={loading}
          />
        )}
      </p>
      {!loading && speciesOptions.length >= 1 && indicatorOptions.length >= 1 && (
        <div className={styles.migramarSelectors}>
          <div>
            <label>{t((t) => t.analysis.migramar.species)}</label>
            {speciesOptions.length === 1 ? (
              <p className={styles.migramarSingleOption}>{effectiveSpecies?.label}</p>
            ) : (
              <Select
                className={styles.migramarSelect}
                options={speciesOptions}
                selectedOption={effectiveSpecies}
                onSelect={selectSpecies}
                placeholder={loading ? '…' : t((t) => t.analysis.migramar.selectSpecies)}
                disabled={loading}
              />
            )}
          </div>
          <div>
            <label>
              {t((t) => t.analysis.migramar.indicator)}
              {indicatorDescription && (
                <span className={styles.migramarLabelInfo}>
                  <IconButton
                    icon="info"
                    size="tiny"
                    tooltip={indicatorDescription}
                    tooltipPlacement="top"
                  />
                </span>
              )}
            </label>
            {indicatorOptions.length === 1 ? (
              <p className={styles.migramarSingleOption}>{effectiveIndicator?.label}</p>
            ) : (
              <Select
                className={styles.migramarSelect}
                options={indicatorOptions}
                selectedOption={effectiveIndicator}
                onSelect={selectIndicator}
                placeholder={loading ? '…' : t((t) => t.analysis.migramar.selectIndicator)}
                disabled={loading}
              />
            )}
          </div>
        </div>
      )}
      {graphData ? (
        <div ref={graphRef}>
          <ReportEnvironmentMigramarGraph row={graphData} indicator={indicatorData} />
        </div>
      ) : (
        <ReportActivityPlaceholder showHeader={false}>
          {!loading &&
            speciesOptions.length === 0 &&
            indicatorOptions.length === 0 &&
            t((t) => t.analysis.migramar.noData)}
        </ReportActivityPlaceholder>
      )}
      {dataSource && <p className={styles.disclaimer}>{dataSource}</p>}
    </div>
  )
}

export default ReportEnvironmentMigramar
