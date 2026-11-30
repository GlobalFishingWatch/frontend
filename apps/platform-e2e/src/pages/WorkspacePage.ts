import type { Locator, Page } from 'playwright/test'
import { expect } from 'playwright/test'

import {
  REMOVE_WORKSPACE_BUTTON_TESTID,
  USER_WORKSPACES_TAB_TESTID,
} from '@platform/config/selectors/user'
import {
  CREATE_WORKSPACE_NAME_TESTID,
  WORKSPACE_PASSWORD_INPUT_TESTID,
} from '@platform/config/selectors/workspace'

import { waitForHydration } from '../helpers/hydration'
import { TIMEOUTS } from '../helpers/timeouts'
import { appPath } from '../paths'

const SAVE_WORKSPACE_LABEL = 'Save the current workspace'
const DAYS_FROM_LATEST_LABEL = 'Days from latest data update (1-100)'

export type SavedWorkspace = {
  path: string
  title?: RegExp
  password?: string
}

export const DEEP_SEA_MINING_PUBLIC = {
  path: appPath(
    '/map/fishing-activity/deep-sea-mining-public?zoom=1.4&latitude=-13.322088344162196&longitude=-68.31476421655266&start=2020-04-03T22%3A00%3A00.000Z&end=2021-04-03T22%3A00%3A00.000Z&dvIn[0][id]=context-layer-eez&dvIn[0][cfg][vis]=true'
  ),
} satisfies SavedWorkspace

// Owned by the test user (TEST_USER_EMAIL), not shared. Moved here from the platform integration
// specs: whether its owner can open it is decided by the real API, and its datasets are private,
// so it cannot be replayed from committed fixtures.
export const WORKSPACE_PRIVATE = {
  path: appPath(
    '/map/fishing-activity/workspace_01-user?latitude=-3.86&longitude=58.41&zoom=3.14&start=2022-01-01T00%3A00%3A00.000Z&end=2023-01-01T00%3A00%3A00.000Z'
  ),
  title: /Workspace01/,
} satisfies SavedWorkspace

// Public but password protected. It also holds a private VMS dataset, which is why it is checked
// here rather than replayed in the integration specs. The password was set when the workspace was
// created for the tests; it is also in the integration spec history.
export const WORKSPACE_PASSWORD_PROTECTED = {
  path: appPath(
    '/map/fishing-activity/workspace_02-user-public?latitude=-48.58&longitude=-43.78&zoom=1.8&start=2025-12-22T00%3A00%3A00.000Z&end=2026-03-22T00%3A00%3A00.000Z'
  ),
  title: /Workspace02/,
  password: 'test1234',
} satisfies SavedWorkspace

export class WorkspacePage {
  private page: Page
  // Unique per test: the test user is shared by every CI run, and a run that is cancelled between
  // create and delete leaves its workspace behind. With a fixed name, that leftover failed the
  // final assertion on every later run, on every branch.
  readonly workspaceName = `E2E Test Workspace ${Date.now()}`
  readonly saveButton: Locator
  readonly saveAsNewOption: Locator
  readonly saveModalHeading: Locator
  readonly nameInput: Locator
  readonly dynamicTimeRangeOption: Locator
  readonly daysFromLatestInput: Locator
  readonly createButton: Locator
  readonly userWorkspacesTab: Locator
  readonly workspaceRow: Locator
  readonly removeButton: Locator
  readonly privateWorkspaceMessage: Locator
  readonly passwordInput: Locator
  readonly passwordSendButton: Locator

  constructor(page: Page) {
    this.page = page
    this.saveButton = page.getByLabel(SAVE_WORKSPACE_LABEL)
    this.saveAsNewOption = page.getByText('Save as a new workspace')
    // The save button's tooltip has the same text, so match the modal heading only
    this.saveModalHeading = page.getByRole('heading', { name: SAVE_WORKSPACE_LABEL })
    this.nameInput = page.getByTestId(CREATE_WORKSPACE_NAME_TESTID)
    this.dynamicTimeRangeOption = page.getByText('Dynamic')
    this.daysFromLatestInput = page.getByLabel(DAYS_FROM_LATEST_LABEL)
    this.createButton = page.getByRole('button', { name: 'Create new workspace' })
    this.userWorkspacesTab = page.getByTestId(USER_WORKSPACES_TAB_TESTID)
    this.workspaceRow = page.getByRole('listitem').filter({ hasText: this.workspaceName })
    this.removeButton = this.workspaceRow.getByTestId(REMOVE_WORKSPACE_BUTTON_TESTID)
    this.privateWorkspaceMessage = page.getByText(/This is a private workspace/)
    this.passwordInput = page.getByTestId(WORKSPACE_PASSWORD_INPUT_TESTID)
    this.passwordSendButton = page.getByRole('button', { name: 'Send', exact: true })
  }

  async open({ path }: SavedWorkspace) {
    await this.page.goto(path)
    await waitForHydration(this.page)
  }

  /** Saves the open workspace as a new one named `workspaceName` and resolves with its id. */
  async saveAsNew({ daysFromLatest }: { daysFromLatest: number }) {
    await this.saveButton.click()
    await this.saveAsNewOption.click()
    await expect(this.saveModalHeading).toBeVisible()
    await this.nameInput.fill(this.workspaceName)
    await expect(this.dynamicTimeRangeOption).toBeVisible()
    await this.daysFromLatestInput.fill(String(daysFromLatest))

    const created = this.page.waitForResponse(
      (r) => r.request().method() === 'POST' && new URL(r.url()).pathname.endsWith('/workspaces'),
      { timeout: TIMEOUTS.LONG }
    )
    await this.createButton.click()
    const response = await created
    expect(response.ok(), `POST /workspaces returned ${response.status()}`).toBe(true)
    const { id } = (await response.json()) as { id: string }
    return id
  }

  /** Needs the user panel open (`loginPage.openUserPanel()`). */
  async openUserWorkspaces() {
    await this.userWorkspacesTab.click()
  }

  async removeWorkspace(id: string) {
    // the remove button asks with window.confirm
    this.page.once('dialog', (dialog) => dialog.accept())
    const deleted = this.page.waitForResponse(
      (r) =>
        r.request().method() === 'DELETE' && new URL(r.url()).pathname.endsWith(`/workspaces/${id}`)
    )
    await this.removeButton.click()
    expect((await deleted).ok()).toBe(true)
  }

  async unlock(password: string) {
    await expect(this.passwordInput).toBeVisible({ timeout: TIMEOUTS.LONG })
    await this.passwordInput.fill(password)
    await this.passwordSendButton.click()
  }

  async expectWorkspaceListed() {
    await expect(this.workspaceRow).toBeVisible({ timeout: TIMEOUTS.MEDIUM })
  }

  async expectWorkspaceRemoved() {
    await expect(this.workspaceRow).toHaveCount(0)
  }

  async expectPrivateWorkspaceBlocked() {
    await expect(this.privateWorkspaceMessage).toBeVisible({ timeout: TIMEOUTS.LONG })
  }

  async expectWorkspaceLoaded(title: RegExp) {
    await expect(this.page.getByText(title).first()).toBeVisible({ timeout: TIMEOUTS.LONG })
  }
}
