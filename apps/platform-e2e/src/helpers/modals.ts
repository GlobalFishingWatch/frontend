import type { Page } from 'playwright/test'

export async function disableWelcomePopups(page: Page) {
  await page.addInitScript(() => {
    const hidden = JSON.stringify({ visible: false, showAgain: false })
    const hints = JSON.stringify({
      fishingEffortHeatmap: true,
      filterActivityLayers: true,
      clickingOnAGridCellToShowVessels: true,
      changingTheTimeRange: true,
      areaSearch: true,
      periodComparisonBaseline: true,
      reportAreaSearch: true,
      userContextLayers: true,
    })
    // Map onboarding modal — auto-opens on a first visit and would cover every layout below.
    window.localStorage.setItem('OnboardingPanelDismissed', 'true')
    window.localStorage.setItem('UpdateVideoSeen', 'true')
    window.localStorage.setItem('YearEnd2026Seen', 'true')
    window.localStorage.setItem('VesselProfilePopup', hidden)
    window.localStorage.setItem('DeepSeaMiningPopup', hidden)
    window.localStorage.setItem('SpeciesMonitoringCmarPopup', hidden)
    window.localStorage.setItem('HighlightPopup', '"sentinel2"')
    window.localStorage.setItem('i18nextLng', '"en"')
    window.localStorage.setItem('hints', hints)
  })
}
