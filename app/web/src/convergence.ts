import type { TracePoint } from './api'

/** The solve as two lines in a w × h box: the best design's cost stepping down, the proven lower bound climbing to meet it. */
export function convergence(trace: TracePoint[], w: number, h: number) {
  const costs = trace.filter(p => p[1] != null) as [number, number, number | null][]
  const bounds = trace.filter(p => p[2] != null) as [number, number | null, number][]
  if (!bounds.length) return null
  const tMax = Math.max(trace[trace.length - 1][0], 1)
  const values = [...costs.map(p => p[1]), ...bounds.map(p => p[2])]
  const lo = Math.min(...values), span = Math.max(...values) - lo || 1
  const x = (t: number) => +(Math.min(t / tMax, 1) * w).toFixed(1)
  // 8 px clear above and below, so a value label centred on a line's end stays inside the box.
  const y = (v: number) => +(h - 8 - ((v - lo) / span) * (h - 16)).toFixed(1)
  // A design's cost holds until a cheaper one is found, so the cost line moves in steps; the bound moves between samples.
  const cost = costs.map(([t, c], i) => (i ? `H${x(t)}V${y(c)}` : `M${x(t)},${y(c)}`)).join('') + (costs.length ? `H${x(tMax)}` : '')
  const bound = bounds.map(([t, , b], i) => `${i ? 'L' : 'M'}${x(t)},${y(b)}`).join('')
  // The gap: the area between the two lines, from the first design on. It closes to nothing when the proof is done.
  const under = costs.length ? bounds.filter(p => p[0] >= costs[0][0]) : []
  const band = under.length ? `${cost}V${y(under[under.length - 1][2])}${[...under].reverse().map(([t, , b]) => `L${x(t)},${y(b)}`).join('')}Z` : ''
  const last = trace[trace.length - 1]
  const met = last[1] != null && last[2] != null && last[1] - last[2] < 0.005
  /** What the solver held `t` seconds in: its best design's cost and its bound, with where they sit in the box. */
  const at = (t: number) => {
    const c = costs.findLast(p => p[0] <= t)?.[1] ?? null, b = (bounds.findLast(p => p[0] <= t) ?? bounds[0])[2]
    return { t, x: x(t), cost: c, bound: b, yCost: c == null ? null : y(c), yBound: y(b) }
  }
  return { cost, bound, band, met, tMax, at, end: { x: x(last[0]), cost: last[1] == null ? null : y(last[1]) } }
}
