import { mkdir, readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { atomicWrite, digest } from '../checkpoint.mjs'
import { resolvePlaywright } from '../aec-browser-shadow/playwright-resolve.mjs'

const args = process.argv.slice(2)
function argument(name, fallback) { const index = args.indexOf(name); return index >= 0 ? args[index + 1] : fallback }
const repo = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../../..')
const lifecycle = args.includes('--lifecycle')
const captures = resolve(repo, argument('--captures', join(repo, lifecycle ? 'output/aec-browser-shadow-v2-20261130/lifecycle' : 'output/aec-browser-shadow-v2-20261130/full')))
await mkdir(captures, { recursive: true })
const server = JSON.parse(await readFile(join(captures, 'server.json'), 'utf8'))
const playwright = await resolvePlaywright()
const browser = await playwright.chromium.launch({
  headless: true, executablePath: process.env.SHADOW_CHROME || undefined,
  args: ['--autoplay-policy=no-user-gesture-required', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'],
})
const chromiumVersion = browser.version()
const context = await browser.newContext({ viewport: { width: 1100, height: 800 } })
const page = await context.newPage()
const consoleErrors = [], pageErrors = [], requestFailures = []
page.on('console', message => { if (message.type() === 'error' || message.type() === 'warning') consoleErrors.push({ type: message.type(), text: message.text() }) })
page.on('pageerror', error => pageErrors.push(error.stack ?? String(error)))
page.on('requestfailed', request => requestFailures.push({ url: request.url(), failure: request.failure() }))
let result
try {
  await page.goto(`${server.url}${lifecycle ? '?lifecycle=1' : ''}`, { waitUntil: 'domcontentloaded', timeout: 30000 })
  await page.waitForFunction(() => window.shadowReady === true, null, { timeout: 30000 })
  await page.click('#start')
  const planned = lifecycle ? server.lifecyclePlannedDurationSeconds : server.plannedDurationSeconds
  await page.waitForFunction(() => window.shadowDone === true, null, { timeout: Math.min(30 * 60 * 1000, (planned + 300) * 1000) })
  result = await page.evaluate(() => ({ summary: window.shadowSummary, error: window.shadowError, getUserMediaCalls: window.shadowGetUserMediaCalls?.(), vadWorkerIntercepts: window.shadowVadWorkerIntercepts?.(), status: document.querySelector('#status')?.textContent }))
} catch (error) {
  result = { error: error.stack ?? String(error), status: await page.locator('#status').textContent().catch(() => '') }
  await page.screenshot({ path: join(captures, 'error.png'), fullPage: true }).catch(() => {})
} finally {
  await context.close(); await browser.close()
}
const record = {
  completedAtUtc: new Date().toISOString(), server,
  playwright: { version: playwright.version, packageDir: playwright.packageDir },
  chromium: { version: chromiumVersion, executablePath: process.env.SHADOW_CHROME || 'playwright-managed' },
  consoleErrors, pageErrors, requestFailures, result,
  runnerSha256: digest(await readFile(fileURLToPath(import.meta.url))),
}
await atomicWrite(join(captures, 'playwright-result.json'), JSON.stringify(record, null, 2))
console.log(JSON.stringify({ complete: result.summary?.complete ?? false, error: result.error, status: result.status, scenes: result.summary?.scenes?.length ?? 0, lifecycleCycles: result.summary?.lifecycle?.cycles?.length ?? 0 }, null, 2))
if (result.error || !result.summary?.complete) process.exitCode = 1
