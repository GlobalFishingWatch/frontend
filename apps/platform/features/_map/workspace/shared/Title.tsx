import type { ReactNode } from 'react'
import cx from 'classnames'

import type { UrlDataviewInstance } from '@globalfishingwatch/dataviews-client'
import { Icon, Tooltip } from '@globalfishingwatch/ui-components'

import { CONTEXT_LAYERS_DATAVIEWS } from 'data/map/dataviews'
import { getDatasetTypeIcon } from 'features/_map/datasets/datasets.utils'
import { KEEP_MAP_POPUP_ATTRIBUTE } from 'features/_map/map/map.config'
import { useRefreshClickedEvent } from 'features/_map/map/map-interactions.hooks'

import { useDataviewInstancesConnect } from '../workspace.hook'

import styles from './Title.module.css'

type TitleProps = {
  dataview: UrlDataviewInstance
  className: string
  classNameActive?: string
  /** Overrides the dataview visibility for the active style, e.g. when the layer can't be shown */
  active?: boolean
  title: string | ReactNode
  onToggle?: () => void
  toggleVisibility?: boolean
  showIcon?: boolean
  showTooltip?: boolean
}

const Title = (props: TitleProps) => {
  const {
    dataview,
    className,
    classNameActive,
    active,
    title,
    onToggle,
    toggleVisibility = true,
    showIcon = false,
    showTooltip = true,
  } = props
  const { upsertDataviewInstance } = useDataviewInstancesConnect()
  const refreshClickedEvent = useRefreshClickedEvent()
  const layerActive = dataview?.config?.visible ?? true
  const datasetIcon = dataview?.datasets?.[0] && getDatasetTypeIcon(dataview?.datasets?.[0])

  const onToggleLayerActive = () => {
    if (toggleVisibility) {
      upsertDataviewInstance({
        id: dataview.id,
        config: {
          visible: !layerActive,
        },
      })
      refreshClickedEvent(dataview.id, !layerActive)
    }
    if (onToggle) {
      onToggle()
    }
  }

  return (
    <Tooltip content={showTooltip && (title as string).length > 20 ? title : ''}>
      {/* eslint-disable-next-line jsx-a11y-x/no-noninteractive-element-interactions */}
      <h3
        className={cx(
          styles.titleSpan,
          className,
          classNameActive && { [classNameActive]: active ?? layerActive }
        )}
        onClick={onToggleLayerActive}
        {...(toggleVisibility && { [KEEP_MAP_POPUP_ATTRIBUTE]: true })}
      >
        {showIcon &&
          datasetIcon &&
          !CONTEXT_LAYERS_DATAVIEWS.includes(dataview.dataviewId as any) && (
            <Icon icon={datasetIcon} />
          )}
        {title}
      </h3>
    </Tooltip>
  )
}

export default Title
