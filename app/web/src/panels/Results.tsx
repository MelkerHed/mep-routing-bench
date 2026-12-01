import { BanIcon, CheckIcon, CircleCheckIcon, PlayIcon, TriangleAlertIcon } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { Floor, Solved, TracePoint } from '../api'
import { toast } from 'sonner'
import { edgeKey, headroom, said, sizeColor, usd } from '../cables'
import { convergence } from '../convergence'
import type { Edit, Selection } from '../Plan'
import { Fact, Heading } from './Rules'
import { Button } from '@/components/ui/button'
import { Separator } from '@/components/ui/separator'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { cn } from '@/lib/utils'

type Baseline = { name: string; build: number; life: number; cable_m?: number; loss_w?: number }

/** A change against the yardstick, signed: "+$87", "−0.12 kW". Nothing when there is no change to report. */
const change = (now: number, was: number | undefined, say: (abs: number) => string) => {
  const d = was == null ? 0 : now - was, text = say(Math.abs(d))
  return d === 0 || text === say(0) ? undefined : `${d > 0 ? '+' : '−'}${text}`
}

/** One figure: its value, what gives the value meaning beside it, and a quiet line under it. Every tile is the same height. */
function Stat({ label, value, beside, sub }: { label: string; value: string; beside?: string; sub?: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1 py-3">
      <div className="text-muted-foreground">{label}</div>
      <div className="flex flex-wrap items-baseline gap-x-1.5">
        <span className="num text-base/6 font-medium">{value}</span>
        {beside && <span className="num text-xs text-muted-foreground">{beside}</span>}
      </div>
      <div className="num flex h-4 items-center gap-1.5 text-xs text-muted-foreground">{sub}</div>
    </div>
  )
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

/** Where the lifetime money goes. The segments slide to their new shares when a design changes; the figures under them
 *  end on the panel's right edge, like every other figure in a row. */
function CostBar({ parts }: { parts: { label: string; value: number; tone: string }[] }) {
  return (
    <div className="mt-2 flex flex-col gap-2" data-testid="cost-split">
      <div className="flex h-1.5 gap-0.5" aria-hidden>
        {parts.map(p => <span key={p.label} className={cn('rounded-full transition-[flex-grow] duration-500 ease-out', p.tone)} style={{ flexGrow: Math.max(p.value, 0), flexBasis: 0 }} />)}
      </div>
      <dl className="num flex flex-col text-xs/5">
        {parts.map(p => (
          <div key={p.label} className="flex items-center justify-between gap-2">
            <dt className="flex items-center gap-2 text-muted-foreground"><span className={cn('size-1.5 shrink-0 rounded-full', p.tone)} />{p.label}</dt><dd>{usd(p.value)}</dd>
          </div>
        ))}
      </dl>
    </div>
  )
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
  // The two value labels keep a line's height between them and stay inside the chart.
  let top = p.yCost ?? 0, low = p.yBound
  if (!closed && low - top < 16) { top = (top + low) / 2 - 8; low = top + 16 }
  top = Math.max(8, Math.min(H - 24, top)); low = closed ? low : Math.min(H - 8, Math.max(low, top + 16))
  const pct = (v: number) => `${v / H * 100}%`
  return (
    <figure className="flex flex-col gap-1" data-testid="convergence">
      <div className="flex">
        <div className="relative min-w-0 flex-1 cursor-crosshair rounded-sm has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring/50"
          onPointerMove={e => { const r = e.currentTarget.getBoundingClientRect(); scrub(Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * c.tMax) }}
          onPointerLeave={() => scrub(null)}>
          <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="block h-18 w-full overflow-visible" role="img"
            aria-label={`Solve after ${last[0]} s: design ${last[1] == null ? 'not found yet' : usd(last[1], 2)}, lower bound ${usd(last[2], 2)}`}>
            {c.band && <path d={c.band} className="fill-foreground/5" />}
            <path d={c.bound} fill="none" strokeWidth="1.5" vectorEffect="non-scaling-stroke" strokeLinejoin="round" className="stroke-brand" />
            {c.cost && <path d={c.cost} fill="none" strokeWidth="1.5" vectorEffect="non-scaling-stroke" className="stroke-foreground" />}
          </svg>
          {t != null && <span className="pointer-events-none absolute inset-y-0 w-px bg-border" style={{ left: `${p.x / W * 100}%` }} />}
          {t != null && p.yCost != null && <span className="pointer-events-none absolute size-1.5 -translate-1/2 rounded-full bg-foreground ring-2 ring-background" style={{ left: `${p.x / W * 100}%`, top: pct(p.yCost) }} />}
          {t != null && !closed && <span className="pointer-events-none absolute size-1.5 -translate-1/2 rounded-full bg-brand ring-2 ring-background" style={{ left: `${p.x / W * 100}%`, top: pct(p.yBound) }} />}
          {t == null && c.met && c.end.cost != null && <span className="tag-in pointer-events-none absolute size-2 -translate-1/2 rounded-full bg-ok ring-2 ring-background" style={{ left: `${c.end.x / W * 100}%`, top: pct(c.end.cost) }} />}
          <input type="range" className="sr-only" aria-label="Second of the solve" min={0} max={c.tMax} step={c.tMax / 40} value={t ?? c.tMax}
            aria-valuetext={`${p.t.toFixed(1)} s: design ${cost == null ? 'not found yet' : usd(cost)}, lower bound ${usd(p.bound)}`}
            onChange={e => scrub(+e.target.value)} onBlur={() => scrub(null)} />
        </div>
        <div className="num relative w-14 shrink-0 text-right text-xs/4" aria-hidden>
          {cost != null && <span className="absolute right-0 -translate-y-1/2 font-medium" style={{ top: pct(top) }}>{usd(cost)}</span>}
          {!closed && <span className="absolute right-0 -translate-y-1/2 text-brand" style={{ top: pct(low) }}>{usd(p.bound)}</span>}
        </div>
      </div>
      <figcaption className="num flex h-6 items-center gap-3 text-xs whitespace-nowrap text-muted-foreground">
        <span className="flex items-center gap-1.5"><span className="h-0.5 w-3 rounded-full bg-foreground" />Design cost</span>
        <span className="flex items-center gap-1.5"><span className="h-0.5 w-3 rounded-full bg-brand" />Lower bound</span>
        <span className="ml-auto">{t != null ? `${p.t.toFixed(1)} s` : note}</span>
      </figcaption>
      {gap != null && <dl data-testid="gap"><Fact k="Gap to bound" v={`${usd(gap)} · ${(gap / cost! * 100).toFixed(gap / cost! < 0.1 ? 1 : 0)} %`} /></dl>}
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
}

export function ResultPanel({ solution, stale, proving, trace, onReplay, baseline, manual, onMore, onPeek }: ResultProps) {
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
  const worst = solution.loads.reduce((a, b) => (headroom(b.drop_pct, b.limit_pct) > headroom(a.drop_pct, a.limit_pct) ? b : a))
  const proven = !proving && solution.gap_pct === 0
  // While the solver works, the chart is its latest, not the last finished solve's.
  const live = proving || stale, now = trace[trace.length - 1]
  const sum = (f: (b: Solved['bom'][number]) => number) => solution.bom.reduce((t, b) => t + f(b), 0)
  const headline = life ? v.lifetime_usd : v.cost_usd, delta = baseline && Math.round(headline - (life ? baseline.life : baseline.build))
  const other = life ? v.cost_usd : v.lifetime_usd, kw = solution.loads.reduce((t, l) => t + l.kw, 0), near = headroom(worst.drop_pct, worst.limit_pct)
  const secs = `${(+solution.solver_seconds).toFixed(1)} s`
  return (
    <div className={cn('flex flex-col transition-opacity duration-200', stale && 'opacity-50')} aria-busy={stale}>
      <section className="flex flex-col gap-1 pb-4">
        <Heading action={life && <span className="text-xs text-muted-foreground">25 yr, present value</span>}>{life ? 'Lifetime cost' : 'Build cost'}</Heading>
        <div className="num text-3xl/9 font-semibold tracking-tight" data-testid="headline"><Roll value={headline} /></div>
        {baseline && delta != null && (
          <div className="num" data-testid="delta">
            {delta === 0 ? 'Same as' : <span className="font-medium">{delta > 0 ? '+' : '−'}{usd(Math.abs(delta))}</span>} <span className="text-muted-foreground">{delta === 0 ? '' : 'vs '}{baseline.name}</span>
          </div>
        )}
        {/* The one line that says whether this design can be built and whether a cheaper one can exist. Colour only for a broken rule. */}
        <div className="flex min-h-5 items-center gap-1.5" data-testid="verdict">
          {stale ? <><Spinner role="presentation" aria-label={undefined} />Searching for a design</>
            : broken ? <><TriangleAlertIcon className="size-4 shrink-0 text-destructive" /><span className="font-medium text-destructive">{broken} {broken === 1 ? 'violation' : 'violations'}</span></>
            : <>
              {proving ? <Spinner role="presentation" aria-label={undefined} /> : <CircleCheckIcon className={cn('size-4 shrink-0', proven || manual ? 'text-ok' : 'text-muted-foreground')} />}
              <span>Meets every rule{!manual && <span className="text-muted-foreground"> · {proving ? 'proving optimality' : proven ? 'proven optimal' : 'not proven optimal'}</span>}</span>
            </>}
        </div>
        {manual && broken > 0 && (
          <ul className="num flex flex-col gap-1 text-xs text-destructive" data-testid="violations">
            {v.errors.map(e => <li key={e}>{said(e)}</li>)}
          </ul>
        )}
        <CostBar parts={[
          { label: 'Cable', value: sum(b => b.cable_usd), tone: 'bg-foreground' },
          { label: 'Installation', value: sum(b => b.install_usd), tone: 'bg-brand' },
          ...(solution.tray_usd ? [{ label: 'New tray', value: solution.tray_usd, tone: 'bg-brand/40' }] : []),
          { label: 'Losses, 25 yr', value: v.lifetime_usd - v.cost_usd, tone: 'bg-warn' },
        ]} />
      </section>

      {/* Two columns on whole pixels, whatever width the panel is dragged to. */}
      <section className="grid grid-cols-[round(down,50%,1px)_1fr] border-t [&>*:nth-child(n+3)]:border-t [&>*:nth-child(odd)]:border-r [&>*:nth-child(odd)]:pr-4 [&>*:nth-child(even)]:pl-4">
        <Stat label={life ? 'Build cost' : 'Lifetime cost'} value={usd(other)} beside={change(other, baseline && (life ? baseline.build : baseline.life), a => usd(a))}
          sub={life ? 'Cable and installation' : '25 yr, present value'} />
        <Stat label="Worst voltage drop" value={`${worst.drop_pct.toFixed(2)} %`} beside={`of ${worst.limit_pct} %`}
          sub={<><span className="h-1 w-8 overflow-hidden rounded-full bg-muted" aria-hidden><span className={cn('block h-full rounded-full', near >= 0.9 ? 'bg-warn' : 'bg-foreground/60')} style={{ width: `${Math.min(1, near) * 100}%` }} /></span>{worst.id}</>} />
        <Stat label="Cable laid" value={`${solution.cable_m.toLocaleString('en-US')} m`} beside={change(solution.cable_m, baseline?.cable_m, a => `${a.toFixed(1)} m`)}
          sub={`${solution.rows.length} runs`} />
        <Stat label="Losses at full load" value={`${(v.loss_w / 1000).toFixed(2)} kW`} beside={change(v.loss_w, baseline?.loss_w, a => `${(a / 1000).toFixed(2)} kW`)}
          sub={`${(v.loss_w / 10 / kw).toFixed(1)} % of ${kw.toFixed(1)} kW`} />
      </section>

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
