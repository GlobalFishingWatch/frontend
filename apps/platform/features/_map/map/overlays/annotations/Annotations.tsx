import type { DragEvent } from 'react'
import { useCallback, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { HtmlOverlay, HtmlOverlayItem } from '@nebula.gl/overlays'
import { useSetAtom } from 'jotai'

import { isValidLngLat, toLngLatCoordinates } from '@globalfishingwatch/data-transforms'
import { Tooltip } from '@globalfishingwatch/ui-components'

import { useMapViewport } from 'features/_map/map/map-viewport.hooks'
import { overlaysCursorAtom } from 'features/_map/map/overlays/overlays-hooks'
import { getIsBrowser } from 'utils/dom'

import { useMapAnnotation, useMapAnnotations } from './annotations.hooks'
import type { MapAnnotation } from './annotations.types'
import { MAP_ANNOTATION_FONT_SCALE } from './annotations.types'
// This blank image is needed to hide the default drag preview icon
// https://stackoverflow.com/questions/27989602/hide-drag-preview-html-drag-and-drop#comment136906877_27990218
let blankImage: HTMLImageElement | undefined
if (getIsBrowser()) {
  blankImage = new Image()
  blankImage.src = 'data:image/gif;base64,R0lGODlhAQABAIAAAAUEBAAAACwAAAAAAQABAAACAkQBADs='
}

const MapAnnotations = (): React.ReactNode | null => {
  const { t } = useTranslation()
  const setOverlaysCursor = useSetAtom(overlaysCursorAtom)
  const xOffset = 390 // sidebar width
  const yOffset = 116 // timebar + map attribution + font height
  const { upsertMapAnnotations, mapAnnotations, areMapAnnotationsVisible } = useMapAnnotations()
  const { mapAnnotation: draftAnnotation, setMapAnnotation } = useMapAnnotation()
  const selectedAnnotationRef = useRef<number | null>(null)
  const [newCoords, setNewCoords] = useState<number[] | null>(null)
  const viewport = useMapViewport()

  const handleMouseEnter = useCallback(() => {
    setOverlaysCursor('pointer')
  }, [setOverlaysCursor])

  const handleMouseLeave = useCallback(() => {
    setOverlaysCursor('')
  }, [setOverlaysCursor])

  const handleDragStart = useCallback(
    ({ event, annotation }: { event: DragEvent; annotation: MapAnnotation }) => {
      if (!viewport) return
      setOverlaysCursor('move')
      if (blankImage) event.dataTransfer.setDragImage(blankImage, 0, 0)
      event.dataTransfer.effectAllowed = 'none'
      selectedAnnotationRef.current = annotation.id
    },
    [setOverlaysCursor, viewport]
  )

  const handleDrag = useCallback(
    (event: DragEvent) => {
      if (!viewport) return
      setOverlaysCursor('move')
      if (event.clientX && event.clientY) {
        const x = event.clientX - xOffset > 0 ? event.clientX - xOffset : 0
        const y =
          event.clientY < window.innerHeight - yOffset
            ? event.clientY
            : window.innerHeight - yOffset
        const coords = viewport.unproject([x, y])
        if (isValidLngLat(coords[0], coords[1])) {
          setNewCoords(coords)
        }
      }
    },
    [setOverlaysCursor, viewport]
  )

  const handleDragEnd = useCallback(
    (annotation: MapAnnotation) => {
      if (!viewport || !newCoords) return
      setOverlaysCursor('')
      const coords = { lon: newCoords[0], lat: newCoords[1] }
      if (draftAnnotation?.id === annotation.id) {
        setMapAnnotation({ ...draftAnnotation, ...coords })
      } else {
        upsertMapAnnotations({ ...annotation, id: annotation.id || Date.now(), ...coords })
      }
      setNewCoords(null)
    },
    [
      draftAnnotation,
      newCoords,
      setMapAnnotation,
      setOverlaysCursor,
      upsertMapAnnotations,
      viewport,
    ]
  )

  const visibleAnnotations = (mapAnnotations || []).map((a) =>
    draftAnnotation?.id === a.id ? { ...a, ...draftAnnotation } : a
  )
  if (draftAnnotation && !draftAnnotation.id && draftAnnotation.label) {
    visibleAnnotations.push(draftAnnotation)
  }

  if (!visibleAnnotations.length || !areMapAnnotationsVisible || !viewport) {
    return null
  }

  return (
    <div onPointerUp={(event) => event.preventDefault()}>
      <HtmlOverlay viewport={viewport} key="1">
        {/* eslint-disable-next-line react-hooks/refs */}
        {visibleAnnotations.map((annotation) => {
          const coordinates =
            selectedAnnotationRef?.current === annotation.id && newCoords
              ? toLngLatCoordinates(newCoords[0], newCoords[1])
              : toLngLatCoordinates(annotation.lon, annotation.lat)

          if (!coordinates) {
            return null
          }

          return (
            <HtmlOverlayItem
              key={annotation.id || 'draft'}
              style={{
                pointerEvents: 'all',
                transform: 'translate(-50%,-50%)',
                maxWidth: '32rem',
                textAlign: 'center',
                fontWeight: 500,
              }}
              coordinates={coordinates}
            >
              <p
                // eslint-disable-next-line jsx-a11y-x/no-noninteractive-element-to-interactive-role
                role="button"
                tabIndex={0}
                onClick={() => {
                  setMapAnnotation(annotation)
                }}
                onMouseEnter={handleMouseEnter}
                onMouseLeave={handleMouseLeave}
                style={{
                  color: annotation.color,
                  fontSize: `${MAP_ANNOTATION_FONT_SCALE[annotation.size || 'small']}em`,
                }}
                draggable={!!annotation.id}
                onDragStart={(event) => handleDragStart({ event, annotation })}
                onDrag={handleDrag}
                onDragEnd={() => handleDragEnd(annotation)}
              >
                <Tooltip content={t((t) => t.map.annotationsHover)}>
                  <span>{annotation.label}</span>
                </Tooltip>
              </p>
            </HtmlOverlayItem>
          )
        })}
      </HtmlOverlay>
    </div>
  )
}

export default MapAnnotations
