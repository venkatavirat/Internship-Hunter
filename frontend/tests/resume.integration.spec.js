import { expect, test } from '@playwright/test'

test('real PDF/DOCX upload, saved profile, resume history, and downloads persist through reload', async ({ page, request }) => {
  const savedVersionPayloads = []
  page.on('request', (browserRequest) => {
    if (browserRequest.url().endsWith('/api/resume/versions') && browserRequest.method() === 'POST') {
      savedVersionPayloads.push(JSON.parse(browserRequest.postData()))
    }
  })
  await page.goto('/app')
  await page.getByRole('button', { name: 'Sign in or create account' }).click()
  await page.getByRole('button', { name: 'Continue with demo account (Dev)' }).click()
  await page.getByRole('button', { name: 'Resume', exact: true }).click()
  await expect(page.getByText('No resume versions saved')).toBeVisible()
  await expect(page.getByText('Upload or edit resume text, then save a version to keep a comparison history.')).toBeVisible()
  const [initialDownload] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Download profile PDF' }).click(),
  ])
  expect(initialDownload.suggestedFilename()).toBe('profile_resume.pdf')

  const pdfResponse = await request.get('http://127.0.0.1:8001/api/e2e/fixtures/resume.pdf')
  expect(pdfResponse.ok()).toBeTruthy()
  await page.locator('#resume-file').setInputFiles({
    name: 'candidate.pdf',
    mimeType: 'application/pdf',
    buffer: await pdfResponse.body(),
  })
  await expect(page.getByText(/Extracted text from candidate\.pdf/)).toBeVisible()
  await expect(page.locator('#resume-text')).toHaveValue(/Built a Python API/)
  await expect(page.getByRole('heading', { name: 'Extracted fields (review & edit)' })).toBeVisible()

  await page.getByRole('button', { name: 'Apply to profile (empty fields)' }).click()
  await page.getByRole('button', { name: 'Save profile' }).click()
  await expect(page.getByText('Profile saved to your account.')).toBeVisible()

  await page.getByRole('button', { name: 'Resume', exact: true }).click()
  await page.getByRole('button', { name: 'Save version' }).click()
  await expect(page.getByText('Resume version saved.')).toBeVisible()
  expect(savedVersionPayloads[0].source_filename).toBe('candidate.pdf')

  await page.locator('#resume-text').fill(`${await page.locator('#resume-text').inputValue()}\nAdded a verified second-version line.`)
  await page.getByRole('button', { name: 'Save version' }).click()
  await expect(page.getByText('Resume version saved.')).toBeVisible()
  await expect(page.getByRole('row').filter({ hasText: 'candidate.pdf' })).toHaveCount(3)

  await page.getByLabel('Left version').selectOption({ index: 2 })
  await page.getByLabel('Right version').selectOption({ index: 3 })
  await page.getByRole('button', { name: 'Compare' }).click()
  await expect(page.getByRole('heading', { name: 'Comparison' })).toBeVisible()
  await expect(page.getByText('Added lines')).toBeVisible()

  const docxResponse = await request.get('http://127.0.0.1:8001/api/e2e/fixtures/resume.docx')
  expect(docxResponse.ok()).toBeTruthy()
  await page.locator('#resume-file').setInputFiles({
    name: 'candidate.docx',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    buffer: await docxResponse.body(),
  })
  await expect(page.getByText(/Extracted text from candidate\.docx/)).toBeVisible()
  await expect(page.locator('#resume-text')).toHaveValue(/BSc Computer Science/)
  await page.getByRole('button', { name: 'Save version' }).click()
  await expect(page.getByRole('row').filter({ hasText: 'candidate.docx' })).toHaveCount(2)

  const [pdfDownload] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Download profile PDF' }).click(),
  ])
  expect(pdfDownload.suggestedFilename()).toBe('profile_resume.pdf')
  const [docxDownload] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Download profile DOCX' }).click(),
  ])
  expect(docxDownload.suggestedFilename()).toBe('profile_resume.docx')

  await page.reload()
  await page.getByRole('button', { name: 'Resume', exact: true }).click()
  await expect(page.getByRole('row').filter({ hasText: 'candidate.docx' })).toHaveCount(2)
  await page.getByRole('button', { name: 'Career profile', exact: true }).click()
  await expect(page.getByLabel('Name', { exact: true })).toHaveValue('Jamie Example')
  await expect(page.locator('#profile-skills')).toHaveValue('Python, SQL')
})
