import { test, expect } from '@playwright/test'

const DEMO_EMAIL = 'e2e@internshiphunter.test'

function seedApp(index, overrides = {}) {
  const names = [
    'Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon', 'Zeta',
    'Eta', 'Theta', 'Iota', 'Kappa', 'Lambda', 'Mu',
  ]
  return {
    title: `QA ${names[index - 1]} Intern`,
    company: index % 2 === 0 ? 'QA Company B' : 'QA Company A',
    location: 'Remote',
    url: `https://qa.example/jobs/${index}`,
    status: 'applied',
    source: 'LinkedIn',
    origin: 'manual',
    applied_date: '2026-12-02',
    ...overrides,
  }
}

test('tracker and email review workflows work end to end against the real backend', async ({ page, context }) => {
  const consoleErrors = []
  const pageErrors = []
  const failedRequests = []
  page.on('console', (msg) => { if (msg.type() === 'error') consoleErrors.push(msg.text()) })
  page.on('pageerror', (err) => pageErrors.push(String(err)))
  page.on('response', (res) => {
    if (res.status() >= 400 && !res.url().includes('favicon')) {
      failedRequests.push(`${res.status()} ${res.request().method()} ${res.url()}`)
    }
  })

  // 1. Unauthenticated gates
  await page.goto('/app?tab=tracker')
  await expect(page.getByRole('heading', { name: 'Sign in to view your application tracker' })).toBeVisible()
  await page.getByRole('button', { name: 'Sign in or create account' }).click()
  await expect(page.getByRole('button', { name: 'Continue with demo account (Dev)' })).toBeVisible()
  await page.getByRole('button', { name: 'Continue with demo account (Dev)' }).click()
  await expect(page.getByRole('heading', { name: 'All applications' })).toBeVisible()
  await expect(page.getByText('No tracked applications yet')).toBeVisible()
  // Capture the CSRF token the browser app itself obtains, so direct API calls
  // reuse the same session-bound token without invalidating the page's cached one.
  let browserCsrfToken = null
  let browserCsrfTokenLoading = Promise.resolve(null)
  page.on('response', (res) => {
    if (!res.url().endsWith('/api/csrf-token') || !res.ok()) return
    browserCsrfTokenLoading = res.json()
      .then((data) => {
        if (data && data.csrf_token) browserCsrfToken = data.csrf_token
        return browserCsrfToken
      })
      .catch(() => browserCsrfToken)
  })
  const freshCsrfHeaders = async () => {
    await expect.poll(() => browserCsrfToken, { timeout: 10000 }).toBeTruthy()
    const latest = await browserCsrfTokenLoading
    return { 'X-CSRF-Token': latest || browserCsrfToken }
  }

  await page.goto('/app?tab=emails')
  await expect(page.getByRole('heading', { name: 'External application email sync' })).toBeVisible()

  // 2. Add an application manually
  await page.getByRole('button', { name: 'Applications', exact: true }).click()
  await page.getByRole('button', { name: 'Add application' }).click()
  await page.locator('#add-app-title').fill('QA Manual Followup Intern')
  await page.locator('#add-app-company').fill('QA Manual Co')
  await page.locator('#add-app-location').fill('Bengaluru')
  await page.locator('#add-app-url').fill('https://qa.example/manual')
  await page.locator('#add-app-status').selectOption('applied')
  await page.locator('#add-app-source').fill('Company portal')
  await page.locator('#add-app-applied').fill('2026-12-01')
  await page.locator('#add-app-followup').fill('2020-01-01')
  await page.locator('#add-app-next').fill('Send follow-up email')
  await page.getByRole('button', { name: 'Save application' }).click()
  await expect(page.getByText(/Added "QA Manual Followup Intern" to your application tracker/)).toBeVisible()
  await expect(page.locator('.tracker-table tbody tr', { hasText: 'QA Manual Followup Intern' })).toBeVisible()
  await expect(page.locator('.tracker-followups')).toContainText('QA Manual Followup Intern')
  await expect(page.locator('.tracker-followups')).toContainText('Overdue')

  // 3. Add synthetic records through the API to test filters, sorting, pagination
  const statuses = ['applied', 'assessment', 'interview', 'offer', 'rejected', 'withdrawn', 'interested', 'shortlisted', 'no_response', 'application_received', 'preparing', 'interview']
  const seedHeaders = await freshCsrfHeaders()
  for (let i = 1; i <= 12; i += 1) {
    const res = await context.request.post('/api/applications', { data: seedApp(i, { status: statuses[i - 1] }), headers: seedHeaders })
    if (!res.ok()) throw new Error(`seed ${i} failed: ${res.status()} ${await res.text()}`)
  }
  await page.getByRole('button', { name: 'Refresh' }).click()
  await expect(page.getByText('13 of 13 applications')).toBeVisible()
  await expect(page.getByText('Page 1 of 2')).toBeVisible()

  // Pagination
  await page.getByRole('button', { name: 'Next', exact: true }).click()
  await expect(page.getByText('Page 2 of 2')).toBeVisible()
  await page.getByRole('button', { name: 'Previous', exact: true }).click()
  await expect(page.getByText('Page 1 of 2')).toBeVisible()

  // Search
  await page.locator('#tracker-search').fill('QA Manual Followup')
  await expect(page.getByText('1 of 13 applications')).toBeVisible()
  await expect(page.locator('.tracker-table tbody tr')).toHaveCount(1)
  await page.getByRole('button', { name: 'Clear filters' }).click()
  await expect(page.getByText('13 of 13 applications')).toBeVisible()

  // Stage filter, company filter, source filter, date filter, sort
  await page.locator('#tracker-status-filter').selectOption('offer')
  await expect(page.getByText('1 of 13 applications')).toBeVisible()
  await expect(page.locator('.tracker-table tbody tr', { hasText: 'QA Delta Intern' })).toBeVisible()
  await page.getByRole('button', { name: 'Clear filters' }).click()

  await page.locator('#tracker-company-filter').fill('QA Company B')
  await expect(page.getByText('6 of 13 applications')).toBeVisible()
  await page.getByRole('button', { name: 'Clear filters' }).click()

  await page.locator('#tracker-source-filter').selectOption('LinkedIn')
  await expect(page.getByText('12 of 13 applications')).toBeVisible()
  await page.getByRole('button', { name: 'Clear filters' }).click()

  await page.locator('#tracker-date-from').fill('2026-12-05')
  await page.locator('#tracker-date-to').fill('2026-12-31')
  await expect(page.getByText('No applications match these filters')).toBeVisible()
  await page.getByRole('button', { name: 'Clear filters' }).click()

  await page.locator('#tracker-sort').selectOption('title_asc')
  await expect(page.locator('.tracker-table tbody tr').first()).toContainText('QA Alpha Intern')
  await page.locator('#tracker-sort').selectOption('company_asc')
  await expect(page.locator('.tracker-table tbody tr').first()).toContainText('QA Company A')

  // 4. Kanban board switch and back
  await page.locator('#tracker-view').selectOption('board')
  await expect(page.locator('.kanban-board')).toBeVisible()
  await expect(page.locator('.kanban-column')).toHaveCount(11)
  await expect(page.locator('.kanban-card', { hasText: 'QA Delta Intern' })).toBeVisible()
  await expect(page.locator('.kanban-column-header', { hasText: 'Offer' }).locator('.pill')).toHaveText('1')
  await page.locator('#tracker-view').selectOption('table')
  await expect(page.locator('.tracker-table')).toBeVisible()

  // 5. Detail modal: inspect, edit, history timeline, follow-up completion
  await page.locator('#tracker-sort').selectOption('title_asc')
  await page.locator('#tracker-search').fill('QA Manual Followup')
  const manualRow = page.locator('.tracker-table tbody tr', { hasText: 'QA Manual Followup Intern' })
  await manualRow.getByRole('button', { name: 'Details' }).click()
  const dialog = page.getByRole('dialog', { name: 'Application details' })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByText('Application timeline')).toBeVisible()
  await expect(dialog.getByText('Linked emails (0)')).toBeVisible()
  await dialog.getByLabel('Company').fill('QA Manual Co Edited')
  await dialog.getByLabel('Application status').selectOption('interview')
  await dialog.getByLabel('Notes').fill('Edited in browser QA')
  await dialog.getByRole('button', { name: 'Save changes' }).click()
  await expect(dialog.getByText('Application details saved. Timeline updated.')).toBeVisible()
  await expect(dialog.getByText(/status change: Applied → Interview/i)).toBeVisible()
  await expect(dialog.getByText(/Updated fields:/i)).toBeVisible()
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog).not.toBeVisible()
  await expect(page.locator('.tracker-table tbody tr', { hasText: 'QA Manual Followup Intern' })).toContainText('QA Manual Co Edited')

  // Follow-up mark done
  const followup = page.locator('.followup-item', { hasText: 'QA Manual Followup Intern' })
  await expect(followup).toBeVisible()
  await followup.getByRole('button', { name: 'Mark done' }).click()
  await expect(page.getByText(/Follow-up marked complete for "QA Manual Followup Intern"/)).toBeVisible()
  await expect(page.locator('.followup-item', { hasText: 'QA Manual Followup Intern' })).toHaveCount(0)

  // Inline status change persisted after reload
  const manualSelect = page.getByLabel('Status for QA Manual Followup Intern')
  await manualSelect.selectOption('offer')
  await expect(page.locator('.tracker-table tbody tr', { hasText: 'QA Manual Followup Intern' }).locator('.pill').first()).toHaveText('Offer')
  await page.reload()
  await expect(page.getByLabel('Status for QA Manual Followup Intern')).toHaveValue('offer')

  // 6. Delete from table with confirmation
  const tempRes = await context.request.post('/api/applications', { data: { title: 'QA Delete Row', company: 'QA Delete Co', url: 'https://qa.example/delete-row', source: 'manual' }, headers: await freshCsrfHeaders() })
  if (!tempRes.ok()) throw new Error(`temp seed failed: ${tempRes.status()} ${await tempRes.text()}`)
  await page.getByRole('button', { name: 'Refresh' }).click()
  const tempRow = page.locator('.tracker-table tbody tr', { hasText: 'QA Delete Row' })
  await tempRow.getByRole('button', { name: 'Delete' }).click()
  await tempRow.getByRole('button', { name: 'Confirm delete' }).click()
  await expect(page.locator('.tracker-table tbody tr', { hasText: 'QA Delete Row' })).toHaveCount(0)

  // Delete from detail modal with confirmation
  await page.locator('#tracker-search').fill('QA Beta Intern')
  await page.locator('.tracker-table tbody tr', { hasText: 'QA Beta Intern' }).getByRole('button', { name: 'Details' }).click()
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: 'Delete application' }).click()
  await dialog.getByRole('button', { name: 'Confirm delete permanently' }).click()
  await expect(dialog).not.toBeVisible()
  await expect(page.locator('.tracker-table tbody tr', { hasText: 'QA Beta Intern' })).toHaveCount(0)

  // 7. CSV import preview, validation, duplicate handling, and commit
  await page.locator('#tracker-search').fill('')
  await page.getByRole('button', { name: 'Import CSV' }).click()
  const csv = [
    'title,company,location,url,status,source,applied_date,notes',
    'QA CSV Valid,CSV Co,Remote,https://csv.example/valid,applied,CSV,2026-12-10,Imported row',
    'QA CSV Duplicate,QA Company A,Remote,https://qa.example/jobs/1,applied,CSV,2026-12-10,Duplicate URL',
    ',NoTitle Co,Remote,https://csv.example/notitle,applied,CSV,2026-12-10,Missing title',
    'QA CSV Bad Date,Bad Co,Remote,https://csv.example/baddate,applied,CSV,2026-99-99,Bad date',
  ].join('\n')
  await page.locator('.tracker-import-card input[type=file]').setInputFiles({ name: 'qa-apps.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) })
  await page.getByRole('button', { name: 'Preview import' }).click()
  await expect(page.getByText('Preview ready: 1 valid, 1 duplicate, 2 invalid of 4 rows. Nothing was saved yet.')).toBeVisible()
  await expect(page.locator('.import-preview tbody tr')).toHaveCount(4)
  await expect(page.locator('.import-preview tbody tr', { hasText: 'QA CSV Valid' })).toContainText('create')
  await expect(page.locator('.import-preview tbody tr', { hasText: 'QA CSV Duplicate' })).toContainText('Already tracked')
  await expect(page.locator('.import-preview tbody tr', { hasText: 'NoTitle Co' })).toContainText('Title is required')
  await expect(page.locator('.import-preview tbody tr', { hasText: 'QA CSV Bad Date' })).toContainText('not a valid calendar date')
  await page.getByRole('button', { name: 'Import valid rows' }).click()
  await expect(page.getByText('Import complete: 1 created, 1 duplicates skipped, 2 invalid rows.')).toBeVisible()
  await page.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(page.locator('.tracker-table tbody tr', { hasText: 'QA CSV Valid' })).toBeVisible()
  await expect(page.locator('.tracker-table tbody tr', { hasText: 'QA CSV Duplicate' })).toHaveCount(0)

  // 8. Email sync panel, review queue accept and dismiss with synthetic messages
  const seed = await context.request.post('/api/e2e/fixtures/email-review', { headers: await freshCsrfHeaders() })
  if (!seed.ok()) throw new Error(`email seed failed: ${seed.status()} ${await seed.text()}`)
  await expect(seed.json()).resolves.toMatchObject({ seeded: true, review_items: 2 })

  await page.getByRole('button', { name: 'Email sync', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'External application email sync' })).toBeVisible()
  await page.getByRole('button', { name: 'Refresh', exact: true }).click()
  await expect(page.getByText('Review queue (2)')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Connect Gmail' })).toBeDisabled()
  await expect(page.getByRole('button', { name: 'Connect Outlook' })).toBeDisabled()
  await expect(page.getByText('No email accounts connected')).toHaveCount(0)
  await expect(page.getByText('candidate.e2e@example.test')).toBeVisible()
  await expect(page.getByText('Synthetic QA sync run.')).toBeVisible()

  const acmeCard = page.locator('.email-review-card', { hasText: 'Acme Corp' })
  await expect(acmeCard).toBeVisible()
  await acmeCard.getByRole('button', { name: 'Accept into tracker' }).click()
  await expect(page.getByText('Email accepted and applied to your tracker.')).toBeVisible()
  await expect(page.getByText('Review queue (1)')).toBeVisible()

  const betaCard = page.locator('.email-review-card', { hasText: 'Beta Labs' })
  await betaCard.getByRole('button', { name: 'Dismiss' }).click()
  await expect(page.getByText('Email dismissed from the review queue.')).toBeVisible()
  await expect(page.getByText('Review queue is clear')).toBeVisible()

  // Accepted email created an application linked to the message
  await page.getByRole('button', { name: 'Open tracker' }).click()
  const emailRow = page.locator('.tracker-table tbody tr', { hasText: 'Backend Intern' })
  await expect(emailRow).toBeVisible()
  await expect(emailRow).toContainText('Acme Corp')
  await expect(emailRow).toContainText('Application Received')
  await emailRow.getByRole('button', { name: 'Details' }).click()
  await expect(dialog.getByText('Linked emails (1)')).toBeVisible()
  await expect(dialog.getByText('Application received - Backend Intern at Acme Corp', { exact: true })).toBeVisible()
  await dialog.getByRole('button', { name: 'Close' }).click()

  // 9. Responsive layout checks
  for (const viewport of [{ width: 390, height: 844 }, { width: 768, height: 1024 }]) {
    await page.setViewportSize(viewport)
    for (const tab of ['tracker', 'emails']) {
      await page.goto(`/app?tab=${tab}`)
      await page.waitForSelector('.dashboard-panel')
      await page.waitForTimeout(400)
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
      expect(overflow, `horizontal overflow on ${tab} at ${viewport.width}px`).toBeLessThanOrEqual(1)
    }
  }

  expect(pageErrors, 'uncaught page errors').toEqual([])
  expect(consoleErrors, 'browser console errors').toEqual([])
  expect(failedRequests, 'failed network requests').toEqual([])
  expect(DEMO_EMAIL).toBeTruthy()
})
