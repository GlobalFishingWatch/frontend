import { nxReadySignal } from '@nx/vite/plugins/nx-ready-signal.plugin'
import { sentryTanstackStart } from '@sentry/tanstackstart-react/vite'
import { tanstackStart } from '@tanstack/react-start/plugin/vite'
import react from '@vitejs/plugin-react'
import { nitro } from 'nitro/vite'
import { readFileSync } from 'node:fs'
import { visualizer } from 'rollup-plugin-visualizer'
import type { Plugin } from 'vite'
import { defineConfig, loadEnv } from 'vite'
import svgr from 'vite-plugin-svgr'

import { chunkGraph } from './scripts/load-boundaries/chunk-graph.plugin.ts'

export const basePath =
  import.meta.env?.VITE_PUBLIC_URL || process.env.VITE_PUBLIC_URL || '/platform'

const LOCALE_JSON_CACHE_HEADERS = {
  'cache-control': 'public, max-age=31536000, immutable',
} as const

const IMAGE_CACHE_HEADERS = {
  'cache-control': 'public, max-age=31536000, stale-while-revalidate=604800',
} as const

const NO_CACHE_HEADERS = {
  'cache-control': 'no-store',
} as const

// Nitro matches route rules against the path with baseURL stripped, so no basePath prefix here
function staticRouteRules(mode: string) {
  const headers = mode === 'production' ? LOCALE_JSON_CACHE_HEADERS : NO_CACHE_HEADERS
  const imageHeaders = mode === 'production' ? IMAGE_CACHE_HEADERS : NO_CACHE_HEADERS
  return {
    '/locales/**': { headers },
    '/images/**': { headers: imageHeaders },
  }
}

const SITEMAP_ORIGIN = 'https://globalfishingwatch.org'
// ponytail: hand-kept list of the places pages; add a path here when one goes public
const PLACES_SITEMAP_PATHS = ['/areas/eez', '/areas/fao', '/areas/mpa', '/areas/rfmo', '/ports']

/**
 * The places pages are only public in platform mode, so only then do they get a sitemap and an
 * entry in the committed `public/sitemap.xml` index (which `generate-vessel-sitemap.mjs` owns).
 */
function placesSitemap(): Plugin {
  return {
    name: 'places-sitemap',
    apply: 'build',
    applyToEnvironment: (environment) => environment.name === 'client',
    generateBundle() {
      const urls = PLACES_SITEMAP_PATHS.map(
        (path) => `  <url><loc>${SITEMAP_ORIGIN}${basePath}${path}</loc></url>`
      ).join('\n')
      this.emitFile({
        type: 'asset',
        fileName: 'sitemaps/pages.xml',
        source: `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls}
</urlset>
`,
      })
      const index = readFileSync(new URL('./public/sitemap.xml', import.meta.url), 'utf8')
      this.emitFile({
        type: 'asset',
        fileName: 'sitemap.xml',
        source: index.replace(
          '</sitemapindex>',
          `  <sitemap><loc>${SITEMAP_ORIGIN}${basePath}/sitemaps/pages.xml</loc></sitemap>\n</sitemapindex>`
        ),
      })
    },
  }
}

export const plugins = [
  tanstackStart({
    srcDirectory: '.',
    router: {
      routesDirectory: 'routes',
      generatedRouteTree: 'routes/routeTree.gen.ts',
      routeFileIgnorePattern: 'routeTree\\.gen',
      basepath: basePath,
    },
    spa: {
      enabled: false,
    },
  }),
  react(),
  svgr({
    include: ['**/*.svg?react'],
  }),
]

export default defineConfig(({ command, mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  return {
    root: import.meta.dirname,
    base: basePath,
    // devtools is opt-in: it writes a ~1GB .rolldown session dir per run and never GCs them
    devtools: command === 'serve' && !!process.env.VITE_DEVTOOLS,
    resolve: {
      tsconfigPaths: true,
      dedupe: ['jotai'],
    },
    server: {
      // Dev resolves libs through their `development` export condition (src), so the d.ts/js
      // that `types-watch` keeps re-emitting into libs/*/dist is irrelevant here
      watch: {
        ignored: ['**/libs/*/dist/**', '**/libs/*/src/**/*.gen.*'],
      },
      port: 3003,
      strictPort: true,
      allowedHosts: ['local.globalfishingwatch.org'],
    },
    plugins: [
      ...plugins,
      nxReadySignal(),
      // react-redux 9.4 alpha: swap Provider/useSelector for the signals implementation.
      // Not a resolve.alias because that also rewrites deps' imports — recharts bundles its own
      // react-redux@9.3 (no `./signals` export) for its internal chart store.
      // REACT_REDUX_SIGNALS=false falls back to the stock hooks (A/B benchmarks, alpha rollback).
      process.env.REACT_REDUX_SIGNALS !== 'false' &&
        ({
          name: 'react-redux-signals',
          enforce: 'pre',
          resolveId(id, importer, options) {
            if (id === 'react-redux' && importer && !importer.includes('/node_modules/')) {
              return this.resolve('react-redux/signals', importer, { ...options, skipSelf: true })
            }
          },
        } satisfies Plugin),
      command === 'serve' &&
        ({
          name: 'deck-layers-full-reload',
          hotUpdate({ file }) {
            if (this.environment.name === 'client' && file.includes('/libs/deck-layers/src/')) {
              this.environment.hot.send({ type: 'full-reload' })
              return []
            }
          },
        } satisfies Plugin),
      command === 'build' && env.VITE_PLATFORM_MODE === 'true' && placesSitemap(),
      command === 'build' && chunkGraph(),
      nitro({
        // server.ts is the Vite SSR entry (environments.ssr below), not a Nitro handler
        serverEntry: false,
        // Validates the server env when the process starts, see server/env.server.ts
        plugins: ['./server/env.plugin.ts'],
        // baseURL comes from Vite `base` (nitro >= 3.0.261103-rc syncs them)
        sourcemap: true,
        routeRules: staticRouteRules(mode),
        compressPublicAssets: {
          gzip: true,
          brotli: true,
        },
        rollupConfig: {
          // Only Node.js built-ins — npm packages cannot be external because the
          // production Docker image copies only .output/ with no node_modules.
          external: ['assert', 'fsevents', 'chokidar', /^@vitejs\//, '@opentelemetry/api-logs'],
          output: {
            // Prevents Rolldown from reordering inlined SSR chunks in a way that places
            // __exportAll() calls before the var declaration runs.
            // Track: https://github.com/vitejs/vite/issues/22291
            //        https://github.com/rolldown/rolldown/issues/9441
            hoistTransitiveImports: false,
          },
        },
      }),
      process.env.ANALYZE === 'true' &&
        visualizer({
          // Written to the app root so it's easy to open after the build
          filename: 'bundle-analysis.html',
          open: true,
          gzipSize: true,
          brotliSize: true,
          template: 'treemap',
        }),
      !!process.env.CI &&
        !!env.SENTRY_AUTH_TOKEN &&
        sentryTanstackStart({
          org: 'global-fishing-watch',
          project: 'frontend',
          authToken: env.SENTRY_AUTH_TOKEN,
          telemetry: false,
          // .git excluded from Docker build context (.dockerignore)
          release: { name: env.COMMIT_SHA, setCommits: false },
        }),
    ],
    build: {
      cssCodeSplit: false,
    },
    envPrefix: 'VITE_',
    define: {
      __BUILD_ID__: JSON.stringify(
        process.env.BUILD_ID || process.env.GITHUB_SHA?.slice(0, 12) || String(Date.now())
      ),
    },
    environments: {
      client: {
        build: {
          // Vite 8 defaults to baseline-widely-available (chrome111/safari16.4) and emits
          // ES2022 class static blocks (react-stately's Color), a SyntaxError on Chrome < 94 —
          // FRONTEND-NE. Floors are the oldest browsers seen failing there (2026-11): Chrome
          // Mobile 87 / Android WebViews and iOS 15. Firefox and Edge were not affected.
          target: ['chrome87', 'safari15', 'firefox115', 'edge111'],
          chunkSizeWarningLimit: 1500,
          rolldownOptions: {
            output: {
              // Prevents Rolldown from reordering inlined chunks in a way that places
              // __exportAll() calls before the var declaration runs (e.g. recharts' YAxis
              // chunk throwing "t is not a function" at module init). Same fix as the SSR output.
              // Track: https://github.com/vitejs/vite/issues/22291
              //        https://github.com/rolldown/rolldown/issues/9441
              hoistTransitiveImports: false,
              // Ensures CJS-heavy chunks (recharts → es-toolkit/compat) execute in import order.
              // Track: https://github.com/rolldown/rolldown/issues/8803
              strictExecutionOrder: true,
              codeSplitting: {
                groups: [
                  {
                    name: 'platform-icons',
                    test: /[\\/]apps[\\/]platform[\\/]assets[\\/]icons[\\/]/,
                    priority: 3,
                  },
                  {
                    name: 'ui-components-icons',
                    test: /[\\/]libs[\\/]ui-components[\\/]dist[\\/]icon[\\/]icons[\\/]/,
                    priority: 3,
                  },
                  {
                    name: 'vendor-core',
                    test: /[\\/]node_modules[\\/](react|react-dom|@sentry|zod|@tanstack[\\/](react-router|react-start[a-z-]*|zod-adapter)|luxon|i18next|i18next-http-backend|i18next-browser-languagedetector|react-i18next|qs|jotai|usehooks-ts|classnames)[\\/]/,
                    priority: 2,
                  },
                  {
                    name: 'vendor-redux-es-toolkit',
                    test: /[\\/]node_modules[\\/](@reduxjs|redux|react-redux|immer|reselect|es-toolkit)[\\/]/,
                    priority: 2,
                  },
                  { name: 'vendor-jsts', test: /[\\/]node_modules[\\/]jsts[\\/]/, priority: 2 },
                  {
                    name: 'vendor-heavy',
                    test: /[\\/](node_modules[\\/](@deck\.gl|@luma\.gl|@loaders\.gl|@turf|@strapi|simple-statistics|match-sorter|recharts|d3-[a-z-]+|topojson-client)|libs[\\/](deck-layers|deck-layer-composer|deck-loaders|timebar))[\\/]/,
                    priority: 1,
                    entriesAware: true,
                  },
                  {
                    name: 'vendor',
                    test: /[\\/](node_modules|libs)[\\/]/,
                    entriesAware: true,
                  },
                ],
              },
            },
          },
        },
      },
      ssr: {
        build: {
          rolldownOptions: {
            input: './server.ts',
          },
        },
      },
    },
    ssr: {
      // Prevent browser-only packages from being bundled into the SSR output.
      external: [
        '@deck.gl-community/editable-layers',
        '@deck.gl/core',
        '@deck.gl/extensions',
        '@deck.gl/geo-layers',
        '@deck.gl/layers',
        '@deck.gl/mesh-layers',
        '@deck.gl/react',
        'papaparse',
        // Keep i18next's classes on Node's native require cache so unrelated lib program
        // reloads (e.g. editing api-client) don't tear down/rebuild them mid-request and
        // desync an already-constructed instance from the freshly reloaded prototype.
        'i18next',
        'react-i18next',
        // sentryTanstackStart (11.10+) forces this into noExternal, so Nitro stops tracing it into
        // .output/server/node_modules. instrument.server.mjs is copied there unbundled and imports
        // it at boot (`node --import`), so without this the container dies with ERR_MODULE_NOT_FOUND.
        '@sentry/tanstackstart-react',
      ],
    },
  }
})
