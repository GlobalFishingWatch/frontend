---
name: popup-component-naming
description: Naming, export and folder rules for map popup components under apps/platform/features/_map/map/popups
paths:
  - 'apps/platform/features/_map/map/popups/**'
  - 'apps/platform/features/_map/workspace/context-areas/ContextAreaLayerPanel.tsx'
---

# Popup components: `<Domain>Tooltip<Section|Row>`, one default export per file

Rules for everything under `apps/platform/features/_map/map/popups/` (since 2026-08-18):

1. **One default export per component file**, declared then exported at the bottom
   (`export default PopupWrapper`, `export default memo(PopupByCategory)`). No named component
   exports.
2. **File name == component name == import name.** Never `import X as Y`.
3. **Suffix encodes the role**, on a domain noun:
   - `Section` — rendered directly by `PopupByCategory` for a category; owns icon + title; takes
     `features: T[]`.
   - `Row` — one feature/sublayer, inside a Section or mapped by a dispatcher.
   - `Layers` is banned in component names.
4. **Props type == `<ComponentName>Props`**, file-local.
5. **`PopupBy<X>` == dispatcher** that only branches (`PopupByCategory`, `PopupByEventType`).
6. **Widgets keep plain names** (`VesselsTable`, `DetectionThumbnail`, `ContextLayerSparkline`).
7. **Relative imports inside `popups/`**; no absolute self-references.
8. Multi-export files (`map-popups.utils.ts`, `*.hooks.ts`) keep named exports, no default.

**Why:** with default exports the import site can pick any identifier, and it did — the same
component had two names depending on which line you read. Rule 2 is the guard. Named exports
were tried and reverted the same day for house-style consistency; don't re-propose without
evidence that names drifted again.

**How to apply:** one file, one default export, matching names, `Props` derived from the name.
If you write `import X as Y`, fix the file name, not the import.

## Folders are per category

| Folder         | Holds                                                                        |
| -------------- | ---------------------------------------------------------------------------- |
| `activity/`    | `activity` **and** `detections` (every file is shared by both)               |
| `context/`     | `Context*`, `Ports*`, area-timeseries + sparkline + report-link              |
| `events/`      | `PopupByEventType` + its cluster rows                                        |
| `environment/` | `GriddedValueTooltipSection`, `VectorsTooltipRow`                            |
| `user/`        | `User*TooltipSection`                                                        |
| `vessels/`     | `vessels` + `vesselGroups`                                                   |
| `tools/`       | popups with no dataview category: rulers, report buffer, hotspot, workspaces |
| `shared/`      | `VesselsTable(+css+utils)`, `VesselDetectionTimestamps`                      |

1. Folder name == the `DataviewCategory` value it serves (`libs/api-types/src/dataviews.ts`).
2. A file lives with its **primary** category — the first `case` in `PopupByCategory.tsx` that
   renders it. Cross-folder imports are expected; never duplicate a file.
3. `shared/` only for primitives used by 3+ category folders. `tools/` for no-category popups.
4. A category with 0–1 files gets no folder (folded per rule 2).
5. Folders are flat inside, all at the same depth, and have **no `index.ts` barrels**. A deeper
   level would change every `../Popup.module.css` import.

**Trap when moving files:** `activity/PositionsTooltipRow.tsx` loads `DetectionThumbnail` via
`lazy(() => import('./DetectionThumbnail'))`; `tsc` and a `from './…'` grep miss it.
