import { test as base } from '@playwright/test'

import { CompareEnvPage, FOLLOWER_ORIGIN, LEADER_ORIGIN } from './CompareEnvPage'
import { COMPARISON_PATHS } from './screenshots.config'

// Fixture.
const test = base.extend<{ compareEnv: CompareEnvPage }>({
  compareEnv: async ({ browser }, provide) => {
    const compareEnv = await CompareEnvPage.open(browser)
    await provide(compareEnv)
    await compareEnv.close()
  },
})
test.use({ channel: 'chromium' })

test.describe(`Env comparison ${LEADER_ORIGIN} vs ${FOLLOWER_ORIGIN}`, () => {
  test.describe.configure({ mode: 'parallel' })
  for (const { id, path } of COMPARISON_PATHS) {
    test(id, async ({ compareEnv }) => {
      await compareEnv.expectSameMap(id, path)
    })
  }
})
