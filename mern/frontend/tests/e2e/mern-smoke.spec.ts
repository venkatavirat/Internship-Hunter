import { expect, test } from '@playwright/test'

declare const process: { env: Record<string, string | undefined> }

// End-to-end tests need a running MERN stack (MongoDB + Redis + API + frontend).
// Set E2E_BASE_URL to the independent staging URL to run them; otherwise skip.
const baseUrl = process.env.E2E_BASE_URL
const email = process.env.E2E_USER_EMAIL || ''
const password = process.env.E2E_USER_PASSWORD || ''

test.describe('MERN staging smoke', () => {
  test.skip(!baseUrl, 'Set E2E_BASE_URL to an independent MERN staging/development URL to run E2E tests.')

  test('landing page and dashboard respond', async ({ page }) => {
    await page.goto('/')
    await expect(page).toHaveTitle(/Internship Hunter/)
    await page.goto('/app')
    await expect(page.getByText('Career workspace')).toBeVisible()
  })

  test('sign in and navigate key workspace tabs', async ({ page }) => {
    test.skip(!email || !password, 'Set E2E_USER_EMAIL and E2E_USER_PASSWORD to run the authenticated E2E flow.')
    await page.goto('/app')
    const signIn = page.getByRole('button', { name: /sign in/i }).first()
    if (await signIn.isVisible().catch(() => false)) await signIn.click()
    await page.getByLabel(/email/i).first().fill(email)
    await page.getByLabel(/password/i).first().fill(password)
    await page.getByRole('button', { name: /sign in/i }).last().click()
    await expect(page.getByRole('button', { name: /sign out/i })).toBeVisible({ timeout: 15000 })
    await page.goto('/app?tab=discover')
    await page.waitForLoadState('networkidle')
    await page.goto('/app?tab=tracker')
    await page.waitForLoadState('networkidle')
    await page.goto('/app?tab=automation')
    await page.waitForLoadState('networkidle')
    await expect(page.locator('#main-content')).toBeVisible()
  })
})
