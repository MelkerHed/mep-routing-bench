export type Node = { x: number; y: number; kind: 'riser' | 'waypoint' | 'room' }
export type Load = { name: string; kw: number; category: 'lighting' | 'power'; space: string }
export type Space = {
  id: string; name: string; x: number; y: number; w: number; d: number; area_m2: number; loads: string[]
  kind: 'open' | 'core' | 'room' | 'corridor'
}
export type Cable = { size_mm2: number; r_ohm_km: number; amp_a: number; cost_usd_m: number; color: string }
export type Wall = { x1: number; y1: number; x2: number; y2: number; t: number; kind: 'facade' | 'core' | 'partition' }
export type Door = { room: string; axis: 'h' | 'v'; c: number; at: number; w: number; into: 1 | -1; leaf: boolean }
export type Pt = [number, number]
export type Floor = {
  id: string; name: string; riser: string; voltage_v: number; power_factor: number; install_usd_m: number
  plate: { w: number; d: number }; nodes: Record<string, Node>; edges: [string, string, number][]
  rooms: Record<string, Load>; spaces: Space[]; cables: Cable[]
  walls: Wall[]; doors: Door[]; grid: { x: number[]; y: number[] }; routes: Record<string, Pt[]>; trays: Pt[][]
  /** What a new tray costs a metre, and each place one could be drawn: its length, and why not where it cannot run. */
  tray_usd_m: number; tray_options: Record<string, { m: number; why: string | null }>
  /** What losses cost: the rate they are discounted at and the years they are counted over. */
  economics: { energy_usd_kwh: number; loss_hours_per_year: number; discount_rate: number; years: number }
}
/** A run placed by hand that every design must keep, at that size when one is given. */
export type Pin = [from: string, to: string, size_mm2: number | null]
export type Rules = { banned_edges: [string, string][]; min_size_mm2: number; vdrop_pct: { lighting: number; power: number }; pinned?: Pin[]
  /** Trays drawn by hand, each between two tray junctions. */
  new_trays?: [string, string][]
}
export type Objective = 'build' | 'lifetime'
export type Row = {
  ref: string; from: string; to: string; size_mm2: number; length_m: number; current_a: number; rating_a: number
  drop_pct: number; drop_from_riser_pct: number; loss_w: number
}
/** One sample of a solve: seconds in, the best design's cost so far, and the proven lower bound. */
export type TracePoint = [seconds: number, cost: number | null, bound: number | null]
export type LoadResult = Load & { id: string; drop_pct: number; limit_pct: number }
export type BomLine = { size_mm2: number; length_m: number; cable_usd: number; install_usd: number; runs: number }
export type Solved = {
  status: string; objective: Objective; cost_usd: number; bound_usd: number | null; gap_pct: number | null
  solver_seconds: number; heuristic_cost_usd: number | null; cable_m: number
  /** What the trays drawn by hand cost: only those a cable is laid on. */
  tray_usd: number
  verify: { errors: string[]; cost_usd: number; max_vdrop_pct: number; loss_w: number; lifetime_usd: number }
  rows: Row[]; loads: LoadResult[]; bom: BomLine[]; design: { arcs: { from: string; to: string; size_mm2: number }[] }
  trace: TracePoint[]
  /** Each design the solver held on the way, cheapest last. Only on a finished solve. */
  steps?: Solved[]
}
export type Unsolved = { status: string; design: null; message: string }
export type Solution = Solved | Unsolved
export type SolveRequest = { floor: string; rules: Rules; objective: Objective; time_limit: number; proof?: boolean }

async function json<T>(r: Response): Promise<T> {
  if (!r.ok) {
    const body = await r.json().catch(() => ({}))
    throw new Error(typeof body.detail === 'string' ? body.detail : `Request failed (${r.status})`)
  }
  return r.json()
}

const post = (path: string, req: unknown, signal?: AbortSignal) =>
  fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(req), signal })

export const getFloor = (id: string) => fetch(`/api/floors/${id}`).then(r => json<Floor>(r))

export const solve = (req: SolveRequest, signal?: AbortSignal) => post('/api/solve', req, signal).then(r => json<Solution>(r))

/** A design edited by hand, back from the same independent check and schedules as one of the solver's. */
export const check = (req: { floor: string; rules: Rules; objective: Objective; arcs: Solved['design']['arcs'] }, signal?: AbortSignal) =>
  post('/api/check', { ...req, arcs: req.arcs.map(a => [a.from, a.to, a.size_mm2]) }, signal).then(r => json<Solved>(r))

export type SolveEvent = { type: 'design'; solution: Solved } | { type: 'bound'; point: TracePoint }

/** The solve as it happens: each design the solver finds and each bound sample, then the final answer. */
export async function solveStream(req: SolveRequest, signal: AbortSignal, on: (e: SolveEvent) => void): Promise<Solution> {
  const r = await post('/api/solve/stream', req, signal)
  if (!r.ok || !r.body) return json<Solution>(r)
  const reader = r.body.pipeThrough(new TextDecoderStream()).getReader()
  for (let buf = ''; ;) {
    const { value, done } = await reader.read()
    if (done) throw new Error('The solve ended without an answer')
    const lines = (buf + value).split('\n')
    buf = lines.pop() ?? ''
    for (const line of lines.filter(Boolean)) {
      const e = JSON.parse(line) as SolveEvent | { type: 'done'; solution: Solution } | { type: 'error'; detail: string }
      if (e.type === 'error') throw new Error(e.detail)
      if (e.type === 'done') return e.solution
      on(e)
    }
  }
}

/** What the assistant made of an instruction: a full rule set, a name for it, and what the call cost. */
export type Assist = { rules: Rules; objective: Objective; name: string; summary: string; unsupported: string; cost_usd: number; model: string }
export const assist = (req: { floor: string; instruction: string; rules: Rules; objective: Objective }) =>
  post('/api/assist', req).then(r => json<Assist>(r))

export async function ifcBytes(req: SolveRequest, signal?: AbortSignal): Promise<Uint8Array> {
  const r = await post('/api/ifc', req, signal)
  if (!r.ok) throw new Error(`IFC export failed (${r.status})`)
  return new Uint8Array(await r.arrayBuffer())
}

export function download(name: string, data: BlobPart, type: string) {
  const url = URL.createObjectURL(new Blob([data], { type }))
  Object.assign(document.createElement('a'), { href: url, download: name }).click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
