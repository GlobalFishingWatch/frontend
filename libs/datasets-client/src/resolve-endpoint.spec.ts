import type { Dataset } from '@globalfishingwatch/api-types'
import { DatasetTypes, EndpointId } from '@globalfishingwatch/api-types'

import { resolveEndpoint } from './resolve-endpoint'

describe('resolveEndpoint', () => {
  it.each(["shipname LIKE '*14066-19-74%*'", "flag = 'ESP' AND imo = '50%25'"])(
    'keeps the where value intact: %s',
    (where) => {
      const dataset = {
        id: 'public-global-vessel-identity:v5.0',
        type: DatasetTypes.Vessels,
      } as Dataset
      const url = resolveEndpoint(dataset, {
        endpoint: EndpointId.VesselSearch,
        datasetId: dataset.id,
        params: [],
        query: [{ id: 'where', value: where }],
      })
      // Decoded strictly, as the API does: a raw `%` throws "URI malformed" there
      const raw = (url as string).split('where=')[1].split('&')[0]
      expect(decodeURIComponent(raw.replaceAll('+', ' '))).toBe(where)
    }
  )
})
