import { test, expect } from '@playwright/test'

test('logout clears private resume state before another session loads', async ({ page }) => {
  await page.goto('/app')
  await page.getByRole('button', { name: 'Sign in or create account' }).click()
  await page.getByRole('button', { name: 'Continue with demo account (Dev)' }).click()
  await page.getByRole('button', { name: 'Resume', exact: true }).click()

  await page.locator('#resume-text').fill('PRIVATE_RESUME_SECRET')
  await page.locator('#resume-jd').fill('PRIVATE_JOB_DESCRIPTION_SECRET')
  await page.getByRole('button', { name: /Sign out/ }).click()
  await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible()

  // Force the next user's profile request to fail. Old private state must not reappear.
  await page.route('**/api/profile', async (route) => {
    if (route.request().method() === 'GET') {
      await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ detail: 'profile unavailable' }) })
      return
    }
    await route.fallback()
  })
  await page.getByRole('button', { name: 'Sign in or create account' }).click()
  await page.getByRole('button', { name: 'Continue with demo account (Dev)' }).click()
  await page.getByRole('button', { name: 'Resume', exact: true }).click()

  await expect(page.locator('#resume-text')).toHaveValue('')
  await expect(page.locator('#resume-jd')).toHaveValue('')
  await expect(page.locator('#resume-role')).toHaveValue('')
})
