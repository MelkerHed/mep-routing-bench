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

/** RFC 4180 CSV: quotes a cell only when it needs it. */
export function toCsv(head: string[], rows: (string | number)[][]): string {
  const cell = (v: string | number) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v))
  return [head, ...rows].map(r => r.map(cell).join(',')).join('\n') + '\n'
}
