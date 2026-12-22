import type { UrlIssue } from '@globalfishingwatch/dataviews-client'

/** Parts of a link the user is told about when they can't be read */
export const LINK_ERRORS = ['layers', 'mapPosition', 'rulers', 'annotations'] as const
export type LinkError = (typeof LINK_ERRORS)[number]

/** Without the others the map would not show what the link was shared for */
const IGNORABLE_LINK_ERRORS: LinkError[] = ['rulers', 'annotations']

export const getCanIgnoreLinkErrors = (errors: LinkError[]) =>
  errors.every((error) => IGNORABLE_LINK_ERRORS.includes(error))

/** The params left out (report pages, vessel tabs…) go back to their default without a notice */
const LINK_ERROR_BY_PARAM: Record<string, LinkError> = {
  dataviewInstances: 'layers',
  latitude: 'mapPosition',
  longitude: 'mapPosition',
  zoom: 'mapPosition',
  mapRulers: 'rulers',
  mapAnnotations: 'annotations',
}

export const getLinkErrors = (urlIssues: UrlIssue[] = []): LinkError[] => {
  const errors = urlIssues.map(({ param }) => LINK_ERROR_BY_PARAM[param.split(/[.[]/)[0]])
  return LINK_ERRORS.filter((error) => errors.includes(error))
}
