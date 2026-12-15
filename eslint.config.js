import oracles from '@tanstack/eslint-plugin-oracles'
import { defineConfig } from 'eslint/config'

import {
  cjsRequireConfig,
  nodeScriptsConfig,
  packageJsonConfig,
  repoConfig,
  routeFilesConfig,
} from '@globalfishingwatch/linting'
import {
  moduleBoundariesConfig,
  packageJsonDependencyChecksConfig,
} from '@globalfishingwatch/linting/nx'

const globalIgnores = {
  ignores: [
    '**/node_modules/**',
    'dist/**',
    '**/dist/**',
    '**/.next/**',
    '**/.output/**',
    '**/.nitro/**',
    '**/.vite/**',
    '**/.rolldown/**',
    '**/coverage/**',
    '**/playwright-report/**',
    '**/test-results/**',
    '**/.auth/**',
    '**/*.gen.js',
    '**/*.gen.ts',
    '**/*.gen.d.ts',
    'libs/ocean-areas/src/data/**',
    'libs/ocean-areas/src/source/**',
    'libs/ui-components/src/miniglobe/ne_110m_land.json',
  ],
}

export default defineConfig([
  globalIgnores,
  packageJsonConfig, // eslint-package-json
  packageJsonDependencyChecksConfig, // @nx/dependency-checks (libs + root)
  repoConfig,
  nodeScriptsConfig,
  cjsRequireConfig,
  routeFilesConfig,
  moduleBoundariesConfig,
  // @tanstack/oracles: keeps oracle files honest. Globs resolve against the config that a
  // project's lint loads (each lib re-exports this file), so `src/**` covers a lib's source
  oracles.configs.recommended,
  oracles.configs.production,
  {
    files: ['libs/*/src/**/*.{ts,tsx,js,jsx,mjs}'],
    plugins: { oracle: oracles },
    rules: { 'oracle/probe-form': 'error' },
  },
])
