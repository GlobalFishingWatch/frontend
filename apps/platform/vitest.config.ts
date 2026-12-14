import { playwright } from '@vitest/browser-playwright'
import { loadEnv } from 'vite'
import type { ViteUserConfig } from 'vitest/config'
import { configDefaults, defineConfig } from 'vitest/config'
import type { BrowserProviderOption } from 'vitest/node'

import { listRecordings, logRecordingUse } from './test/utils/vitest/commands.ts'
import { authTokensPlugin, publicAssetsPlugin } from './test/utils/vitest/plugins.ts'
import { basePath, plugins } from './vite.config.ts'

const DEFAULT_VIEWPORT = { width: 1280, height: 720 }

process.env.VITE_PLATFORM_MODE = 'false'
process.env.VITE_PIPE_DATASET_VERSION = '5'
// The recordings come from the dev API with this value, and it picks request URLs: the i18n-labels
// tag on jsDelivr is `@latest` here and `@stable` for production, which no handler answers.
process.env.VITE_WORKSPACE_ENV = 'development'

const LEGACY_SPECS = [
  // Needs platform mode, which the suite pins off (see the VITE_PLATFORM_MODE pin).
  'test/integration/HelpHub.spec.tsx',
  'test/integration/UserDatasets.spec.tsx',
]

// Mirrors compilerOptions.paths in tsconfig.json.
//
// `resolve.tsconfigPaths` alone is not enough here: esbuild's dependency *scanner* runs before that
// plugin applies, so bare aliases (`store`, `test/appTestUtils`) fail the scan. Vite then skips
// pre-bundling entirely and optimizes deps lazily mid-run, which reloads the page and kills specs
// with "Failed to fetch dynamically imported module" / "Cannot connect to the iframe".
// Explicit aliases ARE visible to the scanner, so pre-bundling succeeds and the run stays stable.
const PREFIX_ALIAS_DIRS = [
  'assets',
  'data',
  'features',
  'hooks',
  'pages',
  'queries',
  'router',
  'routes',
  'server',
  'test',
  'types',
  'utils',
]
// Exact aliases whose file lives at a different path than the bare name (see tsconfig paths).
const EXACT_ALIAS_MODULES: Record<string, string> = {
  middlewares: 'store/middlewares',
  queries: 'queries',
  reducers: 'store/reducers',
  store: 'store/store',
  types: 'types',
}

const tsconfigPathAliases = [
  // Exact matches first so `types` does not get shadowed by the `types/` prefix rule.
  ...Object.entries(EXACT_ALIAS_MODULES).map(([name, path]) => ({
    find: new RegExp(`^${name}$`),
    replacement: `${import.meta.dirname}/${path}`,
  })),
  ...PREFIX_ALIAS_DIRS.map((dir) => ({
    find: new RegExp(`^${dir}/`),
    replacement: `${import.meta.dirname}/${dir}/`,
  })),
]

// The persistent profile keeps the browser HTTP cache (tiles) warm across spec files. Chromium
// refuses a profile another process already holds, so:
// - CI shares one profile per worker. integration-tests.yml runs `integration-ci` with
//   --parallel=1, so a worker's specs run one after another and each reuses the tiles the
//   previous ones fetched.
// - Locally, split tasks may run in parallel, so each Nx task gets its own profile.
const profileName = process.env.CI ? 'ci' : (process.env.NX_TASK_TARGET_TARGET ?? 'default')
const playwrightProvider: BrowserProviderOption = playwright({
  persistentContext: `./node_modules/.cache/vitest-playwright-user-data/${profileName.replace(/[^\w.-]+/g, '_')}`,
  // Without this the browser inherits the OS UI language, so on a pt-BR machine i18next detects
  // `pt` from navigator.language and Intl/Luxon format numbers and dates in Portuguese. Pin it so
  // local runs match CI. Also applies to the persistent context (passed to launchPersistentContext).
  contextOptions: { locale: 'en-US' },
})

export default defineConfig(({ mode }): ViteUserConfig => {
  const env = loadEnv(mode, process.cwd(), '')
  // The logRecordingUse command (commands.ts) runs in this process and reads the file path from
  // process.env, which loadEnv does not fill: copy it so a value set only in .env is written too.
  if (env.VITEST_RECORDING_LOG) {
    process.env.VITEST_RECORDING_LOG = env.VITEST_RECORDING_LOG
  }

  // Chromium only unless asked. CI runs only Chromium, so Firefox and WebKit are not kept green:
  // a run without an opt-in used to pick them up and fail for anyone who had not set a local flag.
  const isAllBrowsers = env.TEST_ALL_BROWSERS === 'true'
  const isUiTarget = env.NX_TASK_TARGET_TARGET === 'test:ui'
  const isUiMode = env.VITEST_UI === 'true' || isUiTarget
  const isCoverageMode = env.VITEST_COVERAGE === 'true'
  // Record mode forwards stubbed requests to the real API and saves the responses as fixtures
  // (test/utils/network/mock-network.ts). Only it needs a real login.
  const isRecordMode = env.VITEST_RECORD === 'true'

  return {
    root: import.meta.dirname,
    base: basePath,
    cacheDir: '../../node_modules/.vite/apps/platform',
    plugins: [...plugins, publicAssetsPlugin(), authTokensPlugin()],
    resolve: {
      // This object REPLACES vite.config's `resolve`, so anything needed there must be repeated
      // here. Without tsconfigPaths the path aliases (utils/*, data/*, features/*) don't resolve and
      // every spec dies importing test/setup/vitest.setup.ts.
      tsconfigPaths: true,
      alias: tsconfigPathAliases,
      // Without dedupe, different dependency paths (app code vs test helpers vs linked workspace libs) can load separate React copies
      dedupe: ['react', 'react-dom', 'jotai'],
    },

    define: {
      __BUILD_ID__: JSON.stringify('dev'),
      'import.meta.env.VITE_BUILD_ID': JSON.stringify('dev'),
      'import.meta.env.VITE_API_GATEWAY': JSON.stringify(env.VITE_API_GATEWAY),
      'import.meta.env.VITE_PUBLIC_URL': JSON.stringify(basePath),
      'import.meta.env.VITE_WORKSPACE_ENV': JSON.stringify(env.VITE_WORKSPACE_ENV),
      'import.meta.env.VITEST': JSON.stringify(true),
      'process.env.NODE_ENV': JSON.stringify('test'),
      'process.env.TEST_USER_EMAIL': JSON.stringify(env.TEST_USER_EMAIL),
      'process.env.TEST_USER_PASSWORD': JSON.stringify(env.TEST_USER_PASSWORD),
      'process.env.VITEST': JSON.stringify('true'),
      'import.meta.env.VITEST_RECORD': JSON.stringify(String(isRecordMode)),
      'import.meta.env.VITEST_NETWORK_DEBUG': JSON.stringify(env.VITEST_NETWORK_DEBUG ?? 'false'),
      // Only tells the stub to call logRecordingUse; the command reads the path in Node
      'import.meta.env.VITEST_RECORDING_LOG': JSON.stringify(
        String(Boolean(env.VITEST_RECORDING_LOG))
      ),
    },
    optimizeDeps: {
      include: ['react', 'react-dom', 'react/jsx-runtime', 'react/jsx-dev-runtime'],
      entries: ['routes/**/*.tsx', 'features/**/*.tsx'],
    },
    test: {
      watch: false,
      deps: {
        optimizer: {
          client: {
            enabled: true,
          },
        },
      },
      include: [
        '**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}',
        'tests/**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}',
      ],
      // Spread the defaults: setting `exclude` replaces them, and node_modules would be globbed.
      // INTEGRATION_INCLUDE_LEGACY=true runs them anyway, e.g. to see what a spec still needs stubbed.
      exclude: [
        ...configDefaults.exclude,
        ...(env.INTEGRATION_INCLUDE_LEGACY === 'true' ? [] : LEGACY_SPECS),
      ],
      fileParallelism: false,
      // Expected with real API data: datasets without geometryType are hidden on purpose.
      onConsoleLog: (log) => !log.includes('Dataset hidden from the layer library'),
      // maxWorkers: '50%',
      reporters: ['default'],
      coverage: {
        enabled: isCoverageMode,
        reportsDirectory: 'test/coverage/apps/platform',
        provider: 'istanbul',
      },
      // CI (ubuntu-latest, 4 vCPU, no GPU: WebGL is software-rendered) runs every spec ~3x slower
      // than a dev machine. At 30s, tests that take ~10s locally sat at 28-38s on CI and timed out.
      testTimeout: 60000,
      // Opening a map popup blocks the test browser for up to ~1.5s; the 1s default is too short.
      expect: { poll: { timeout: 5000 } },
      setupFiles: './test/setup/vitest.setup.ts',
      globalSetup: isRecordMode ? './test/setup/vitest.setup-global.ts' : undefined,
      retry: 0,
      browser: {
        enabled: true,
        provider: playwrightProvider,
        ui: isUiMode,
        headless: !isUiMode,
        viewport: DEFAULT_VIEWPORT,
        commands: { listRecordings, logRecordingUse },
        locators: {
          // vitest 5 flipped this to `true`.
          exact: false,
        },
        trace: {
          screenshots: true,
          snapshots: true,
          mode: isUiMode ? 'on' : 'on-first-retry',
        },
        instances:
          isUiMode || !isAllBrowsers
            ? [
                {
                  browser: 'chromium',
                  name: 'platform-chromium',
                },
              ]
            : [
                {
                  browser: 'chromium',
                  name: 'platform-chromium',
                },
                {
                  browser: 'firefox',
                  name: 'platform-firefox',
                },
                {
                  browser: 'webkit',
                  name: 'platform-webkit',
                },
              ],
      },
    },
  }
})
