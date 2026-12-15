"""Local Playwright automation demo against the mock application site.

Safe by default: only targets localhost mock URLs.
Usage:
  python -m uvicorn scripts.mock_apply_site:app --port 8765
  python scripts/run_mock_automation.py
"""
import asyncio
from playwright.async_api import async_playwright

async def main():
    target = 'http://127.0.0.1:8765/'
    profile = {
        'name': 'Test Candidate',
        'email': 'test@example.com',
        'phone': '9999999999',
        'location': 'India',
        'education': 'B.Tech CSE',
        'skills': 'Python, React',
        'cover_letter': 'I am interested in this internship.',
    }
    async with async_playwright() as p:
        browser = await p.chromium.launch(headless=True)
        page = await browser.new_page()
        await page.goto(target, wait_until='domcontentloaded')
        for k,v in profile.items():
            await page.fill(f"[name='{k}']", v)
        await page.click("button[type='submit']")
        await page.wait_for_selector('#confirmation')
        text = await page.text_content('#confirmation')
        print('RESULT:', (text or '').strip())
        await browser.close()

if __name__ == '__main__':
    asyncio.run(main())
