/** The "detect browsers" button: every installed browser once, in the order the renderer would try them. */
import { expect, it } from 'vitest'
import { probeBrowsers } from '../../src/host/browser-detect.ts'

it('lists the configured path, then installed browsers, then Chrome for Testing', () => {
  const testing = '/home/user/.omp/puppeteer/chrome/linux-130/chrome'
  const installed = ['/usr/bin/real-chromium', '/home/user/.omp/puppeteer/chrome', testing]
  const probe = (envPath?: string) => probeBrowsers({
    platform: 'linux',
    home: '/home/user',
    which: () => '/usr/bin/real-chromium',
    exists: file => installed.includes(file),
    readdir: () => ['linux-130', 'linux-131'],
    cacheDirs: ['/home/user/.omp/puppeteer'],
    envPath,
  })
  expect(probe()).toEqual([
    { kind: 'chromium', name: 'Chromium', path: '/usr/bin/real-chromium' },
    { kind: 'cfr', name: 'Chrome for Testing', path: testing },
  ])
  expect(probe('/opt/mine').map(browser => browser.kind)).toEqual(['env', 'chromium', 'cfr'])
  expect(probe(testing).map(browser => browser.kind)).toEqual(['env', 'chromium'])
})

it('tells Edge from Chrome on Windows and prefers Chrome', () => {
  const browsers = probeBrowsers({
    platform: 'win32',
    home: 'C:\\Users\\test',
    which: () => undefined,
    exists: file => /(chrome|msedge)\.exe$/.test(file) && !file.includes('Chromium'),
  })
  expect([...new Set(browsers.map(browser => browser.kind))]).toEqual(['chrome', 'edge'])
})
