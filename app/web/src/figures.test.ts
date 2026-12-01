import { describe, expect, it } from 'vitest'
import type { Row } from './api'
import { annuity, apart, falls, payback, route, spentBy } from './figures'

const e = { discount_rate: 0.05, years: 25 }
const run = (from: string, to: string, length_m: number, drop_from_riser_pct: number) => ({ from, to, length_m, drop_from_riser_pct, size_mm2: 16 }) as Row

describe('money over the years', () => {
  it('starts at the build cost and ends at the lifetime cost', () => {
    expect(annuity(0.05, 25)).toBeCloseTo(14.094, 3)
    expect(spentBy({ build: 100, life: 300 }, 0, e)).toBe(100)
    expect(spentBy({ build: 100, life: 300 }, 25, e)).toBeCloseTo(300)
  })
  it('finds the year a dearer build has paid for itself, where both designs have cost the same', () => {
    const now = { build: 5785, life: 7937 }, was = { build: 3916, life: 11393 }
    const t = payback(now, was, e)!
    expect(t).toBeCloseTo(5.8, 1)
    expect(spentBy(now, t, e)).toBeCloseTo(spentBy(was, t, e))
  })
  it('has no payback when the build is not dearer, or the losses never make it up', () => {
    expect(payback({ build: 100, life: 200 }, { build: 150, life: 300 }, e)).toBeNull()
    expect(payback({ build: 200, life: 320 }, { build: 100, life: 300 }, e)).toBeNull()
  })
})

describe('voltage along the cables', () => {
  const rows = [run('T1', 'A', 5, 0.5), run('R', 'T1', 10, 0.2), run('T1', 'B', 20, 0.9)]
  it('starts each run where the one feeding it ends, whatever order the rows come in', () => {
    expect(falls(rows)).toEqual([
      { from: 'T1', to: 'A', size: 16, x0: 10, y0: 0.2, x1: 15, y1: 0.5 },
      { from: 'R', to: 'T1', size: 16, x0: 0, y0: 0, x1: 10, y1: 0.2 },
      { from: 'T1', to: 'B', size: 16, x0: 10, y0: 0.2, x1: 30, y1: 0.9 },
    ])
  })
  it('names the runs between the board and a load', () => {
    expect([...route(falls(rows), 'B')]).toEqual(['B', 'T1'])
  })
})

it('keeps labels a line apart and inside the chart', () => {
  expect(apart([30, 34], 72)).toEqual([30, 46])
  expect(apart([60, 70], 72)).toEqual([48, 64])
  expect(apart([2], 72)).toEqual([8])
})
