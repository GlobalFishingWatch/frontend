---
name: css-modules-content-mapper
description: every app typechecks CSS Modules class names through css-modules-content-mapper (TS 7.1 contentMappers, set in apps/tsconfig.apps.base.json); tsc needs --runExternalCode and a missing class is a type error
paths:
  - 'apps/tsconfig.apps.base.json'
  - 'apps/*/tsconfig.json'
  - 'libs/*/tsconfig.json'
  - 'nx.json'
  - 'apps/platform/project.json'
  - '**/*.module.css'
---

# CSS Modules class names are type-checked

`apps/tsconfig.apps.base.json` registers `css-modules-content-mapper` in `contentMappers`
(TypeScript >= 7.1); every app inherits it through `extends`. Every `import styles from './X.module.css'` gets the file's real class names,
so `styles.typo` is `TS2339` and editors autocomplete and go to the CSS definition. Added
2026-12-15, when it found 157 references to classes that did not exist (all `undefined` at runtime).
Extended to every app on 2026-12-21 (25 more dead references in the smaller apps).

**Why:** the old ambient typing (`@nx/react/typings/cssmodule.d.ts`, `{ [key: string]: string }`)
accepted any name. Lib source is checked too, because platform reads lib `src`
([[platform-dist-workspace-link]]).

**How to apply:**

- Any `tsc` on a config extending `apps/platform/tsconfig.json` needs `--runExternalCode`, or it
  fails with `TS18068`. The `typecheck` and `typecheck-watch` targets pass it. VS Code asks for
  workspace trust and content-mapper permission once.
- A dynamic lookup `styles[variant]` fails with `TS7053` when **any** union member has no class,
  even if the others exist. Guard the missing member (`variant !== 'medium' && styles[variant]`);
  never cast to `keyof typeof styles`, which hides the next missing class.
- Unknown class = delete the reference or add the CSS. Never rename to the "Did you mean"
  suggestion without checking it visually; the suggestion is usually a different element's class.
- It catches used-but-undefined classes only, not defined-but-unused ones.
- `timebar`, `ui-components` and `responsive-visualizations` register it too (only libs with CSS
  Modules). They are `composite`, so their `include` must list `src/**/*.module.css`, or tsc fails
  with `TS6307`. The `nx.json` typecheck default passes `--runExternalCode` for every project.
- Lib builds (`@nx/js:tsc`, TS 6) ignore `contentMappers` and emit the same `.js`/`.d.ts`.

See [[typescript7-migration]].
