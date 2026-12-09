import { cloneElement, type ReactElement, useCallback, useState } from 'react'
import {
  flip,
  FloatingPortal,
  offset,
  shift,
  useFloating,
  useHover,
  useInteractions,
} from '@floating-ui/react'
import cx from 'classnames'

import type { ResponsiveVisualizationInteractionCallback } from '../../charts/types'
import { type ResponsiveVisualizationValue } from '../../types'
import { DEFAULT_POINT_SIZE } from '../config'

import styles from './IndividualPoint.module.css'

type IndividualPointProps = {
  color?: string
  point: ResponsiveVisualizationValue<'individual'>
  tooltip?: ReactElement
  item?: ReactElement
  className?: string
  icon?: ReactElement
  pointSize?: number
  onClick?: ResponsiveVisualizationInteractionCallback<ResponsiveVisualizationValue>
}

export function IndividualPoint({
  point,
  color,
  tooltip,
  item,
  className,
  icon,
  onClick,
  pointSize = DEFAULT_POINT_SIZE,
}: IndividualPointProps) {
  const [isOpen, setIsOpen] = useState(false)

  const { refs, floatingStyles, context } = useFloating({
    open: isOpen,
    placement: 'top',
    onOpenChange: setIsOpen,
    middleware: [offset(2), flip(), shift()],
  })
  const { setReference, setFloating } = refs

  const hover = useHover(context)
  const { getReferenceProps, getFloatingProps } = useInteractions([hover])

  const handleOnCLick = useCallback(() => {
    onClick?.(point)
  }, [onClick, point])

  return (
    <li
      ref={setReference}
      {...getReferenceProps()}
      className={cx(styles.point, { [styles.withIcon]: icon })}
      style={{
        width: pointSize,
        height: pointSize,
        ...(color &&
          !icon && {
            backgroundColor: color,
          }),
      }}
      // eslint-disable-next-line jsx-a11y-x/no-noninteractive-element-to-interactive-role
      role="button"
      onClick={onClick ? handleOnCLick : undefined}
    >
      {isOpen && (
        <FloatingPortal>
          <div
            ref={setFloating}
            className={cx(styles.tooltip, className)}
            style={floatingStyles}
            {...getFloatingProps()}
          >
            {tooltip
              ? cloneElement(tooltip, { ...(tooltip.props || {}), data: point } as any)
              : point.label}
          </div>
        </FloatingPortal>
      )}
      {item && cloneElement(item, { ...(item.props || {}), data: point } as any)}
      {icon && (
        <span
          style={{ color: point.color, transform: `scale(${pointSize / DEFAULT_POINT_SIZE})` }}
          className={styles.icon}
        >
          {icon}
        </span>
      )}
    </li>
  )
}
