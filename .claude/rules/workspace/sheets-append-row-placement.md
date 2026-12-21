---
name: sheets-append-row-placement
description: google-spreadsheet addRow placement is Google's table detection, not our code; blank rows shift columns, dragged formulas push rows far down, headers match by exact text
paths:
  - 'apps/platform/routes/api/corrections.ts'
  - 'apps/platform/routes/api/feedback.ts'
  - 'apps/platform/routes/api/downloadSurvey.ts'
  - 'apps/platform/server/api/track-corrections/**'
---

# `sheet.addRow` placement is Google's table detection, not ours

Every spreadsheet write in `apps/platform` goes through `google-spreadsheet`'s `addRow`, which
POSTs to `values/'<Sheet>'!A<headerRowIndex>:append?insertDataOption=OVERWRITE`. Google finds a
"table" from that anchor and appends **after the table's last row, from the table's first
column**. Column placement is a header-name lookup against `sheet.headerValues`.

**Why:** two sheet states break this in opposite directions, and neither is visible in code. It
reads as an inexplicable integration failure with a `200` returned.

## Failure 1 — a fully blank row splits the table (silent column shift)

Google picks the _last_ table and anchors on _its_ first column, so a fully empty row inside or
below the block sends the next submission under the wrong headers. Partially filled rows are fine.

`routes/api/corrections.ts` could create that blank row itself: `mapDataToHeader` returns `''`
for every header when `data.source` is neither `Registry` nor `SelfReported`. The route now
rejects any other `source` with a 400 before writing. **A new sheet route must validate the same
way.**

## Failure 2 — formula-filled rows extend the table (append lands far below)

Rows that look empty but hold a dragged-down formula count as data. This was fixed by hand in the
sheet once, with no code guard. `server/api/track-corrections/post-new.ts` writes per-row
formulas (`=GET_LATEST_STARTDATE`, …) that an analyst might drag down. Truly empty trailing rows
are harmless.

## Headers match by exact text

- A renamed header (case, non-breaking space) silently blanks that column forever
  (`return map[header] || ''`).
- A duplicated header throws (`checkForDuplicateHeaders`) → 500, correction lost.
- `corrections.ts` hard-codes `loadHeaderRow(4)`; other routes use row 1.

**How to apply:**

- For "rows in the wrong place", check the sheet first: `Ctrl+End` far below the data ⇒ failure
  2; a gap in the block ⇒ failure 1.
- Do not add row-trimming workarounds. The durable fix is to stop using `addRow`: `getRows()` for
  the last row, `loadCells` on an explicit `A{n}:{last}{n}`, `saveUpdatedCells()`. `{ insert: true }`
  (`INSERT_ROWS`) at least stops overwrites below.
- A key added to a map in `corrections.ts` must match the sheet header character for character.

Status (2026-09-11): read from Google's `values.append` docs and `google-spreadsheet@5.3.0`
source; partially-filled-row contiguity is untested against a real sheet — test on a copy first.
