import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { getFloor, ifcBytes, solve, type Floor, type Objective, type Rules, type Solution, type SolveRequest } from './api'
import { edgeKey, headroom, sizeColor, usd } from './cables'
import { Plan, type Selection } from './Plan'

const Model3D = lazy(() => import('./Model3D').then(m => ({ default: m.Model3D })))

const DEFAULT_RULES: Rules = { banned_edges: [], min_size_mm2: 0, vdrop_pct: { lighting: 3, power: 5 } }
const FLOOR_ID = 'office_floor'

export default function App() {
  const [floor, setFloor] = useState<Floor | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [rules, setRules] = useState<Rules>(DEFAULT_RULES)
  const [objective, setObjective] = useState<Objective>('build')
  const [solution, setSolution] = useState<Solution | null>(null)
  const [solving, setSolving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [elapsed, setElapsed] = useState(0)
  const [view, setView] = useState<'plan' | '3d'>('plan')
  const [selected, setSelected] = useState<Selection>(null)
  const [exporting, setExporting] = useState(false)

  const request: SolveRequest = useMemo(() => ({ floor: FLOOR_ID, rules, objective, time_limit: 20 }), [rules, objective])
  const key = JSON.stringify(request)
  const [solvedKey, setSolvedKey] = useState('')
  const [proven, setProven] = useState(false)

  useEffect(() => { getFloor(FLOOR_ID).then(setFloor, e => setLoadError(String(e.message ?? e))) }, [])

  const t0 = useRef(0)
  useEffect(() => {
    if (!floor) return
    const ctl = new AbortController()
    const timer = setTimeout(() => {
      setSolving(true); setProven(false); setError(null); t0.current = performance.now()
      // Two passes: a heuristic design in well under a second, then the MILP that proves (or improves) it.
      let proved = false // a cached proof can come back before the heuristic: never let the heuristic overwrite it
      if (request.objective === 'build') {
        solve({ ...request, proof: false }, ctl.signal)
          .then(s => { if (s.design && !proved) { setSolution(s); setSolvedKey(key) } })
          .catch(() => {})
      }
      solve(request, ctl.signal)
        .then(s => { proved = true; setSolution(s); setSolvedKey(key); setProven(true) })
        .catch(e => { if (!ctl.signal.aborted) setError(e.message) })
        .finally(() => { if (!ctl.signal.aborted) setSolving(false) })
    }, 300)
    return () => { clearTimeout(timer); ctl.abort() }
    // key covers request
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, floor])

  useEffect(() => {
    if (!solving) return
    const i = setInterval(() => setElapsed((performance.now() - t0.current) / 1000), 200)
    return () => clearInterval(i)
  }, [solving])

  const banned = useMemo(() => new Set(rules.banned_edges.map(([a, b]) => edgeKey(a, b))), [rules.banned_edges])
  const sizeOf = useMemo(() => new Map((solution?.rows ?? []).map(r => [edgeKey(r.from, r.to), r.size_mm2])), [solution])

  function toggleBan(a: string, b: string) {
    const k = edgeKey(a, b)
    setRules(r => ({ ...r, banned_edges: banned.has(k) ? r.banned_edges.filter(([x, y]) => edgeKey(x, y) !== k) : [...r.banned_edges, [a, b]] }))
  }

  async function exportIfc() {
    setExporting(true)
    try {
      const bytes = await ifcBytes(request)
      const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'application/x-step' }))
      const a = Object.assign(document.createElement('a'), { href: url, download: `${FLOOR_ID}_${objective}.ifc` })
      a.click()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setExporting(false)
    }
  }

  if (loadError) return <Center><p className="text-bad">Could not load the floor: {loadError}. Is the API running on port 8000?</p></Center>
  if (!floor) return <Center><p className="text-muted">Loading floor…</p></Center>

  const ok = solution?.design != null
  const stale = solvedKey !== key

  return (
    <div className="flex min-h-full flex-col lg:h-full lg:min-h-0">
      <header className="flex h-13 shrink-0 items-center gap-2 border-b border-line bg-panel px-3 sm:gap-4 sm:px-4">
        <div className="flex items-center gap-2">
          <Logo />
          <span className="hidden text-sm font-semibold tracking-tight sm:inline">Cable design</span>
        </div>
        <span className="hidden h-5 w-px bg-line sm:block" />
        <span className="hidden truncate text-sm text-muted sm:block">{floor.name}</span>
        <div className="ml-auto flex items-center gap-3">
          <span className="hidden max-w-80 md:block"><StatusPill solving={solving} elapsed={elapsed} solution={stale ? null : solution} error={error} /></span>
          <Segmented
            label="Objective"
            value={objective}
            onChange={v => setObjective(v as Objective)}
            options={[{ value: 'build', label: 'Build cost' }, { value: 'lifetime', label: 'Lifetime cost' }]}
          />
          <button
            className="h-8 whitespace-nowrap rounded-md bg-ink px-3 text-sm font-medium text-white hover:bg-black disabled:opacity-50"
            onClick={exportIfc}
            disabled={!ok || solving || exporting}
          >
            {exporting ? 'Exporting…' : 'Export IFC'}
          </button>
        </div>
      </header>

      <div className="border-b border-line bg-panel px-3 py-1.5 md:hidden">
        <StatusPill quiet solving={solving} elapsed={elapsed} solution={stale ? null : solution} error={error} />
      </div>
      <div className="grid grid-cols-1 lg:min-h-0 lg:flex-1 lg:grid-cols-[272px_minmax(0,1fr)_340px]">
        <aside className="order-3 border-t border-line bg-panel p-4 lg:order-none lg:min-h-0 lg:overflow-y-auto lg:border-t-0 lg:border-r" aria-label="Design rules">
          <RulesPanel floor={floor} rules={rules} setRules={setRules} onUnban={toggleBan} />
        </aside>

        <main className="order-1 flex min-w-0 flex-col lg:order-none lg:min-h-0">
          <div className="flex h-10 shrink-0 items-center gap-1 border-b border-line bg-paper px-3" role="tablist" aria-label="View">
            {(['plan', '3d'] as const).map(v => (
              <button key={v} role="tab" aria-selected={view === v}
                className={`h-7 rounded px-3 text-sm ${view === v ? 'bg-panel font-medium shadow-sm ring-1 ring-line' : 'text-muted hover:text-ink'}`}
                onClick={() => setView(v)}>
                {v === 'plan' ? 'Plan' : '3D model (IFC)'}
              </button>
            ))}
            <span className="ml-auto hidden text-xs text-faint md:block">
              {view === 'plan' ? 'Scroll to zoom, drag to pan, double-click a corridor to ban it' : 'Drag to orbit, click a cable to inspect'}
            </span>
          </div>
          <div className="relative h-[44vh] min-h-[300px] overflow-hidden lg:h-auto lg:min-h-[420px] lg:flex-1">
            {view === 'plan'
              ? <Plan floor={floor} solution={solution} banned={banned} selected={selected} onSelect={setSelected} onToggleBan={toggleBan} />
              : ok && <Suspense fallback={<Center><p className="text-muted">Loading 3D…</p></Center>}>
                  <Model3D floor={floor} request={JSON.parse(solvedKey)} solvedKey={solvedKey} sizeOf={sizeOf}
                    selectedArc={selected?.kind === 'arc' ? selected.id : null}
                    onPick={k => setSelected(k ? { kind: 'arc', id: k } : null)} />
                </Suspense>}
            {solution && !ok && !solving && (
              <div role="alert" className="absolute inset-x-0 top-4 mx-auto w-fit max-w-md rounded-md border border-bad/30 bg-panel px-4 py-3 text-sm shadow">
                <p className="font-medium text-bad">No feasible design</p>
                <p className="text-muted">{solution.message}</p>
              </div>
            )}
            <Legend floor={floor} solution={solution} />
          </div>
          <LoadsTable solution={ok ? solution : null} selected={selected} onSelect={setSelected} />
        </main>

        <aside className="order-2 border-t border-line bg-panel p-4 lg:order-none lg:min-h-0 lg:overflow-y-auto lg:border-t-0 lg:border-l" aria-label="Result">
          <ResultPanel solution={ok ? solution : null} stale={stale} proving={solving && !proven} />
          <Inspector floor={floor} solution={ok ? solution : null} selected={selected} banned={banned} onToggleBan={toggleBan} />
        </aside>
      </div>
    </div>
  )
}

function Center({ children }: { children: React.ReactNode }) {
  return <div className="grid h-full place-items-center p-8 text-sm">{children}</div>
}

function Logo() {
  return (
    <svg width="22" height="22" viewBox="0 0 22 22" aria-hidden>
      <rect x="1" y="1" width="20" height="20" rx="4" fill="#1a1a18" />
      <path d="M6 16 V9 H11 V6 M11 9 H16 V13" stroke="#f2c14e" strokeWidth="1.8" fill="none" strokeLinecap="round" />
      <rect x="4.5" y="14.5" width="3" height="3" fill="#fff" />
    </svg>
  )
}

function Segmented({ label, value, onChange, options }: { label: string; value: string; onChange: (v: string) => void; options: { value: string; label: string }[] }) {
  return (
    <div role="radiogroup" aria-label={label} className="flex h-8 shrink-0 rounded-md border border-line bg-paper p-0.5">
      {options.map(o => (
        <button key={o.value} role="radio" aria-checked={value === o.value}
          className={`whitespace-nowrap rounded px-2 text-xs sm:px-2.5 sm:text-sm ${value === o.value ? 'bg-panel font-medium shadow-sm' : 'text-muted hover:text-ink'}`}
          onClick={() => onChange(o.value)}>{o.label}</button>
      ))}
    </div>
  )
}

function StatusPill({ solving, elapsed, solution, error, quiet }: { solving: boolean; elapsed: number; solution: Solution | null; error: string | null; quiet?: boolean }) {
  let dot = 'bg-faint', text = 'Waiting'
  if (error) { dot = 'bg-bad'; text = error }
  else if (solving && solution?.status === 'Heuristic') { dot = 'bg-warn animate-pulse'; text = `Heuristic design shown · proving optimality… ${elapsed.toFixed(1)} s` }
  else if (solving) { dot = 'bg-warn animate-pulse'; text = `Solving… ${elapsed.toFixed(1)} s` }
  else if (solution?.design && solution.gap_pct === 0) { dot = 'bg-ok'; text = `Proven optimal · ${solution.solver_seconds} s` }
  else if (solution?.design) { dot = 'bg-warn'; text = `Best found · gap ${solution.gap_pct?.toFixed(2)} %` }
  else if (solution) { dot = 'bg-bad'; text = 'Infeasible' }
  return (
    <span role={quiet ? undefined : 'status'} aria-live={quiet ? undefined : 'polite'} className="flex min-w-0 items-center gap-2 truncate text-xs text-muted">
      <span className={`h-2 w-2 shrink-0 rounded-full ${dot}`} />{text}
    </span>
  )
}

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs font-medium text-muted">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-[11px] text-faint">{hint}</span>}
    </label>
  )
}

function RulesPanel({ floor, rules, setRules, onUnban }: { floor: Floor; rules: Rules; setRules: (f: (r: Rules) => Rules) => void; onUnban: (a: string, b: string) => void }) {
  const input = 'num h-8 w-full rounded-md border border-line bg-panel px-2 text-sm hover:border-line-strong'
  const limit = (k: 'lighting' | 'power') => (
    <Field label={`${k === 'lighting' ? 'Lighting' : 'Power'} voltage drop limit`}>
      <div className="relative">
        <input type="number" min={0.5} max={10} step={0.5} className={input} value={rules.vdrop_pct[k]}
          onChange={e => { const v = Number(e.target.value); if (v >= 0.5 && v <= 10) setRules(r => ({ ...r, vdrop_pct: { ...r.vdrop_pct, [k]: v } })) }} />
        <span className="pointer-events-none absolute right-7 top-1.5 text-sm text-faint">%</span>
      </div>
    </Field>
  )
  return (
    <div className="space-y-5">
      <section className="space-y-3">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-faint">Design rules</h2>
        {limit('lighting')}
        {limit('power')}
        <p className="text-[11px] text-faint">IEC 60364-5-52 defaults: 3 % lighting, 5 % other loads, from the riser panel.</p>
        <Field label="Smallest cable allowed">
          <select className={input} value={rules.min_size_mm2} onChange={e => { const v = Number(e.target.value); setRules(r => ({ ...r, min_size_mm2: v })) }}>
            <option value={0}>Any size</option>
            {floor.cables.slice(0, 6).map(c => <option key={c.size_mm2} value={c.size_mm2}>{c.size_mm2} mm²</option>)}
          </select>
        </Field>
      </section>
      <section className="space-y-2">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-faint">Banned corridors</h2>
        {rules.banned_edges.length === 0
          ? <p className="text-xs text-muted">None. Double-click a tray on the plan to keep cables out of it, for example a fire-compartment crossing.</p>
          : <ul className="space-y-1">
              {rules.banned_edges.map(([a, b]) => (
                <li key={edgeKey(a, b)} className="flex items-center justify-between rounded-md border border-line px-2 py-1 text-sm">
                  <span className="num">{a} – {b}</span>
                  <button className="text-xs text-muted hover:text-bad" onClick={() => onUnban(a, b)} aria-label={`Allow ${a} to ${b} again`}>Allow</button>
                </li>
              ))}
            </ul>}
      </section>
      <button className="text-xs text-muted underline-offset-2 hover:text-ink hover:underline" onClick={() => setRules(() => DEFAULT_RULES)}>Reset rules</button>
      <section className="space-y-1 border-t border-line pt-4 text-xs text-muted">
        <h2 className="mb-2 text-xs font-semibold uppercase tracking-wider text-faint">Floor</h2>
        <Row k="Supply" v={`${floor.voltage_v} V 3-phase, cos φ ${floor.power_factor}`} />
        <Row k="Loads" v={`${Object.keys(floor.rooms).length} circuits · ${Object.values(floor.rooms).reduce((s, r) => s + r.kw, 0).toFixed(1)} kW`} />
        <Row k="Tray network" v={`${floor.edges.length} segments`} />
        <Row k="Cable catalogue" v={`${floor.cables.length} sizes, ${floor.cables[0].size_mm2}–${floor.cables.at(-1)!.size_mm2} mm²`} />
      </section>
    </div>
  )
}

function Row({ k, v }: { k: string; v: React.ReactNode }) {
  return <div className="flex justify-between gap-3 py-0.5"><span className="text-muted">{k}</span><span className="num text-right text-ink">{v}</span></div>
}

function Kpi({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-md border border-line p-3">
      <div className="text-[11px] font-medium text-muted">{label}</div>
      <div className="num mt-1 text-lg font-semibold">{value}</div>
      {sub && <div className="mt-0.5 text-[11px] text-faint">{sub}</div>}
    </div>
  )
}

function ResultPanel({ solution, stale, proving }: { solution: Solution | null; stale: boolean; proving: boolean }) {
  if (!solution) return <p className="text-sm text-muted">No design yet.</p>
  const v = solution.verify!
  const worst = solution.loads!.reduce((a, b) => (headroom(b.drop_pct, b.limit_pct) > headroom(a.drop_pct, a.limit_pct) ? b : a))
  return (
    <div className={`space-y-4 transition-opacity ${stale ? 'opacity-50' : ''}`} aria-busy={stale}>
      <h2 className="text-xs font-semibold uppercase tracking-wider text-faint">Result</h2>
      <div className="grid grid-cols-2 gap-2">
        <Kpi label="Build cost" value={usd(v.cost_usd)} sub="cable + installation" />
        <Kpi label="Lifetime cost" value={usd(v.lifetime_usd)} sub="build + 25 yr losses, PV" />
        <Kpi label="Worst voltage drop" value={`${v.max_vdrop_pct.toFixed(2)} %`} sub={`${worst.id}, ${(headroom(worst.drop_pct, worst.limit_pct) * 100).toFixed(0)} % of its limit`} />
        <Kpi label="Cable laid" value={`${solution.cable_m} m`} sub={`${solution.rows!.length} runs, ${v.loss_w.toFixed(0)} W loss`} />
      </div>
      <div className="rounded-md border border-line p-3 text-xs">
        <div className="mb-2 font-medium">How we know</div>
        <Row k="Solver" v={proving ? 'Heuristic now, HiGHS MILP running' : solution.status === 'Optimal' ? 'HiGHS MILP, proven optimal' : `HiGHS MILP, ${solution.status}`} />
        <Row k="Lower bound" v={usd(solution.bound_usd ?? null, 2)} />
        <Row k="Gap to bound" v={solution.gap_pct == null ? '–' : `${solution.gap_pct.toFixed(2)} %`} />
        {solution.heuristic_cost_usd != null && <Row k="Heuristic start" v={usd(solution.heuristic_cost_usd, 2)} />}
        <Row k="Solve time" v={`${solution.solver_seconds} s`} />
        <Row k="Independent check" v={v.errors.length === 0 ? <span className="text-ok">0 violations</span> : <span className="text-bad">{v.errors.length} violations</span>} />
        {solution.objective === 'lifetime' && <p className="mt-2 text-faint">Lifetime objective: losses at $0.12/kWh, 3,000 h/yr, 5 % over 25 years.</p>}
      </div>
    </div>
  )
}

function Inspector({ floor, solution, selected, banned, onToggleBan }: { floor: Floor; solution: Solution | null; selected: Selection; banned: Set<string>; onToggleBan: (a: string, b: string) => void }) {
  if (!selected) return <p className="mt-4 text-xs text-faint">Select a cable or a load on the plan to inspect it.</p>
  const box = 'mt-4 rounded-md border border-ink/15 bg-paper p-3 text-xs'
  if (selected.kind === 'load') {
    const l = floor.rooms[selected.id], r = solution?.loads?.find(x => x.id === selected.id)
    const feed = solution?.rows?.find(x => x.to === selected.id)
    return (
      <div className={box} aria-label="Selected load">
        <div className="mb-2 text-sm font-semibold">{selected.id}</div>
        <Row k="Load" v={l.name} />
        <Row k="Demand" v={`${l.kw} kW`} />
        <Row k="Circuit" v={l.category} />
        {r && <Row k="Voltage drop" v={`${r.drop_pct.toFixed(3)} % of ${r.limit_pct} %`} />}
        {feed && <Row k="Fed by" v={`${feed.from}, ${feed.size_mm2} mm²`} />}
      </div>
    )
  }
  const [a, b] = selected.id.split('|')
  const row = solution?.rows?.find(x => edgeKey(x.from, x.to) === selected.id)
  const len = floor.edges.find(e => edgeKey(e[0], e[1]) === selected.id)?.[2]
  return (
    <div className={box} aria-label="Selected corridor">
      <div className="mb-2 text-sm font-semibold">{row ? `${row.from} → ${row.to}` : `${a} – ${b}`}</div>
      <Row k="Length" v={`${len} m`} />
      {row ? <>
        <Row k="Cable" v={`${row.size_mm2} mm² Cu`} />
        <Row k="Current" v={`${row.current_a.toFixed(1)} A of ${row.rating_a} A`} />
        <Row k="Drop on this run" v={`${row.drop_pct.toFixed(3)} %`} />
        <Row k="Drop from riser" v={`${row.drop_from_riser_pct.toFixed(3)} %`} />
        <Row k="Joule loss" v={`${row.loss_w.toFixed(1)} W`} />
      </> : <Row k="Status" v={banned.has(selected.id) ? 'banned' : 'unused'} />}
      <button className="mt-3 h-7 rounded-md border border-line bg-panel px-2 hover:border-line-strong" onClick={() => onToggleBan(a, b)}>
        {banned.has(selected.id) ? 'Allow this corridor' : 'Ban this corridor'}
      </button>
    </div>
  )
}

function Legend({ floor, solution }: { floor: Floor; solution: Solution | null }) {
  const sizes = floor.cables.map(c => c.size_mm2)
  const used = [...new Set((solution?.rows ?? []).map(r => r.size_mm2))].sort((a, b) => a - b)
  if (!used.length) return null
  return (
    <div className="absolute bottom-3 left-3 rounded-md border border-line bg-panel/95 px-3 py-2 text-[11px] shadow-sm">
      <div className="mb-1 font-medium text-muted">Cable size</div>
      <div className="flex flex-wrap gap-x-3 gap-y-1">
        {used.map(s => (
          <span key={s} className="num flex items-center gap-1.5"><span className="h-1.5 w-4 rounded" style={{ background: sizeColor(s, sizes) }} />{s}</span>
        ))}
      </div>
      <div className="mt-1.5 hidden gap-3 text-muted sm:flex">
        <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-full border border-ink bg-ok" />power</span>
        <span className="flex items-center gap-1"><span className="h-2 w-2 rotate-45 border border-ink bg-ok" />lighting</span>
        <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-full border border-ink bg-warn" />&gt; 80 % of limit</span>
      </div>
    </div>
  )
}

function LoadsTable({ solution, selected, onSelect }: { solution: Solution | null; selected: Selection; onSelect: (s: Selection) => void }) {
  const [open, setOpen] = useState(true)
  const loads = [...(solution?.loads ?? [])].sort((a, b) => headroom(b.drop_pct, b.limit_pct) - headroom(a.drop_pct, a.limit_pct))
  return (
    <section className="shrink-0 border-t border-line bg-panel" aria-label="Loads">
      <button className="flex h-9 w-full items-center gap-2 px-4 text-left text-xs font-semibold uppercase tracking-wider text-faint" aria-expanded={open} onClick={() => setOpen(o => !o)}>
        Loads by voltage-drop headroom <span className="num font-normal normal-case">{loads.length}</span>
        <span className="ml-auto">{open ? '▾' : '▸'}</span>
      </button>
      {open && (
        <div className="max-h-56 overflow-auto" tabIndex={0} aria-label="Loads table">
          <table className="w-full text-xs">
            <thead className="sticky top-0 bg-panel text-left text-muted">
              <tr className="border-b border-line">
                <th className="px-4 py-1.5 font-medium">Load</th><th className="hidden font-medium sm:table-cell">Description</th>
                <th className="text-right font-medium">kW</th><th className="pl-6 font-medium">Drop vs limit</th><th className="pr-4 text-right font-medium">Drop</th>
              </tr>
            </thead>
            <tbody>
              {loads.map(l => {
                const h = headroom(l.drop_pct, l.limit_pct), sel = selected?.kind === 'load' && selected.id === l.id
                return (
                  <tr key={l.id} className={`cursor-pointer border-b border-line/60 hover:bg-paper ${sel ? 'bg-paper' : ''}`} onClick={() => onSelect({ kind: 'load', id: l.id })}>
                    <td className="num px-4 py-1">{l.id}</td>
                    <td className="hidden truncate text-muted sm:table-cell">{l.name}</td>
                    <td className="num text-right">{l.kw}</td>
                    <td className="pl-6">
                      <div className="h-1.5 w-20 rounded bg-line sm:w-40" aria-hidden>
                        <div className={`h-1.5 rounded ${h > 1 ? 'bg-bad' : h > 0.8 ? 'bg-warn' : 'bg-ok'}`} style={{ width: `${Math.min(100, h * 100)}%` }} />
                      </div>
                    </td>
                    <td className="num pr-4 text-right">{l.drop_pct.toFixed(2)} / {l.limit_pct} %</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}
