import type { Locator, Page } from 'playwright/test'
import { expect } from 'playwright/test'

import { MAP_LOADING_SPINNER_TESTID, MAP_VIEW_ID } from '@platform/config/selectors/map'

import { TIMEOUTS } from './timeouts'

export const MAP_VIEWPORT = `#view-${MAP_VIEW_ID}`
const MAP_SEARCH_LABEL = 'Search an area of interest e.g. ocean, sea, port, MPA, EEZ, RFMO'

export async function setLowResActivityTiles(page: Page) {
  await page.addInitScript(() => {
    const settings = JSON.parse(window.localStorage.getItem('userSettings') || '{}')
    if (!settings.preferredFourwingsVisualisationMode) {
      settings.preferredFourwingsVisualisationMode = 'heatmap-low-res'
      window.localStorage.setItem('userSettings', JSON.stringify(settings))
    }
  })
}

export async function waitForMapIdle(
  page: Page,
  { timeout = TIMEOUTS.MEDIUM, settleMs = 300 }: { timeout?: number; settleMs?: number } = {}
) {
  const spinner = page.getByTestId(MAP_LOADING_SPINNER_TESTID)
  await expect(spinner).toBeAttached({ timeout })
  await expect(async () => {
    await expect(spinner).toHaveAttribute('aria-busy', 'false', { timeout: 0 })
    await page.waitForTimeout(settleMs)
    await expect(spinner).toHaveAttribute('aria-busy', 'false', { timeout: 0 })
  }).toPass({ timeout })
}

type BusyWatchedElement = HTMLElement & { __sawBusy?: boolean; __busyObs?: MutationObserver }
export async function waitForMapLoadCycle(
  page: Page,
  action: () => Promise<unknown>,
  { timeout = TIMEOUTS.MEDIUM }: { timeout?: number } = {}
) {
  const spinner = page.getByTestId(MAP_LOADING_SPINNER_TESTID)
  await expect(spinner).toBeAttached({ timeout })
  await spinner.evaluate((el: BusyWatchedElement) => {
    el.__busyObs?.disconnect()
    el.__sawBusy = false
    el.__busyObs = new MutationObserver((records) => {
      if (records.some((r) => r.oldValue === 'true') || el.getAttribute('aria-busy') === 'true') {
        el.__sawBusy = true
      }
    })
    el.__busyObs.observe(el, {
      attributes: true,
      attributeFilter: ['aria-busy'],
      attributeOldValue: true,
    })
  })
  await action()
  await expect
    .poll(() => spinner.evaluate((el: BusyWatchedElement) => el.__sawBusy), {
      message: 'map never started loading after the action',
      timeout,
    })
    .toBe(true)
  await spinner.evaluate((el: BusyWatchedElement) => el.__busyObs?.disconnect())
  await waitForMapIdle(page, { timeout })
}

export async function searchMapArea(page: Page, areaName: string) {
  await page.getByRole('button', { name: MAP_SEARCH_LABEL }).click()

  const searchInput = page.getByPlaceholder(MAP_SEARCH_LABEL)
  await expect(searchInput).toBeVisible()
  await searchInput.fill(areaName)

  const firstResult = page.getByRole('option').first()
  await expect(firstResult).toBeVisible({ timeout: TIMEOUTS.MEDIUM })
  await firstResult.click()
}

export async function clickMapCenter(page: Page) {
  await waitForMapIdle(page)

  // The view div is pointer-events: none (see Map.module.css), so the canvas under it takes the
  // click. force skips Playwright's hit-target check, which would otherwise wait forever.
  await page.click(MAP_VIEWPORT, { force: true })
}

async function clickMapPosition(page: Page, position: { x: number; y: number }) {
  await waitForMapIdle(page)
  await page.click(MAP_VIEWPORT, { position, force: true })
}

async function retryClickUntilVisible(
  click: () => Promise<void>,
  expected: Locator,
  timeout: number
) {
  await expect(async () => {
    await click()
    await expect(expected).toBeVisible({ timeout: TIMEOUTS.MEDIUM })
  }).toPass({ timeout })
}

export async function clickMapCenterUntilVisible(
  page: Page,
  expected: Locator,
  { timeout = TIMEOUTS.LONG }: { timeout?: number } = {}
) {
  await retryClickUntilVisible(() => clickMapCenter(page), expected, timeout)
}

export async function clickMapUntilVisible(
  page: Page,
  position: { x: number; y: number },
  expected: Locator,
  { timeout = TIMEOUTS.LONG }: { timeout?: number } = {}
) {
  await retryClickUntilVisible(() => clickMapPosition(page, position), expected, timeout)
}
