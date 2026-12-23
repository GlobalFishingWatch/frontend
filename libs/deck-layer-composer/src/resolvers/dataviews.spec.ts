import { describe, expect, it } from 'vitest'

import type { Dataset } from '@globalfishingwatch/api-types'
import {
  DatasetCategory,
  DatasetStatus,
  DatasetTypes,
  DataviewCategory,
  DataviewType,
  EndpointId,
} from '@globalfishingwatch/api-types'
import type { UrlDataviewInstance } from '@globalfishingwatch/dataviews-client'

import { getFourwingsDataviewsResolved, getFourwingsDataviewSublayers } from './dataviews'

const createDataset = (overrides: Partial<Dataset> = {}): Dataset =>
  ({
    id: 'user-fourwings-1',
    type: DatasetTypes.UserFourwings,
    name: 'Azores',
    category: DatasetCategory.Activity,
    status: DatasetStatus.Done,
    ...overrides,
  }) as Dataset

const createDataview = (dataset: Dataset): UrlDataviewInstance =>
  ({
    id: 'user-4wings-azores',
    category: DataviewCategory.User,
    config: { type: DataviewType.HeatmapStatic, visible: true, datasets: [dataset.id] },
    datasets: [dataset],
    datasetsConfig: [
      {
        datasetId: dataset.id,
        endpoint: EndpointId.FourwingsTiles,
        params: [{ id: 'type', value: 'heatmap' }],
      },
    ],
  }) as UrlDataviewInstance

describe('getFourwingsDataviewSublayers', () => {
  it('skips datasets that are still importing', () => {
    const dataview = createDataview(createDataset({ status: DatasetStatus.Importing }))
    expect(getFourwingsDataviewSublayers(dataview)).toEqual([])
  })

  it('includes datasets once import is done', () => {
    const dataset = createDataset({ status: DatasetStatus.Done })
    const sublayers = getFourwingsDataviewSublayers(createDataview(dataset))
    expect(sublayers).toHaveLength(1)
    expect(sublayers[0].datasets).toEqual([dataset])
  })

  it('carries the value range onto the sublayer', () => {
    // Every fourwings dataview needs it there, not just the merged activity ones: the heatmap
    // layer filters per sublayer and no longer reads the layer level range
    const dataview = createDataview(createDataset({ status: DatasetStatus.Done }))
    const sublayers = getFourwingsDataviewSublayers({
      ...dataview,
      config: { ...dataview.config, minVisibleValue: 10, maxVisibleValue: 90 },
    })
    expect(sublayers[0].minVisibleValue).toBe(10)
    expect(sublayers[0].maxVisibleValue).toBe(90)
  })
})

describe('getFourwingsDataviewsResolved', () => {
  it('does not emit a fourwings layer while the dataset is importing', () => {
    const dataview = createDataview(createDataset({ status: DatasetStatus.Importing }))
    expect(getFourwingsDataviewsResolved(dataview)).toEqual([])
  })
})

describe('getFourwingsDataviewSublayers vessel group', () => {
  // Swapping a vessel keeps the count, only updatedAt tells the layer to refetch the footprint
  it('passes when the vessel group was updated', () => {
    const vesselGroup = { id: 'vg-1', name: 'group', updatedAt: '2026-01-02T00:00:00.000Z' }
    const [sublayer] = getFourwingsDataviewSublayers({
      ...createDataview(createDataset()),
      vesselGroup,
    })
    expect(sublayer.vesselGroupsUpdatedAt).toBe(vesselGroup.updatedAt)
  })
})
