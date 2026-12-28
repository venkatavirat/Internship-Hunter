import { defineConfig } from '@playwright/test'

const pythonCommand = process.env.PLAYWRIGHT_PYTHON
  || (process.platform === 'win32' ? '..\\.venv\\Scripts\\python.exe' : '../.venv/bin/python')

export default defineConfig({
  testDir: './tests',
  outputDir: process.env.PLAYWRIGHT_OUTPUT_DIR || './test-results',
  timeout: 120000,
  use: {
    baseURL: 'http://127.0.0.1:4173',
    headless: true,
  },
  webServer: [
    {
      command: `${pythonCommand} -m uvicorn e2e_server:app --host 127.0.0.1 --port 8001 --log-level warning`,
      cwd: '../backend',
      url: 'http://127.0.0.1:8001/api/health',
      reuseExistingServer: false,
      timeout: 30000,
    },
    {
      command: 'npm run dev -- --host 127.0.0.1 --port 4173 --strictPort',
      url: 'http://127.0.0.1:4173',
      reuseExistingServer: !process.env.CI,
      timeout: 30000,
      env: {
        API_PROXY_TARGET: 'http://127.0.0.1:8001',
      },
    },
  ],
})
