import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useSelector } from 'react-redux'
import type { Placement } from '@floating-ui/react'
import cx from 'classnames'

import { useLocalStorage } from '@globalfishingwatch/react-hooks'
import { Button, Popover } from '@globalfishingwatch/ui-components'

import { selectScreenshotMode } from 'features/_map/workspace/selectors/app.selectors'
import { selectWelcomeModalsOpen } from 'features/modals/modals.slice'
import { Locale } from 'types'

import type { HighlightPanelConfig } from './highlight-panel.content'
import HIGHLIGHT_CONFIG from './highlight-panel.content'

import styles from './HighlightPanel.module.css'

type HighlightPanelProps = {
  dataviewInstanceId: string
  placement?: Placement
  config?: HighlightPanelConfig
}

const HighlightPanel = ({
  dataviewInstanceId,
  placement,
  config = HIGHLIGHT_CONFIG,
}: HighlightPanelProps) => {
  const { t, i18n } = useTranslation()
  const screenshotMode = useSelector(selectScreenshotMode)
  const welcomeModalsOpen = useSelector(selectWelcomeModalsOpen)
  const ref = useRef<HTMLDivElement | null>(null)
  const [visible, setVisible] = useState(false)
  const [dataviewIdDismissed, setDataviewIdDismissed] = useLocalStorage(config.localStorageKey, '')
  const matchDataviewInstance = config.dataviewInstanceId === dataviewInstanceId

  const showHighlightPanel =
    matchDataviewInstance && dataviewIdDismissed !== config.dataviewInstanceId && !welcomeModalsOpen

  useEffect(() => {
    if (!showHighlightPanel) {
      return
    }
    if (ref.current?.scrollIntoView) {
      ref.current.scrollIntoView({ behavior: 'smooth', block: 'end', inline: 'nearest' })
    }
    // Opened from a timer even with no delay: a synchronous setState in an effect body causes a
    // cascading render (react-hooks/set-state-in-effect)
    const timerId = setTimeout(() => setVisible(true), config.delayed ?? 0)
    return () => clearTimeout(timerId)
  }, [showHighlightPanel, config.delayed])

  const onDismiss = () => {
    setVisible(false)
    setDataviewIdDismissed(config.dataviewInstanceId)
  }

  if (!matchDataviewInstance || screenshotMode) {
    return null
  }

  const highlightContent = config[i18n.language as Locale] || config[Locale.en]

  if (!highlightContent) {
    console.warn('Missing every welcome modal content by languages')
    return null
  }

  const learnMoreUrl = highlightContent.learnMoreUrl || config.learnMoreUrl

  return (
    <Popover
      open={visible && showHighlightPanel}
      className={cx(styles.highlightPanel, 'print-hidden')}
      placement={placement || 'right'}
      content={
        <div className={styles.container} translate="no">
          {config.imageUrl && (
            <img className={styles.img} src={config.imageUrl} alt="highlight dataview" />
          )}
          <div className={styles.content}>
            <h3 className={styles.title}>{highlightContent.title}</h3>
            <p className={styles.text}>
              {highlightContent.description}{' '}
              {config.workspaceUrl && (
                <a href={config.workspaceUrl}>{t((t) => t.common.view_layer)}</a>
              )}
            </p>
          </div>
          <div className={styles.footer}>
            <Button type="secondary" onClick={onDismiss} className={styles.footerBtn}>
              {t((t) => t.common.dismiss)}
            </Button>
            {learnMoreUrl && (
              <Button
                href={learnMoreUrl}
                target="_blank"
                onClick={onDismiss}
                className={cx(styles.footerBtn, styles.cta)}
              >
                {t((t) => t.common.learnMore)}
              </Button>
            )}
          </div>
        </div>
      }
    >
      <div id="highlight-ref" className={styles.highlightRef} ref={ref} aria-hidden></div>
    </Popover>
  )
}

export default HighlightPanel
