import { defineConfig } from '@playwright/test'
import { existsSync } from 'node:fs'

// Cloud sessions ship one Chromium at a fixed path; elsewhere Playwright's own download is used.
const executablePath = process.env.PW_CHROMIUM ?? (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined)

// Runs against the production build served by the API, the way a user runs it (npm run build first).
export default defineConfig({
  testDir: 'e2e',
  timeout: 90_000,
  expect: { timeout: 60_000 },
  workers: 1, // one solver process; parallel tests would only queue on it
  use: { baseURL: 'http://127.0.0.1:8123', trace: 'off', launchOptions: { executablePath, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] } },
  webServer: {
    command: 'python -m uvicorn app.api.main:app --port 8123',
    cwd: '../..',
    url: 'http://127.0.0.1:8123/api/health',
    reuseExistingServer: false,
    timeout: 60_000,
  },
})
