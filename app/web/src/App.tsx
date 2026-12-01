import { CircleAlertIcon, DownloadIcon, LockIcon, Maximize2Icon, Minimize2Icon, PencilIcon, RotateCcwIcon, Undo2Icon, WrenchIcon } from 'lucide-react'
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { check, download, getFloor, ifcBytes, solve, solveStream, type Assist, type Floor, type Objective, type Pin, type Rules, type Solution, type Solved, type SolveRequest, type TracePoint } from './api'
import { edgeKey, feedPath, said, usd, type ColorBy } from './cables'
import { feedOptions, refeed, refusal, repair, trayRefusal, withTrays, type Arc } from './edit'
import { Splitter, useLayout } from './layout'
import { Plan, type Change, type Edit, type Selection } from './Plan'
import { Assistant } from './panels/Assistant'
import { Legend } from './panels/Legend'
import { Inspector, ResultPanel } from './panels/Results'
import { DEFAULT_RULES } from './panels/Rules'
import { Schedules } from './panels/Schedules'
import { AppSidebar, type Scenario, type Summary } from './panels/Sidebar'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { Separator } from '@/components/ui/separator'
import { SidebarInset, SidebarProvider, SidebarTrigger, useSidebar } from '@/components/ui/sidebar'
import { Toaster } from '@/components/ui/sonner'
import { Spinner } from '@/components/ui/spinner'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'

// three.js and the IFC parser are two thirds of the bundle; load them only when the 3D tab opens.
const Model3D = lazy(() => import('./Model3D').then(m => ({ default: m.Model3D })))

const FLOOR = 'office_floor', STORE = 'cable-design:scenarios:v1'
type Phase = 'solving' | 'proving' | 'done'
type Book = { list: Scenario[]; active: string }

const START: Book = {
  active: 'base',
  list: [
    { id: 'base', name: 'Base design', rules: DEFAULT_RULES, objective: 'build' },
    { id: 'lifetime', name: 'Lifetime cost', rules: DEFAULT_RULES, objective: 'lifetime' },
  ],
}
/** What marks a scenario for a longer solve: its rules and objective, so a change to either goes back to the short one. */
const longKey = (s: Pick<Scenario, 'rules' | 'objective'>) => JSON.stringify([s.rules, s.objective])
const requestOf = (s: Scenario, long = ''): SolveRequest => ({ floor: FLOOR, rules: s.rules, objective: s.objective, time_limit: longKey(s) === long ? 60 : 20 })
const summarize = (r: Solution): Summary => (r.design ? yardstick(r as Solved) : null)
/** What another design is compared with: the figures the result panel puts a change beside. */
const yardstick = (r: Solved) => ({ build: r.verify.cost_usd, life: r.verify.lifetime_usd, cable_m: r.cable_m, loss_w: r.verify.loss_w, tray_usd: r.tray_usd ?? 0,
  cable_usd: r.bom.reduce((t, b) => t + b.cable_usd, 0), install_usd: r.bom.reduce((t, b) => t + b.install_usd, 0) })

/** Scenarios survive a reload. Anything that is not the shape we wrote is ignored; the API validates the rules themselves. */
function stored(): Book {
  try {
    const v = JSON.parse(localStorage.getItem(STORE) ?? 'null') as Book | null
    if (v && Array.isArray(v.list) && v.list.length > 0 && v.list.every(s => s.id && s.name && Array.isArray(s.rules?.banned_edges) && s.rules.vdrop_pct)) return v
  } catch { /* private mode or a corrupt entry: start fresh */ }
  return START
}

/** The sidebar's edge, to drag. Only while the sidebar is docked open. */
function SidebarSplitter({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  const { state, isMobile } = useSidebar()
  return state === 'expanded' && !isMobile ? <Splitter pane="left" label="Resize the sidebar" value={value} onChange={onChange} className="left-0" /> : null
}

const headline = (s: Solved) => (s.objective === 'lifetime' ? s.verify.lifetime_usd : s.verify.cost_usd)

export default function App() {
  const [bare, setFloor] = useState<Floor | null>(null) // the floor as built; `floor` below has this scenario's new trays on it
  const [loadError, setLoadError] = useState<string | null>(null)
  const [book, setBook] = useState<Book>(stored)
  const [summaries, setSummaries] = useState<Record<string, Summary>>({})
  const [solution, setSolution] = useState<Solution | null>(null)
  const [phase, setPhase] = useState<Phase>('solving')
  const [error, setError] = useState<string | null>(null)
  const [elapsed, setElapsed] = useState(0)
  const [selected, setSelected] = useState<Selection>(null)
  const [solvedKey, setSolvedKey] = useState('')
  const [trace, setTrace] = useState<TracePoint[]>([])
  const [replaying, setReplaying] = useState(false)
  const [cleared, setCleared] = useState(false)
  const [long, setLong] = useState('') // the scenario given a minute instead of 20 s: "Keep solving"
  const [peek, setPeek] = useState<Solved | null>(null) // the design the solver held at the second the chart is pointed at
  const replayTimers = useRef<number[]>([])
  const [exporting, setExporting] = useState(false)
  const [colorBy, setColorBy] = useState<ColorBy>('size')
  const [layout, setLayout] = useLayout()
  const [menu, setMenu] = useState(true)
  const [full, setFull] = useState(false)
  const [tab, setTab] = useState('plan')
  const [editing, setEditing] = useState(false)
  const [edits, setEdits] = useState<Solved[]>([]) // the design after each edit by hand, newest last, as the checker returned it
  const editSeq = useRef(0)

  const load = useCallback(() => {
    setLoadError(null)
    getFloor(FLOOR).then(setFloor, e => setLoadError(String(e.message ?? e)))
  }, [])
  useEffect(load, [load])
  useEffect(() => { try { localStorage.setItem(STORE, JSON.stringify(book)) } catch { /* storage is a convenience */ } }, [book])

  const current = book.list.find(s => s.id === book.active) ?? book.list[0]
  const { rules, objective } = current
  const floor = useMemo(() => bare && withTrays(bare, rules.new_trays), [bare, rules.new_trays])
  const resume = useRef(false) // a tray was drawn while editing: back to editing once the solver has used it or not
  const edit = useCallback((f: (s: Scenario) => Scenario) => setBook(b => {
    const id = b.list.some(s => s.id === b.active) ? b.active : b.list[0].id
    return { ...b, list: b.list.map(s => (s.id === id ? f(s) : s)) }
  }), [])
  const setRules = useCallback((f: (r: Rules) => Rules) => edit(s => ({ ...s, rules: f(s.rules) })), [edit])
  const setObjective = useCallback((o: Objective) => edit(s => ({ ...s, objective: o })), [edit])
  const request = useMemo<SolveRequest>(() => requestOf({ rules, objective } as Scenario, long), [rules, objective, long])

  useEffect(() => {
    const ac = new AbortController(), t0 = Date.now(), key = JSON.stringify(request)
    replayTimers.current.forEach(clearTimeout); setReplaying(false); setCleared(false); setPeek(null)
    editSeq.current++; setEditing(false); setEdits([]) // edits by hand belong to the rules they were made under
    setPhase('solving'); setError(null); setElapsed(0); setTrace([])
    const tick = setInterval(() => setElapsed(Math.round((Date.now() - t0) / 1000)), 1000)
    const start = setTimeout(async () => { // debounce: typing a limit should not queue a solve per keystroke
      try {
        // The solver reports as it works: the heuristic's design first, then each cheaper one, so the plan re-routes live.
        const full = await solveStream(request, ac.signal, e => {
          if (e.type === 'bound') return setTrace(t => [...t, e.point])
          setSolution(e.solution); setPhase('proving')
          if (e.solution.status === 'Improving') setTrace(t => [...t, [e.solution.solver_seconds, e.solution.cost_usd, e.solution.bound_usd]])
        })
        setSolution(full); setSolvedKey(key); setPhase('done')
        setSummaries(m => ({ ...m, [key]: summarize(full) }))
        if (resume.current) { resume.current = false; if (full.design) setEditing(true) }
      } catch (e) {
        if (ac.signal.aborted) return
        resume.current = false
        setError(e instanceof Error ? e.message : String(e)); setPhase('done')
      } finally { clearInterval(tick) }
    }, 300)
    return () => { ac.abort(); clearTimeout(start); clearInterval(tick) }
  }, [request])

  // Cost the other scenarios one at a time while the screen is idle, so the list compares them without a visit each.
  useEffect(() => {
    if (phase !== 'done') return
    // Not the open scenario: the solve above is already on it, and a second request for the same rules would only wait on that one.
    const open = JSON.stringify(request)
    const next = book.list.map(s => requestOf(s, long)).find(r => JSON.stringify(r) !== open && !(JSON.stringify(r) in summaries))
    if (!next) return
    const ac = new AbortController(), key = JSON.stringify(next)
    solve(next, ac.signal).then(r => setSummaries(m => ({ ...m, [key]: summarize(r) })), () => { if (!ac.signal.aborted) setSummaries(m => ({ ...m, [key]: null })) })
    return () => ac.abort()
  }, [phase, book.list, summaries, request, long])

  const solved = solution?.design ? (solution as Solved) : null
  // Play a finished solve back at a pace the eye can follow: each design the solver held, then the answer.
  const steps = phase === 'done' && !replaying ? solved?.steps : undefined
  const replay = steps && steps.length > 1 ? () => {
    const full = solved!
    setReplaying(true); setCleared(true) // the plan starts empty, so the first design draws itself out of the riser
    replayTimers.current = steps.map((s, i) => window.setTimeout(() => {
      const end = i === steps.length - 1, until = steps[i + 1]?.solver_seconds ?? Infinity
      setSolution(end ? full : s); setPhase(end ? 'done' : 'proving'); setReplaying(!end); setCleared(false)
      setTrace(full.trace.filter(p => p[0] < until)) // the solve up to the moment the next design replaced this one
    }, 250 + i * 1600))
  } : undefined
  const peekAt = useCallback((t: number | null) => setPeek(t == null || !steps || steps.length < 2 ? null : steps.findLast(s => s.solver_seconds <= t) ?? steps[0]), [steps])
  const infeasible = phase === 'done' && solution != null && !solution.design
  // What the plan, the schedules and the figures show: the solver's design, or the user's edit of it.
  const shown = editing ? edits[edits.length - 1] ?? solved : solved
  const banned = useMemo(() => new Set(rules.banned_edges.map(([a, b]) => edgeKey(a, b))), [rules.banned_edges])
  const pinned = useMemo(() => new Set(rules.pinned?.map(([a, b]) => edgeKey(a, b))), [rules.pinned])
  const toggleBan = useCallback((a: string, b: string) => setRules(r => {
    const k = edgeKey(a, b), on = r.banned_edges.some(e => edgeKey(e[0], e[1]) === k)
    return { ...r, banned_edges: on ? r.banned_edges.filter(e => edgeKey(e[0], e[1]) !== k) : [...r.banned_edges, [a, b]] }
  }), [setRules])
  const focus = useMemo(() => {
    if (!selected || !solved) return null
    if (selected.kind === 'load') return feedPath(solved.rows, selected.id)
    if (selected.kind === 'space') return new Set((floor?.spaces.find(s => s.id === selected.id)?.loads ?? []).flatMap(l => [...feedPath(solved.rows, l)]))
    const row = solved.rows.find(r => edgeKey(r.from, r.to) === selected.id)
    return row ? feedPath(solved.rows, row.to) : null
  }, [selected, solved, floor])

  // Checks already asked for under these rules, so the preview while dragging and the drop it leads to are one request.
  const judged = useMemo(() => new Map<string, Promise<Solved>>(), [rules, objective])
  const judge = useCallback((arcs: Arc[]) => {
    const k = arcs.map(a => `${a.from}>${a.to}:${a.size_mm2}`).sort().join()
    let r = judged.get(k)
    if (!r) { r = check({ floor: FLOOR, rules, objective, arcs }); judged.set(k, r); r.catch(() => judged.delete(k)) }
    return r
  }, [judged, rules, objective])
  const [strict, setStrict] = useState(false)
  const arcs = shown?.design.arcs
  const byHand = useMemo<Edit | undefined>(() => {
    if (!editing || !floor || !shown || !arcs) return undefined
    const why = (c: Change): string | null => {
      if ('tray' in c) return trayRefusal(floor, ...c.tray)
      if ('node' in c) return refusal(floor, banned, arcs, c.node, c.from)
      const k = 'cut' in c ? c.cut : c.run, a = arcs.find(a => edgeKey(a.from, a.to) === k)
      if (!a) return banned.has(k) ? 'That run is excluded' : 'No cable on that run'
      if ('cut' in c) return feedOptions(floor, banned, arcs, a.to).length ? null : `No other run can supply ${a.to}`
      if (a.size_mm2 === c.size) return `Already ${c.size} mm²`
      return c.size < rules.min_size_mm2 ? `The smallest cable allowed is ${rules.min_size_mm2} mm²` : null
    }
    // The design a change leaves, back from the checker; only asked of a change `why` let through. A cable taken out
    // is replaced by the other supply that leaves the fewest violations, then the lowest cost.
    const after = async (c: Exclude<Change, { tray: unknown }>): Promise<Solved> => {
      if ('node' in c) return judge(refeed(floor, banned, arcs, c.node, c.from)!)
      if ('run' in c) return judge(arcs.map(a => (edgeKey(a.from, a.to) === c.run ? { ...a, size_mm2: c.size } : a)))
      const v = arcs.find(a => edgeKey(a.from, a.to) === c.cut)!.to
      const tries = await Promise.all(feedOptions(floor, banned, arcs, v).map(u => judge(refeed(floor, banned, arcs, v, u)!)))
      return tries.reduce((best, r) => ((r.verify.errors.length - best.verify.errors.length || headline(r) - headline(best)) < 0 ? r : best))
    }
    // Strict placing turns away a change that adds a violation, naming the first rule it would break.
    const breaks = (r: Solved) => {
      if (!strict || r.verify.errors.length <= shown.verify.errors.length) return undefined
      const had = new Set(shown.verify.errors), fresh = r.verify.errors.filter(e => !had.has(e))
      return said(fresh[0] ?? r.verify.errors[0]) + (fresh.length > 1 ? `, and ${fresh.length - 1} more` : '')
    }
    return {
      options: v => feedOptions(floor, banned, arcs, v),
      why, strict, setStrict,
      apply: async c => {
        const no = why(c)
        if (no) return no
        if ('tray' in c) { draw(c.tray); return null }
        const n = ++editSeq.current
        try { // an edit by hand goes to the same independent checker as a solver's design and comes back with its schedules
          const r = await after(c), refused = breaks(r)
          if (refused) return refused
          if (n === editSeq.current) setEdits(e => [...e, r])
          return null
        } catch (e) { return `That edit did not hold: ${e instanceof Error ? e.message : String(e)}` }
      },
      preview: async c => {
        if ('tray' in c || why(c)) return null
        const r = await after(c)
        return { delta: Math.round(headline(r) - headline(shown)), violations: r.verify.errors.length, refused: breaks(r) } // the cost of this one change, and where it leaves the rules
      },
    }
  }, [editing, floor, shown, arcs, banned, judge, strict, rules.min_size_mm2])
  const undo = useCallback(() => { editSeq.current++; setEdits(e => e.slice(0, -1)) }, [])
  // Upsizes what the checker flagged and nothing else, a round at a time until it passes; the whole fix is one step to undo.
  const [fixing, setFixing] = useState(false)
  const fix = async () => {
    if (!floor || !shown) return
    const n = ++editSeq.current
    setFixing(true)
    try {
      let cur = shown
      for (let round = 0; round < 40 && cur.verify.errors.length > 0; round++) {
        const next = repair(floor.cables, rules.min_size_mm2, cur.rows, cur.loads)
        if (!next) break
        cur = await judge(next)
      }
      if (n !== editSeq.current) return
      if (cur !== shown) setEdits(e => [...e, cur])
      if (cur.verify.errors.length > 0) toast('Cable size alone does not fix this', { description: `${cur.verify.errors.length} ${cur.verify.errors.length === 1 ? 'violation is' : 'violations are'} left.` })
    } catch (e) { toast.error('The fix did not hold', { description: e instanceof Error ? e.message : String(e) }) }
    finally { setFixing(false) }
  }
  const reset = () => {
    const was = edits, n = ++editSeq.current
    setEdits([])
    // The edits come back only while nothing else has changed the design since.
    toast("Back to the solver's design", { action: { label: 'Undo', onClick: () => { if (editSeq.current === n) setEdits(was) } } })
  }

  // The runs placed by hand become a rule, in a scenario of their own beside the one they started from, and the solver
  // optimises the rest around them. A run moved to another supply is pinned as a route, a run only resized at its
  // size; a pin the edits undid is dropped.
  const placedPins = (): Pin[] => {
    if (!shown || !solved) return rules.pinned ?? []
    const had = new Map(solved.design.arcs.map(a => [a.to, a])), now = new Map(shown.design.arcs.map(a => [a.to, a]))
    const placed: Pin[] = shown.design.arcs.flatMap((a): Pin[] => {
      const was = had.get(a.to)
      return was?.from !== a.from ? [[a.from, a.to, null]] : was.size_mm2 !== a.size_mm2 ? [[a.from, a.to, a.size_mm2]] : []
    })
    const again = new Set(placed.map(p => p[1]))
    return [...(rules.pinned ?? []).filter(([u, v, s]) => !again.has(v) && now.get(v)?.from === u && (s == null || now.get(v)!.size_mm2 === s)), ...placed]
  }
  const solveRest = () => {
    const pins = placedPins()
    if (rules.pinned?.length) setRules(r => ({ ...r, pinned: pins }))
    else add({ name: `${current.name}, pinned`, rules: { ...rules, pinned: pins }, objective })
  }

  // A tray drawn by hand is a rule too: the solver may lay cable on it, and pays for it when it does. The first one
  // makes a scenario of its own; runs already placed by hand stay, pinned.
  function draw(tray: [string, string]) {
    const next: Rules = { ...rules, new_trays: [...(rules.new_trays ?? []), tray], ...(edits.length ? { pinned: placedPins() } : {}) }
    resume.current = editing
    if (rules.new_trays) setRules(() => next)
    else add({ name: `${current.name}, new tray`.slice(0, 40), rules: next, objective })
  }

  const goFull = (on: boolean) => {
    setFull(on)
    // The browser's own full screen as well, where it is allowed; the layout does not depend on it.
    if (on) void document.documentElement.requestFullscreen?.().catch(() => {})
    else if (document.fullscreenElement) void document.exitFullscreen().catch(() => {})
  }
  useEffect(() => {
    const left = () => { if (!document.fullscreenElement) setFull(false) } // Esc, or the browser's own exit
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input, select, textarea, [role=combobox]')) return
      if (editing && (e.metaKey || e.ctrlKey) && e.key === 'z') { e.preventDefault(); undo() }
      else if (e.key === 'Escape' && full && !selected && !document.fullscreenElement) setFull(false)
    }
    document.addEventListener('fullscreenchange', left); window.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('fullscreenchange', left); window.removeEventListener('keydown', onKey) }
  }, [editing, full, selected, undo])

  const add = (s: Omit<Scenario, 'id'>) => { const id = crypto.randomUUID(); setBook(b => ({ list: [...b.list, { ...s, id }], active: id })) }
  const applyAssist = (a: Assist, ask: string) => add({ name: a.name, rules: a.rules, objective: a.objective, ask, note: a.summary })
  const remove = (id: string) => {
    const at = book.list.findIndex(s => s.id === id), gone = book.list[at]
    if (!gone || book.list.length < 2) return
    setBook(b => { const list = b.list.filter(s => s.id !== id); return { list, active: b.active === id ? list[0].id : b.active } })
    toast(`Deleted ${gone.name}`, { action: { label: 'Undo', onClick: () => setBook(b => ({ ...b, list: [...b.list.slice(0, at), gone, ...b.list.slice(at)] })) } })
  }

  async function exportIfc() {
    setExporting(true)
    try { download(`${FLOOR}_${objective}.ifc`, (await ifcBytes(request)) as BlobPart, 'application/x-step') }
    catch (e) { setError(e instanceof Error ? e.message : String(e)) }
    finally { setExporting(false) }
  }

  if (loadError) {
    return (
      <Empty className="h-full">
        <EmptyHeader>
          <EmptyMedia variant="icon"><CircleAlertIcon /></EmptyMedia>
          <EmptyTitle>The floor did not load</EmptyTitle>
          <EmptyDescription>{loadError}</EmptyDescription>
        </EmptyHeader>
        <EmptyContent><Button onClick={load}>Try again</Button></EmptyContent>
      </Empty>
    )
  }

  const busy = phase === 'solving'
  const pick = (id: string) => { setBook(b => ({ ...b, active: id })); setSelected(null) }
  const pickLoad = (id: string) => setSelected({ kind: 'load', id })
  // The first scenario is the yardstick: every other one reads as a difference from it.
  const first = book.list[0], base = first.id === current.id ? undefined : summaries[JSON.stringify(requestOf(first, long))]
  const broken = shown?.verify.errors.length ?? 0, delta = shown && solved ? Math.round(headline(shown) - headline(solved)) : 0
  const pill = shown != null && (full || editing) // the figures ride on the drawing when the panel is away or the design is the user's
  const status = (
    <Badge variant="outline" role="status" className="h-6 gap-1.5 px-2 font-normal">
      {editing && shown ? <><span className={cn('size-1.5 rounded-full', broken ? 'bg-destructive' : 'bg-ok')} />Edited by hand · {broken ? `${broken} ${broken === 1 ? 'violation' : 'violations'}` : 'meets the rules'}</>
        : phase !== 'done' ? <><Spinner role="presentation" aria-label={undefined} />{replaying ? 'Replaying the solve' : phase === 'proving' ? `Proving optimality · ${elapsed} s` : 'Solving'}</>
        : error ? <><span className="size-1.5 rounded-full bg-destructive" />Solve failed</>
        : !solved ? <><span className="size-1.5 rounded-full bg-destructive" />No feasible design</>
        : solved.gap_pct === 0 ? <><span className="size-1.5 rounded-full bg-ok" />Proven optimal</>
        : <><span className="size-1.5 rounded-full bg-muted-foreground" />Best found · not proven</>}
    </Badge>
  )
  return (
    <TooltipProvider delayDuration={300}>
    <SidebarProvider open={menu && !full} onOpenChange={setMenu} style={{ '--sidebar-width': `${layout.left}px` } as React.CSSProperties} className="text-sm">
      <AppSidebar floor={floor} scenarios={book.list} active={current} summaryOf={s => summaries[JSON.stringify(requestOf(s, long))]}
        onSelect={pick}
        onAdd={() => add({ name: `Copy of ${current.name}`.slice(0, 40), rules, objective })} onDelete={remove}
        setRules={setRules} setObjective={setObjective} onAllow={toggleBan} onPick={id => setSelected({ kind: 'edge', id })} onLoad={pickLoad} onDraw={draw} used={shown?.bom.filter(b => b.length_m > 0).map(b => b.size_mm2)} />
      <SidebarInset className="min-w-0 lg:h-svh">
        {!full && <SidebarSplitter value={layout.left} onChange={left => setLayout({ left })} />}
        <header inert={full} data-dim className={cn('box-content flex h-12 shrink-0 items-center gap-2 overflow-hidden border-b pr-4 pl-1.5 transition-[height,opacity,filter] duration-200 ease-out', full && 'h-0 border-b-0')}>
          <SidebarTrigger />
          <Separator orientation="vertical" className="mr-1 h-4! self-center!" />
          <nav aria-label="Project" className="flex min-w-0 items-center gap-2 text-muted-foreground">
            <span className="max-md:hidden">Demo building</span><span className="text-border max-md:hidden">/</span>
            <span className="max-md:hidden">Level 3</span><span className="text-border max-md:hidden">/</span>
            <span className="truncate font-medium text-foreground">{current.name}</span>
          </nav>
          <div className="ml-auto flex shrink-0 items-center gap-2">
            {!full && status}
            <Button size="sm" disabled={!solved || phase !== 'done' || exporting || editing} onClick={exportIfc}>
              {exporting ? <Spinner data-icon="inline-start" /> : <DownloadIcon data-icon="inline-start" />}Export IFC
            </Button>
          </div>
        </header>

        <div style={{ '--right': full ? '0px' : `${layout.right}px`, '--pane': `${layout.right}px` } as React.CSSProperties}
          className="grid min-h-0 flex-1 transition-[grid-template-columns] duration-200 ease-out lg:grid-cols-[minmax(0,1fr)_var(--right)]">
          <div className="flex min-h-0 min-w-0 flex-col bg-canvas">
            <Tabs value={tab} onValueChange={setTab} className={cn('@container relative min-h-0 gap-0 lg:h-auto lg:flex-1', full ? 'h-svh' : 'h-[26rem] sm:h-[60vh]')}>
              <div data-fade className="absolute top-3 left-3 z-10 flex items-center gap-2">
                <TabsList className="h-7! border bg-background shadow-xs">
                  <TabsTrigger value="plan" className="h-full px-2.5 data-active:bg-muted data-active:shadow-none!">Plan</TabsTrigger>
                  <TabsTrigger value="3d" disabled={editing} className="h-full px-2.5 data-active:bg-muted data-active:shadow-none!">3D model</TabsTrigger>
                </TabsList>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button variant="outline" size="icon-sm" className="bg-background shadow-xs" aria-pressed={full} aria-label={full ? 'Exit full screen' : 'Full screen'} onClick={() => goFull(!full)}>
                      {full ? <Minimize2Icon /> : <Maximize2Icon />}
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent side="bottom">{full ? 'Exit full screen' : 'Full screen'}</TooltipContent>
                </Tooltip>
                <Button variant={editing ? 'default' : 'outline'} size="sm" className={cn('shadow-xs', !editing && 'bg-background')} aria-pressed={editing}
                  disabled={!solved || phase !== 'done'} onClick={() => { setEditing(e => !e); setTab('plan'); setSelected(null) }}>
                  <PencilIcon data-icon="inline-start" />{editing ? 'Done' : 'Edit'}
                </Button>
              </div>
              {pill && (
                <div className="num absolute top-3 left-1/2 z-10 flex min-h-8 max-w-[calc(100%-1.5rem)] -translate-x-1/2 animate-in items-center gap-x-2.5 overflow-hidden rounded-lg border bg-background pr-1 pl-3 whitespace-nowrap shadow-xs duration-200 fade-in slide-in-from-top-2 @max-5xl:top-14 @max-xl:top-25 @max-xl:flex-wrap @max-xl:justify-center @max-xl:py-0.5" data-testid="figures">
                  {!editing && <span className="truncate font-medium">{current.name}</span>}
                  <span className="font-medium">{usd(headline(shown))}</span>
                  {editing && <>
                    <span className="text-muted-foreground" data-testid="edit-delta">{delta === 0 ? 'same as the solver' : `${delta > 0 ? '+' : '−'}${usd(Math.abs(delta))} vs the solver`}</span>
                    <span className="text-muted-foreground max-sm:hidden">{(shown.verify.loss_w / 1000).toFixed(2)} kW lost</span>
                  </>}
                  {full ? status : !editing && <span className="w-2" />}
                  {editing && (
                    <span className="flex items-center">
                      {broken > 0 && (
                        <Tooltip>
                          <TooltipTrigger asChild><Button variant="ghost" size="sm" disabled={fixing} onClick={() => void fix()}>{fixing ? <Spinner data-icon="inline-start" /> : <WrenchIcon data-icon="inline-start" />}Fix</Button></TooltipTrigger>
                          <TooltipContent side="bottom">Upsize what the checker flagged</TooltipContent>
                        </Tooltip>
                      )}
                      {edits.length > 0 && (
                        <Tooltip>
                          <TooltipTrigger asChild><Button variant="ghost" size="sm" onClick={solveRest}><LockIcon data-icon="inline-start" />Solve the rest</Button></TooltipTrigger>
                          <TooltipContent side="bottom">Keep my runs, optimise the others</TooltipContent>
                        </Tooltip>
                      )}
                      <Tooltip>
                        <TooltipTrigger asChild><Button variant="ghost" size="icon-sm" aria-label="Undo the last edit" disabled={edits.length === 0} onClick={undo}><Undo2Icon /></Button></TooltipTrigger>
                        <TooltipContent side="bottom">Undo</TooltipContent>
                      </Tooltip>
                      <Tooltip>
                        <TooltipTrigger asChild><Button variant="ghost" size="icon-sm" aria-label="Back to the solver's design" disabled={edits.length === 0} onClick={reset}><RotateCcwIcon /></Button></TooltipTrigger>
                        <TooltipContent side="bottom">Back to the solver's design</TooltipContent>
                      </Tooltip>
                    </span>
                  )}
                </div>
              )}
              {!floor ? <div className="flex size-full items-center justify-center" aria-busy><Spinner className="size-5 text-muted-foreground" /></div> : <>
                <TabsContent value="plan" className="min-h-0">
                  <Plan floor={floor} solution={cleared ? null : !editing && peek || shown} colorBy={colorBy} banned={banned} pinned={pinned} selected={selected} onSelect={setSelected} onToggleBan={toggleBan} edit={byHand} />
                </TabsContent>
                <TabsContent value="3d" className="min-h-0">
                  <Suspense fallback={<div className="flex size-full items-center justify-center"><Spinner className="size-5 text-muted-foreground" /></div>}>
                    <Model3D floor={floor} request={request} solvedKey={solvedKey} solution={solved} colorBy={colorBy} selected={selected} focus={focus} onSelect={setSelected} />
                  </Suspense>
                </TabsContent>
              </>}
              {floor && shown && <Legend floor={floor} solution={shown} colorBy={colorBy} onColorBy={setColorBy} open={layout.legend} onOpen={legend => setLayout({ legend })} className={full ? 'max-lg:bottom-44' : undefined} />}
              {(infeasible || error) && (
                <Alert variant="destructive" className={cn('absolute left-1/2 w-[min(28rem,calc(100%-1.5rem))] -translate-x-1/2 animate-in bg-background shadow-md duration-200 fade-in', pill ? 'top-26 @max-xl:top-44' : 'top-14 @max-xl:top-25')}>
                  <CircleAlertIcon />
                  <AlertTitle>{error ? 'The solve failed' : 'No feasible design'}</AlertTitle>
                  <AlertDescription>{error ?? (solution && !solution.design ? solution.message : '')}</AlertDescription>
                </Alert>
              )}
            </Tabs>
            {floor && <Schedules floor={floor} solution={shown} busy={phase !== 'done' && !solved} selected={selected} onSelect={setSelected}
              height={layout.bottom} onHeight={bottom => setLayout({ bottom })} away={full} />}
          </div>

          <aside aria-label="Result" className={cn('relative flex min-h-0 min-w-0 flex-col', full ? 'lg:overflow-hidden' : 'border-t lg:border-t-0 lg:border-l')}>
            {!full && <Splitter pane="right" label="Resize the result panel" value={layout.right} onChange={right => setLayout({ right })} className="left-0" />}
            {/* A fixed width, so the panel slides away in full screen instead of being squeezed. */}
            <div inert={full} data-dim tabIndex={0} className={cn('flex flex-col gap-4 p-4 outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset lg:min-h-0 lg:w-[calc(var(--pane)-1px)] lg:flex-1 lg:overflow-y-auto', full && 'max-lg:hidden')}>
              {floor && <Inspector floor={floor} solution={shown} selected={selected} banned={banned} onToggleBan={toggleBan} onSelect={setSelected} edit={byHand} />}
              {infeasible ? <p className="text-muted-foreground">No design under these rules.</p>
                : editing && solved ? <ResultPanel manual solution={shown} stale={false} proving={false} trace={[]} baseline={{ name: "the solver's design", ...yardstick(solved) }} floor={floor} onPick={pickLoad} picked={selected?.kind === 'load' ? selected.id : undefined} />
                : <ResultPanel solution={solved} stale={busy && solved != null} proving={phase === 'proving'} trace={phase === 'done' ? solved?.trace ?? [] : trace} onReplay={replay} baseline={base ? { name: first.name, ...base } : undefined}
                    onMore={long === longKey(current) ? undefined : () => setLong(longKey(current))} onPeek={peekAt} floor={floor} onPick={pickLoad} picked={selected?.kind === 'load' ? selected.id : undefined} />}
            </div>
            {floor && <Assistant floor={floor} rules={rules} objective={objective} log={book.list.filter(s => s.ask)} active={current.id} onApply={applyAssist} onSelect={pick} floating={full} />}
          </aside>
        </div>
      </SidebarInset>
      <Toaster position="bottom-right" />
    </SidebarProvider>
    </TooltipProvider>
  )
}
