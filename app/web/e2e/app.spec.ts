import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'

const status = (p: Page) => p.locator('header').getByRole('status') // the header badge; spinners elsewhere are statuses too
const result = (p: Page) => p.getByRole('complementary', { name: 'Result' })
const money = (s: string) => Number(s.replace(/[$,]/g, ''))
const rules = (p: Page) => p.getByRole('group', { name: 'Design rules' })
const scenarios = (p: Page) => p.getByRole('group', { name: 'Scenarios' })
const scenario = (p: Page, name: string) => scenarios(p).getByRole('button', { name: new RegExp(`^${name}`) })
/** A figure in the result panel, by its label: the headline or a stat tile. The headline counts up, so wait for it to settle. */
async function figure(p: Page, label: string) {
  const el = result(p).getByText(label, { exact: true }).locator('xpath=following::*[contains(@class,"num")][1]')
  let last = ''
  await expect.poll(async () => { const now = await el.innerText(), same = now === last; last = now; return same }, { intervals: [250] }).toBe(true)
  return money(last)
}

/** Serious and critical axe findings on the page as it stands. */
async function serious(p: Page) {
  const r = await new AxeBuilder({ page: p }).analyze()
  return r.violations.filter(v => v.impact === 'serious' || v.impact === 'critical').map(v => `${v.id}: ${v.nodes.map(n => n.target).join(' ')}`)
}

async function solved(p: Page) {
  await p.goto('/')
  await expect(status(p)).toContainText('Proven optimal', { timeout: 30_000 })
}

test('opens on a proven-optimal design that the independent check passes', async ({ page }) => {
  await solved(page)
  expect(await figure(page, 'Build cost')).toBeGreaterThan(1000)
  await expect(result(page).getByText('Meets every rule')).toBeVisible()
  await expect(page.getByTestId('verdict')).toHaveText('Meets every rule')
  await expect(page.getByTestId('gap')).toHaveCount(0)
  await expect(page.locator('[data-load]')).toHaveCount(32)
})

test('excluding a used tray run re-routes around it and never gets cheaper', async ({ page }) => {
  await solved(page)
  const before = await figure(page, 'Build cost')
  await page.locator('[data-edge="T0_3|T0_4"]').dblclick({ force: true })
  await expect(rules(page)).toContainText('T0_3 – T0_4')
  await expect(status(page)).toContainText('Proven optimal', { timeout: 60_000 })
  await expect(result(page).getByText('Meets every rule')).toBeVisible()
  expect(await figure(page, 'Build cost')).toBeGreaterThanOrEqual(before)
  await page.getByRole('button', { name: 'Allow T0_3 to T0_4 again' }).click()
  await expect(page.getByText('Double-click a tray run')).toBeVisible()
})

test('cutting the riser off says so instead of drawing a design', async ({ page }) => {
  await solved(page)
  await page.locator('[data-edge="R|T0_3"]').dispatchEvent('dblclick') // an L-shaped run: its box centre is off the line
  await page.locator('[data-edge="R|T1_3"]').dispatchEvent('dblclick') // an L-shaped run: its box centre is off the line
  await expect(page.getByRole('alert')).toContainText('No feasible design')
  await expect(status(page)).toContainText('No feasible design')
  await expect(page.getByRole('button', { name: 'Export IFC' })).toBeDisabled()
  await page.getByRole('tab', { name: '3D model' }).click() // the building still shows, without cables
  await expect(page.getByText(/IFC4 · \d+ elements · 0 cable segments/)).toBeVisible({ timeout: 30_000 })
})

test('scenarios compare against the base design, survive a reload and can be deleted', async ({ page }) => {
  await solved(page)
  const base = await figure(page, 'Build cost')
  await expect(scenario(page, 'Base design')).toContainText(/\$[\d,]+ build · \$[\d,]+ lifetime/)
  await page.getByRole('button', { name: 'New scenario' }).click()
  await expect(scenarios(page).getByRole('listitem')).toHaveCount(3)
  await page.getByLabel('Smallest cable').click()
  // each size is shown as its own cable, and every picture has loaded
  expect(await page.getByRole('option').locator('img').evaluateAll(xs => xs.map(x => (x as HTMLImageElement).naturalWidth > 0))).toEqual(Array(6).fill(true))
  await page.getByRole('option', { name: '6 mm²', exact: true }).click()
  await expect(status(page)).toContainText('Proven optimal', { timeout: 60_000 })
  const dearer = await figure(page, 'Build cost')
  expect(dearer).toBeGreaterThan(base)
  await expect(page.getByTestId('delta')).toContainText(`+$${(dearer - base).toLocaleString('en-US')} vs Base design`)
  await page.reload()
  await expect(status(page)).toContainText('Proven optimal', { timeout: 30_000 })
  await expect(page.getByLabel('Smallest cable')).toContainText('6 mm²') // the active scenario and its rules came back
  await scenarios(page).getByRole('listitem').nth(2).hover()
  await scenarios(page).getByRole('listitem').nth(2).getByRole('button', { name: /^Delete / }).click()
  await expect(scenarios(page).getByRole('listitem')).toHaveCount(2)
  await page.getByRole('button', { name: 'Undo' }).click() // a delete can be taken back
  await expect(scenarios(page).getByRole('listitem')).toHaveCount(3)
  await scenarios(page).getByRole('listitem').nth(2).hover()
  await scenarios(page).getByRole('listitem').nth(2).getByRole('button', { name: /^Delete / }).click()
  await expect(scenarios(page).getByRole('listitem')).toHaveCount(2)
  await expect(scenario(page, 'Base design')).toHaveAttribute('aria-current', 'true')
})

test('an instruction in words becomes a new scenario with the rules the assistant wrote', async ({ page }) => {
  // The model is mocked: this test is about what the app does with its answer. The API tests cover the server side.
  const answer = { rules: { banned_edges: [['R', 'T1_3']], min_size_mm2: 0, vdrop_pct: { lighting: 2, power: 5 } }, objective: 'build',
    name: 'South feeder only', summary: 'Excluded one tray run and set the lighting limit to 2 %.', unsupported: '', cost_usd: 0.02, model: 'mock' }
  let asked = ''
  await page.route('**/api/assist', async route => { asked = route.request().postDataJSON().instruction; await route.fulfill({ json: answer }) })
  await solved(page)
  const base = await figure(page, 'Build cost')
  const box = page.getByLabel('Describe a change')
  await box.fill('Feed the floor from the south feeder only, lighting drop under 2 %')
  await box.press('Enter')
  expect(asked).toContain('south feeder only')
  await expect(scenario(page, 'South feeder only')).toHaveAttribute('aria-current', 'true')
  await expect(rules(page)).toContainText('R – T1_3')
  await expect(page.getByLabel('Lighting drop')).toHaveValue('2')
  await expect(box).toHaveValue('')
  await expect(status(page)).toContainText('Proven optimal', { timeout: 60_000 })
  await expect(result(page).getByText('Meets every rule')).toBeVisible() // the checker, not the model, has the last word
  expect(await figure(page, 'Build cost')).toBeGreaterThan(base)
  await expect(page.getByTestId('delta')).toContainText('vs Base design')
  await expect(page.getByText('$0.020 this session')).toBeVisible()
  // The instruction and what it made stay in the assistant's thread, and lead back to the scenario.
  const thread = page.getByLabel('Instructions so far')
  await expect(thread).toContainText('south feeder only, lighting drop under 2 %')
  await scenario(page, 'Base design').click()
  await thread.getByRole('button', { name: /South feeder only/ }).click()
  await expect(scenario(page, 'South feeder only')).toHaveAttribute('aria-current', 'true')
})

test('the plan colours cables by loading, drop or losses, flags runs near their rating and shows power flowing', async ({ page }) => {
  await solved(page)
  const cable = page.locator('polyline[stroke-width]:not([stroke="#fff"]):not(.cable-flow).cable-draw').first()
  const bySize = await cable.getAttribute('stroke')
  await expect(page.locator('.cable-flow')).toHaveCount(52) // one moving trace per run
  await expect(page.locator('[data-near]')).not.toHaveCount(0) // the base design has runs at 90 % or more of their rating
  await page.getByRole('button', { name: /Key, cables coloured by Size/ }).click() // the key and its switch pop out of this chip
  for (const mode of ['Loading', 'Drop', 'Losses']) {
    await page.getByRole('radio', { name: mode }).click()
    await expect(cable).not.toHaveAttribute('stroke', bySize!)
  }
  await expect(page.getByLabel('Cable colours')).toContainText('W/m lost')
  await expect(page.locator('[data-heat] polyline')).not.toHaveCount(0) // losses are heat: the lossy runs glow
  await page.getByRole('radio', { name: 'Size' }).click()
  await expect(cable).toHaveAttribute('stroke', bySize!)
  await expect(page.locator('[data-heat]')).toHaveCount(0)
  await page.getByRole('button', { name: 'Power flow' }).click()
  await expect(page.locator('.cable-flow')).toHaveCount(0)
})

test('a solve is shown as it happens: the bound climbs to the design cost, and a solved case replays it', async ({ page }) => {
  await solved(page)
  await page.getByLabel('Lighting drop').fill('2.7') // a rule set no other test solves, so the server solves it live
  await expect(status(page)).toContainText('Proving optimality', { timeout: 15_000 }) // said once, in the status bar
  const chart = page.getByTestId('convergence').getByRole('img')
  await expect(chart).toHaveAccessibleName(/lower bound \$/) // drawn while the proof is still running
  await expect(status(page)).toContainText('Proven optimal', { timeout: 30_000 })
  const end = (await chart.getAttribute('aria-label'))!
  expect(end).toMatch(/design (\$[\d,.]+), lower bound \1$/) // the proof: the bound met the design's cost
  await page.reload() // the scenario is remembered and the server has the answer: the chart replays the finished solve
  await expect(status(page)).toContainText('Proven optimal', { timeout: 30_000 })
  await expect(chart).toHaveAttribute('aria-label', end)
})

test('replay plays back the designs the solver found: the dropped runs fade out and it ends on the proven one', async ({ page }) => {
  await solved(page)
  await page.locator('[data-edge="R|T1_3"]').dispatchEvent('dblclick') // the heuristic's design here is not the optimum
  await expect(rules(page)).toContainText('R – T1_3')
  await expect(status(page)).toContainText('Proven optimal', { timeout: 60_000 })
  const proven = await figure(page, 'Build cost')
  await page.getByRole('button', { name: 'Replay' }).click()
  await expect(status(page)).toContainText('Replaying the solve')
  await expect.poll(() => figure(page, 'Build cost')).toBeGreaterThan(proven) // the first design found
  await expect(page.locator('[data-gone]').first()).toBeAttached({ timeout: 10_000 }) // runs the cheaper design dropped
  await expect(status(page)).toContainText('Proven optimal', { timeout: 15_000 })
  expect(await figure(page, 'Build cost')).toBe(proven)
  await expect(page.getByRole('button', { name: 'Replay' })).toBeVisible()
})

test('a room shows what feeds it under the pointer, and a click selects it', async ({ page }) => {
  await solved(page)
  const room = page.locator('[data-space="OP3"]')
  const { x, y, width, height } = (await room.boundingBox())!
  const at = [x + (width * 8) / 18, y + height * 0.3] as const // on grid line 2 where it crosses the room: the drawing over a room must not take the pointer
  await page.mouse.move(at[0] - 4, at[1])
  await page.mouse.move(...at)
  await expect(page.getByRole('tooltip')).toContainText(/Open plan north-west.*power.*kW.*% of 5 %.*mm².*lighting/s)
  await page.mouse.click(...at)
  const box = page.getByLabel('Selected room')
  await expect(box).toContainText('Open plan north-west')
  await expect(box).toContainText(/Load density\s*\d+ W\/m²/)
  await expect(box.getByTestId('route')).toHaveCount(2) // each circuit's cables from the board, with the voltage falling along them
  await expect(box).toBeInViewport() // above the result, not under it
  await page.mouse.click(...at)
  await expect(box).toHaveCount(0)
})

test('the cost split adds up to the lifetime cost', async ({ page }) => {
  await solved(page)
  const parts = (await page.getByTestId('cost-split').locator('[data-part]').allInnerTexts()).map(money)
  expect(parts).toHaveLength(3)
  expect(Math.abs(parts[0] + parts[1] + parts[2] - await figure(page, 'Lifetime cost'))).toBeLessThanOrEqual(2) // each part is rounded
})

test('an instruction the rules cannot express changes nothing and says why', async ({ page }) => {
  const same = { rules: { banned_edges: [], min_size_mm2: 0, vdrop_pct: { lighting: 3, power: 5 } }, objective: 'build',
    name: 'Base design', summary: '', unsupported: 'Cable material is fixed to copper.', cost_usd: 0.02, model: 'mock' }
  await page.route('**/api/assist', route => route.fulfill({ json: same }))
  await solved(page)
  await page.getByLabel('Describe a change').fill('use aluminium cables')
  await page.getByRole('button', { name: 'Send' }).click()
  await expect(page.getByText('Cable material is fixed to copper.')).toBeVisible()
  await expect(scenarios(page).getByRole('listitem')).toHaveCount(2)
})

test('a load picked in the schedule shows its drop against its limit, and the plan follows', async ({ page }) => {
  await solved(page)
  await page.getByRole('tab', { name: 'Loads' }).click()
  await page.getByRole('row', { name: /LAB-L/ }).click()
  const box = page.getByLabel('Selected load')
  await expect(box).toContainText('Lab lighting')
  await expect(box).toContainText(/% of 3 %/)
  await expect(page.getByRole('row', { name: /LAB-L/ })).toHaveAttribute('aria-selected', 'true')
  // Its route reads run by run from the board, and a run picked there becomes the selection.
  const run = box.getByLabel('Run, from the board')
  await run.focus()
  await expect(run).toHaveAttribute('aria-valuetext', /^C\d+, [\d.]+ mm²: [\d.]+ m, [\d.]+ % drop$/)
  await run.press('Enter')
  await expect(page.getByLabel('Selected run')).toContainText(/R → T/)
})

test('a cable picked on the plan opens its row in the cable schedule', async ({ page }) => {
  await solved(page)
  await page.getByRole('tab', { name: 'Bill of materials' }).click()
  await page.locator('[data-edge="T0_3|T0_4"]').click({ force: true })
  await expect(page.getByRole('tab', { name: 'Cable schedule' })).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByRole('row', { selected: true })).toContainText('T0_4')
  await expect(page.getByLabel('Selected run')).toContainText(/mm² Cu/)
  await expect(page.getByLabel('Selected run').getByRole('img')).toHaveAccessibleName(/^Loaded to \d+ % of its rating$/) // its cross-section, filled
})

test('the design basis draws the supply and the load, and a circuit picked there is found on the plan', async ({ page }) => {
  await solved(page)
  await expect(rules(page)).toContainText('% · 12 V') // a 3 % limit is 12 of the 400 volts
  await expect(page.getByTestId('phases')).toHaveAccessibleName(/the current runs 26° behind its voltage/)
  const basis = page.getByTestId('demand')
  await expect(basis).toContainText('99.9 kW')
  const circuit = page.getByLabel('Circuit, hungriest room first')
  await circuit.focus()
  await expect(circuit).toHaveAttribute('aria-valuetext', 'Comms room power: 30.2 kW')
  await expect(basis).toContainText('Comms room power')
  await circuit.press('ArrowRight')
  await expect(basis).toContainText('Comms room lighting')
  await circuit.press('Enter')
  await expect(page.getByLabel('Selected load')).toContainText('COM-L')
  // The catalogue to scale, the sizes this design lays filled in; and what a later dollar is worth today.
  const size = page.getByLabel('Cable size in the catalogue')
  await size.focus()
  await expect(size).toHaveAttribute('aria-valuetext', '2.5 mm²: 24 A · $2.00/m, laid in this design')
  await expect(page.getByTestId('catalogue')).toContainText('2.5 mm² Cu')
  await page.getByRole('tab', { name: 'Bill of materials' }).click()
  await expect(page.getByTestId('catalogue').locator('[data-used]')).toHaveCount(await page.getByRole('row', { name: /mm² Cu/ }).count())
  const year = page.getByLabel('Year a dollar is lost in')
  await year.focus()
  await expect(year).toHaveAttribute('aria-valuetext', 'Year 1: $0.95 today')
  // A finger has no hover: a press alone reads the drawing.
  const discs = page.getByTestId('catalogue').locator('div.relative'), box = (await discs.boundingBox())!
  await discs.dispatchEvent('pointerdown', { clientX: box.x + box.width - 2, clientY: box.y + box.height / 2, pointerType: 'touch' })
  await expect(page.getByTestId('catalogue')).toContainText('120 mm² Cu')
})

test('the board is its ways: each feeder with the current it carries, and a way picked there is selected', async ({ page }) => {
  await solved(page)
  await page.locator('[data-board]').click({ force: true })
  const box = page.getByLabel('Selected board')
  await expect(box).toContainText(/[\d.]+ A per phase/)
  await expect(box.getByRole('img', { name: /Loaded to/ })).toHaveCount(2)
  await box.getByRole('button').first().click()
  await expect(page.getByLabel('Selected run')).toContainText(/R → T/)
})

test('the bill of materials adds up to the build cost and exports as CSV', async ({ page }) => {
  await solved(page)
  await page.getByRole('tab', { name: 'Bill of materials' }).click()
  const total = money(await page.getByRole('row', { name: /^Total/ }).getByRole('cell').last().innerText())
  expect(Math.round(total)).toBe(await figure(page, 'Build cost'))
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'CSV' }).click()])
  expect(dl.suggestedFilename()).toBe('office_floor_bom.csv')
  expect(readFileSync(await dl.path(), 'utf8').split('\n')[0]).toBe('Size,Runs,Length m,Cable,Installation,Total')
})

test('the 3D tab renders the exported IFC and Export IFC downloads a STEP file', async ({ page }) => {
  await solved(page)
  await page.getByRole('tab', { name: '3D model' }).click()
  await expect(page.getByText(/IFC4 · \d+ elements · \d+ cable segments/)).toBeVisible({ timeout: 30_000 })
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export IFC' }).click()])
  expect(dl.suggestedFilename()).toBe('office_floor_build.ifc')
  const text = readFileSync(await dl.path(), 'utf8')
  expect(text.startsWith('ISO-10303-21;')).toBe(true)
  for (const cls of ['IFCCABLESEGMENT', 'IFCWALL', 'IFCCABLECARRIERSEGMENT']) expect(text).toContain(cls)
})

test('the lifetime objective upsizes cables: higher build cost, lower lifetime cost', async ({ page }) => {
  await solved(page)
  const [build, life] = [await figure(page, 'Build cost'), await figure(page, 'Lifetime cost')]
  await page.getByRole('radio', { name: 'Lifetime cost' }).click()
  await expect(result(page).getByRole('heading', { name: 'Lifetime cost' })).toBeVisible({ timeout: 80_000 }) // the build cost is now a line under the headline
  await expect(status(page)).toContainText(/Proven optimal|Best found/, { timeout: 80_000 })
  expect(await figure(page, 'Build cost')).toBeGreaterThan(build)
  expect(await figure(page, 'Lifetime cost')).toBeLessThan(life)
  const at = page.getByLabel('Second of the solve') // the chart reads at any second, from the keyboard too
  await at.focus(); await at.press('Home')
  await expect(at).toHaveAttribute('aria-valuetext', /^0\.0 s: /)
  await at.blur()
  const year = page.getByLabel('Year', { exact: true }) // money over the years reads the same way: built on day one, losses after
  await year.focus(); await year.press('Home')
  await expect(year).toHaveAttribute('aria-valuetext', `Year 0: $${(await figure(page, 'Build cost')).toLocaleString('en-US')}`)
  await year.blur()
  const load = page.getByLabel('Load, by voltage drop') // and the voltage along the cables: Enter finds the load on the plan
  await load.focus(); await load.press('Home')
  const id = (await load.getAttribute('aria-valuetext'))!.split(':')[0]
  await load.press('Enter')
  await expect(result(page).getByText('Demand')).toBeVisible()
  await expect(page.getByTestId('drop-tree')).toContainText(id) // the drawing keeps reading the load that is selected
  await load.blur()
  if (await page.getByTestId('gap').count()) { // out of time without a proof: the solver can be given a minute
    const longer = page.waitForRequest(r => r.url().endsWith('/api/solve/stream') && r.postDataJSON().time_limit === 60)
    await page.getByRole('button', { name: 'Keep solving' }).click()
    await longer
  }
})

test('a voltage-drop limit outside 0.5 to 10 % is flagged and never sent', async ({ page }) => {
  await solved(page)
  const input = page.getByLabel('Lighting drop')
  await input.fill('40')
  await expect(input).toHaveAttribute('aria-invalid', 'true')
  await input.blur()
  await expect(input).toHaveValue('3')
  await expect(status(page)).toContainText('Proven optimal')
})

test('the key to the colours pops out of its chip and stays out across a reload', async ({ page }) => {
  await solved(page)
  const chip = page.getByRole('button', { name: /Key, cables coloured by/ }), key = page.locator('#legend')
  await expect(chip).toHaveAttribute('aria-expanded', 'false')
  await expect(key).toHaveCSS('opacity', '0')
  await expect(key).toHaveAttribute('inert', '') // closed, it is out of reach of the keyboard too
  await chip.click()
  await expect(key).toHaveCSS('opacity', '1')
  await expect(page.getByLabel('Cable colours')).toContainText('laid')
  await page.getByRole('radio', { name: 'Loading' }).click()
  await expect(chip).toContainText('Loading')
  await expect(page.getByLabel('Cable colours')).toContainText('100 % of rating')
  await page.reload()
  await expect(chip).toHaveAttribute('aria-expanded', 'true', { timeout: 30_000 })
  await page.getByRole('button', { name: 'Minimise the key' }).click() // the minus on the panel puts it away, focus back on the chip
  await expect(key).toHaveCSS('opacity', '0')
  await expect(chip).toBeFocused()
})

test('panel edges move by keyboard and by drag, and the sizes survive a reload', async ({ page }) => {
  await solved(page)
  const edge = (name: string) => page.getByRole('separator', { name })
  const width = async (l: ReturnType<typeof result>) => Math.round((await l.boundingBox())!.width)
  expect(await width(result(page))).toBe(320)
  await edge('Resize the result panel').focus()
  await page.keyboard.press('ArrowLeft'); await page.keyboard.press('ArrowLeft')
  await expect(edge('Resize the result panel')).toHaveAttribute('aria-valuenow', '352')
  await expect.poll(() => width(result(page))).toBe(352) // it eases to the new width
  const box = (await edge('Resize the sidebar').boundingBox())!, x = box.x + box.width / 2, y = box.y + 200
  await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + 60, y, { steps: 5 }); await page.mouse.up()
  await expect(edge('Resize the sidebar')).toHaveAttribute('aria-valuenow', '340')
  const tall = (await page.getByRole('region', { name: 'Schedules' }).boundingBox())!.height
  await edge('Resize the schedules').focus()
  await page.keyboard.press('ArrowUp')
  await expect.poll(async () => (await page.getByRole('region', { name: 'Schedules' }).boundingBox())!.height).toBe(tall + 16)
  await page.reload()
  await expect(edge('Resize the sidebar')).toHaveAttribute('aria-valuenow', '340', { timeout: 30_000 })
  await expect(edge('Resize the result panel')).toHaveAttribute('aria-valuenow', '352')
  await edge('Resize the result panel').dblclick() // back to the size it came with
  await expect(edge('Resize the result panel')).toHaveAttribute('aria-valuenow', '320')
})

test('full screen leaves the drawing with its figures and the assistant on it, and comes back', async ({ page }) => {
  await solved(page)
  await page.getByRole('button', { name: 'Full screen' }).click()
  for (const gone of [page.getByTestId('headline'), page.getByRole('button', { name: 'Export IFC' }), page.getByRole('tab', { name: 'Cable schedule' }), scenarios(page)]) await expect(gone).not.toBeInViewport()
  const figures = page.getByTestId('figures')
  await expect(figures).toContainText('Base design')
  await expect(figures).toContainText('$3,916')
  await expect(figures.getByRole('status')).toContainText('Proven optimal')
  const plan = (await page.getByRole('img', { name: /Power and lighting layout/ }).boundingBox())!, view = page.viewportSize()!
  expect([plan.width, plan.height]).toEqual([view.width, view.height])
  const box = page.getByLabel('Describe a change') // the assistant floats over the drawing and still takes an instruction
  await expect(box).toBeInViewport()
  await box.fill('lighting drop under 2 %')
  await expect(box).toHaveValue('lighting drop under 2 %')
  expect(await serious(page)).toEqual([])
  await page.getByRole('button', { name: 'Exit full screen' }).click()
  await expect(page.getByTestId('headline')).toBeInViewport()
  await expect(status(page)).toContainText('Proven optimal')
  await expect(box).toHaveValue('lighting drop under 2 %') // the same assistant, not a second one
})

test('editing by hand: a load moved to another tray and a thinner cable both go through the checker', async ({ page }) => {
  await solved(page)
  const base = await figure(page, 'Build cost')
  await page.getByRole('button', { name: 'Edit' }).click()
  await expect(status(page)).toContainText('Edited by hand · meets the rules')
  await expect(page.getByRole('tab', { name: '3D model' })).toBeDisabled() // the 3D view and the export show the solver's design
  await expect(page.getByTestId('edit-delta')).toHaveText('same as the solver')

  // Drag a load with two drop options onto the other one: the candidates show while it is held, and the drop re-routes it.
  const at = async (sel: string) => { const b = (await page.locator(sel).boundingBox())!; return { x: b.x + b.width / 2, y: b.y + b.height / 2 } }
  const load = await at('[data-grab="OP4-P"]')
  await page.mouse.move(load.x, load.y); await page.mouse.down(); await page.mouse.move(load.x + 6, load.y + 6, { steps: 2 })
  await expect(page.locator('[data-option]')).toHaveCount(1)
  const target = await at('[data-option] circle')
  await page.mouse.move(target.x, target.y, { steps: 8 })
  const preview = page.getByTestId('drag-preview') // the checker's word on the move before it is made
  await expect(page.locator('html')).toHaveAttribute('data-holding', '') // in the hand: the panels and the chrome step back
  await expect(page.getByRole('button', { name: 'Full screen' })).toHaveCSS('opacity', '1') // (its wrapper fades, checked below)
  await expect(page.locator('[data-fade]').first()).toHaveCSS('opacity', '0')
  await expect(preview).toHaveText(/^\+\$\d+(meets the rules|\d+ violations?)$/)
  const promised = (await preview.innerText()).match(/\+\$\d+/)![0]
  await page.mouse.up()
  await expect(page.locator('html')).not.toHaveAttribute('data-holding')
  await expect(page.getByTestId('edit-delta')).toHaveText(`${promised} vs the solver`)
  await expect(page.locator('[data-gone]')).not.toHaveCount(0) // the run it left fades out in red
  await expect(page.getByTestId('delta')).toContainText("vs the solver's design")
  expect(await figure(page, 'Build cost')).toBeGreaterThan(base)
  await page.getByRole('button', { name: 'Undo the last edit' }).click()
  await expect(page.getByTestId('edit-delta')).toHaveText('same as the solver')

  // The same move without a pointer: pick the load, then its other supply in the panel.
  await page.getByRole('tab', { name: 'Loads' }).click()
  await page.getByRole('row', { name: /^OP4-P/ }).click()
  await result(page).getByRole('group', { name: 'Supply OP4-P from' }).getByRole('button').click()
  await expect(page.getByTestId('edit-delta')).toHaveText(/^\+\$\d+ vs the solver$/)
  await page.getByRole('button', { name: "Back to the solver's design" }).click()

  // The heaviest feeder on the thinnest cable is cheaper and wrong, and the checker says so.
  await page.getByRole('tab', { name: 'Cable schedule' }).click()
  await page.getByRole('row', { name: /^C01/ }).click()
  await page.getByRole('group', { name: 'Cable sizes' }).getByRole('button', { name: '2.5', exact: true }).click()
  await expect(page.getByTestId('edit-delta')).toHaveText(/^−\$\d+ vs the solver$/)
  await expect(page.getByTestId('violations')).toContainText('exceeds 24 A for 2.5 mm²')
  await expect(status(page)).toContainText(/Edited by hand · \d+ violations?/)
  expect(await serious(page)).toEqual([])

  // Fix upsizes what the checker flagged and nothing else, and one undo takes the whole fix back.
  await page.getByRole('button', { name: 'Fix' }).click()
  await expect(status(page)).toContainText('Edited by hand · meets the rules')
  await expect(page.getByTestId('edit-delta')).toHaveText('same as the solver')
  await expect(page.getByRole('button', { name: 'Fix' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Undo the last edit' }).click()
  await expect(status(page)).toContainText(/Edited by hand · \d+ violations?/)

  // A size dragged from the palette onto a run: the same change, by drag and drop.
  await page.getByRole('button', { name: "Back to the solver's design" }).click()
  const run = await page.locator('[data-edge="R|T0_3"]').evaluate((el: SVGPolylineElement) => {
    const q = el.getPointAtLength(el.getTotalLength() / 2), m = el.getScreenCTM()!
    return { x: q.x * m.a + m.e, y: q.y * m.d + m.f }
  })
  const chip = (await page.getByRole('group', { name: 'Cable sizes' }).getByRole('button', { name: '120', exact: true }).boundingBox())!
  await page.mouse.move(chip.x + 10, chip.y + 10); await page.mouse.down(); await page.mouse.move(run.x, run.y, { steps: 10 })
  await expect(preview).toHaveText(/^120 mm²\+\$\d+meets the rules$/)
  await page.mouse.up()
  await expect(page.getByTestId('edit-delta')).toHaveText(/^\+\$\d+ vs the solver$/)

  await page.getByRole('button', { name: 'Done' }).click()
  await expect(status(page)).toContainText('Proven optimal')
  expect(await figure(page, 'Build cost')).toBe(base)
})

for (const view of ['Plan', '3D model']) {
  test(`has no serious accessibility violations on ${view}`, async ({ page }) => {
    await solved(page)
    await page.getByRole('tab', { name: view }).click()
    expect(await serious(page)).toEqual([])
  })
}

test('a place that cannot take it says why, and strict placing refuses a drop that breaks a rule', async ({ page }) => {
  await solved(page)
  await page.getByRole('button', { name: 'Edit' }).click()
  const at = async (sel: string) => { const b = (await page.locator(sel).first().boundingBox())!; return { x: b.x + b.width / 2, y: b.y + b.height / 2 } }
  const preview = page.getByTestId('drag-preview'), delta = page.getByTestId('edit-delta')

  // A junction dragged onto the junction it feeds would be a loop: marked red, said on the pointer, and nothing changes.
  const node = await at('[data-grab="T0_7"]')
  await page.mouse.move(node.x, node.y); await page.mouse.down(); await page.mouse.move(node.x + 6, node.y + 6, { steps: 2 })
  await expect(page.locator('[data-refused="T0_8"]')).toHaveCount(1)
  const bad = await at('[data-refused="T0_8"] circle')
  await page.mouse.move(bad.x, bad.y, { steps: 8 })
  await expect(preview).toHaveText('A loop: T0_8 is fed through T0_7')
  await page.mouse.up()
  await expect(preview).toHaveText('A loop: T0_8 is fed through T0_7') // it stays a moment where it was dropped
  await expect(page.getByRole('status').filter({ hasText: 'A loop: T0_8' })).toHaveCount(1)
  await expect(delta).toHaveText('same as the solver')

  // A size held over a tray without cable, and the size a cable already has.
  const size = async (mm: string) => { const b = (await page.getByRole('group', { name: 'Cable sizes' }).getByRole('button', { name: mm, exact: true }).boundingBox())!; return { x: b.x + 10, y: b.y + 10 } }
  const on = (edge: string) => page.locator(`[data-edge="${edge}"]`).evaluate((el: SVGPolylineElement) => {
    const q = el.getPointAtLength(el.getTotalLength() / 2), m = el.getScreenCTM()!
    return { x: q.x * m.a + m.e, y: q.y * m.d + m.f }
  })
  const bare = await on('T0_7|T1_7'), feeder = await on('R|T0_3')
  let chip = await size('16')
  await page.mouse.move(chip.x, chip.y); await page.mouse.down(); await page.mouse.move(bare.x, bare.y, { steps: 10 })
  await expect(preview).toHaveText('16 mm²No cable on that run')
  await page.mouse.up()
  chip = await size('25')
  await page.mouse.move(chip.x, chip.y); await page.mouse.down(); await page.mouse.move(feeder.x, feeder.y, { steps: 10 })
  await expect(preview).toHaveText('25 mm²Already 25 mm²')
  await page.mouse.up()
  await expect(delta).toHaveText('same as the solver')

  // Strict placing: the thin cable that was only flagged before is now turned away, with the rule it would break.
  await page.getByRole('button', { name: 'Strict placing' }).click()
  chip = await size('2.5')
  await page.mouse.move(chip.x, chip.y); await page.mouse.down(); await page.mouse.move(feeder.x, feeder.y, { steps: 10 })
  await expect(preview).toContainText('exceeds 24 A for 2.5 mm²')
  await page.mouse.up()
  await expect(preview).toContainText('exceeds 24 A for 2.5 mm²')
  await expect(delta).toHaveText('same as the solver')
  await expect(status(page)).toContainText('Edited by hand · meets the rules')
  // A thicker cable breaks nothing, so strict lets it through.
  chip = await size('35')
  await page.mouse.move(chip.x, chip.y); await page.mouse.down(); await page.mouse.move(feeder.x, feeder.y, { steps: 10 }); await page.mouse.up()
  await expect(delta).toHaveText(/^\+\$\d+ vs the solver$/)
  expect(await serious(page)).toEqual([])
})

test('solve the rest keeps a run placed by hand and proves the optimum around it', async ({ page }) => {
  await solved(page)
  const base = await figure(page, 'Build cost')
  await page.getByRole('button', { name: 'Edit' }).click()
  await page.getByRole('tab', { name: 'Loads' }).click()
  await page.getByRole('row', { name: /^OP4-P/ }).click()
  await result(page).getByRole('group', { name: 'Supply OP4-P from' }).getByRole('button').click()
  await page.getByRole('button', { name: 'Solve the rest' }).click()
  await expect(scenarios(page)).toContainText('Base design, pinned') // a scenario of its own: the base design stays the yardstick
  await expect(status(page)).toContainText('Proven optimal', { timeout: 60_000 })
  await expect(page.locator('[data-pin]')).toHaveCount(1)
  await expect(page.getByTestId('violations')).toHaveCount(0) // the move overloaded four runs; the solver sized around it
  expect(await figure(page, 'Build cost')).toBeGreaterThan(base)
  await page.getByRole('button', { name: /^Unpin/ }).click()
  await expect(page.locator('[data-pin]')).toHaveCount(0)
  await expect(status(page)).toContainText('Proven optimal')
  expect(await figure(page, 'Build cost')).toBe(base)
})

test('fits a phone screen without sideways scrolling', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')
  await expect(page.locator('[data-load]').first()).toBeVisible({ timeout: 30_000 })
  await expect(page.getByRole('button', { name: 'Collapse schedules' })).toBeInViewport()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  await page.getByRole('button', { name: 'Toggle Sidebar' }).click() // the sidebar is a drawer on a phone
  const drawer = page.getByRole('dialog')
  await expect(drawer.getByRole('group', { name: 'Scenarios' })).toContainText('Base design')
  await page.keyboard.press('Escape')
  await page.getByLabel('Describe a change').scrollIntoViewIfNeeded() // the assistant closes the page
  await expect(page.getByLabel('Describe a change')).toBeInViewport()
})

test('a cable taken out is supplied another way, and a tray drawn by hand becomes a rule the solver prices', async ({ page }) => {
  await solved(page)
  await page.getByRole('button', { name: 'Edit' }).click()
  const at = async (sel: string) => { const b = (await page.locator(sel).first().boundingBox())!; return { x: b.x + b.width / 2, y: b.y + b.height / 2 } }
  const on = (sel: string) => page.locator(sel).evaluate((el: SVGPolylineElement) => {
    const q = el.getPointAtLength(el.getTotalLength() / 2), m = el.getScreenCTM()!
    return { x: q.x * m.a + m.e, y: q.y * m.d + m.f }
  })
  const preview = page.getByTestId('drag-preview'), delta = page.getByTestId('edit-delta')

  // Remove: a load with one drop cannot lose it; one with two is supplied from the other, at the checker's price.
  await page.getByRole('radio', { name: 'Remove cable' }).click()
  const only = await on('[data-edge^="PRT-P|"]')
  await page.mouse.move(only.x, only.y); await page.mouse.move(only.x + 1, only.y + 1)
  await expect(preview).toHaveText(/^No other run can supply PRT-[PL]$/) // its two drops lie side by side
  const drop = await on('[data-edge^="OP4-P|"]')
  await page.mouse.move(drop.x, drop.y); await page.mouse.move(drop.x + 1, drop.y + 1)
  await expect(preview).toContainText(/^\+\$\d+\d+ violations?$/)
  await page.mouse.click(drop.x + 1, drop.y + 1)
  await expect(delta).toHaveText(/^\+\$\d+ vs the solver$/)
  await page.getByRole('button', { name: 'Undo the last edit' }).click()
  await expect(delta).toHaveText('same as the solver')

  // Draw tray: the core is in the way of one, another is not square, and the one that can be drawn shows its price.
  await page.getByRole('radio', { name: 'Draw tray' }).click()
  let from = await at('[data-junction="T0_5"]')
  await page.mouse.move(from.x, from.y); await page.mouse.down(); await page.mouse.move(from.x, from.y - 8, { steps: 2 })
  let to = await at('[data-refused="T1_5"] circle')
  await page.mouse.move(to.x, to.y, { steps: 8 })
  await expect(preview).toHaveText('Blocked by the core: WCs')
  await page.mouse.up()
  await expect(page.locator('[data-new-tray]')).toHaveCount(0)
  from = await at('[data-junction="T0_8"]')
  const skew = await at('[data-junction="T1_9"]')
  await page.mouse.move(from.x, from.y); await page.mouse.down(); await page.mouse.move(from.x, from.y - 8, { steps: 2 })
  await expect(page.locator('html')).toHaveAttribute('data-holding', '')
  await page.mouse.move(skew.x, skew.y, { steps: 8 })
  await expect(preview).toHaveText('Trays run square to the grid')
  to = await at('[data-option="T1_8"] circle')
  await page.mouse.move(to.x, to.y, { steps: 8 })
  await expect(preview).toHaveText('New tray8.7 m · $348 when used')
  await page.mouse.up()

  // It is a scenario of its own. The solver leaves the tray bare, it costs more than the cable it saves, and editing resumes.
  await expect(scenario(page, 'Base design, new tray')).toHaveAttribute('aria-current', 'true')
  await expect(rules(page).getByRole('button', { name: /T0_8 – T1_8 · 8\.7 m · \$348/ })).toBeVisible()
  await expect(page.locator('[data-new-tray="T0_8|T1_8"]')).toHaveCount(1)
  await expect(delta).toHaveText('same as the solver', { timeout: 30_000 })
  expect(await page.locator('[data-edge="T0_8|T1_8"] title').textContent()).toBe('T0_8 – T1_8')

  // Used by hand, the tray is paid for: the junction north of it supplied across it.
  const node = await at('[data-grab="T1_8"]')
  await page.mouse.move(node.x, node.y); await page.mouse.down(); await page.mouse.move(node.x + 6, node.y + 6, { steps: 2 })
  to = await at('[data-option="T0_8"] circle')
  await page.mouse.move(to.x, to.y, { steps: 8 }); await page.mouse.up()
  await expect(delta).toHaveText(/^\+\$\d+ vs the solver$/)
  await expect(page.getByTestId('cost-split')).toContainText('New tray$348')
  expect(await serious(page)).toEqual([])

  // Taken away again in the sidebar, it is off the plan and out of the rules.
  await rules(page).getByRole('button', { name: 'Remove the tray from T0_8 to T1_8' }).click()
  await expect(page.locator('[data-new-tray]')).toHaveCount(0)
  await expect(status(page)).toContainText('Proven optimal', { timeout: 30_000 })
  // And drawn from the sidebar, without a pointer: only the places a tray can go are offered.
  await rules(page).getByRole('combobox', { name: 'Add a tray' }).click()
  await expect(page.getByRole('option')).toHaveText([/^T0_1 – T1_1/, /^T0_2 – T1_2/, /^T0_8 – T1_8/, /^T0_9 – T1_9 · 8\.7 m · \$348$/])
  await page.getByRole('option', { name: /^T0_9/ }).click()
  await expect(page.locator('[data-new-tray="T0_9|T1_9"]')).toHaveCount(1)
  await expect(scenario(page, 'Base design, new tray')).toHaveCount(1) // the scenario the first tray made, not another
  await expect(status(page)).toContainText('Proven optimal', { timeout: 30_000 })
})
