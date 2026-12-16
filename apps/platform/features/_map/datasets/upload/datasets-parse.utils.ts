import { lineToPolygon, truncate } from '@turf/turf'
import type { Feature, FeatureCollection, Position } from 'geojson'
import papaparse from 'papaparse'

import {
  type DatasetGeometryToGeoJSONGeometry,
  type DatasetGeometryType,
  DatasetTypes,
} from '@globalfishingwatch/api-types'
import {
  dedupeFeaturesPropertiesKeys,
  getFilterIdClean,
  listToTrackSegments,
  pointsGeojsonToNormalizedGeojson,
  pointsListToGeojson,
  segmentsToGeoJSON,
} from '@globalfishingwatch/data-transforms'
import type { GeotiffError, NetcdfError } from '@globalfishingwatch/data-transforms/files'
import {
  fixTextEncoding,
  GEOTIFF_ERRORS,
  getGeotiffBandsCount,
  getNetcdfVariables,
  kmlToGeoJSON,
  NETCDF_ERRORS,
  shpToGeoJSON,
} from '@globalfishingwatch/data-transforms/files'
import {
  getDatasetConfiguration,
  getDatasetConfigurationProperty,
} from '@globalfishingwatch/datasets-client'
import { LineColorBarOptions } from '@globalfishingwatch/ui-components'

import type { DatasetMetadata } from 'features/_map/datasets/upload/NewDataset'
import type { DatasetGeometryTypesSupported, FileTypeResult } from 'utils/files'
import { getFileFromZipContent, getFileType, readBlobAs } from 'utils/files'

// interface FeatureCollectionWithMetadata extends FeatureCollectionWithFilename {
//   extensions?: string[]
// }

export type DataList = Record<string, any>[]
export type GriddedData = { bands: number } | { variables: string[] }
export type DatasetParsedByType = {
  gridded: GriddedData
  polygons: FeatureCollection
  tracks: FeatureCollection | DataList
  points: FeatureCollection | DataList
}
export type DataParsed = DatasetParsedByType[DatasetGeometryTypesSupported]

const NOT_VALID_GEOJSON_FEATURES_ERROR = 'Not valid geojson features'

// The raster readers throw domain codes, on purpose — the i18n keys belong to the app
const RASTER_ERROR_KEYS: Record<GeotiffError | NetcdfError, string> = {
  [GEOTIFF_ERRORS.InvalidData]: 'datasetUpload.errors.geotiff.invalidData',
  [NETCDF_ERRORS.InvalidData]: 'datasetUpload.errors.netcdf.invalidData',
}

const validateFeatures = (geoJSON: any, type: DatasetGeometryType) => {
  const normalizedTypes: Partial<DatasetGeometryToGeoJSONGeometry> = {
    points: ['Point', 'MultiPoint'],
    tracks: ['LineString', 'MultiLineString'],
    polygons: ['Polygon', 'MultiPolygon'],
  }

  const flatFeatures: Feature[] = geoJSON.features.flatMap((feature: Feature) => {
    if (!feature.geometry) {
      return []
    }
    if (feature.geometry.type === 'GeometryCollection') {
      return feature.geometry.geometries.map((geometry) => {
        return { ...feature, geometry }
      })
    }
    return feature
  })
  const validFeatures = flatFeatures
    .map((feature: Feature) => {
      if (feature.geometry.type === 'LineString' || feature.geometry.type === 'MultiLineString') {
        let firstCoord: Position
        let lastCoord: Position
        if (feature.geometry.type === 'LineString') {
          const coords = feature.geometry.coordinates
          firstCoord = coords[0]
          lastCoord = coords[coords.length - 1]
        } else {
          const coords = feature.geometry.coordinates
          firstCoord = coords[0][0]
          lastCoord = coords[coords.length - 1][coords[coords.length - 1].length - 1]
        }
        if (
          type === 'polygons' &&
          firstCoord &&
          lastCoord &&
          firstCoord[0] === lastCoord[0] &&
          firstCoord[1] === lastCoord[1]
        ) {
          const polygon = lineToPolygon(feature.geometry, {
            properties: feature.properties,
          })
          return polygon
        }
      }
      const truncatedFeature = truncate(feature, {
        coordinates: 2,
      })
      return truncatedFeature
    })
    .filter((feature: Feature) => {
      return normalizedTypes[type]?.includes(feature.geometry.type)
    })
  if (!validFeatures.length) {
    throw new Error(NOT_VALID_GEOJSON_FEATURES_ERROR)
  }
  // Rename property names that would clean to an id another name has, so no column is lost
  return dedupeFeaturesPropertiesKeys({
    ...geoJSON,
    features: validFeatures,
  })
}

const validatedGeoJSON = (fileText: string, type: DatasetGeometryType) => {
  const geoJSON = JSON.parse(fileText)
  return validateFeatures(geoJSON, type)
}

export async function getDatasetParsed<T extends DatasetGeometryTypesSupported>(
  file: File,
  type: T,
  fileTypeResult?: FileTypeResult
): Promise<DatasetParsedByType[T]> {
  const { fileType, zipContent } = fileTypeResult || (await getFileType(file))
  if (!fileType) {
    throw new Error('datasetUpload.errors.default')
  }
  const sourceFile =
    zipContent.length && fileType !== 'Shapefile'
      ? await getFileFromZipContent(zipContent, fileType)
      : file
  if (!sourceFile) {
    throw new Error('datasetUpload.errors.default')
  }
  try {
    let parsed: DataParsed
    if (fileType === 'Shapefile') {
      const fileData = await readBlobAs(file, 'arrayBuffer')
      parsed = dedupeFeaturesPropertiesKeys(await shpToGeoJSON(fileData, type))
    } else if (fileType === 'CSV') {
      let fileText: string | undefined
      try {
        fileText = await readBlobAs(sourceFile, 'text')
      } catch {
        throw new Error('datasetUpload.errors.csv.invalidData')
      }
      if (!fileText) {
        throw new Error('datasetUpload.errors.csv.invalidData')
      }
      const { data } = papaparse.parse(fileText, {
        download: false,
        dynamicTyping: true,
        header: true,
        transformHeader: (header) => {
          return getFilterIdClean(fixTextEncoding(header)) as string
        },
      })
      parsed = data as DataList
    } else if (fileType === 'KML') {
      const geoJson = await kmlToGeoJSON(sourceFile, type)
      parsed = validateFeatures(geoJson, type)
    } else if (fileType === 'GeoTIFF') {
      parsed = { bands: await getGeotiffBandsCount(sourceFile) }
    } else if (fileType === 'NetCDF') {
      parsed = { variables: await getNetcdfVariables(sourceFile) }
    } else {
      const fileText = await readBlobAs(sourceFile, 'text')
      parsed = validatedGeoJSON(fileText, type)
    }
    return parsed as DatasetParsedByType[T]
  } catch (e: any) {
    console.error(e)
    if (e.message === NOT_VALID_GEOJSON_FEATURES_ERROR) {
      throw new Error('datasetUpload.errors.geoJSON.noValidFeatures', { cause: e })
    }
    const rasterErrorKey = RASTER_ERROR_KEYS[e.message as GeotiffError | NetcdfError]
    if (rasterErrorKey) {
      throw new Error(rasterErrorKey, { cause: e })
    }
    throw new Error('datasetUpload.errors.default', { cause: e })
  }
}

export const getTrackFromList = (data: DataList, dataset: DatasetMetadata) => {
  const timeFilterType = getDatasetConfigurationProperty({ dataset, property: 'timeFilterType' })
  const segments = listToTrackSegments({
    records: data,
    latitude: getDatasetConfigurationProperty({ dataset, property: 'latitude' })!,
    longitude: getDatasetConfigurationProperty({ dataset, property: 'longitude' })!,
    startTime: timeFilterType
      ? getDatasetConfigurationProperty({ dataset, property: 'startTime' })
      : undefined,
    segmentId: getDatasetConfigurationProperty({ dataset, property: 'segmentId' }),
    lineId: getDatasetConfigurationProperty({ dataset, property: 'lineId' }),
    lineColorBarOptions: LineColorBarOptions,
  })
  const geojson = segmentsToGeoJSON(segments.segments, segments.metadata)
  return geojson
}

export const getGeojsonFromPointsList = (data: Record<string, any>[], dataset: DatasetMetadata) => {
  const configurationByType =
    dataset.type === DatasetTypes.UserTracks ? 'userTracksV1' : 'userContextLayerV1'
  const { idProperty } = getDatasetConfiguration(dataset, configurationByType)
  const timeFilterType = getDatasetConfigurationProperty({ dataset, property: 'timeFilterType' })
  return pointsListToGeojson(data, {
    latitude: getDatasetConfigurationProperty({ dataset, property: 'latitude' })!,
    longitude: getDatasetConfigurationProperty({ dataset, property: 'longitude' })!,
    startTime: timeFilterType
      ? getDatasetConfigurationProperty({ dataset, property: 'startTime' })
      : undefined,
    endTime: timeFilterType
      ? getDatasetConfigurationProperty({ dataset, property: 'endTime' })
      : undefined,
    id: idProperty,
    filters: dataset.filters,
  })
}

export const getNormalizedGeojsonFromPointsGeojson = (
  data: FeatureCollection,
  dataset: DatasetMetadata
) => {
  return pointsGeojsonToNormalizedGeojson(data, {
    startTime: getDatasetConfigurationProperty({ dataset, property: 'startTime' }),
    endTime: getDatasetConfigurationProperty({ dataset, property: 'endTime' }),
  })
}
