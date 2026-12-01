// The geometry behind the result panel's drawings: money over the years, voltage along the cables. Unit-tested in figures.test.ts.
import type { Row } from './api'

export type Econ = { discount_rate: number; years: number }
export type Cost = { build: number; life: number }

/** Present value of 1 a year for `t` years at discount `rate`: the benchmark's eq. 2.9. */
export const annuity = (rate: number, t: number) => (rate ? (1 - (1 + rate) ** -t) / rate : t)

/** What a design has cost by year `t`, in today's money: built on day one, then its losses year after year. */
export const spentBy = (c: Cost, t: number, e: Econ) =>
  c.build + (c.life - c.build) * annuity(e.discount_rate, t) / annuity(e.discount_rate, e.years)

/** The year a dearer build has earned its extra cost back in lower losses than `was`. Null when it never does in the period. */
export function payback(now: Cost, was: Cost, e: Econ): number | null {
  const extra = now.build - was.build, saved = (was.life - was.build) - (now.life - now.build)
  if (extra <= 0 || saved <= 0) return null
  const left = 1 - e.discount_rate * extra / saved * annuity(e.discount_rate, e.years)
  if (left <= 0) return null
  const t = e.discount_rate ? -Math.log(left) / Math.log(1 + e.discount_rate) : extra / saved * e.years
  return t <= e.years ? t : null
}

export type Fall = { to: string; from: string; size: number; x0: number; y0: number; x1: number; y1: number }

/** The voltage along every run: x is metres of cable from the board, y the drop so far in percent. A run starts where the
 *  one feeding it ends, so the runs draw the network as the voltage falls through it. */
export function falls(rows: Row[]): Fall[] {
  const into = new Map(rows.map(r => [r.to, r])), ends = new Map<string, { x: number; y: number }>()
  const end = (node: string): { x: number; y: number } => {
    const known = ends.get(node), r = into.get(node)
    if (known || !r) return known ?? { x: 0, y: 0 }
    ends.set(node, { x: 0, y: 0 }) // a loop cannot recurse forever; the checker rejects one anyway
    const at = { x: end(r.from).x + r.length_m, y: r.drop_from_riser_pct }
    ends.set(node, at)
    return at
  }
  return rows.map(r => { const a = end(r.from), b = end(r.to); return { to: r.to, from: r.from, size: r.size_mm2, x0: a.x, y0: a.y, x1: b.x, y1: b.y } })
}

/** The runs between the board and `node`, by their far ends. */
export function route(rows: Fall[], node: string): Set<string> {
  const into = new Map(rows.map(r => [r.to, r])), path = new Set<string>()
  for (let r = into.get(node); r && !path.has(r.to); r = into.get(r.from)) path.add(r.to)
  return path
}

/** Label positions kept `gap` apart and inside 0..h, in the order given (top first). */
export function apart(ys: number[], h: number, gap = 16): number[] {
  const out = [...ys]
  for (let i = 0; i < out.length; i++) out[i] = Math.max(out[i], i ? out[i - 1] + gap : gap / 2)
  for (let i = out.length - 1; i >= 0; i--) out[i] = Math.min(out[i], i < out.length - 1 ? out[i + 1] - gap : h - gap / 2)
  return out
}
