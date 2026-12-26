/**
 * Relocation kill lane: prove the active-session refusal turns into the strong
 * terminate confirmation and that confirming really releases the live session
 * before retrying the relocation in a real `dsh web`.
 *
 * The lane seeds one workspace and one live (blank) session through the Host's
 * unary RPC surface, drives the row menu → relocate input → terminate warning
 * → confirm flow with locale-agnostic selectors, and asserts the workspace
 * moved while the client kept the session row (the Host suppresses removal).
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, expect, request, type APIRequestContext, type Page } from '@playwright/test'

const rawBaseUrl = process.env.DSH_E2E_URL
if (!rawBaseUrl) {
  throw new Error('DSH_E2E_URL is not set — boot a DSH web instance with the plugin mounted (see scripts/e2e-mount.sh)')
}
const BASE_URL: string = rawBaseUrl
const AUTH_URL = process.env.DSH_E2E_AUTH_URL
if (!AUTH_URL) {
  throw new Error('DSH_E2E_AUTH_URL is not set — boot a DSH web instance with the plugin mounted (see scripts/e2e-mount.sh)')
}

const BROWSER_SELECTOR = '[data-dsh-enhanced-workspace="browser"]'
const SCRATCH = mkdtempSync(join(tmpdir(), 'dsh-e2e-relocate-kill-'))
const WORKSPACE_PATH = join(SCRATCH, 'source-workspace')
const TARGET_PATH = join(SCRATCH, 'target-workspace')

let api: APIRequestContext
let workspaceId = ''

async function seedLiveSession(): Promise<void> {
  mkdirSync(WORKSPACE_PATH, { recursive: true })
  const workspace = await api.post(`${BASE_URL}/api/workspace/create`, {
    data: { type: 'client-request', rpcId: 'e2e-relocate-workspace', method: 'workspace/create', payload: { args: { request: { path: WORKSPACE_PATH } } } },
  })
  expect(workspace.ok(), `workspace.create: ${workspace.status()} ${await workspace.text()}`).toBe(true)
  const workspaceBody = (await workspace.json()) as {
    result: { ok: true; value: { workspace: { workspaceId: string } } } | { ok: false; error: unknown }
  }
  expect(workspaceBody.result.ok).toBe(true)
  workspaceId = (workspaceBody.result as { value: { workspace: { workspaceId: string } } }).value.workspace.workspaceId

  // A created session owns a live Agent even before the browser opens it,
  // which is exactly the condition the Host's relocation check refuses.
  const session = await api.post(`${BASE_URL}/api/session/create`, {
    data: { type: 'client-request', rpcId: 'e2e-relocate-session', method: 'session/create', payload: { args: { request: { workspaceId } } } },
  })
  expect(session.ok(), `session.create: ${session.status()} ${await session.text()}`).toBe(true)
  const sessionBody = (await session.json()) as {
    result: { ok: true; value: { sessionId: string } } | { ok: false; error: unknown }
  }
  expect(sessionBody.result.ok).toBe(true)
}

test.beforeAll(async () => {
  api = await request.newContext({ baseURL: BASE_URL })
  await api.get(AUTH_URL)
  await seedLiveSession()
})

test.afterAll(async () => {
  if (workspaceId !== '') {
    await api.post(`${BASE_URL}/api/workspace/delete`, {
      data: { type: 'client-request', rpcId: 'e2e-relocate-cleanup', method: 'workspace/delete', payload: { args: { request: { workspaceId } } } },
    }).catch(() => { /* best-effort */ })
  }
  await api?.dispose()
  rmSync(SCRATCH, { recursive: true, force: true })
})

/** Strip the first-run onboarding takeover that holds `#root` inert. */
async function stripOnboarding(page: Page): Promise<void> {
  let clean = 0
  for (let attempt = 0; attempt < 40 && clean < 5; attempt++) {
    const remaining = await page.evaluate(() => {
      for (const root of document.querySelectorAll<HTMLElement>('[role="presentation"]')) root.remove()
      document.querySelector<HTMLElement>('[class*="onboardingOverlay"]')?.remove()
      for (const mask of document.querySelectorAll<HTMLElement>('[class*="_mask_"]')) mask.parentElement?.remove()
      const appRoot = document.getElementById('root')
      if (appRoot !== null) appRoot.inert = false
      return document.querySelectorAll('[role="presentation"]').length
    })
    clean = remaining === 0 ? clean + 1 : 0
    await page.waitForTimeout(200)
  }
}

test('active-session relocation opens the terminate warning and completes after confirming', async ({ page }) => {
  const pageErrors: Error[] = []
  const consoleErrors: string[] = []
  page.on('pageerror', error => { pageErrors.push(error) })
  page.on('console', message => {
    if (message.type() === 'error'
      && (message.text().includes('dsh-enhanced-workspace:')
        || message.text().includes('[dsh-enhanced-workspace]'))) {
      consoleErrors.push(message.text())
    }
  })

  await page.goto(AUTH_URL, { waitUntil: 'domcontentloaded' })
  const region = page.locator(BROWSER_SELECTOR)
  await expect(region).toBeVisible({ timeout: 60_000 })
  await stripOnboarding(page)

  const sourceName = WORKSPACE_PATH.split(/[\\/]/).pop() ?? 'source-workspace'
  const targetName = TARGET_PATH.split(/[\\/]/).pop() ?? 'target-workspace'
  const searchInput = region.locator('input[type="search"]')
  await region.locator('[data-dsh-enhanced-workspace="search-button"]').click()
  await expect(searchInput).toBeVisible({ timeout: 30_000 })
  await searchInput.fill(sourceName)
  const row = region.locator('[role="treeitem"]').filter({ hasText: sourceName }).first()
  await expect(row).toBeVisible({ timeout: 15_000 })
  await stripOnboarding(page)

  // Row menu → Relocate workspace (match either locale's label).
  await row.hover()
  await row.getByRole('button').first().click()
  const relocateItem = page.getByRole('menuitem').filter({ hasText: /迁移工作区|Relocate workspace/ })
  await expect(relocateItem).toBeVisible({ timeout: 10_000 })
  await relocateItem.click()

  // Single window: path step → warning step → progress → done.
  const dialog = page.locator('[role="dialog"]').last()
  await expect(dialog).toBeVisible({ timeout: 10_000 })
  await dialog.locator('input').fill(TARGET_PATH)
  await dialog.locator('button').last().click()

  // The Host refuses with relocation-active; the same window switches to the
  // strong terminate warning and names the live session.
  await expect(dialog).toContainText(/正在运行或打开|running or open/i, { timeout: 20_000 })
  await expect(dialog.locator('ul li').first(), 'warning lists the blocking session').toBeVisible()
  const killConfirm = dialog.getByRole('button', { name: /终止会话并迁移|Terminate and relocate/ })
  await expect(killConfirm).toBeVisible()
  await killConfirm.click()

  // Kill + retry relocation: the window advances to the done panel; Done
  // closes it and the workspace row follows the new basename.
  await expect(dialog).toContainText(/迁移完成|Relocation complete/i, { timeout: 30_000 })
  await dialog.getByRole('button', { name: /^完成$|^Done$/ }).click()
  await expect(page.locator('[role="dialog"]')).toHaveCount(0, { timeout: 10_000 })
  await searchInput.fill(targetName)
  const movedRow = region.locator('[role="treeitem"]').filter({ hasText: targetName }).first()
  await expect(movedRow).toBeVisible({ timeout: 20_000 })
  // The client session row survives the kill: the Host suppresses the removal
  // frame while the switch owns the session, so the workspace still lists it.
  await expect(
    region.locator('[role="treeitem"]').filter({ hasText: /新会话|New Session/i }).first(),
  ).toBeVisible({ timeout: 10_000 })

  expect(pageErrors, `pageerrors: ${pageErrors.map(error => error.message).join(' | ')}`).toEqual([])
  expect(consoleErrors, `plugin console errors: ${consoleErrors.join(' | ')}`).toEqual([])
})
