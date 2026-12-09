import { test } from '../fixtures'
import {
  DEEP_SEA_MINING_WORKSPACE_PATH,
  PASSWORD_WORKSPACE_PATH,
  PRIVATE_WORKSPACE_PATH,
  WORKSPACE_02_PASSWORD,
} from '../pages/WorkspacePage'
import { feature, TAGS } from '../tags'

test(
  'WS01 - Save workspace',
  { annotation: feature('Workspace → General → Save / edit workspace') },
  async ({ page, loginPage, workspacePage }) => {
    const workspaceName = `E2E Test Workspace ${Date.now()}`
    await page.clock.setFixedTime(new Date('2026-01-07T12:00:00'))

    await page.goto(DEEP_SEA_MINING_WORKSPACE_PATH)

    await loginPage.login()

    await workspacePage.saveAsNewWorkspace(workspaceName, { daysFromLatestUpdate: '90' })

    await loginPage.openUserPanel()
    await workspacePage.openUserWorkspaces()
    await workspacePage.expectUserWorkspaceVisible(workspaceName)

    await workspacePage.removeUserWorkspace(workspaceName)
    await workspacePage.expectUserWorkspaceRemoved(workspaceName)
  }
)

// User has no permission to this repo
test.fixme(
  'WS02 - a private workspace opens for its owner',
  {
    tag: [TAGS.EXTENDED],
    annotation: feature(
      'Workspace → General → Save / edit workspace → All view / edit access modes'
    ),
  },
  async ({ page, loginPage, workspacePage }) => {
    await page.goto(PRIVATE_WORKSPACE_PATH)
    // Logged out, the API refuses it
    await workspacePage.expectPrivateWorkspaceMessage()

    await loginPage.login()

    await workspacePage.expectWorkspaceTitleVisible(/automated private test/)
  }
)

test(
  'WS03 - a password-protected workspace opens with the right password',
  {
    tag: [TAGS.EXTENDED],
    annotation: feature('Workspace → General → Save / edit workspace → Password'),
  },
  async ({ page, workspacePage }) => {
    await page.goto(PASSWORD_WORKSPACE_PATH)

    await workspacePage.unlockWithPassword(WORKSPACE_02_PASSWORD)

    await workspacePage.expectWorkspaceTitleVisible(/Workspace02/)
  }
)
