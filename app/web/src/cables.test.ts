import { describe, expect, it } from 'vitest'
import type { Cable, Row } from './api'
import { cableColor, edgeKey, feedPath, headroom, measure, nearRating, ramp, scaleOf, sizeColor, strokeFor, toCsv, usd } from './cables'

const row = (from: string, to: string): Row =>
  ({ ref: 'C01', from, to, size_mm2: 4, length_m: 1, current_a: 1, rating_a: 32, drop_pct: 0, drop_from_riser_pct: 0, loss_w: 0 })

describe('cables helpers', () => {
  it('orders an edge the same way from either end', () => {
    expect(edgeKey('T0_1', 'R')).toBe(edgeKey('R', 'T0_1'))
  })
  it('takes the size colour from the catalogue and falls back to grey', () => {
    const cables = [{ size_mm2: 2.5, color: '#6aa7f8' }, { size_mm2: 120, color: '#0e1f5a' }] as Cable[]
    expect(sizeColor(120, cables)).toBe('#0e1f5a')
    expect(sizeColor(99, cables)).toBe('#8a8f9c')
  })
  it('draws thicker cables wider', () => {
    expect(strokeFor(120)).toBeGreaterThan(strokeFor(2.5))
  })
  it('formats money and missing values', () => {
    expect(usd(3943.68)).toBe('$3,944')
    expect(usd(null)).toBe('–')
  })
  it('reports headroom against the limit', () => {
    expect(headroom(1.5, 3)).toBe(0.5)
    expect(headroom(1, 0)).toBe(0)
  })
  it('walks from a load back to the riser and stops', () => {
    const rows = [row('R', 'T1'), row('T1', 'T2'), row('T2', 'A'), row('T1', 'B')]
    expect([...feedPath(rows, 'A')].sort()).toEqual(['A|T2', 'R|T1', 'T1|T2'])
    expect(feedPath(rows, 'nowhere').size).toBe(0)
  })
  it('writes CSV that survives commas and quotes', () => {
    expect(toCsv(['a', 'b'], [['x,y', 'say "hi"'], [1, 2]])).toBe('a,b\n"x,y","say ""hi"""\n1,2\n')
  })
})

import floor from '../../../benchmark_data/office_floor.json'
import type { Floor } from './api'
import { roomTags } from './Plan'

describe('roomTags', () => {
  const tags = roomTags(floor as unknown as Floor)
  it('keeps every room name inside its room', () => {
    for (const t of tags) {
      const s = floor.spaces.find(x => x.id === t.id)!
      expect(t.x).toBeGreaterThan(s.x); expect(t.x).toBeLessThan(s.x + s.w)
      expect(t.y - t.h / 2).toBeGreaterThanOrEqual(s.y); expect(t.y + t.h / 2).toBeLessThanOrEqual(s.y + s.d)
    }
  })
  it('wraps a name that is wider than its room', () => {
    expect(tags.find(t => t.id === 'MR1')!.lines).toEqual(['MEETING', 'ROOM 1'])
  })
})

describe('colour by', () => {
  const row = (o: Partial<Row>): Row => ({ ref: 'C1', from: 'A', to: 'B', size_mm2: 4, length_m: 10, current_a: 10, rating_a: 20, drop_pct: 0.1, drop_from_riser_pct: 1.5, loss_w: 50, ...o })
  it('interpolates a ramp and clamps outside it', () => {
    const stops: [number, string][] = [[0, '#000000'], [1, '#ff0000']]
    expect(ramp(stops, 0.5)).toBe('#800000')
    expect(ramp(stops, -1)).toBe('#000000')
    expect(ramp(stops, 7)).toBe('#ff0000')
  })
  it('turns amber at 90 % of the rating, and only there', () => {
    const scale = scaleOf([row({})], [3, 5])
    expect(cableColor('load', row({ current_a: 17.7 }), [], scale)).not.toBe('#d97706')
    expect(cableColor('load', row({ current_a: 18 }), [], scale)).toBe('#d97706')
    expect(nearRating(row({ current_a: 18 }))).toBe(true)
    expect(nearRating(row({ current_a: 17.9 }))).toBe(false)
  })
  it('scales drop to the tightest limit and loss to the lossiest run', () => {
    const rows = [row({}), row({ loss_w: 200 })], scale = scaleOf(rows, [3, 5])
    expect(scale).toEqual({ drop: 3, loss: 20 })
    expect(measure('drop', rows[0], scale)).toBe(0.5)
    expect(measure('loss', rows[0], scale)).toBe(0.25)
    expect(measure('loss', rows[1], scale)).toBe(1)
  })
})
