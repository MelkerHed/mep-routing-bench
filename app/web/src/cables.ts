// Pure helpers shared by the plan, the 3D view and the schedules. Unit-tested in cables.test.ts.
import type { Cable, Row } from './api'

/** Colour of a catalogue size. The API sends one per size, so plan, 3D and IFC agree. */
export function sizeColor(size: number, cables: Cable[]): string {
  return cables.find(c => c.size_mm2 === size)?.color ?? '#8a8f9c'
}

/** Line width on the plan, in metres: thicker cable, wider line. */
export function strokeFor(size: number): number {
  return 0.09 + Math.sqrt(size) * 0.022
}

/** How thick a cable is drawn beside its figures, in pixels: the diameter goes with the square root of the cross-section,
 *  so 120 mm² is about seven times as thick as 2.5 mm². */
export const thick = (size: number) => Math.max(2, 2 * Math.sqrt(size / 2.5))

export const edgeKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`)

export function usd(n: number | null | undefined, digits = 0): string {
  if (n == null) return '–'
  return '$' + n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })
}

/** How close a load is to its limit, 0..1+ (1 = at the limit). */
export function headroom(drop: number, limit: number): number {
  return limit > 0 ? drop / limit : 0
}

/** Edge keys on the way from the riser to `node`: what feeds it. */
export function feedPath(rows: Row[], node: string): Set<string> {
  const into = new Map(rows.map(r => [r.to, r]))
  const path = new Set<string>()
  for (let r = into.get(node); r && !path.has(edgeKey(r.from, r.to)); r = into.get(r.from)) path.add(edgeKey(r.from, r.to))
  return path
}

/** A checker's message as the app shows it. */
export const said = (e: string) => e.replace('->', ' → ').replace('mm2', 'mm²')

/** RFC 4180 CSV: quotes a cell only when it needs it. */
export function toCsv(head: string[], rows: (string | number)[][]): string {
  const cell = (v: string | number) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v))
  return [head, ...rows].map(r => r.map(cell).join(',')).join('\n') + '\n'
}

/** What the cable colour on the drawing means. */
export type ColorBy = 'size' | 'load' | 'drop' | 'loss'
type Stops = [number, string][]
// Loading and voltage drop share a ramp: blue up to 90 % of the limit, then amber, red at the limit.
const LIMIT: Stops = [[0, '#93aee6'], [0.5, '#4f83ec'], [0.89, '#2158d6'], [0.9, '#d97706'], [1, '#d92d20']]
const HEAT: Stops = [[0, '#a3acbd'], [0.35, '#eab308'], [0.7, '#e8590c'], [1, '#c81e1e']]
export const RAMP: Record<Exclude<ColorBy, 'size'>, Stops> = { load: LIMIT, drop: LIMIT, loss: HEAT }

/** Colour at t (clamped to 0..1) on a ramp of [position, #rrggbb] stops. */
export function ramp(stops: Stops, t: number): string {
  const x = Math.min(1, Math.max(0, t)), i = Math.max(1, stops.findIndex(s => s[0] >= x))
  const [p0, c0] = stops[i - 1], [p1, c1] = stops[i], f = p1 > p0 ? (x - p0) / (p1 - p0) : 1
  const ch = (c: string, k: number) => parseInt(c.slice(1 + 2 * k, 3 + 2 * k), 16)
  return '#' + [0, 1, 2].map(k => Math.round(ch(c0, k) + (ch(c1, k) - ch(c0, k)) * f).toString(16).padStart(2, '0')).join('')
}

/** The two scales a design sets for itself: the tightest drop limit, and its lossiest run in W per metre. */
export function scaleOf(rows: Row[], limits: number[]): { drop: number; loss: number } {
  return { drop: Math.min(...limits), loss: Math.max(0.001, ...rows.map(r => r.loss_w / r.length_m)) }
}

/** How far along its scale a run is, 0..1+: share of its rating, of the drop limit, or of the lossiest run. */
export function measure(by: Exclude<ColorBy, 'size'>, r: Row, scale: { drop: number; loss: number }): number {
  return by === 'load' ? r.current_a / r.rating_a : by === 'drop' ? r.drop_from_riser_pct / scale.drop : r.loss_w / r.length_m / scale.loss
}

export function cableColor(by: ColorBy, r: Row, cables: Cable[], scale: { drop: number; loss: number }): string {
  return by === 'size' ? sizeColor(r.size_mm2, cables) : ramp(RAMP[by], measure(by, r, scale))
}

/** A run carrying 90 % or more of what its cable is rated for. */
export const nearRating = (r: Row) => r.current_a / r.rating_a >= 0.9
