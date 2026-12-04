---
name: locales-source-is-the-only-editable
description: Only apps/platform/public/locales/source is editable; en/es/fr/id/pt/val are Crowdin output. Workflow lives in the add-translation skill
paths:
  - 'apps/platform/public/locales/**'
  - 'apps/platform/i18next.config.ts'
  - 'apps/platform/project.json'
---

# Only `locales/source` is editable

`apps/platform/public/locales/source/` is the only locale anyone edits. `en`, `es`, `fr`, `id`,
`pt` and `val` are Crowdin output; `en` is Crowdin's translation of `source`, not the source.
Edits elsewhere are reverted on the next sync and never reach Crowdin. `.claude/settings.json`
denies `Edit` on those six folders.

**How to apply:** to add, reword or delete a key, use the `add-translation` skill (key in code
first, extract, English in `source/`, no `defaultValue`).

- After changing `i18next.config.ts`, restart the dev server: `i18n:watch` keeps the config it
  started with and strips keys with the old one.
- `i18n` and `i18n:extract` declare **no** `outputs` covering `public/locales`.
  `source/translations.json` is a tracked file extract rewrites in place; a cache output would
  make Nx own it ([[lib-build-target-name]]).
