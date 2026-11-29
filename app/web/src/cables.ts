// Pure helpers shared by the plan, the 3D view and the tables. Unit-tested in cables.test.ts.

// Sequential palette, light to dark as the cable gets thicker (perceptually ordered, readable on paper).
const RAMP = ['#f2c14e', '#e9a23b', '#de8132', '#cf5f2f', '#b8432f', '#9a2f37', '#7a2340', '#571d44', '#391b40', '#24162e', '#140f1a']

export function sizeColor(size: number, sizes: number[]): string {
  const i = sizes.indexOf(size)
  if (i < 0) return '#888'
  return RAMP[Math.round((i / Math.max(1, sizes.length - 1)) * (RAMP.length - 1))]
}

export function strokeFor(size: number): number {
  return 1.2 + Math.sqrt(size) * 0.45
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
