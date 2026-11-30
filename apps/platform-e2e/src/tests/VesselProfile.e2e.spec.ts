import { test } from '../fixtures'
import {
  PRIVATE_BRAZIL_VMS_VESSEL,
  PUBLIC_VMS_BRA_ONLY_FIELDS,
  VMS_BRA_IDENTITY_FIELDS,
} from '../pages/VesselProfilePage'
import { MAP_PATH } from '../paths'
import { TAGS } from '../tags'

test(
  'VP01 - private VMS Brazil identity fields are shown to a user with access',
  { tag: [TAGS.EXTENDED] },
  async ({ loginPage, vesselProfilePage, page }) => {
    await page.goto(MAP_PATH)
    await loginPage.login()

    await vesselProfilePage.open(PRIVATE_BRAZIL_VMS_VESSEL)
    await vesselProfilePage.expectIdentityLoaded()
    await vesselProfilePage.expectFieldsVisible(VMS_BRA_IDENTITY_FIELDS)
    await vesselProfilePage.expectFieldHasValue('Vessel registration number')
    await vesselProfilePage.expectFieldsAbsent(PUBLIC_VMS_BRA_ONLY_FIELDS)
  }
)
