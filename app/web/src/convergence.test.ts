import { describe, expect, it } from 'vitest'
import { convergence } from './convergence'

describe('convergence', () => {
  it('steps the cost down, climbs the bound, and marks where they meet', () => {
    const c = convergence([[0, null, 50], [1, 100, 60], [2, 80, 70], [4, 80, 80]], 100, 44)!
    expect(c.bound).toBe('M0,42L25,34L50,26L100,18') // 50 at the foot of the box, climbing
    expect(c.cost).toBe('M25,2H50V18H100V18H100') // 100 at the top, held until the cheaper design at 2 s
    expect(c.met).toBe(true)
    expect(c.end).toEqual({ x: 100, cost: 18 })
  })
  it('draws nothing before the first bound and no meeting point while a gap remains', () => {
    expect(convergence([[0.1, 100, null]], 100, 44)).toBeNull()
    expect(convergence([[0, null, 50], [3, 100, 60]], 100, 44)!.met).toBe(false)
  })
})
