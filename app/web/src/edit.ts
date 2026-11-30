import type { Floor } from './api'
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

/** The nodes that could supply v instead of the one that does: the far end of each allowed run at v that would not
 *  make a loop and can itself be supplied. */
export function feedOptions(floor: Floor, banned: Set<string>, arcs: Arc[], v: string): string[] {
  const now = arcs.find(a => a.to === v)?.from
  if (now === undefined) return [] // the riser, or a node the design does not use
  const below = subtree(arcs, v)
  return floor.edges.flatMap(([a, b]) => {
    const u = a === v ? b : b === v ? a : null
    return u && u !== now && !below.has(u) && floor.nodes[u].kind !== 'room' && !banned.has(edgeKey(a, b)) && connect(floor, banned, arcs, below, u) ? [u] : []
  })
}

/** The design with v supplied from u. The new run takes the size of the one it replaces, tray is added back to
 *  supply u if it had none, and runs left feeding nothing are removed. Null when u cannot supply v. */
export function refeed(floor: Floor, banned: Set<string>, arcs: Arc[], v: string, u: string): Arc[] | null {
  const old = arcs.find(a => a.to === v)
  if (!old || !feedOptions(floor, banned, arcs, v).includes(u)) return null
  const path = connect(floor, banned, arcs, subtree(arcs, v), u)!, size = old.size_mm2
  let next = [...arcs.filter(a => a !== old), ...path.slice(1).map((n, i) => ({ from: path[i], to: n, size_mm2: size })), { from: u, to: v, size_mm2: size }]
  for (let cut = true; cut;) {
    const feeding = new Set(next.map(a => a.from)), keep = next.filter(a => floor.nodes[a.to].kind === 'room' || feeding.has(a.to))
    cut = keep.length < next.length; next = keep
  }
  return next
}
