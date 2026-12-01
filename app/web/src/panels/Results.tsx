import { BanIcon, CheckIcon, CircleCheckIcon, PlayIcon, TriangleAlertIcon } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { Floor, Solved, TracePoint } from '../api'
import { toast } from 'sonner'
import { edgeKey, said, sizeColor, usd } from '../cables'
import { convergence } from '../convergence'
import type { Edit, Selection } from '../Plan'
import { CableLaid, CostCurve, DropTree, Ends, Line, Plot } from './Figures'
import { Fact, Heading } from './Rules'
import { Button } from '@/components/ui/button'
import { Separator } from '@/components/ui/separator'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { cn } from '@/lib/utils'

type Baseline = { name: string; build: number; life: number; cable_m?: number; loss_w?: number; cable_usd?: number; install_usd?: number; tray_usd?: number }

/** A change against the yardstick, signed: "+$87", "−0.12 kW". Nothing when there is no change to report. */
const change = (now: number, was: number | undefined, say: (abs: number) => string) => {
  const d = was == null ? 0 : now - was, text = say(Math.abs(d))
  return d === 0 || text === say(0) ? undefined : `${d > 0 ? '+' : '−'}${text}`
}

/** A dollar figure that counts to its new value instead of jumping, so a re-solve reads as a change. */
function Roll({ value }: { value: number }) {
  const [shown, setShown] = useState(value)
  const from = useRef(value)
  useEffect(() => {
    const a = from.current, t0 = performance.now()
    from.current = value
    if (a === value || matchMedia('(prefers-reduced-motion: reduce)').matches) { setShown(value); return }
    let raf = requestAnimationFrame(function step(t) {
      const k = Math.min(1, (t - t0) / 450)
      setShown(a + (value - a) * (1 - (1 - k) ** 3))
      if (k < 1) raf = requestAnimationFrame(step)
    })
    return () => cancelAnimationFrame(raf)
  }, [value])
  return <>{usd(shown)}</>
}

type ChartProps = {
  trace: TracePoint[]
  /** The line under the chart: how long the solve ran and how it ended. */
  note: string
  /** The design's cost as the solver counts it and as the checker does. They differ by a few dollars under the lifetime
   *  objective, and the chart labels the design with the checked figure, the one in the headline. */
  checked: { model: number; real: number }
  /** Tells the plan which second of the solve the pointer is on, so it can show the design held then. */
  onPeek?: (t: number | null) => void
}

/** The solve drawn as it ran: the design's cost steps down, the proven lower bound climbs, and the proof is where they
 *  meet. Each line carries its value at its end; move along the chart to read any second of the solve. */
function Convergence({ trace, note, checked, onPeek }: ChartProps) {
  const W = 280, H = 72, c = convergence(trace, W, H)
  const [t, setT] = useState<number | null>(null)
  if (!c) return null
  const last = trace[trace.length - 1], p = c.at(t ?? c.tMax)
  const scrub = (v: number | null) => { setT(v); onPeek?.(v) }
  const cost = p.cost != null && Math.abs(p.cost - checked.model) < 0.005 ? checked.real : p.cost
  const closed = p.cost != null && p.cost - p.bound < 0.005, gap = cost == null || closed ? null : cost - p.bound
  const at = (y: number, tone: string) => ({ x: p.x / W, y: y / H, tone })
  return (
    <figure className="flex flex-col" data-testid="convergence">
      <Plot h={H} line={t == null ? undefined : p.x / W}
        dots={t != null ? [...(p.yCost != null ? [at(p.yCost, 'bg-foreground')] : []), ...(closed ? [] : [at(p.yBound, 'bg-brand')])]
          : c.met && c.end.cost != null ? [{ x: c.end.x / W, y: c.end.cost / H, tone: 'tag-in size-2 bg-ok' }] : []}
        labels={[...(cost != null ? [{ y: (p.yCost ?? 0) / H, text: usd(cost), tone: 'font-medium text-foreground' }] : []), ...(closed ? [] : [{ y: p.yBound / H, text: usd(p.bound), tone: 'text-brand' }])]}
        range={{ label: 'Second of the solve', max: c.tMax, step: c.tMax / 40, value: t ?? c.tMax, set: scrub,
          text: `${p.t.toFixed(1)} s: design ${cost == null ? 'not found yet' : usd(cost)}, lower bound ${usd(p.bound)}` }}
        onPoint={q => scrub(q && q.x * c.tMax)}>
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="block size-full overflow-visible" role="img"
          aria-label={`Solve after ${last[0]} s: design ${last[1] == null ? 'not found yet' : usd(last[1], 2)}, lower bound ${usd(last[2], 2)}`}>
          {c.band && <path d={c.band} className="fill-foreground/5" />}
          <path d={c.bound} fill="none" strokeWidth="1.5" vectorEffect="non-scaling-stroke" strokeLinejoin="round" className="stroke-brand" />
          {c.cost && <path d={c.cost} fill="none" strokeWidth="1.5" vectorEffect="non-scaling-stroke" className="stroke-foreground" />}
        </svg>
      </Plot>
      <Ends>
        <span className="flex items-center gap-3">
          <span className="flex items-center gap-1.5"><span className="h-0.5 w-3 rounded-full bg-foreground" />Design</span>
          <span className="flex items-center gap-1.5"><span className="h-0.5 w-3 rounded-full bg-brand" />Lower bound</span>
        </span>
        <span>{t != null ? `${p.t.toFixed(1)} s` : note}</span>
      </Ends>
      {gap != null && <dl data-testid="gap"><Line k="Gap to bound" v={usd(gap)} d={`${(gap / cost! * 100).toFixed(gap / cost! < 0.1 ? 1 : 0)} %`} /></dl>}
    </figure>
  )
}

type ResultProps = {
  solution: Solved | null; stale: boolean; proving: boolean; trace: TracePoint[]; onReplay?: () => void; baseline?: Baseline
  /** The design was edited by hand: there is no proof to show, only what the checker found. */
  manual?: boolean
  /** The solver ran out of time: give it longer. */
  onMore?: () => void
  onPeek?: (t: number | null) => void
  /** The floor the design is on: its cable catalogue and what its losses cost. The drawings wait for it. */
  floor?: Floor | null
  /** A load pointed out in a drawing: find it on the plan. */
  onPick?: (id: string) => void
  /** The load selected on the plan. */
  picked?: string
}

export function ResultPanel({ solution, stale, proving, trace, onReplay, baseline, manual, onMore, onPeek, floor, onPick, picked }: ResultProps) {
  if (!solution) {
    return (
      <div className="flex flex-col gap-3" aria-busy>
        <Heading>Result</Heading>
        <Skeleton className="h-9 w-32" />
        <Skeleton className="h-28 w-full" />
        <Skeleton className="h-32 w-full" />
      </div>
    )
  }
  const v = solution.verify, life = solution.objective === 'lifetime', broken = v.errors.length
  const proven = !proving && solution.gap_pct === 0
  // While the solver works, the chart is its latest, not the last finished solve's.
  const live = proving || stale, now = trace[trace.length - 1]
  const sum = (f: (b: Solved['bom'][number]) => number) => solution.bom.reduce((t, b) => t + f(b), 0)
  const cost = { build: v.cost_usd, life: v.lifetime_usd }, headline = life ? cost.life : cost.build
  const delta = baseline && Math.round(headline - (life ? baseline.life : baseline.build))
  // Beside each figure: its change against the yardstick, or, with nothing to compare with, its share or its limit.
  const compared = baseline != null && (Math.round(cost.life) !== Math.round(baseline.life) || Math.round(cost.build) !== Math.round(baseline.build))
  const beside = (value: number, was: number | undefined, say: (abs: number) => string, alone?: string) => (compared && was != null ? change(value, was, say) ?? 'same' : alone)
  const money = (value: number, was: number | undefined) => beside(value, was, a => usd(a), `${Math.round(value / cost.life * 100)} %`)
  const kw = solution.loads.reduce((t, l) => t + l.kw, 0), secs = `${(+solution.solver_seconds).toFixed(1)} s`
  const room = solution.bound_usd == null ? null : (headline - solution.bound_usd) / headline * 100
  return (
    <div className={cn('flex flex-col transition-opacity duration-200', stale && 'opacity-50')} aria-busy={stale}>
      <section className="flex flex-col gap-1 pb-4">
        <Heading action={life && <span className="text-xs text-muted-foreground">25 yr, present value</span>}>{life ? 'Lifetime cost' : 'Build cost'}</Heading>
        <div className="flex flex-wrap items-baseline gap-x-2">
          <div className="num text-3xl/9 font-semibold tracking-tight" data-testid="headline"><Roll value={headline} /></div>
          {baseline && delta != null && (
            <div className="num" data-testid="delta">
              {delta === 0 ? 'Same as' : <span className="font-medium">{delta > 0 ? '+' : '−'}{usd(Math.abs(delta))}</span>} <span className="text-muted-foreground">{delta === 0 ? '' : 'vs '}{baseline.name}</span>
            </div>
          )}
        </div>
        {/* The one line that says whether this design can be built and how much cheaper one could be. Colour only for a broken rule. */}
        <div className="flex min-h-5 items-center gap-1.5" data-testid="verdict">
          {stale ? <><Spinner role="presentation" aria-label={undefined} />Searching for a design</>
            : broken ? <><TriangleAlertIcon className="size-4 shrink-0 text-destructive" /><span className="font-medium text-destructive">{broken} {broken === 1 ? 'violation' : 'violations'}</span></>
            : <>
              {proving ? <Spinner role="presentation" aria-label={undefined} /> : <CircleCheckIcon className={cn('size-4 shrink-0', proven || manual ? 'text-ok' : 'text-muted-foreground')} />}
              <span>Meets every rule{!manual && <span className="num text-muted-foreground"> · {proving ? 'proving optimality' : proven ? 'proven optimal'
                : room != null && room > 0 ? `within ${room.toFixed(room < 10 ? 1 : 0)} % of optimal` : 'not proven optimal'}</span>}</span>
            </>}
        </div>
        {manual && broken > 0 && (
          <ul className="num flex flex-col gap-1 text-xs text-destructive" data-testid="violations">
            {v.errors.map(e => <li key={e}>{said(e)}</li>)}
          </ul>
        )}
        {floor && <CostCurve now={cost} was={compared ? baseline : undefined} econ={floor.economics} />}
        <dl className="flex flex-col" data-testid="cost-split">
          {life && <Line inset mark="bg-foreground/25" k="Build cost" v={usd(cost.build)} d={money(cost.build, baseline?.build)} />}
          <Line inset small={life} mark={life ? undefined : 'bg-foreground/25'} part k="Cable" v={usd(sum(b => b.cable_usd))} d={money(sum(b => b.cable_usd), baseline?.cable_usd)} />
          <Line inset small={life} mark={life ? undefined : 'bg-foreground/25'} part k="Installation" v={usd(sum(b => b.install_usd))} d={money(sum(b => b.install_usd), baseline?.install_usd)} />
          {solution.tray_usd ? <Line inset small={life} mark={life ? undefined : 'bg-foreground/25'} part k="New tray" v={usd(solution.tray_usd)} d={money(solution.tray_usd, baseline?.tray_usd)} /> : null}
          <Line inset mark="bg-warn" part k="Losses, 25 yr" v={usd(cost.life - cost.build)} d={money(cost.life - cost.build, baseline && baseline.life - baseline.build)} />
          {!life && <Line inset k="Lifetime cost" v={usd(cost.life)} d={compared ? change(cost.life, baseline?.life, a => usd(a)) ?? 'same' : undefined} />}
        </dl>
      </section>

      {floor && (
        <section className="border-t py-4">
          <DropTree rows={solution.rows} loads={solution.loads} cables={floor.cables} onPick={onPick} picked={picked} />
          {/* The volts that fall along a cable are the watts it turns to heat, so the losses sit under the drop. */}
          <dl><Line k="Losses at full load" v={`${(v.loss_w / 1000).toFixed(2)} kW`} d={beside(v.loss_w, baseline?.loss_w, a => `${(a / 1000).toFixed(2)} kW`, `of ${kw.toFixed(1)} kW`)} /></dl>
        </section>
      )}

      {floor && (
        <section className="border-t py-4">
          <CableLaid bom={solution.bom} cables={floor.cables} aside={beside(solution.cable_m, baseline?.cable_m, a => `${a.toFixed(1)} m`, `${solution.rows.length} runs`)} />
        </section>
      )}

      {!manual && (
        <section className="flex flex-col gap-1 border-t pt-4">
          <Heading action={(
            <span className="flex items-center gap-2">
              {onMore && !live && !proven && <Button variant="outline" size="xs" onClick={onMore}>Keep solving</Button>}
              {onReplay && <Button variant="ghost" size="xs" className="-mr-2" onClick={onReplay}><PlayIcon data-icon="inline-start" />Replay</Button>}
            </span>
          )}>Proof</Heading>
          <Convergence trace={trace} checked={{ model: solution.cost_usd, real: headline }} onPeek={onPeek}
            note={live ? `${(now?.[0] ?? 0).toFixed(1)} s` : secs} />
        </section>
      )}
    </div>
  )
}

/** While editing by hand: the other nodes that could supply this one, as buttons. Dragging on the plan does the same. */
function Supply({ edit, node }: { edit: Edit; node: string }) {
  const opts = edit.options(node)
  if (opts.length === 0) return null
  return (
    <div role="group" aria-label={`Supply ${node} from`} className="mt-2 flex flex-wrap items-center gap-1.5">
      <span className="text-muted-foreground">Supply from</span>
      {opts.map(u => <Button key={u} variant="outline" size="xs" className="num" onClick={() => void edit.apply({ node, from: u }).then(why => { if (why) toast(why) })}>{u}</Button>)}
    </div>
  )
}

/** One load as the design serves it: what it draws, the drop it sees against its limit, and the cable into it. */
function LoadFacts({ floor, solution, id }: { floor: Floor; solution: Solved | null; id: string }) {
  const l = floor.rooms[id], r = solution?.loads.find(x => x.id === id), feed = solution?.rows.find(x => x.to === id)
  return <>
    <div className="font-medium">{id} <span className="font-normal text-muted-foreground">{l.name}</span></div>
    <dl>
      <Fact k="Demand" v={`${l.kw} kW`} />
      <Fact k="Circuit" v={l.category} />
      {r && <Fact k="Voltage drop" v={`${r.drop_pct.toFixed(2)} % of ${r.limit_pct} %`} />}
      {feed && <Fact k="Fed by" v={`${feed.ref}, ${feed.size_mm2} mm²`} />}
    </dl>
  </>
}

type InspectorProps = {
  floor: Floor
  solution: Solved | null
  selected: Selection
  banned: Set<string>
  onToggleBan: (a: string, b: string) => void
  edit?: Edit
}

export function Inspector({ floor, solution, selected, banned, onToggleBan, edit }: InspectorProps) {
  if (!selected) return null
  if (selected.kind === 'load') {
    if (!floor.rooms[selected.id]) return null
    return (
      <section className="flex animate-in flex-col gap-1 duration-200 fade-in slide-in-from-bottom-1" aria-label="Selected load">
        <Heading>Selection</Heading>
        <LoadFacts floor={floor} solution={solution} id={selected.id} />
        {edit && <Supply edit={edit} node={selected.id} />}
        <Separator className="mt-4" />
      </section>
    )
  }
  if (selected.kind === 'space') {
    const sp = floor.spaces.find(x => x.id === selected.id)
    if (!sp) return null
    return (
      <section className="flex animate-in flex-col gap-1 duration-200 fade-in slide-in-from-bottom-1" aria-label="Selected room">
        <Heading>Selection</Heading>
        <div className="flex items-baseline justify-between font-medium">{sp.name}<span className="num font-normal text-muted-foreground">{sp.area_m2.toFixed(0)} m²</span></div>
        {sp.loads.map(id => <div key={id} className="mt-2 flex flex-col gap-1"><LoadFacts floor={floor} solution={solution} id={id} /></div>)}
        <Separator className="mt-4" />
      </section>
    )
  }
  const [a, b] = selected.id.split('|')
  const row = solution?.rows.find(x => edgeKey(x.from, x.to) === selected.id)
  const len = floor.edges.find(e => edgeKey(e[0], e[1]) === selected.id)?.[2]
  const tray = floor.nodes[a]?.kind !== 'room' && floor.nodes[b]?.kind !== 'room', off = banned.has(selected.id)
  return (
    <section className="flex animate-in flex-col gap-1 duration-200 fade-in slide-in-from-bottom-1" aria-label="Selected run">
      <Heading>Selection</Heading>
      <div className="flex items-center gap-2 font-medium">
        {row && <span className="h-1.5 w-4 rounded-full" style={{ background: sizeColor(row.size_mm2, floor.cables) }} />}
        {row ? `${row.ref} · ${row.from} → ${row.to}` : `${a} – ${b}`}
      </div>
      <dl>
        <Fact k="Length" v={`${len} m`} />
        {row ? <>
          <Fact k="Cable" v={`${row.size_mm2} mm² Cu`} />
          <Fact k="Current" v={`${row.current_a.toFixed(1)} A of ${row.rating_a} A`} />
          <Fact k="Drop on this run" v={`${row.drop_pct.toFixed(3)} %`} />
          <Fact k="Drop from riser" v={`${row.drop_from_riser_pct.toFixed(3)} %`} />
          <Fact k="Loss" v={`${row.loss_w.toFixed(1)} W`} />
        </> : <Fact k="Status" v={off ? 'Excluded' : 'No cable'} />}
      </dl>
      {edit && row && <Supply edit={edit} node={row.to} />}
      {tray && !edit && (
        <Button variant="outline" size="sm" className="mt-2 self-start" onClick={() => onToggleBan(a, b)}>
          {off ? <CheckIcon data-icon="inline-start" /> : <BanIcon data-icon="inline-start" />}
          {off ? 'Allow this run' : 'Exclude this run'}
        </Button>
      )}
      <Separator className="mt-4" />
    </section>
  )
}
