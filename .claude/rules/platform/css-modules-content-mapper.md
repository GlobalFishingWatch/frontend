---
name: css-modules-content-mapper
description: apps/platform typechecks CSS Modules class names through css-modules-content-mapper (TS 7.1 contentMappers); tsc needs --runExternalCode and a missing class is a type error
paths:
  - 'apps/platform/tsconfig.json'
  - 'apps/platform/project.json'
  - '**/*.module.css'
---

# CSS Modules class names are type-checked

`apps/platform/tsconfig.json` registers `css-modules-content-mapper` in `contentMappers`
(TypeScript >= 7.1). Every `import styles from './X.module.css'` gets the file's real class names,
so `styles.typo` is `TS2339` and editors autocomplete and go to the CSS definition. Added
2026-12-15, when it found 157 references to classes that did not exist (all `undefined` at runtime).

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
- Libs' own `typecheck` targets do not run the mapper; their CSS is checked through platform.

See [[typescript7-migration]].
