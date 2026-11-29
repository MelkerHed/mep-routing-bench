import { describe, expect, it } from 'vitest'
import { edgeKey, headroom, sizeColor, strokeFor, usd } from './cables'

describe('cables helpers', () => {
  it('orders an edge the same way from either end', () => {
    expect(edgeKey('T0_1', 'R')).toBe(edgeKey('R', 'T0_1'))
  })
  it('gives the smallest and largest sizes the ends of the ramp', () => {
    const sizes = [2.5, 4, 6, 120]
    expect(sizeColor(2.5, sizes)).toBe('#f2c14e')
    expect(sizeColor(120, sizes)).toBe('#140f1a')
    expect(sizeColor(99, sizes)).toBe('#888')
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
})
