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
    dispersionTypeData,
    modelData,
    migramarDataviewId,
    loading,
  } = useMigramar(reportArea?.properties?.id)
  const graphRef = useRef<HTMLDivElement>(null)
  const { openSidePanel } = useSidePanel()
  const indicatorDescription = getMigramarText(indicatorData, 'description', i18n.language)
  // a data row whose analysis id is not in the models tab still shows that id
  const modelName = getMigramarText(modelData, 'name', i18n.language) || graphData?.analysis?.trim()
  const modelDescription = getMigramarText(modelData, 'description', i18n.language)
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

  const contactName = graphData?.contact_name?.trim()
  const contactWebsite = graphData?.contact_website?.trim()
  const contactEmail = graphData?.contact_email?.trim()
  const contactHref =
    contactWebsite && /^https?:\/\//.test(contactWebsite)
      ? contactWebsite
      : contactEmail
        ? `mailto:${contactEmail}`
        : undefined
  const contact = contactName && (
    <span>
      {t((t) => t.analysis.migramar.contact)}:{' '}
      {contactHref ? (
        <a href={contactHref} target="_blank" rel="noopener noreferrer">
          {contactName}
        </a>
      ) : (
        contactName
      )}
    </span>
  )

  let placeholderMessage: string | undefined
  if (!loading) {
    if (!speciesOptions.length) {
      placeholderMessage = t((t) => t.analysis.migramar.noData)
    } else if (!effectiveSpecies) {
      placeholderMessage = t((t) => t.analysis.migramar.selectSpecies)
    } else if (!effectiveIndicator) {
      placeholderMessage = t((t) => t.analysis.migramar.selectIndicator)
    }
  }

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
      {!loading && speciesOptions.length > 0 && (
        <div className={styles.migramarSelectors}>
          <div>
            <label>{t((t) => t.analysis.migramar.species)}</label>
            {speciesOptions.length === 1 && effectiveSpecies ? (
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
          {indicatorOptions.length > 0 && (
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
              {indicatorOptions.length === 1 && effectiveIndicator ? (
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
          )}
        </div>
      )}
      {graphData ? (
        <div ref={graphRef}>
          <ReportEnvironmentMigramarGraph
            row={graphData}
            indicator={indicatorData}
            dispersionType={dispersionTypeData}
            modelName={modelName}
            modelDescription={modelDescription}
          />
        </div>
      ) : (
        <ReportActivityPlaceholder showHeader={false}>
          {placeholderMessage}
        </ReportActivityPlaceholder>
      )}
      {dataSource && <p className={styles.migramarModel}>{dataSource}</p>}
      {contact && <p className={styles.migramarModel}>{contact}</p>}
    </div>
  )
}

export default ReportEnvironmentMigramar
