import type { RefObject } from 'react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useDispatch, useSelector } from 'react-redux'
import type { GroupedVirtuosoHandle } from 'react-virtuoso'
import { debounce } from 'es-toolkit'
import { atom, useAtom, useAtomValue, useSetAtom } from 'jotai'

import type { EventType } from '@globalfishingwatch/api-types'

import { getScrollElement } from 'features/_map/sidebar/sidebar.utils'
import {
  setHighlightedEvents,
  setSelectedHighlightedEvent,
} from 'features/_map/timebar/timebar.slice'
import { getEventBaseId } from 'features/_vessels/vessel/activity/event/event-activity.hooks'
import type { ActivityEvent } from 'features/_vessels/vessel/activity/vessels-activity.selectors'
import {
  selectVesselProfileEvents,
  selectVesselProfileGroup,
  selectVirtuosoVesselProfileEventsEvents,
} from 'features/_vessels/vessel/activity/vessels-activity.selectors'
import { selectVesselEventId, setVesselEventId } from 'features/_vessels/vessel/vessel.slice'
import { useAppDispatch } from 'features/app/app.hooks'

const virtuosoScrollAtom = atom<{
  virtuosoRef: RefObject<GroupedVirtuosoHandle | null>
  isScrollingRef: RefObject<boolean>
  selectedEventId: string | undefined
}>({
  virtuosoRef: { current: null },
  isScrollingRef: { current: false },
  selectedEventId: undefined,
})

export const ACTIVITY_CONTAINER_ID = 'vessel-activity-container'

export function useVirtuosoScroll(debouncedTime = 150) {
  const { isScrollingRef, virtuosoRef } = useAtomValue(virtuosoScrollAtom)

  const scrollToIndex = useMemo(
    () =>
      debounce(
        // eslint-disable-next-line react-hooks/refs
        ({ index, behavior = 'smooth' }: { index: number; behavior?: 'auto' | 'smooth' }) => {
          if (!virtuosoRef?.current) {
            return
          }
          isScrollingRef.current = true
          virtuosoRef?.current?.scrollIntoView({
            index,
            align: 'center',
            behavior,
            calculateViewLocation: ({ locationParams: { behavior, align, ...rest } }) => {
              return { ...rest, behavior, align }
            },
            done: () => {
              isScrollingRef.current = false
            },
          })
        },
        debouncedTime
      ),
    [debouncedTime, isScrollingRef, virtuosoRef]
  )

  return { isScrollingRef, virtuosoRef, scrollToIndex }
}

export function useVirtuosoScrollToEvent() {
  const { scrollToIndex } = useVirtuosoScroll()
  const [{ isScrollingRef }, setVirtuosoScrollAtom] = useAtom(virtuosoScrollAtom)
  const dispatch = useAppDispatch()
  const events = useSelector(selectVirtuosoVesselProfileEventsEvents)?.events

  const setSelectedEventId = useCallback(
    (eventId: string) => {
      setVirtuosoScrollAtom((prev) => ({ ...prev, selectedEventId: eventId }))
      dispatch(setSelectedHighlightedEvent(eventId))
    },
    [setVirtuosoScrollAtom, dispatch]
  )

  const scrollToEvent = useCallback(
    ({
      eventId,
      eventIndex,
      behavior = 'smooth',
    }: {
      eventId?: string
      eventIndex?: number
      behavior?: 'auto' | 'smooth'
    }) => {
      if (eventId || eventIndex !== undefined) {
        const selectedIndex =
          eventIndex !== undefined
            ? eventIndex
            : eventId
              ? events?.findIndex((event) => event?.id.includes(eventId))
              : undefined

        if (selectedIndex !== undefined && selectedIndex !== -1) {
          const selectedEventId = eventId || events?.[selectedIndex]?.id
          isScrollingRef.current = true
          setSelectedEventId(selectedEventId)
          scrollToIndex({ index: selectedIndex, behavior })
        }
      }
    },
    [events, isScrollingRef, scrollToIndex, setSelectedEventId]
  )

  return scrollToEvent
}

export function useVesselProfileScrollToEvent() {
  const vesselProfileEvents = useSelector(selectVesselProfileEvents)
  const vesselProfileGroup = useSelector(selectVesselProfileGroup)
  const scrollToEvent = useVirtuosoScrollToEvent()

  const scrollToEventProfile = useCallback(
    ({ eventId, eventType }: { eventId?: string; eventType?: EventType | number | null }) => {
      const activityContainer = getScrollElement(ACTIVITY_CONTAINER_ID)
      const scrollElement = getScrollElement()
      // Needs to scroll to the virtuoso container so elements are rendered
      if (!vesselProfileGroup && scrollElement && activityContainer?.offsetTop) {
        scrollElement.scrollTop = activityContainer?.offsetTop
      }
      if (eventId && eventType) {
        const eventIndex = (vesselProfileEvents as Record<EventType | number, ActivityEvent[]>)[
          eventType
        ]?.findIndex((e) => getEventBaseId(e.id) === getEventBaseId(eventId))
        scrollToEvent({ eventIndex, eventId: getEventBaseId(eventId), behavior: 'auto' })
      }
    },
    [vesselProfileGroup, vesselProfileEvents, scrollToEvent]
  )

  return scrollToEventProfile
}

export function useResetHighlightedEventsOnUnmount() {
  const dispatch = useAppDispatch()
  const setVirtuosoScrollAtom = useSetAtom(virtuosoScrollAtom)

  useEffect(
    () => () => {
      setVirtuosoScrollAtom((prev) => ({ ...prev, selectedEventId: undefined }))
      dispatch(setSelectedHighlightedEvent(undefined))
      dispatch(setHighlightedEvents(undefined))
    },
    [dispatch, setVirtuosoScrollAtom]
  )
}

export function useEventsScroll(
  eventsRef: React.RefObject<Map<string, HTMLElement>>,
  virtuosoRef: React.RefObject<GroupedVirtuosoHandle | null>
) {
  const dispatch = useDispatch()
  const selectedEventIdRef = useRef<string | undefined>(undefined)
  const [{ selectedEventId, isScrollingRef }, setVirtuosoScrollAtom] = useAtom(virtuosoScrollAtom)
  const [scrollTop, setScrollTop] = useState(0)

  const vesselEventId = useSelector(selectVesselEventId)
  const scrollToEvent = useVirtuosoScrollToEvent()

  const commitSelectedEvent = useMemo(
    () =>
      debounce((eventId: string) => {
        dispatch(setVesselEventId(eventId))
      }, 1000),
    [dispatch]
  )

  useEffect(() => {
    // Fixes the links to events that did not scroll when the profile was slow to load
    if (selectedEventId) {
      commitSelectedEvent(selectedEventId)
    }
    // A pending commit of the previous event would overwrite the id set by a newer link
    return () => commitSelectedEvent.cancel()
  }, [commitSelectedEvent, selectedEventId])

  useEffect(() => {
    // Fixes the links to events clicked with the profile already open
    if (vesselEventId && vesselEventId !== selectedEventId) {
      scrollToEvent({ eventId: vesselEventId })
    }
    // eslint-disable-next-line @eslint-react/exhaustive-deps
  }, [vesselEventId])

  const handleScroll = useCallback(() => {
    virtuosoRef.current?.getState((state) => {
      setScrollTop(Math.round(state.scrollTop / 10) * 10)
    })
  }, [virtuosoRef])

  const setSelectedEventId = useCallback(
    (eventId: string | undefined) => {
      setVirtuosoScrollAtom((prev) => ({ ...prev, selectedEventId: eventId }))
      dispatch(setSelectedHighlightedEvent(eventId))
    },
    [setVirtuosoScrollAtom, dispatch]
  )

  const selectEventInCenter = useCallback(() => {
    const cH = document.documentElement.clientHeight
    const wH = window.innerHeight || 0
    const middle = Math.max(cH, wH) / 2
    let selectedEventId: string | undefined = undefined
    let minDelta = Infinity
    eventsRef.current.forEach((el, key) => {
      const { top, height } = el.getBoundingClientRect()
      const center = top + height / 2
      const elementDelta = Math.abs(center - middle)
      if (elementDelta < minDelta) {
        minDelta = elementDelta
        selectedEventId = key
      }
    })
    if (!selectedEventId) {
      setSelectedEventId(selectedEventId)
    }
    if (selectedEventIdRef.current !== selectedEventId) {
      selectedEventIdRef.current = selectedEventId
      if (selectedEventId) {
        setSelectedEventId(selectedEventId)
      }
    }
  }, [eventsRef, setSelectedEventId])

  useEffect(() => {
    if (!isScrollingRef.current && scrollTop !== undefined) {
      selectEventInCenter()
    }
  }, [isScrollingRef, selectEventInCenter, scrollTop])

  return useMemo(
    () =>
      ({
        selectedEventId,
        setSelectedEventId,
        scrollToEvent,
        handleScroll,
      }) as const,
    [selectedEventId, setSelectedEventId, scrollToEvent, handleScroll]
  )
}
