import { capitalize, lowerCase, uniq } from 'es-toolkit'
import type { FeatureCollection } from 'geojson'

import type {
  DatasetConfigurationSourceFormat,
  DatasetGeometryType,
} from '@globalfishingwatch/api-types'
import type { JSZipObject } from '@globalfishingwatch/data-transforms/files'
import {
  findZipEntries,
  isZipFile,
  zipEntryToFile,
  zipToFiles,
} from '@globalfishingwatch/data-transforms/files'

export function getFileName(file: File): string {
  if (!file?.name) {
    return ''
  }
  const name =
    file.name.lastIndexOf('.') > 0 ? file.name.slice(0, file.name.lastIndexOf('.')) : file.name
  return capitalize(lowerCase(name))
}

export type FileType = DatasetConfigurationSourceFormat
export type MimeExtention =
  | '.json'
  | '.JSON'
  | '.geojson'
  | '.GEOJSON'
  | '.zip'
  | '.ZIP'
  | '.csv'
  | '.CSV'
  | '.tsv'
  | '.TSV'
  | '.kml'
  | '.KML'
  | '.kmz'
  | '.KMZ'
  | '.shp'
  | '.SHP'
  | '.tif'
  | '.TIF'
  | '.tiff'
  | '.TIFF'
  | '.nc'
  | '.NC'
  | '.nc4'
  | '.NC4'
type MimeType =
  | 'application/json'
  | 'application/geo+json'
  | 'application/zip'
  | 'text/csv'
  | 'text/comma-separated-values'
  | 'text/tsv'
  | 'text/tab-separated-values'
  | 'application/vnd.google-earth.kml+xml'
  | 'application/vnd.google-earth.kmz'
  | 'image/tiff'
  | 'application/netcdf'

export type MimeExtentionWithoutShp = Exclude<MimeExtention, '.shp' | '.SHP'>

const MIME_TYPES_BY_EXTENSION: Record<MimeExtentionWithoutShp, MimeType[]> = {
  '.json': ['application/json'],
  '.JSON': ['application/json'],
  '.geojson': ['application/geo+json'],
  '.GEOJSON': ['application/geo+json'],
  '.zip': ['application/zip'],
  '.ZIP': ['application/zip'],
  '.csv': ['text/csv', 'text/comma-separated-values'],
  '.CSV': ['text/csv', 'text/comma-separated-values'],
  '.tsv': ['text/tsv', 'text/tab-separated-values'],
  '.TSV': ['text/tsv', 'text/tab-separated-values'],
  '.kml': ['application/vnd.google-earth.kml+xml'],
  '.KML': ['application/vnd.google-earth.kml+xml'],
  '.kmz': ['application/vnd.google-earth.kmz'],
  '.KMZ': ['application/vnd.google-earth.kmz'],
  '.tif': ['image/tiff'],
  '.TIF': ['image/tiff'],
  '.tiff': ['image/tiff'],
  '.TIFF': ['image/tiff'],
  '.nc': ['application/netcdf'],
  '.NC': ['application/netcdf'],
  '.nc4': ['application/netcdf'],
  '.NC4': ['application/netcdf'],
}

export type DatasetGeometryTypesSupported = Extract<
  DatasetGeometryType,
  'polygons' | 'tracks' | 'points' | 'gridded'
>

const FILES_TYPES_BY_GEOMETRY_TYPE: Record<DatasetGeometryTypesSupported, FileType[]> = {
  polygons: ['GeoJSON', 'KML', 'Shapefile'],
  tracks: ['CSV', 'GeoJSON', 'KML', 'Shapefile'],
  points: ['CSV', 'GeoJSON', 'KML', 'Shapefile'],
  gridded: ['GeoTIFF', 'NetCDF'],
}

export const getFileTypes = (datasetGeometryType: DatasetGeometryTypesSupported) =>
  FILES_TYPES_BY_GEOMETRY_TYPE[datasetGeometryType]

type FileConfig = { id: FileType; files: MimeExtention[]; icon: string }

export const FILE_TYPES_CONFIG: Record<FileType, FileConfig> = {
  GeoJSON: {
    id: 'GeoJSON',
    files: ['.json', '.geojson'],
    icon: 'geojson',
  },
  // TODO: replace with zip
  Shapefile: { id: 'Shapefile', files: ['.zip', '.ZIP', '.shp', '.SHP'], icon: 'zip' },
  CSV: { id: 'CSV', files: ['.csv', '.tsv', '.CSV', '.TSV'], icon: 'csv' },
  KML: { id: 'KML', files: ['.kml', '.kmz', '.KML', '.KMZ'], icon: 'kml' },
  GeoTIFF: {
    id: 'GeoTIFF',
    files: ['.tif', '.tiff', '.TIF', '.TIFF', '.zip', '.ZIP'],
    icon: 'tiff',
  },
  NetCDF: { id: 'NetCDF', files: ['.nc', '.nc4', '.NC', '.NC4'], icon: 'netcdf' },
}

export type FileTypeResult = { fileType: FileType | undefined; zipContent: JSZipObject[] }
export async function getFileType(file?: File): Promise<FileTypeResult> {
  if (!file) {
    return { fileType: undefined, zipContent: [] }
  }
  if (isZipFile(file)) {
    // A corrupt or truncated zip makes JSZip throw (FRONTEND-104). Fall through to the
    // extension check so the upload shows its own parse error instead of an unhandled rejection.
    const zippedFiles = await zipToFiles(file).catch(() => null)
    if (zippedFiles?.length) {
      const fileType = Object.values(FILE_TYPES_CONFIG).find(({ files }) => {
        return files.some((ext) => zippedFiles.some((f) => f.name.endsWith(ext)))
      })?.id
      return { fileType, zipContent: zippedFiles }
    }
  }

  const fileType = Object.values(FILE_TYPES_CONFIG).find(({ files }) => {
    return files.some((ext) => file.name.endsWith(ext))
  })?.id
  return { fileType, zipContent: [] }
}

export async function getFileFromZipContent(
  zipContent: JSZipObject[],
  fileType: FileType
): Promise<File | undefined> {
  const extensions = uniq(
    FILE_TYPES_CONFIG[fileType].files
      .map((extension) => extension.slice(1).toLowerCase())
      .filter((extension) => extension !== 'zip')
  )
  const entries = findZipEntries(zipContent, new RegExp(`\\.(${extensions.join('|')})$`, 'i'))
  if (entries.length > 1) {
    throw new Error('datasetUpload.errors.zip.multipleFiles')
  }
  return entries.length ? zipEntryToFile(entries[0]) : undefined
}

export function getFilesAcceptedByMime(fileTypes: FileType[]) {
  const fileTypesConfigs = fileTypes.map((fileType) => FILE_TYPES_CONFIG[fileType])
  const filesAcceptedExtensions = fileTypesConfigs.flatMap(
    (config) => config?.files as MimeExtention[]
  )
  const fileAcceptedByMime = filesAcceptedExtensions.reduce(
    (acc, extension) => {
      const mime = MIME_TYPES_BY_EXTENSION[extension as MimeExtentionWithoutShp]
      mime?.forEach((m) => {
        if (!acc[m]) {
          acc[m] = [extension]
        } else {
          acc[m].push(extension)
        }
      })
      return acc
    },
    {} as Record<MimeType, MimeExtention[]>
  )
  return fileAcceptedByMime
}

export function readBlobAs(blob: Blob, format: 'text' | 'arrayBuffer'): Promise<string>
export function readBlobAs(blob: Blob, format: 'text' | 'arrayBuffer'): Promise<ArrayBuffer>
export function readBlobAs(blob: Blob, format: 'text' | 'arrayBuffer'): any {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onloadend = () => {
      if (reader.result) {
        if (format === 'text') {
          resolve(reader.result as string)
        } else {
          resolve(reader.result as ArrayBuffer)
        }
      } else {
        reject('no reader result')
      }
    }
    if (format === 'text') {
      reader.readAsText(blob, 'UTF-8')
    } else {
      reader.readAsArrayBuffer(blob)
    }
  })
}

export function getFileFromGeojson(geojson: FeatureCollection) {
  const { features, ...rest } = geojson
  const parts: string[] = []
  for (const [key, value] of Object.entries(rest)) {
    parts.push(`${parts.length ? ',' : '{'}${JSON.stringify(key)}:${JSON.stringify(value)}`)
  }
  parts.push(`${parts.length ? ',' : '{'}"features":[`)
  ;(features ?? []).forEach((feature, index) => {
    parts.push(index ? `,${JSON.stringify(feature)}` : JSON.stringify(feature))
  })
  parts.push(']}')
  return new File(parts, 'file.json', { type: 'application/json' })
}
