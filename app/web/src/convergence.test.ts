import { describe, expect, it } from 'vitest'
import { convergence } from './convergence'

describe('convergence', () => {
  it('steps the cost down, climbs the bound, and marks where they meet', () => {
    const c = convergence([[0, null, 50], [1, 100, 60], [2, 80, 70], [4, 80, 80]], 100, 44)!
    expect(c.bound).toBe('M0,36L25,30.4L50,24.8L100,19.2') // 50 at the foot of the box, climbing
    expect(c.cost).toBe('M25,8H50V19.2H100V19.2H100') // 100 at the top, held until the cheaper design at 2 s
    expect(c.band).toBe(`${c.cost}V19.2L100,19.2L50,24.8L25,30.4Z`) // the gap, from the first design on
    expect(c.met).toBe(true)
    expect(c.end).toEqual({ x: 100, cost: 19.2 })
    expect(c.at(1.5)).toEqual({ t: 1.5, x: 37.5, cost: 100, bound: 60, yCost: 8, yBound: 30.4 }) // what was held 1.5 s in
    expect(c.at(0.5).cost).toBeNull() // no design yet
  })
  it('draws nothing before the first bound and no meeting point while a gap remains', () => {
    expect(convergence([[0.1, 100, null]], 100, 44)).toBeNull()
    expect(convergence([[0, null, 50], [3, 100, 60]], 100, 44)!.met).toBe(false)
  })
})
