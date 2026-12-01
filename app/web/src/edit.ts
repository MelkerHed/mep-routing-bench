import type { Floor, LoadResult, Pt, Row } from './api'
import { edgeKey } from './cables'

/** Editing a design by hand. Every edit keeps it one tree from the riser to every load, so the checker can always
 *  judge it: what an edit may break is a rating or a voltage-drop limit, and that is the checker's to say. */
export type Arc = { from: string; to: string; size_mm2: number }

/** v and everything fed through it. */
export function subtree(arcs: Arc[], v: string): Set<string> {
  const out = new Set([v])
  for (const n of out) for (const a of arcs) if (a.from === n) out.add(a.to) // a Set visits what is added while it is walked
  return out
}

/** The shortest way over allowed tray from a node that already has supply to u, as nodes in order; [u] when u has
 *  supply itself; null when there is none. `below` is the part being moved, which cannot supply itself. */
function connect(floor: Floor, banned: Set<string>, arcs: Arc[], below: Set<string>, u: string): string[] | null {
  const fed = new Set([floor.riser, ...arcs.map(a => a.to)])
  const dist = new Map([[u, 0]]), toward = new Map<string, string>(), done = new Set<string>()
  for (;;) {
    let n: string | undefined
    for (const [k, d] of dist) if (!done.has(k) && (n === undefined || d < dist.get(n)!)) n = k
    if (n === undefined) return null
    if (fed.has(n)) {
      const path = [n]
      while (toward.has(path[path.length - 1])) path.push(toward.get(path[path.length - 1])!)
      return path
    }
    done.add(n)
    for (const [a, b, len] of floor.edges) {
      const m = a === n ? b : b === n ? a : null
      if (!m || done.has(m) || below.has(m) || floor.nodes[m].kind === 'room' || banned.has(edgeKey(a, b))) continue
      if (dist.get(n)! + len < (dist.get(m) ?? Infinity)) { dist.set(m, dist.get(n)! + len); toward.set(m, n) }
    }
  }
}

/** Why u cannot supply v instead of the node that does, in words for the person placing it; null when it can. */
export function refusal(floor: Floor, banned: Set<string>, arcs: Arc[], v: string, u: string): string | null {
  const now = arcs.find(a => a.to === v)?.from
  if (now === undefined) return `${v} has no cable to move` // the riser, or a node the design does not use
  if (u === now) return `${u} supplies it already`
  if (!floor.edges.some(([a, b]) => (a === v && b === u) || (a === u && b === v))) return `No run between ${u} and ${v}`
  const below = subtree(arcs, v)
  if (below.has(u)) return `A loop: ${u} is fed through ${v}`
  if (floor.nodes[u].kind === 'room') return 'A load cannot supply another'
  if (banned.has(edgeKey(u, v))) return 'That run is excluded'
  if (!connect(floor, banned, arcs, below, u)) return `No supply can reach ${u}`
  return null
}

/** Why a tray cannot be drawn from a to b, in words for the person drawing it; null when it can. The server decides
 *  what blocks one (floor.tray_options) and checks every tray again when it is solved. */
export function trayRefusal(floor: Floor, a: string, b: string): string | null {
  const p = floor.nodes[a], q = floor.nodes[b], k = edgeKey(a, b)
  if (a === b || p.kind !== 'waypoint' || q.kind !== 'waypoint') return 'A tray runs between two tray junctions'
  if (p.x !== q.x && p.y !== q.y) return 'Trays run square to the grid'
  const o = floor.tray_options[k]
  return !o || floor.edges.some(e => edgeKey(e[0], e[1]) === k) ? 'A tray runs there already' : o.why
}

/** The floor with the trays drawn by hand on it, each a straight run. */
export function withTrays(floor: Floor, trays: [string, string][] = []): Floor {
  const add = trays.flatMap(([a, b]) => {
    const o = floor.tray_options[edgeKey(a, b)], p = floor.nodes[a], q = floor.nodes[b]
    return o && o.why === null ? [{ a, b, m: o.m, pts: [[p.x, p.y], [q.x, q.y]] as Pt[] }] : []
  })
  if (!add.length) return floor
  return {
    ...floor, edges: [...floor.edges, ...add.map(t => [t.a, t.b, t.m] as [string, string, number])], trays: [...floor.trays, ...add.map(t => t.pts)],
    routes: { ...floor.routes, ...Object.fromEntries(add.map(t => [edgeKey(t.a, t.b), t.pts])) },
  }
}

/** The nodes that could supply v instead of the one that does: the far end of each allowed run at v that would not
 *  make a loop and can itself be supplied. */
export function feedOptions(floor: Floor, banned: Set<string>, arcs: Arc[], v: string): string[] {
  return floor.edges.flatMap(([a, b]) => {
    const u = a === v ? b : b === v ? a : null
    return u && refusal(floor, banned, arcs, v, u) === null ? [u] : []
  })
}

/** The design with v supplied from u. The new run takes the size of the one it replaces, tray is added back to
 *  supply u if it had none, and runs left feeding nothing are removed. Null when u cannot supply v. */
export function refeed(floor: Floor, banned: Set<string>, arcs: Arc[], v: string, u: string): Arc[] | null {
  const old = arcs.find(a => a.to === v)
  if (!old || refusal(floor, banned, arcs, v, u) !== null) return null
  const path = connect(floor, banned, arcs, subtree(arcs, v), u)!, size = old.size_mm2
  let next = [...arcs.filter(a => a !== old), ...path.slice(1).map((n, i) => ({ from: path[i], to: n, size_mm2: size })), { from: u, to: v, size_mm2: size }]
  for (let cut = true; cut;) {
    const feeding = new Set(next.map(a => a.from)), keep = next.filter(a => floor.nodes[a.to].kind === 'room' || feeding.has(a.to))
    cut = keep.length < next.length; next = keep
  }
  return next
}

/** One step toward a design that meets the rules by cable size alone. Every run carrying more than its rating, or
 *  thinner than the smallest size allowed, goes up to the smallest size that holds. With none of those left, the load
 *  furthest over its voltage-drop limit gets the run that drops most on its way one size up. Null when there is
 *  nothing left to upsize. Only meant for a design the checker has refused: a load exactly at its limit counts. */
export function repair(cables: Floor['cables'], minSize: number, rows: Row[], loads: LoadResult[]): Arc[] | null {
  const top = cables[cables.length - 1].size_mm2
  const sized = (fix: Map<string, number>) => rows.map(r => ({ from: r.from, to: r.to, size_mm2: fix.get(r.to) ?? r.size_mm2 }))
  const fix = new Map<string, number>()
  for (const r of rows) {
    const need = Math.max(minSize, cables.find(c => c.amp_a >= r.current_a)?.size_mm2 ?? top)
    if (need > r.size_mm2) fix.set(r.to, need)
  }
  if (fix.size) return sized(fix)
  const into = new Map(rows.map(r => [r.to, r]))
  for (const l of loads.filter(l => l.drop_pct >= l.limit_pct).sort((a, b) => b.drop_pct / b.limit_pct - a.drop_pct / a.limit_pct)) {
    let weak: Row | undefined
    for (let r = into.get(l.id); r; r = into.get(r.from)) if (r.size_mm2 < top && (!weak || r.drop_pct > weak.drop_pct)) weak = r
    if (weak) return sized(new Map([[weak.to, cables.find(c => c.size_mm2 > weak.size_mm2)!.size_mm2]]))
  }
  return null
}
