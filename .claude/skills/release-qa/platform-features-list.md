<!-- markdownlint-configure-file { "MD024": { "siblings_only": true } } -->

# apps/platform features list

What to test before a platform release, with emphasis on what the dev team marks as changed. The
`release-qa` skill maps each release's commit clusters onto these lines and cites them as
`Section → Subsection → Feature` (for example `Sidebar → Vessels → Filter by speed / depth`).

- 🧪 covered by a `platform-e2e` test (generated, see below)
- 🆕 added on 2026-12-03 from a code review (`apps/platform/routes`, `apps/platform/features`);
  not yet in the product pre-release template — confirm with the product team

When a release touches something this list does not cover, add the line here in the same PR.

The list is checked by `pnpm nx features-list platform-e2e` (`-c write` to update):

- 🧪 marks are generated: a line gets 🧪 when a `platform-e2e` test annotates it with
  `feature('Section → Subsection → Line')` (`apps/platform-e2e/src/tags.ts`). Do not type 🧪 by hand.
- Every folder in `apps/platform/features` must be listed in a `<!-- code: … -->` comment under the
  section that covers it, or in the `code-ignore` comment below.

<!-- code-ignore: features/app, features/data, features/debug, features/layouts, features/_map/dataviews, features/_map/footer -->

## General

### Feedback

<!-- code: features/feedback -->

- Guest / Logged in

### Login

<!-- code: features/_user -->

- Redirect keeps full state
- Expired token shows warning toast
- 🧪 🆕 Log in and log out, synced across tabs
- 🧪 🆕 Session survives a reload and refreshes an expired access token

### Other

<!-- code: features/i18n, features/hints, features/onboarding, features/welcome, features/video, features/human-session, features/modals -->

- Language selector
- Sidebar toggle
- Help hints appear and are dismissed when requested
- 🆕 Onboarding modal and update video open once on first visit, and can be dismissed
- 🆕 Human-session check / captcha challenge appears when required and lets the user continue

### 🆕 Platform navigation (only with `VITE_PLATFORM_MODE=true`)

<!-- code: features/nav, features/_places/areas, features/_places/ports, features/help, features/cms, features/api-tokens -->

- Landing page, platform nav, What's new
- Places → Areas index and areas by type (EEZ, MPA, RFMO, …): map, sort, links to area report
- Places → Ports index: map, sort, links to port profile
- Help & resources (Help Hub): sections, items, table of contents, breadcrumb
- Datasets and API → API tokens: sign-up for guests, create / list / detail for users with access

### 🆕 Assistant (GFW users only)

<!-- code: features/assistant, features/_map/assistant, features/_places/assistant -->

- Open the assistant, start and continue a session, switch threads
- Assistant can navigate the map / search / places pages for the user

## Workspace

### General

<!-- code: features/_map/workspace, features/_map/workspaces-list, features/_map/editor, features/_map/bigquery -->

- 🧪 Save / edit workspace
  - 🧪 All view / edit access modes
  - Static / Dynamic time-range
  - 🧪 Password
  - Refresh maintains same state with clean url
- Share workspace copies full url
- 🆕 BigQuery and Turning tides layer creation modals
- 🆕 Workspaces list by category and workspace wizard
- 🆕 Read-only workspaces hide editing controls
- 🆕 Legacy workspaces migrate on load

### Default workspace

<!-- code: features/_map/workspace -->

- 🧪 🆕 SSR preload of dataviews and datasets

### Sidebar

<!-- code: features/_map/sidebar, features/_map/workspace -->

#### All Sections

- Add layer
- Change layer color
- Filter layers
  - Single
  - Multiple
  - Include / Exclude
  - Number
  - Number range
    - Histogram
  - Filters appear as tags and can be removed
- 🧪 Delete layer
- Collapse section
- 🆕 Layer info button and dataset errors (not found, login required)

#### Activity / Detections

- Change heatmap resolution
- 🧪 See positions mode
- See global report
- Combine layers
- 🆕 Turning tides workspaces show their filters and tags
- 🆕 Detections show scene tags

#### Events

- Reorganize layers (drag and drop)
- See global report

#### 🆕 Environment

- Histogram range filter

#### 🆕 Context areas

- Toggle reference layers, global report link

#### Vessels

- Toggle all layers on/off
- Add all layers to vessel group
- Sort layers ASC / DESC
- Delete all layers
- Link to search
- Reorganize layers (drag and drop)
- Download track
- Center map on vessel track
- Filter by speed / depth values
  - Apply to all vessels
- Guests see resolution warning
- Guests see sources warning
- Toggle event types on/off
- Links to vessel profile
- 🆕 Vessels from positions

#### Vessel groups

- Links to vessel group profile
- Edit opens popup
- Center map on vessel group footprint
- 🆕 Vessel group not found state

#### User layers

- Link to upload popup
- General
  - Edit dataset
  - Property based time filter
  - Property based visibility filter
  - Property based label
  - Center map on layer
- Drawn layers
  - 🧪 Create polygons
  - Create points
  - Edit layer
- Tracks
  - Time filter
  - Each segment has its own color if it's the only layer

### Layer Library

<!-- code: features/_map/layer-library -->

- Opens at relevant category
- Loads all user datasets
- Outside datasets have source logo and link
- Search
- Adding a layer chooses a color not used in the category

### 🆕 Content panel

<!-- code: features/_map/content-panel -->

- User guide
- Data terminology
- Datasets info

### Map tools

<!-- code: features/_map/map/controls -->

- Area search
  - Finds RFMO, EEZ, MPA and Ports
  - Toggles relevant layer on selection
  - Centers map on area
- Rulers
- Annotations
- Feedback at specific points
- Screenshot sets "print-only" styles
- Default and satellite basemaps change and load
- 🆕 Report control: draw or pick an area to open a report
- 🆕 Reference layers control
- 🆕 Scale and mini globe

### Timebar

<!-- code: features/_map/timebar -->

- Resize
- Calendar selection
  - Changes time range
  - Sticks to full years / months / days
- Time-range bookmark
- Playback / playback speeds / Step by step changes
- Charts
  - Activity / Detections / Events / Environment stepchart
  - Vessel tracks & events
  - Visualise tracks by speed / depth
  - User tracks
- Interaction
  - Tooltips for all layers
  - Vessel track and events highlights
- Settings
  - Change chart automatically based on active layers
- 🆕 Time mode selector in the sidebar header
- 🆕 Real-time countdown (only with `VITE_REALTIME_ENABLED`; confirm the production value)

### Map

<!-- code: features/_map/map -->

- Layers render in correct order
- 🆕 Deep-linked viewport (latitude / longitude / zoom in the URL) survives a refresh
- Tooltips
  - Activity / Detections / Vessel groups - click
    - Table of vessels
    - 🧪 Pin / link to vessel profile
  - Detections
    - Thumbnails
  - Events
    - Zoom in on clusters
    - Load vessels on points
    - Pin / link to vessel profile
    - Link to port profile in port visits
  - Vessel
    - Track
      - Time and time of day + speed on hover
      - Depth on click
    - Events
      - time / duration / link to event in profile
      - encountered vessel link + pin
      - port link
  - Reference
    - Download and report link if layers available
    - External Info link
    - 🆕 Area sparkline
  - User layers
    - Property based tooltip
    - Polygon link to area report
    - Point link to area report with buffer
  - 🆕 Environment: gridded value and vectors (currents / winds)
  - 🆕 Tools: rulers, report buffer, workspaces
- 🆕 Detection feedback modal

## Vessel Search

<!-- code: features/_vessels/search -->

### General

- Switching between basic and advanced maintains query in right field
- Results
  - Highlight matching value
  - Pinned vessels appear selected
  - Create vessel group with selection
  - See selection on map
- 🆕 Download results

### Basic

- Guest users search only in AIS
- Logged users search in public VMS
- 🧪 🆕 Search by name, MMSI, IMO or call sign finds the vessel
- Prioritise private VMS sources over public if user has access
- Results
  - Shows track footprint and last position
  - Transmissions timeline hover highlights footprint

### Advanced

- GFW Users see Vessel Id search and results link to single identity
- Filters
- Different sources show different filters
- 🆕 Filter from a result cell
- Results
  - Reorder / show / hide columns

## Vessel Profile

<!-- code: features/_vessels/vessel -->

### General

- Download track
- Center map on track
- Print
- Add to vessel group
- 🆕 Pin vessel
- 🆕 Rate-limit disclaimer when the API limits track requests
- 🆕 Deprecated vessel links redirect

### Identity

- All vessel identities appear
- Switching identities highlights changes
- GFW Users can see additional gear type information
- Identities that don't overlap with current time-range show warning
- Suggest a correction appears for JAC users
- Restricted fields are hidden to guest users
- View in links are properly formed
- 🆕 Private VMS identity fields appear for users with access

### Activity

- Summary shows number of events and voyages
- Event on screen center is highlighted when scrolling
- Loitering and encounters show link to port visited after
- Encounters show info and track of encountered vessel
- Encounters show RFMO authorization for both vessels
- Center map around voyage events
- Download voyage events

### Areas

- Switching areas change visible layer
- Clicking labels centers map around events inside area

### Related Vessels

- Vessels pin + link
- 🆕 Encounters and owners tabs

### Insights

- Restricted to time-ranges starting after 2020
- Restricted insights only appear to users of specific user group
- 🆕 Coverage, fishing, flag changes, gaps, IUU, MOU lists, longline sets graph

### 🆕 Track correction

<!-- code: features/_vessels/track-correction -->

- Create a correction on a track segment (track slider)
- Edit a correction, comment thread
- Corrections list

### Map

- Reference layer selector appears on map tools

## Reports

<!-- code: features/_reports/report-area, features/_reports/shared, features/_reports/tabs -->

### General

- Print
- Saved reports show description
- Maps centers to area
  - On load
  - On filters / time-range changes
- Buffer around area / point
- 🧪 🆕 Open an area report from its URL
- 🆕 New report modal and area search inside the report
- 🆕 Areas crossing the antimeridian (Pacific, Fiji) report every feature

### Global

- Area search
- Shows whole world on map

### Activity / Detections

- Subsection selector removes unwanted layers

#### Summary

- Before loading vessels
  - shows hours with uncertainty
- After loading vessels
  - Shows number of vessels and exact hours

#### Layers legend

- All filters are shown
- Removing source tag removes layer if there are multiple layers
- Change color
- Filters update report

#### Graph

- Evolution
- Before / After
- Period comparison
- Data comparison

#### Vessels

- Changing filters or time range removes vessels
- Graph
  - By flag
  - By gear type
  - Clicking column labels filters table
  - Shows columns or dots depending on quantity
- Search
  - Searches by name, flag (and ISO3) and gear type
- Table
  - Vessel pins / links
  - Clicking on flag and gear columns filter table
  - Add all vessels to workspace (only GFW users)
  - Add to vessel group
  - Download as csv
- 🧪 🆕 Guests see a login gate; logged-in users load the vessels table

#### Data download

- Same as `Report download`

### Events

- Subsection selector removes unwanted layers
- Graph
  - Shows columns or dots depending on quantity
  - 🆕 Evolution / grouped graphs
- Vessels table
  - Show amount of events for each layer
- Ports
  - Filter by port
  - Link to port profile
- 🆕 Download events

### Environment

- Shows one graph per layer
- Shows stats line with min and max values
- Currents / Winds show polar graph tooltip

### Other

- Point layers show stats by property
- Point layers with time property show timeseries
- 🆕 Polygon layers show graph and evolution

### Map

- Reference layer selector appears on map tools

## Vessel Group Profile

<!-- code: features/_reports/report-vessel-group, features/_reports/tabs/vessel-group-insights -->

### Vessels

- By Coverage is only available when time range start is >= 2020
- Rest same as `Reports → Activity / Detections → Vessels`

### Insights

- Only available when time range start is >= 2020
- Fishing and off events load and link to vessels
- 🆕 Coverage, flag changes, gaps, IUU, MOU, longline, vessel events

### Activity

- Same as `Reports → Activity / Detections`

### Events

- Same as `Reports → Events`

## Port Profile

<!-- code: features/_reports/report-port -->

### Map

- Centers on port boundaries
- Loads boundaries layer

### Summary

- Same as `Reports → Activity / Detections → Summary`

### Graph

- Evolution
- By flag

### Vessels

- Same as `Reports → Activity / Detections → Vessels`

## User

<!-- code: features/_user -->

### User info

- Shows groups
- Shows badges (only for GFW members)
- Log out

### All user entities

- Search
- Remove

### Workspaces

- Show private workspaces depending on user groups
- Link to workspace
- 🆕 Public / private / archived lists

### Datasets

- Add new (see `New Dataset`)
- Edit
- Add to workspace

### Reports

- Link to report

### Vessel groups

- Add new (see `New vessel group`)
- Edit
- See vessel group profile

## New Dataset

<!-- code: features/_map/datasets -->

### General

- Drag and drop a file at any place in the app open the modal
- Clicking on the geometry prompts the user to select the supported file
- Once the file is selected you can change it clicking on it
- Saves name and description
- Allows selecting one property label
  - Label needs to be shown on the map hover
- Time filter by range or timerange with its property
- Allow to add property filters
- Allow to select between public or private dataset
- After creating it is added to your workspace

### Polygons

- Supports only geojson, kml and shapefiles
- Allow selecting a property to color by

### Lines / Tracks

- Supports only CSV, geojson, kml and shapefiles
- Needs to select property for latitude and longitude properties
- Allows to generate a new segment using individual line ids and segment ids

### Points

- Supports only CSV, geojson, kml and shapefiles
- Allow selecting a property to size the point by

### 🆕 Gridded

- Upload and configure a gridded dataset

## New vessel group

<!-- code: features/_user/vessel-groups -->

### Search

- Source options only search in those datasets
- ID field to search by the selected property
- Filter search by transmissions dates
- Search content by
  - Adding comma-separated fields
  - Add a .csv with one/multiple columns

### Vessels

- Shows MMSI, IMO, Name, Flag, Gear, TransmissionDates and Source
- Group vessels with the same MMSI
- Allow to remove vessels
- Allow to select between public or private vessel group
- Count the total number of vessels

## Report download

<!-- code: features/_map/download -->

The pre-release template left this section as TODO. 🆕 Filled from `features/_map/download`:

- Activity → Gridded download (format and resolution options)
- Activity → By vessel download
- Environment layer download
- Products banner and download survey appear
- Errors show when the area or time range is too large
- Track download (CSV / KML / GeoJSON)
