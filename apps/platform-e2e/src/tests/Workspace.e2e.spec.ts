import { test } from '../fixtures'
import {
  DEEP_SEA_MINING_PUBLIC,
  WORKSPACE_PASSWORD_PROTECTED,
  WORKSPACE_PRIVATE,
} from '../pages/WorkspacePage'
import { TAGS } from '../tags'

test('WS01 - Save workspace', async ({ page, loginPage, workspacePage }) => {
  // Set a fixed time for the test
  await page.clock.setFixedTime(new Date('2026-01-07T12:00:00'))

  await workspacePage.open(DEEP_SEA_MINING_PUBLIC)

  // Login runs in a popup and broadcasts back, so the workspace stays loaded.
  await loginPage.login()

  const workspaceId = await workspacePage.saveAsNew({ daysFromLatest: 90 })

  await loginPage.openUserPanel()
  await workspacePage.openUserWorkspaces()
  await workspacePage.expectWorkspaceListed()

  await workspacePage.removeWorkspace(workspaceId)
  await workspacePage.expectWorkspaceRemoved()
})

test(
  'WS02 - a private workspace opens for its owner',
  { tag: [TAGS.EXTENDED] },
  async ({ loginPage, workspacePage }) => {
    await workspacePage.open(WORKSPACE_PRIVATE)
    // Logged out, the API refuses it
    await workspacePage.expectPrivateWorkspaceBlocked()

    await loginPage.login()

    await workspacePage.expectWorkspaceLoaded(WORKSPACE_PRIVATE.title)
  }
)

test(
  'WS03 - a password-protected workspace opens with the right password',
  { tag: [TAGS.EXTENDED] },
  async ({ workspacePage }) => {
    await workspacePage.open(WORKSPACE_PASSWORD_PROTECTED)

    await workspacePage.unlock(WORKSPACE_PASSWORD_PROTECTED.password)

    await workspacePage.expectWorkspaceLoaded(WORKSPACE_PASSWORD_PROTECTED.title)
  }
)
