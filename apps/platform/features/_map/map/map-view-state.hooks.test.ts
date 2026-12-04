import type { Deck, MapView } from '@deck.gl/core'
import { createStore } from 'jotai'
import { describe, expect, it, vi } from 'vitest'

import { mapInstanceAtom, viewStateAtom } from './map.atoms'
import { setMapCoordinates } from './map-view-state.hooks'

describe('setMapCoordinates', () => {
  // Deck asserts on a missing zoom at the next wheel event (FRONTEND-ZX)
  it('hands deck a full viewState when given a partial one', () => {
    const store = createStore()
    const setProps = vi.fn()
    store.set(mapInstanceAtom, { setProps } as unknown as Deck<MapView>)
    store.set(viewStateAtom, { longitude: 1, latitude: 2, zoom: 3 })

    setMapCoordinates(store, { longitude: 10, latitude: 20 })

    expect(setProps).toHaveBeenCalledWith({
      viewState: { longitude: 10, latitude: 20, zoom: 3 },
    })
  })
})
