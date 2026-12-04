import { test } from '../fixtures'
import {
  PRIVATE_BRAZIL_VMS_VESSEL,
  PUBLIC_VMS_BRA_ONLY_FIELDS,
  VMS_BRA_IDENTITY_FIELDS,
} from '../pages/VesselProfilePage'
import { feature, TAGS } from '../tags'

test(
  'VP01 - private VMS Brazil identity fields are shown to a user with access',
  {
    tag: [TAGS.EXTENDED],
    annotation: feature(
      'Vessel Profile → Identity → Private VMS identity fields appear for users with access'
    ),
  },
  async ({ loginPage, vesselProfilePage, page }) => {
    await vesselProfilePage.open(PRIVATE_BRAZIL_VMS_VESSEL)
    await loginPage.login()

    await vesselProfilePage.expectIdentityLoaded()
    await vesselProfilePage.expectFieldsVisible(VMS_BRA_IDENTITY_FIELDS)
    await vesselProfilePage.expectFieldHasValue('Vessel registration number')
    await vesselProfilePage.expectFieldsAbsent(PUBLIC_VMS_BRA_ONLY_FIELDS)
  }
)
