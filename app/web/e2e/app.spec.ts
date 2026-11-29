import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'

const status = (p: Page) => p.getByRole('status')
const buildCost = async (p: Page) => Number((await p.getByText('Build cost', { exact: true }).locator('..').locator('.num').innerText()).replace(/[$,]/g, ''))

async function solved(p: Page) {
  await expect(status(p)).toContainText('Proven optimal')
}

test('opens on a proven-optimal design that the independent check passes', async ({ page }) => {
  await page.goto('/')
  await expect(status(page)).toContainText(/Heuristic design shown|Proven optimal/, { timeout: 15_000 }) // the quick pass lands first
  await solved(page)
  expect(await buildCost(page)).toBeGreaterThan(1000)
  await expect(page.getByText('0 violations')).toBeVisible()
  await expect(page.getByText('0.00 %')).toBeVisible() // gap to the lower bound
  await expect(page.locator('[data-load]')).toHaveCount(32)
})

test('banning a used trunk re-routes around it and never gets cheaper', async ({ page }) => {
  await page.goto('/')
  await solved(page)
  const before = await buildCost(page)
  await page.locator('[data-edge="T0_3|T0_4"]').dblclick({ force: true })
  await expect(page.getByRole('complementary', { name: 'Design rules' })).toContainText('T0_3 – T0_4')
  await expect(status(page)).toContainText('Proven optimal', { timeout: 60_000 })
  await expect(page.getByText('0 violations')).toBeVisible()
  expect(await buildCost(page)).toBeGreaterThanOrEqual(before)
  await page.getByRole('button', { name: 'Allow T0_3 to T0_4 again' }).click()
  await expect(page.getByText('None. Double-click')).toBeVisible()
})

test('cutting the riser off says so instead of drawing a design', async ({ page }) => {
  await page.goto('/')
  await solved(page)
  await page.locator('[data-edge="R|T0_3"]').dblclick({ force: true })
  await page.locator('[data-edge="R|T1_3"]').dblclick({ force: true })
  await expect(page.getByRole('alert')).toContainText('No feasible design')
  await expect(page.getByRole('button', { name: 'Export IFC' })).toBeDisabled()
})

test('selecting a load shows its drop against its limit', async ({ page }) => {
  await page.goto('/')
  await solved(page)
  await page.getByRole('row', { name: /LAB-L/ }).click()
  const box = page.getByLabel('Selected load')
  await expect(box).toContainText('Lab lighting')
  await expect(box).toContainText(/% of 3 %/)
})

test('the 3D tab renders the exported IFC and Export IFC downloads a STEP file', async ({ page }) => {
  await page.goto('/')
  await solved(page)
  await page.getByRole('tab', { name: /3D model/ }).click()
  await expect(page.getByText(/IFC4 · \d+ cable segments/)).toBeVisible()
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export IFC' }).click()])
  expect(dl.suggestedFilename()).toBe('office_floor_build.ifc')
  const text = readFileSync(await dl.path(), 'utf8')
  expect(text.startsWith('ISO-10303-21;')).toBe(true)
  expect(text).toContain('IFCCABLESEGMENT')
})

test('the lifetime objective upsizes cables: higher build cost, lower lifetime cost', async ({ page }) => {
  await page.goto('/')
  await solved(page)
  const kpi = (label: string) => page.getByText(label, { exact: true }).locator('..').locator('.num')
  const money = async (label: string) => Number((await kpi(label).innerText()).replace(/[$,]/g, ''))
  const [build, life] = [await money('Build cost'), await money('Lifetime cost')]
  await page.getByRole('radio', { name: 'Lifetime cost' }).click()
  await expect(status(page)).toContainText(/Proven optimal|Best found/, { timeout: 80_000 })
  await expect(page.getByText('Lifetime objective')).toBeVisible()
  expect(await money('Build cost')).toBeGreaterThan(build)
  expect(await money('Lifetime cost')).toBeLessThan(life)
})

test('has no serious accessibility violations', async ({ page }) => {
  await page.goto('/')
  await solved(page)
  const r = await new AxeBuilder({ page }).analyze()
  const bad = r.violations.filter(v => v.impact === 'serious' || v.impact === 'critical')
  expect(bad.map(v => `${v.id}: ${v.nodes.length}`)).toEqual([])
})

test('fits a phone screen without sideways scrolling', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')
  await expect(page.locator('[data-load]').first()).toBeVisible({ timeout: 30_000 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
})
