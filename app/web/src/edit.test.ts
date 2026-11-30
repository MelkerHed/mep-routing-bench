import { describe, expect, it } from 'vitest'
import type { Floor, LoadResult, Row } from './api'
import { feedOptions, refeed, refusal, repair, subtree, type Arc } from './edit'

// R feeds A, A feeds B, B feeds the load L. C is a tray node without cable; L could also drop from A.
const node = (kind: 'riser' | 'waypoint' | 'room') => ({ x: 0, y: 0, kind })
const floor = {
  riser: 'R',
  nodes: { R: node('riser'), A: node('waypoint'), B: node('waypoint'), C: node('waypoint'), L: node('room') },
  edges: [['R', 'A', 5], ['A', 'B', 5], ['R', 'C', 5], ['C', 'B', 5], ['B', 'L', 2], ['A', 'L', 3]],
} as unknown as Floor
const arcs: Arc[] = [{ from: 'R', to: 'A', size_mm2: 16 }, { from: 'A', to: 'B', size_mm2: 10 }, { from: 'B', to: 'L', size_mm2: 4 }]
const none = new Set<string>()
const runs = (a: Arc[] | null) => a?.map(x => `${x.from}>${x.to}:${x.size_mm2}`).sort()

describe('editing a design by hand', () => {
  it('knows what a node feeds', () => {
    expect([...subtree(arcs, 'A')].sort()).toEqual(['A', 'B', 'L'])
  })
  it('offers the other runs that could supply a node, never a loop and never through a room', () => {
    expect(feedOptions(floor, none, arcs, 'L')).toEqual(['A'])
    expect(feedOptions(floor, none, arcs, 'B')).toEqual(['C']) // C has no cable yet, but can be supplied from the riser
    expect(feedOptions(floor, none, arcs, 'A')).toEqual([]) // B is fed through A, and L is a load
    expect(feedOptions(floor, none, arcs, 'R')).toEqual([])
  })
  it('says why a place cannot supply a node', () => {
    expect(refusal(floor, none, arcs, 'L', 'A')).toBeNull()
    expect(refusal(floor, none, arcs, 'L', 'B')).toBe('B supplies it already')
    expect(refusal(floor, none, arcs, 'A', 'B')).toBe('A loop: B is fed through A')
    expect(refusal(floor, none, arcs, 'A', 'L')).toBe('A loop: L is fed through A')
    expect(refusal(floor, none, arcs, 'L', 'C')).toBe('No run between C and L')
    expect(refusal(floor, new Set(['B|C']), arcs, 'B', 'C')).toBe('That run is excluded')
    expect(refusal(floor, new Set(['C|R']), arcs, 'B', 'C')).toBe('No supply can reach C')
    expect(refusal(floor, none, arcs, 'R', 'A')).toBe('R has no cable to move')
  })
  it('moves a load to another tray and removes the run it left empty', () => {
    expect(runs(refeed(floor, none, arcs, 'L', 'A'))).toEqual(['A>L:4', 'R>A:16'])
  })
  it('lays cable back to the riser when the new supply had none', () => {
    expect(runs(refeed(floor, none, arcs, 'B', 'C'))).toEqual(['B>L:4', 'C>B:10', 'R>C:10'])
  })
  it('respects excluded runs', () => {
    expect(feedOptions(floor, new Set(['C|R']), arcs, 'B')).toEqual([])
    expect(refeed(floor, new Set(['C|R']), arcs, 'B', 'C')).toBeNull()
  })
  it('repairs by size alone: ratings first, then the run that drops most on the way to the worst load', () => {
    const cables = [{ size_mm2: 2.5, amp_a: 24 }, { size_mm2: 4, amp_a: 32 }, { size_mm2: 6, amp_a: 41 }] as Floor['cables']
    const row = (from: string, to: string, size_mm2: number, current_a: number, drop_pct: number) => ({ from, to, size_mm2, current_a, drop_pct }) as Row
    const load = (drop_pct: number) => [{ id: 'L', drop_pct, limit_pct: 3 }] as LoadResult[]
    const over = [row('R', 'A', 2.5, 30, 1), row('A', 'L', 2.5, 10, 2.5)]
    expect(runs(repair(cables, 2.5, over, load(3.5)))).toEqual(['A>L:2.5', 'R>A:4']) // 30 A needs 4 mm2; the drop waits its turn
    const rated = [row('R', 'A', 4, 30, 0.7), row('A', 'L', 2.5, 10, 2.5)]
    expect(runs(repair(cables, 2.5, rated, load(3.2)))).toEqual(['A>L:4', 'R>A:4'])
    expect(runs(repair(cables, 4, rated, load(2)))).toEqual(['A>L:4', 'R>A:4']) // below the smallest size allowed
    expect(repair(cables, 2.5, rated, load(2))).toBeNull()
    expect(repair(cables, 2.5, [row('R', 'A', 6, 30, 2), row('A', 'L', 6, 10, 2)], load(4))).toBeNull() // nothing larger to lay
  })
})
