import { test } from '../fixtures'
import { CANARY_ISLANDS_EEZ } from '../pages/ReportPage'
import { feature, TAGS } from '../tags'

test.beforeEach(async ({ reportPage }) => {
  await reportPage.open(CANARY_ISLANDS_EEZ)
})

test(
  'Report - open an area report from its URL',
  {
    tag: [TAGS.SMOKE],
    annotation: feature('Reports → General → Open an area report from its URL'),
  },
  async ({ reportPage }) => {
    await reportPage.expectReportTitleVisible(/km²/)
    await reportPage.expectSourceTagVisible()
    reportPage.expectReportUrl()
  }
)
test(
  'Report - a logged-in user loads the vessel table for an area report',
  {
    tag: [TAGS.EXTENDED],
    annotation: feature(
      'Reports → Activity / Detections → Vessels → Guests see a login gate; logged-in users load the vessels table'
    ),
  },
  async ({ loginPage, reportPage }) => {
    await reportPage.expectReportTitleVisible(CANARY_ISLANDS_EEZ.title)
    await reportPage.expectVesselsLoginGate()
    await loginPage.login() //login via storage state file
    await reportPage.loadVesselTable()
    await reportPage.expectVesselTableVisible()
  }
)
