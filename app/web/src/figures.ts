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

/** How high a round conductor is filled when a share `p` of its cross-section is in use, as a share of its diameter:
 *  half the area is half the height, a quarter of the area is three tenths. */
export function level(p: number): number {
  if (p <= 0 || p >= 1) return p <= 0 ? 0 : 1
  const part = (h: number) => { const a = Math.acos(1 - 2 * h); return (a - Math.sin(a) * Math.cos(a)) / Math.PI }
  let lo = 0, hi = 1
  for (let i = 0; i < 24; i++) { const m = (lo + hi) / 2; if (part(m) < p) lo = m; else hi = m }
  return (lo + hi) / 2
}

/** One phase of an alternating supply as a path: `turns` cycles across `w`, `lag` degrees behind the first phase. */
export function wave(w: number, h: number, lag: number, turns = 1.5, swing = 1): string {
  const a = (h / 2 - 1) * swing
  return Array.from({ length: w / 4 + 1 }, (_, i) => `${i ? 'L' : 'M'}${i * 4},${(h / 2 - a * Math.sin(2 * Math.PI * turns * i * 4 / w - lag * Math.PI / 180)).toFixed(1)}`).join('')
}

/** The runs that feed `node`, the one leaving the board first. */
export function chain(rows: Row[], node: string): Row[] {
  const into = new Map(rows.map(r => [r.to, r])), out: Row[] = []
  for (let r = into.get(node); r && !out.includes(r); r = into.get(r.from)) out.unshift(r)
  return out
}
