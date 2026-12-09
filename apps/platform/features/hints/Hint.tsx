import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useSelector } from 'react-redux'
import cx from 'classnames'

import { Button } from '@globalfishingwatch/ui-components/button'
import { Icon } from '@globalfishingwatch/ui-components/icon'
import type { PopoverProps } from '@globalfishingwatch/ui-components/popover'
import { Popover } from '@globalfishingwatch/ui-components/popover'

import {
  selectReadOnly,
  selectScreenshotMode,
} from 'features/_map/workspace/selectors/app.selectors'
import { TrackCategory, trackEvent } from 'features/app/analytics.hooks'
import { useAppDispatch } from 'features/app/app.hooks'
import { findSectionForSlug } from 'features/help/userGuide.utils'
import UserGuideLink from 'features/help/UserGuideLink'
import { selectWelcomeModalsOpen } from 'features/modals/modals.slice'
import { useIsClientHydrated } from 'hooks/ssr.hooks'
import { selectSidePanelActive, selectSidePanels } from 'router/routes.selectors'

import type { HintId } from './hints.content'
import hintsConfig from './hints.content'
import {
  selectHintsDismissed,
  selectHintToOpen,
  setHintDismissed,
  setHintToOpen,
} from './hints.slice'

import styles from './Hint.module.css'

type HintProps = {
  id: HintId
  className?: string
}

function Hint({ id, className }: HintProps) {
  const { t, ready } = useTranslation(['translations', 'help-hints'])
  const { placement, imageUrl, pulse, openedByDefault, userGuideSlug } = hintsConfig[id]
  const isClientHydrated = useIsClientHydrated()
  const isReadOnly = useSelector(selectReadOnly)
  const screenshotMode = useSelector(selectScreenshotMode)
  const dispatch = useAppDispatch()
  const hintToOpen = useSelector(selectHintToOpen)
  const welcomeModalsOpen = useSelector(selectWelcomeModalsOpen)
  const [visible, setVisible] = useState(() => openedByDefault || hintToOpen === id)
  const hintsDismissed = useSelector(selectHintsDismissed)
  const sidePanels = useSelector(selectSidePanels)
  const sidePanelActive = useSelector(selectSidePanelActive)
  // only counts as open when the guide tab is the visible one, resolved like SidePanelTabs does
  const activeSidePanel = sidePanels?.some((panel) => panel.type === sidePanelActive)
    ? sidePanelActive
    : sidePanels?.[0]?.type
  const isGuideSectionOpen =
    userGuideSlug !== undefined &&
    activeSidePanel === 'userGuide' &&
    sidePanels?.find((panel) => panel.type === 'userGuide')?.id ===
      findSectionForSlug(userGuideSlug)?.section

  useEffect(() => {
    if (hintToOpen === id) {
      dispatch(setHintToOpen(undefined))
    }
  }, [dispatch, hintToOpen, id])

  const onDismiss = useCallback(() => {
    setVisible(false)
    dispatch(setHintDismissed(id))
    trackEvent({
      category: TrackCategory.HelpHints,
      action: `Dismiss one specific help hint`,
      label: id,
    })
  }, [dispatch, id])

  const onDismissAll = useCallback(() => {
    setVisible(false)
    Object.keys(hintsConfig).forEach((id) => {
      dispatch(setHintDismissed(id as HintId))
    })
    trackEvent({
      category: TrackCategory.HelpHints,
      action: `Dismiss all help hints before viewing all`,
      label: id,
    })
  }, [dispatch, id])

  const showHint = useCallback(() => {
    setVisible(true)
    trackEvent({
      category: TrackCategory.HelpHints,
      action: `Click on a help hint to view supporting information`,
      label: id,
    })
  }, [id])

  const onOpenChange: PopoverProps['onOpenChange'] = (nextOpen: boolean) => {
    trackEvent({
      category: TrackCategory.HelpHints,
      action: 'clicked on help hint popup',
      label: id,
    })
    setVisible(nextOpen)
  }

  if (!isClientHydrated || hintsDismissed?.[id] === true || isReadOnly || !ready || screenshotMode)
    return null

  return (
    <Popover
      open={visible && !welcomeModalsOpen}
      className={styles.HintPanel}
      showArrow={false}
      placement={placement}
      key={`${id}-tooltip`}
      onOpenChange={onOpenChange}
      content={
        <div className={styles.container} translate="no">
          {imageUrl && (
            <img
              className={styles.img}
              src={imageUrl}
              role="presentation"
              alt=""
              width="240px"
              height="160px"
            />
          )}
          <div className={styles.content}>
            <p className={styles.text}>
              {t((t) => t[id], {
                ns: 'help-hints',
              })}
              {userGuideSlug && !isGuideSectionOpen && (
                <UserGuideLink slug={userGuideSlug} mode="link" className={styles.userGuideLink}>
                  {t((t) => t.common.seeMore, {
                    ns: 'translations',
                  })}
                </UserGuideLink>
              )}
            </p>
          </div>
          <div className={styles.footer}>
            <Button type="secondary" onClick={onDismissAll} className={styles.footerBtn}>
              {t((t) => t.common.hideAllHelpHints, {
                ns: 'translations',
              })}
            </Button>
            <Button type="secondary" onClick={onDismiss} className={styles.footerBtn}>
              {t((t) => t.common.hideHelpHint, {
                ns: 'translations',
              })}
            </Button>
          </div>
        </div>
      }
    >
      <div
        role="button"
        tabIndex={0}
        className={cx(styles.hintTarget, className, 'print-hidden')}
        onClick={visible ? onDismiss : showHint}
        key={`${id}-bubble`}
        data-testid={`hint-button-${id}`}
      >
        <div className={cx(styles.hintBubble, styles[pulse])}>
          <Icon icon="help" className={styles.icon} />
        </div>
      </div>
    </Popover>
  )
}

export default Hint
