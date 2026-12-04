import type { Locator, Page } from 'playwright/test'
import { expect } from 'playwright/test'

import { VESSEL_NAME_TESTID } from '@platform/config/selectors/vessels'

import { waitForHydration } from '../helpers/hydration'
import { TIMEOUTS } from '../helpers/timeouts'
import { appPath } from '../paths'

const EMPTY_FIELD_PLACEHOLDER = '---'

export type VesselProfile = {
  id: string
  datasetId: string
}

// A vessel from the private Brazil VMS dataset. The test user's account is granted access to it;
// that grant is what VP01 checks, so it runs against the real API rather than replayed fixtures
// (which never contain private data). Moved here from the platform integration specs.
export const PRIVATE_BRAZIL_VMS_VESSEL: VesselProfile = {
  id: '1cb06bd01-1bd9-befb-75b8-b9178581ebe8',
  // The private dataset has no v5.0 yet (checked 2026-11-19); move it when it does.
  datasetId: 'private-vms-bra-vessel-identity:v4.0',
}

// The VMS-BRA field group. A public VMS-BRA vessel shows the same labels with no values
// (integration VesselsVMSBrazil.spec.tsx); with access to the private dataset they are filled.
export const VMS_BRA_IDENTITY_FIELDS = [
  'Vessel registration number',
  'Fleet code',
  'Fishing license code',
  'Fishing license status',
  'Fishing license start date',
  'Fishing license end date',
  'Year built',
  'Length',
  'Gross tonnage',
  'Horse power',
]

// Public Brazil VMS fields that are not part of the private identity
export const PUBLIC_VMS_BRA_ONLY_FIELDS = ['Fishing zone', 'Main gear', 'Target species']

export class VesselProfilePage {
  private page: Page
  readonly vesselName: Locator
  readonly identityPanel: Locator

  constructor(page: Page) {
    this.page = page
    this.vesselName = page.getByTestId(VESSEL_NAME_TESTID)
    this.identityPanel = page.getByRole('tabpanel').first()
  }

  private field(label: string) {
    return this.page.getByText(label, { exact: true })
  }

  // Opens the self-reported identity of the vessel in the default public workspace
  async open({ id, datasetId }: VesselProfile) {
    const search = new URLSearchParams({
      vDi: datasetId, // vesselDatasetId
      vIs: 'selfReportedInfo', // vesselIdentitySource
      vSRi: id, // vesselSelfReportedId
    })
    await this.page.goto(appPath(`/map/fishing-activity/default-public/vessel/${id}?${search}`))
    await waitForHydration(this.page)
  }

  async expectProfileFor(name: string) {
    expect(new URL(this.page.url()).pathname).toContain('/vessel/')
    await expect(this.vesselName).toBeVisible({ timeout: TIMEOUTS.LONG })
    await expect(this.vesselName).toContainText(name)
  }

  async expectIdentityLoaded() {
    await expect(this.vesselName).toBeVisible({ timeout: TIMEOUTS.LONG })
  }

  async expectFieldsVisible(labels: string[]) {
    for (const label of labels) {
      await expect(this.field(label).first()).toBeVisible()
    }
  }

  async expectFieldHasValue(label: string) {
    await expect(this.identityPanel).not.toContainText(
      new RegExp(`${label}\\s*${EMPTY_FIELD_PLACEHOLDER}`)
    )
  }

  async expectFieldsAbsent(labels: string[]) {
    for (const label of labels) {
      await expect(this.field(label)).toHaveCount(0)
    }
  }
}
