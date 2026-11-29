import { CircleAlertIcon, DownloadIcon } from 'lucide-react'
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { download, getFloor, ifcBytes, solve, solveStream, type Assist, type Floor, type Objective, type Rules, type Solution, type Solved, type SolveRequest, type TracePoint } from './api'
import { edgeKey, feedPath, type ColorBy } from './cables'
import { Plan, type Selection } from './Plan'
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
import { SidebarInset, SidebarProvider, SidebarTrigger } from '@/components/ui/sidebar'
import { Toaster } from '@/components/ui/sonner'
import { Spinner } from '@/components/ui/spinner'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { TooltipProvider } from '@/components/ui/tooltip'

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
const requestOf = (s: Scenario): SolveRequest => ({ floor: FLOOR, rules: s.rules, objective: s.objective, time_limit: 20 })
const summarize = (r: Solution): Summary => (r.design ? { build: (r as Solved).verify.cost_usd, life: (r as Solved).verify.lifetime_usd } : null)

/** Scenarios survive a reload. Anything that is not the shape we wrote is ignored; the API validates the rules themselves. */
function stored(): Book {
  try {
    const v = JSON.parse(localStorage.getItem(STORE) ?? 'null') as Book | null
    if (v && Array.isArray(v.list) && v.list.length > 0 && v.list.every(s => s.id && s.name && Array.isArray(s.rules?.banned_edges) && s.rules.vdrop_pct)) return v
  } catch { /* private mode or a corrupt entry: start fresh */ }
  return START
}

export default function App() {
  const [floor, setFloor] = useState<Floor | null>(null)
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
  const replayTimers = useRef<number[]>([])
  const [exporting, setExporting] = useState(false)
  const [colorBy, setColorBy] = useState<ColorBy>('size')

  const load = useCallback(() => {
    setLoadError(null)
    getFloor(FLOOR).then(setFloor, e => setLoadError(String(e.message ?? e)))
  }, [])
  useEffect(load, [load])
  useEffect(() => { try { localStorage.setItem(STORE, JSON.stringify(book)) } catch { /* storage is a convenience */ } }, [book])

  const current = book.list.find(s => s.id === book.active) ?? book.list[0]
  const { rules, objective } = current
  const edit = useCallback((f: (s: Scenario) => Scenario) => setBook(b => {
    const id = b.list.some(s => s.id === b.active) ? b.active : b.list[0].id
    return { ...b, list: b.list.map(s => (s.id === id ? f(s) : s)) }
  }), [])
  const setRules = useCallback((f: (r: Rules) => Rules) => edit(s => ({ ...s, rules: f(s.rules) })), [edit])
  const setObjective = useCallback((o: Objective) => edit(s => ({ ...s, objective: o })), [edit])
  const request = useMemo<SolveRequest>(() => ({ floor: FLOOR, rules, objective, time_limit: 20 }), [rules, objective])

  useEffect(() => {
    const ac = new AbortController(), t0 = Date.now(), key = JSON.stringify(request)
    replayTimers.current.forEach(clearTimeout); setReplaying(false); setCleared(false)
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
      } catch (e) {
        if (ac.signal.aborted) return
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
    const next = book.list.map(requestOf).find(r => JSON.stringify(r) !== open && !(JSON.stringify(r) in summaries))
    if (!next) return
    const ac = new AbortController(), key = JSON.stringify(next)
    solve(next, ac.signal).then(r => setSummaries(m => ({ ...m, [key]: summarize(r) })), () => { if (!ac.signal.aborted) setSummaries(m => ({ ...m, [key]: null })) })
    return () => ac.abort()
  }, [phase, book.list, summaries, request])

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
  const infeasible = phase === 'done' && solution != null && !solution.design
  const banned = useMemo(() => new Set(rules.banned_edges.map(([a, b]) => edgeKey(a, b))), [rules.banned_edges])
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
  // The first scenario is the yardstick: every other one reads as a difference from it.
  const first = book.list[0], base = first.id === current.id ? undefined : summaries[JSON.stringify(requestOf(first))]
  return (
    <TooltipProvider delayDuration={300}>
    <SidebarProvider style={{ '--sidebar-width': '17.5rem' } as React.CSSProperties} className="text-sm">
      <AppSidebar floor={floor} scenarios={book.list} active={current} summaryOf={s => summaries[JSON.stringify(requestOf(s))]}
        onSelect={pick}
        onAdd={() => add({ name: `Copy of ${current.name}`.slice(0, 40), rules, objective })} onDelete={remove}
        setRules={setRules} setObjective={setObjective} onAllow={toggleBan} onPick={id => setSelected({ kind: 'edge', id })} />
      <SidebarInset className="min-w-0 lg:h-svh">
        <header className="flex h-12 shrink-0 items-center gap-2 border-b pr-4 pl-2">
          <SidebarTrigger />
          <Separator orientation="vertical" className="mr-1 h-4! self-center!" />
          <nav aria-label="Project" className="flex min-w-0 items-center gap-2 text-muted-foreground">
            <span className="max-md:hidden">Demo building</span><span className="text-border max-md:hidden">/</span>
            <span className="max-md:hidden">Level 3</span><span className="text-border max-md:hidden">/</span>
            <span className="truncate font-medium text-foreground">{current.name}</span>
          </nav>
          <div className="ml-auto flex shrink-0 items-center gap-2">
            <Badge variant="outline" role="status" className="h-6 gap-1.5 px-2 font-normal">
              {phase !== 'done' ? <><Spinner role="presentation" aria-label={undefined} />{replaying ? 'Replaying the solve' : phase === 'proving' ? `Proving optimality · ${elapsed} s` : 'Solving'}</>
                : error ? <><span className="size-1.5 rounded-full bg-destructive" />Solve failed</>
                : !solved ? <><span className="size-1.5 rounded-full bg-destructive" />No feasible design</>
                : solved.gap_pct === 0 ? <><span className="size-1.5 rounded-full bg-ok" />Proven optimal</>
                : <><span className="size-1.5 rounded-full bg-warn" />Best found{solved.gap_pct != null && ` · gap ${solved.gap_pct.toFixed(2)} %`}</>}
            </Badge>
            <Button size="sm" disabled={!solved || phase !== 'done' || exporting} onClick={exportIfc}>
              {exporting ? <Spinner data-icon="inline-start" /> : <DownloadIcon data-icon="inline-start" />}Export IFC
            </Button>
          </div>
        </header>

        <div className="grid min-h-0 flex-1 lg:grid-cols-[minmax(0,1fr)_288px] xl:grid-cols-[minmax(0,1fr)_320px]">
          <div className="flex min-h-0 min-w-0 flex-col bg-canvas">
            <Tabs defaultValue="plan" className="relative h-[26rem] min-h-0 gap-0 sm:h-[60vh] lg:h-auto lg:flex-1">
              <TabsList className="absolute top-3 left-3 z-10 border bg-background shadow-xs">
                <TabsTrigger value="plan" className="px-2.5 data-active:bg-muted data-active:shadow-none!">Plan</TabsTrigger>
                <TabsTrigger value="3d" className="px-2.5 data-active:bg-muted data-active:shadow-none!">3D model</TabsTrigger>
              </TabsList>
              {!floor ? <div className="flex size-full items-center justify-center" aria-busy><Spinner className="size-5 text-muted-foreground" /></div> : <>
                <TabsContent value="plan" className="min-h-0">
                  <Plan floor={floor} solution={cleared ? null : solved} colorBy={colorBy} banned={banned} selected={selected} onSelect={setSelected} onToggleBan={toggleBan} />
                </TabsContent>
                <TabsContent value="3d" className="min-h-0">
                  <Suspense fallback={<div className="flex size-full items-center justify-center"><Spinner className="size-5 text-muted-foreground" /></div>}>
                    <Model3D floor={floor} request={request} solvedKey={solvedKey} solution={solved} colorBy={colorBy} selected={selected} focus={focus} onSelect={setSelected} />
                  </Suspense>
                </TabsContent>
              </>}
              {floor && solved && <Legend floor={floor} solution={solved} colorBy={colorBy} onColorBy={setColorBy} />}
              {(infeasible || error) && (
                <Alert variant="destructive" className="absolute top-14 left-1/2 w-[min(28rem,calc(100%-1.5rem))] -translate-x-1/2 animate-in bg-background shadow-md duration-200 fade-in">
                  <CircleAlertIcon />
                  <AlertTitle>{error ? 'The solve failed' : 'No feasible design'}</AlertTitle>
                  <AlertDescription>{error ?? (solution && !solution.design ? solution.message : '')}</AlertDescription>
                </Alert>
              )}
            </Tabs>
            {floor && <Schedules floor={floor} solution={solved} busy={phase !== 'done' && !solved} selected={selected} onSelect={setSelected} />}
          </div>

          <aside aria-label="Result" className="flex min-h-0 flex-col border-t lg:border-t-0 lg:border-l">
            <div tabIndex={0} className="flex flex-col gap-5 p-4 outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset lg:min-h-0 lg:flex-1 lg:overflow-y-auto">
              {floor && <Inspector floor={floor} solution={solved} selected={selected} banned={banned} onToggleBan={toggleBan} />}
              {infeasible ? <p className="text-muted-foreground">No design under these rules.</p>
                : <ResultPanel solution={solved} stale={busy && solved != null} proving={phase === 'proving'} trace={phase === 'done' ? solved?.trace ?? [] : trace} onReplay={replay} baseline={base ? { name: first.name, ...base } : undefined} />}
            </div>
            {floor && <Assistant floor={floor} rules={rules} objective={objective} log={book.list.filter(s => s.ask)} active={current.id} onApply={applyAssist} onSelect={pick} />}
          </aside>
        </div>
      </SidebarInset>
      <Toaster position="bottom-right" />
    </SidebarProvider>
    </TooltipProvider>
  )
}
