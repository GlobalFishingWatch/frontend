import { DateTime } from 'luxon'

import type { EventType } from '@globalfishingwatch/api-types'
import { DataviewCategory, DataviewType, EventTypes } from '@globalfishingwatch/api-types'
import {
  DATASET_FULL_PREFIX,
  DATASET_PRIVATE_PREFIX,
  DATASET_PUBLIC_PREFIX,
} from '@globalfishingwatch/datasets-client/constants'
import { DEFAULT_VIEWPORT } from '@platform/config/map/app'
import { DEFAULT_PATH_BASENAME } from '@platform/config/routes'

import { clientEnv } from 'data/env'
import { WORKSPACE_ENV } from 'data/workspace-env'

import type { AppState, WorkspaceState } from '../../types'
import { TimebarGraphs, TimebarVisualisations, UserTab } from '../../types'
import { getUTCDateTime } from '../../utils/dates'

export const ROOT_DOM_ELEMENT = '__root__'
export const PLATFORM_CONTAINER_DOM_ID = 'platform-container'

export const SUPPORT_EMAIL = 'support@globalfishingwatch.org'

export const IS_DEVELOPMENT_ENV = import.meta.env.DEV
export const IS_PRODUCTION_BUILD = import.meta.env.PROD
export const PLATFORM_MODE = clientEnv.VITE_PLATFORM_MODE

export const IS_PRODUCTION_WORKSPACE_ENV =
  WORKSPACE_ENV === 'production' || WORKSPACE_ENV === 'staging'

export const SHOW_LEAVE_CONFIRMATION =
  clientEnv.VITE_SHOW_LEAVE_CONFIRMATION ?? !import.meta.env.DEV

export const PATH_BASENAME = clientEnv.VITE_PUBLIC_URL || DEFAULT_PATH_BASENAME

export const REPORT_DAYS_LIMIT = clientEnv.VITE_REPORT_DAYS_LIMIT ?? 366 // 1 year
export const GLOBAL_REPORT_DAYS_LIMIT = clientEnv.VITE_GLOBAL_REPORT_DAYS_LIMIT ?? 100

export const GOOGLE_TAG_MANAGER_ID = clientEnv.VITE_GOOGLE_TAG_MANAGER_ID
export const GOOGLE_MEASUREMENT_ID = clientEnv.VITE_GOOGLE_MEASUREMENT_ID

export const IS_REALTIME_ENABLED = clientEnv.VITE_REALTIME_ENABLED
export const IS_CHATBOT_ENABLED = WORKSPACE_ENV === 'development'

// Local storage keys
export const HINTS = 'hints'
export const USER_SETTINGS = 'userSettings'
export const PREFERRED_FOURWINGS_VISUALISATION_MODE = 'preferredFourwingsVisualisationMode'

// Session storage keys
export const WORKSPACE_HISTORY_NAVIGATION = 'workspaceHistoryNavigation'

// TODO use it to retrieve it and store in workspace.default in deploy
export const APP_NAME = 'fishing-map'
export const PUBLIC_SUFIX = DATASET_PUBLIC_PREFIX
export const FULL_SUFIX = DATASET_FULL_PREFIX
export const PRIVATE_SUFIX = DATASET_PRIVATE_PREFIX
export const USER_SUFIX = 'user'
export const AUTO_GENERATED_FEEDBACK_WORKSPACE_PREFIX = 'gfw-feedback-auto-saved'
export const AUTO_GENERATED_FEEDBACK_WORKSPACE_DESCRIPTION = 'Auto generated workspace for feedback'
export const PRIVATE_ICON = '🔒'
export const PRIVATE_PASSWORD_ICON = '🔐'

export const VALID_PASSWORD = 'VALID_WORKSPACE_PASSWORD'

export const NEW_DATASET_MODAL_ID = 'new-dataset-modal'

const DEFAULT_DATA_DELAY_DAYS = 3

export const REAL_TIME_DATA_DAYS_AVAILABLE = 3
export const REAL_TIME_DATA_UPDATE_INTERVAL_MINUTES = 10

// used when no url data and no workspace data
export const LAST_DATA_UPDATE = DateTime.fromObject(
  { hour: 0, minute: 0, second: 0 },
  { zone: 'utc' }
)
  .minus({ days: DEFAULT_DATA_DELAY_DAYS })
  .toISO() as string

export const DEFAULT_WORKSPACE_LIST_VIEWPORT = {
  latitude: 10,
  longitude: -90,
  zoom: 1,
}

export const DEFAULT_TIME_RANGE = {
  start: getUTCDateTime(LAST_DATA_UPDATE)?.minus({ months: 3 }).toISO() as string,
  end: LAST_DATA_UPDATE,
}

export const DEFAULT_PAGINATION_PARAMS = {
  limit: 999999,
  offset: 0,
}

export const BUFFER_PREVIEW_COLOR = '#F95E5E'
export const PRIMARY_BLUE_COLOR = '#163f89'

export const FIRST_YEAR_OF_DATA = 2012

export const AVAILABLE_START = DateTime.fromObject(
  { year: FIRST_YEAR_OF_DATA },
  { zone: 'utc' }
).toISO() as string

export const AVAILABLE_END = DateTime.fromObject(
  { year: new Date().getUTCFullYear() + 1 },
  { zone: 'utc' }
)
  .minus({ millisecond: 1 })
  .toISO() as string

export const DEFAULT_WORKSPACE: WorkspaceState & AppState = {
  ...DEFAULT_VIEWPORT,
  activityVisualizationMode: 'heatmap',
  bivariateDataviews: null,
  collapsedSections: [],
  dataviewInstances: undefined,
  daysFromLatest: undefined,
  detectionsVisualizationMode: 'heatmap',
  environmentVisualizationMode: 'heatmap-low-res',
  mapAnnotationsVisible: true,
  mapRulersVisible: true,
  readOnly: false,
  screenshotMode: false,
  reportLoadVessels: false,
  sidebarOpen: true,
  timebarGraph: TimebarGraphs.None,
  timebarVisualisation: TimebarVisualisations.HeatmapActivity,
  timeMode: 'historical',
  userTab: UserTab.Info,
  vesselGroupsVisualizationMode: 'footprint',
  visibleEvents: 'all',
}

export type EncounterAuthorizedEventType =
  'encounterauthorized' | 'encounterauthorizedLabels' | 'encounterpartially' | 'encounterunmatched'
export const EVENTS_COLORS: Record<
  EventType | EncounterAuthorizedEventType | 'fishingLabels',
  string
> = {
  encounterauthorized: '#FAE9A0',
  encounterauthorizedLabels: '#DCC76D',
  encounterpartially: '#F59E84',
  encounterunmatched: '#CE2C54',
  [EventTypes.Encounter]: '#FAE9A0',
  [EventTypes.Loitering]: '#cfa9f9',
  [EventTypes.Port]: '#99EEFF',
  [EventTypes.Fishing]: '#6075A7',
  [EventTypes.Gap]: '#f45d5e',
  [EventTypes.Gaps]: '#f45d5e',
  fishingLabels: PRIMARY_BLUE_COLOR,
}

/** Mirrors DEFAULT_FISHING_EVENT_COLOR in @globalfishingwatch/deck-layers */
export const FISHING_EVENT_SINGLE_TRACK_COLOR = '#ffffff'

export const POPUP_CATEGORY_ORDER = [
  `${DataviewCategory.Activity}`,
  `${DataviewCategory.Detections}`,
  `${DataviewCategory.Events}`,
  `${DataviewCategory.Environment}`,
  `${DataviewCategory.Context}`,
]

export const FIT_BOUNDS_REPORT_PADDING = 30

export const REPORT_ONLY_VISIBLE_LAYERS = [
  DataviewType.Basemap,
  DataviewType.BasemapLabels,
  DataviewType.Context,
  DataviewType.Graticules,
  DataviewType.UserContext,
  DataviewType.UserPoints,
]

// Shared by every deck in the app (map, places map, timebar). luma defaults `debug` to
// NODE_ENV !== 'production', which wraps every WebGL call in dev and tests; opt in explicitly.
// No `type`: deck 10 picks WebGPU when available and falls back to WebGL (Chrome 87 / Safari 15).
// Custom layers carry GLSL and WGSL shaders (see .claude/rules/deck-layers/wgsl-shader-port.md).
export const DECK_DEVICE_PROPS = {
  debug: process.env.DEBUG_DECK_LUMA === 'true',
} as const
