export type Node = { x: number; y: number; kind: 'riser' | 'waypoint' | 'room' }
export type Load = { name: string; kw: number; category: 'lighting' | 'power'; space: string }
export type Space = { id: string; name: string; x: number; y: number; w: number; d: number; area_m2: number; loads: string[]; corridor?: boolean }
export type Cable = { size_mm2: number; r_ohm_km: number; amp_a: number; cost_usd_m: number }
export type Floor = {
  id: string; name: string; riser: string; voltage_v: number; power_factor: number
  plate: { w: number; d: number }; nodes: Record<string, Node>; edges: [string, string, number][]
  rooms: Record<string, Load>; spaces: Space[]; cables: Cable[]
}
export type Rules = { banned_edges: [string, string][]; min_size_mm2: number; vdrop_pct: { lighting: number; power: number } }
export type Objective = 'build' | 'lifetime'
export type Row = {
  from: string; to: string; size_mm2: number; length_m: number; current_a: number; rating_a: number
  drop_pct: number; drop_from_riser_pct: number; loss_w: number
}
export type LoadResult = Load & { id: string; drop_pct: number; limit_pct: number }
export type Solution = {
  status: string; objective?: Objective; cost_usd?: number; bound_usd?: number | null; gap_pct?: number | null
  solver_seconds?: number; heuristic_cost_usd?: number | null; cable_m?: number
  verify?: { errors: string[]; cost_usd: number; max_vdrop_pct: number; loss_w: number; lifetime_usd: number }
  rows?: Row[]; loads?: LoadResult[]; design: { arcs: { from: string; to: string; size_mm2: number }[] } | null
  message?: string
}
export type SolveRequest = { floor: string; rules: Rules; objective: Objective; time_limit: number; proof?: boolean }

async function json<T>(r: Response): Promise<T> {
  if (!r.ok) {
    const body = await r.json().catch(() => ({}))
    throw new Error(typeof body.detail === 'string' ? body.detail : `Request failed (${r.status})`)
  }
  return r.json()
}

export const getFloor = (id: string) => fetch(`/api/floors/${id}`).then(r => json<Floor>(r))

export const solve = (req: SolveRequest, signal?: AbortSignal) =>
  fetch('/api/solve', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(req), signal })
    .then(r => json<Solution>(r))

export async function ifcBytes(req: SolveRequest, signal?: AbortSignal): Promise<Uint8Array> {
  const r = await fetch('/api/ifc', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(req), signal })
  if (!r.ok) throw new Error(`IFC export failed (${r.status})`)
  return new Uint8Array(await r.arrayBuffer())
}
