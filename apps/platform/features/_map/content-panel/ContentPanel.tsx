import { useCallback, useEffect, useRef, useState } from 'react'
import cx from 'classnames'

import { useSmallScreen } from '@globalfishingwatch/react-hooks'

import { IS_CHATBOT_ENABLED } from 'data/map/config'
import { useSidePanel } from 'features/_map/content-panel/contentPanel.hooks'
import SidePanelTabs from 'features/_map/content-panel/SidePanelTabs'
import { useAppSearch } from 'router/routes.hook'

import styles from './ContentPanel.module.css'

const MIN_PANEL_WIDTH = 320
const MAX_PANEL_WIDTH = 800
const DEFAULT_PANEL_WIDTH = 540

const clampPanelWidth = (width: number) =>
  Math.min(MAX_PANEL_WIDTH, Math.max(MIN_PANEL_WIDTH, width))

function ContentPanel({
  initialPanelWidth,
  initialScreenWidth,
  onPanelWidthChange,
}: {
  initialPanelWidth?: number
  initialScreenWidth?: number
  onPanelWidthChange?: (width: number) => void
}) {
  const { sidePanels } = useAppSearch()
  const { closeSidePanel } = useSidePanel()
  const isSmallScreen = useSmallScreen(undefined, { initialScreenWidth })
  const isOpen = Boolean(sidePanels?.length)
  const latestWidth = useRef<number | null>(null)

  const [isDragging, setIsDragging] = useState(false)
  const [panelWidth, setPanelWidth] = useState(
    clampPanelWidth(initialPanelWidth ?? DEFAULT_PANEL_WIDTH)
  )

  const hasAssistant = sidePanels?.some((panel) => panel.type === 'assistant')
  const startCursorX = useRef<number | null>(null)
  const startWidth = useRef<number | null>(null)

  useEffect(() => {
    if (hasAssistant && !IS_CHATBOT_ENABLED) {
      closeSidePanel('assistant')
    }
  }, [hasAssistant, closeSidePanel])

  const handleMouseMove = useCallback((e: MouseEvent) => {
    if (startCursorX.current === null || startWidth.current === null) return
    const cursorXDelta = startCursorX.current - e.clientX
    const newWidth = clampPanelWidth(startWidth.current + cursorXDelta)
    latestWidth.current = newWidth
    setPanelWidth(newWidth)
  }, [])

  const handleMouseUp = useCallback(() => {
    if (latestWidth.current !== null) onPanelWidthChange?.(latestWidth.current)
    setIsDragging(false)
    startCursorX.current = null
    startWidth.current = null
    latestWidth.current = null
  }, [onPanelWidthChange])

  useEffect(() => {
    if (isDragging) {
      document.addEventListener('mousemove', handleMouseMove)
      document.addEventListener('mouseup', handleMouseUp)
      return () => {
        document.removeEventListener('mousemove', handleMouseMove)
        document.removeEventListener('mouseup', handleMouseUp)
      }
    }
  }, [isDragging, handleMouseMove, handleMouseUp])

  const handleMouseDown = (e: React.MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    startCursorX.current = e.clientX
    startWidth.current = panelWidth
    setIsDragging(true)
  }

  return (
    <div
      className={cx(styles.panel, { [styles.hidden]: !isOpen })}
      style={
        (isSmallScreen
          ? {
              width: `100%`,
              '--panel-width': `100%`,
            }
          : {
              width: `${panelWidth}px`,
              '--panel-width': `${panelWidth}px`,
            }) as React.CSSProperties
      }
    >
      {!isSmallScreen && (
        <div
          role="button"
          tabIndex={0}
          aria-label="Resize panel"
          className={cx(styles.panelResizer, { [styles.resizing]: isDragging })}
          onMouseDown={handleMouseDown}
        />
      )}
      {isOpen && <SidePanelTabs />}
    </div>
  )
}

export default ContentPanel
