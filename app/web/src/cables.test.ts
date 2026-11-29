import { describe, expect, it } from 'vitest'
import type { Cable, Row } from './api'
import { edgeKey, feedPath, headroom, sizeColor, strokeFor, toCsv, usd } from './cables'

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
