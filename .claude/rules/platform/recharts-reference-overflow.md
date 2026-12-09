---
name: recharts-reference-overflow
description: recharts ReferenceArea/ReferenceLine default ifOverflow 'discard' silently drops elements whose edge sits on the plot boundary at some chart widths
paths:
  - apps/platform/features/_reports/tabs/activity/ReportActivityBeforeAfterGraph.tsx
  - apps/platform/features/_reports/tabs/activity/ReportActivityPeriodComparisonGraph.tsx
  - apps/platform/features/_reports/tabs/activity/ReportActivityEvolution.tsx
  - apps/platform/features/_reports/tabs/environment/migramar/ReportEnvironmentMigramarGraph.tsx
---

# recharts reference elements vanish at the plot edge with `ifOverflow="discard"`

`ReferenceArea`, `ReferenceLine` and `ReferenceDot` default to `ifOverflow="discard"` (recharts
3.11): the whole element is dropped when either corner is outside the axis range. An edge that
sits exactly on the plot boundary (e.g. a MigraMar baseline that starts on the first year) can
round a float outside it, so the element disappears at some `ResponsiveContainer` widths and not
others. No error, and the legend still shows it. Found 2026-12-09: 3 of 58 widths tested dropped
a 2004–2008 baseline area with margin `left: -16` and a 76px y axis.

**Why:** `isInRange` compares the mapped pixel with the range ends exactly; there is no epsilon.

**How to apply:**

- An element that may touch the first/last category or the domain edge: set
  `ifOverflow="hidden"` (clips to the plot) or `"visible"` (no clip, no discard).
- `"extendDomain"` changes the axis; avoid it for anything that only shows on hover, or the axis
  rescales on every hover.
- To reproduce without a browser: client-render the chart in jsdom (`react-dom/client` + `act`,
  fixed `width`) across a range of widths and look for `.recharts-reference-area`.
  `renderToStaticMarkup` never draws reference elements (they register in an effect).
