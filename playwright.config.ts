import { defineConfig, devices } from '@playwright/test'

const baseURL = 'https://127.0.0.1:8443'

export default defineConfig({
  forbidOnly: true,
  workers: 1,
  retries: 0,
  reporter: 'line',
  use: {
    baseURL,
    browserName: 'chromium',
    locale: 'es-ES',
    timezoneId: 'Europe/Madrid',
    ignoreHTTPSErrors: true,
    trace: 'off',
    video: 'off',
    screenshot: 'off',
  },
  webServer: {
    command: 'node test/smoke/proxy.ts',
    url: baseURL + '/readyz',
    ignoreHTTPSErrors: true,
    reuseExistingServer: false,
    timeout: 15_000,
  },
  projects: [
    {
      name: 'imagen',
      testDir: './test',
      testMatch: ['**/smoke/**/*.spec.ts', '**/mcp/**/*.spec.ts'],
    },
    {
      name: 'escritorio',
      dependencies: ['imagen'],
      testDir: './test/ui',
      testMatch: '**/*.spec.ts',
      outputDir: 'test-results/escritorio',
      use: devices['Desktop Chrome'],
    },
    {
      name: 'movil',
      dependencies: ['imagen'],
      testDir: './test/ui',
      testMatch: '**/*.spec.ts',
      outputDir: 'test-results/movil',
      use: devices['Pixel 5'],
    },
  ],
})
