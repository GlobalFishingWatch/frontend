---
name: add-translation
description: Add, reword or delete a translation / i18n key in apps/platform. Use whenever a UI string needs a new t() key, an English text change, or a key removal. Covers the order (code first, then English in locales/source), why there is no defaultValue, and which locale folders never to touch.
---

# Add or change a translation in apps/platform

`apps/platform/public/locales/source/` is the only editable locale. `en`, `es`, `fr`, `id`, `pt`
and `val` are Crowdin output (`crowdin.yml` maps `source` → `%two_letters_code%`). `en` is
Crowdin's English translation _of_ `source`, not the source.

## Add a key — this order, always

1. **Write the key in code first**, with no `defaultValue`:

   ```tsx
   t((t) => t.vesselGroupReport.insights.blackList) // yes
   t((t) => t.vesselGroupReport.insights.blackList, { defaultValue: 'black' }) // no
   ```

   Interpolation params (`{ source: … }`, counts) are fine. The ban is on `defaultValue` only.

   A key built at runtime (`t((t) => t.vessel[field])`) is invisible to the extractor. Add it to
   `preservePatterns` in `apps/platform/i18next.config.ts` instead.

2. **Run extract**: `pnpm nx run platform:i18n`. The dev server's `i18n:watch` also does this.
   The key appears in `source/translations.json` with an **empty** value.

3. **Type the English value** into that key in
   `apps/platform/public/locales/source/translations.json`.

Crowdin fills the other six locales on the next sync.

**Why this order:** `i18next-cli extract` deletes every key with no code reference, so a value
written before step 1 is lost. A `defaultValue` never reaches `source`; it only renders plausible
English everywhere, so a key nobody filled looks finished and is never translated. Without it, a
missing value shows as the raw key path.

Runtime-built keys are the one place a `defaultValue` is defensible, and only when the key set is
not enumerable. Prefer `preservePatterns` plus real `source` values.

## Reword or delete

- Reword: edit the value in `source/translations.json`.
- Delete: remove the last code reference (and any `preservePatterns` entry), then re-run extract.
  Do not delete the key from the JSON by hand.

## Traps

- **Never write to `en`, `es`, `fr`, `id`, `pt` or `val`.** Edits there are reverted on the next
  Crowdin sync and never reach Crowdin. Reading them is fine. (`.claude/settings.json` denies
  `Edit` on them.)
- **A running `extract --watch` keeps the config it started with.** After changing
  `i18next.config.ts`, restart the dev server, or the watcher strips keys with the old config.
- Before upgrading `i18next-cli` (1.95.7 as of 2026-12-03), run `pnpm nx run platform:i18n` on a
  clean tree; `git diff apps/platform/public/locales/source` must be empty. 1.80.4 once rewrote
  nested `"": "Unknown"` keys under `vessel.gearTypes` as flat keys.

See the `locales-source-is-the-only-editable` rule.
