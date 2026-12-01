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

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="flex flex-col gap-0.5 py-2.5">
      <div className="text-muted-foreground">{label}</div>
      <div className="num text-base font-medium">{value}</div>
      {sub && <div className="num text-xs text-muted-foreground">{sub}</div>}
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

/** Where the lifetime money goes. The segments slide to their new shares when a design changes. */
function CostBar({ parts }: { parts: { label: string; value: number; tone: string }[] }) {
  return (
    <div className="mt-2 flex flex-col gap-1.5" data-testid="cost-split">
      <div className="flex h-1.5 gap-0.5" aria-hidden>
        {parts.map(p => <span key={p.label} className={cn('rounded-full transition-[flex-grow] duration-500 ease-out', p.tone)} style={{ flexGrow: Math.max(p.value, 0), flexBasis: 0 }} />)}
      </div>
      <dl className="num flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
        {parts.map(p => (
          <div key={p.label} className="flex items-center gap-1.5">
            <dt className="flex items-center gap-1.5"><span className={cn('size-1.5 rounded-full', p.tone)} />{p.label}</dt><dd className="text-foreground">{usd(p.value)}</dd>
          </div>
        ))}
      </dl>
    </div>
  )
}

/** The solve drawn as it ran: the design's cost steps down, the proven lower bound climbs, and the proof is where they meet. */
function Convergence({ trace, onReplay }: { trace: TracePoint[]; onReplay?: () => void }) {
  const W = 280, H = 56, c = convergence(trace, W, H)
  if (!c) return null
  const last = trace[trace.length - 1]
  return (
    <figure className="my-1 flex flex-col gap-1" data-testid="convergence">
      <div className="relative">
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="h-14 w-full overflow-visible" role="img"
        aria-label={`Solve after ${last[0]} s: design ${last[1] == null ? 'not found yet' : usd(last[1], 2)}, lower bound ${usd(last[2], 2)}`}>
        <path d={c.bound} fill="none" strokeWidth="1.5" vectorEffect="non-scaling-stroke" strokeLinejoin="round" className="stroke-brand" />
        {c.cost && <path d={c.cost} fill="none" strokeWidth="1.5" vectorEffect="non-scaling-stroke" className="stroke-foreground" />}
      </svg>
      {c.met && c.end.cost != null && <span className="tag-in absolute size-2 -translate-1/2 rounded-full bg-ok ring-2 ring-background" style={{ left: `${c.end.x / W * 100}%`, top: `${c.end.cost / H * 100}%` }} />}
      </div>
      <figcaption className="num flex gap-3 text-xs text-muted-foreground">
        <span className="flex items-center gap-1.5"><span className="h-0.5 w-3 rounded-full bg-foreground" />Design cost</span>
        <span className="flex items-center gap-1.5"><span className="h-0.5 w-3 rounded-full bg-brand" />Lower bound</span>
        {onReplay
          ? <Button variant="ghost" size="xs" className="-my-1 -mr-2 ml-auto text-foreground" onClick={onReplay}><PlayIcon data-icon="inline-start" />Replay</Button>
          : <span className="ml-auto">{last[0].toFixed(1)} s</span>}
      </figcaption>
    </figure>
  )
}

type ResultProps = {
  solution: Solved | null; stale: boolean; proving: boolean; trace: TracePoint[]; onReplay?: () => void; baseline?: { name: string; build: number; life: number }
  /** The design was edited by hand: there is no proof to show, only what the checker found. */
  manual?: boolean
}

export function ResultPanel({ solution, stale, proving, trace, onReplay, baseline, manual }: ResultProps) {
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
  const v = solution.verify, life = solution.objective === 'lifetime'
  const worst = solution.loads.reduce((a, b) => (headroom(b.drop_pct, b.limit_pct) > headroom(a.drop_pct, a.limit_pct) ? b : a))
  const proven = !proving && solution.gap_pct === 0
  // While the solver works, the bound and the gap are its latest, not the last finished solve's.
  // Before it has a design of its own (stale), the old design stays on screen and only the bound is news.
  const live = proving || stale, now = trace[trace.length - 1]
  const bound = live ? now?.[2] ?? null : solution.bound_usd
  const gap = !live ? solution.gap_pct : stale || bound == null ? null : Math.max(0, (solution.cost_usd - bound) / solution.cost_usd * 100)
  const sum = (f: (b: Solved['bom'][number]) => number) => solution.bom.reduce((t, b) => t + f(b), 0)
  const headline = life ? v.lifetime_usd : v.cost_usd, delta = baseline && Math.round(headline - (life ? baseline.life : baseline.build))
  return (
    <div className={cn('flex flex-col gap-5 transition-opacity duration-200', stale && 'opacity-50')} aria-busy={stale}>
      <section className="flex flex-col gap-1">
        <Heading>{life ? 'Lifetime cost' : 'Build cost'}</Heading>
        <div className="num text-3xl font-semibold tracking-tight" data-testid="headline"><Roll value={headline} /></div>
        <div className="text-muted-foreground">{life ? 'Build plus 25 years of losses, present value' : solution.tray_usd ? 'Cable, installation and new tray' : 'Cable and installation'}</div>
        {baseline && delta != null && (
          <div className="num" data-testid="delta">
            {delta === 0 ? 'Same as' : <span className="font-medium">{delta > 0 ? '+' : '−'}{usd(Math.abs(delta))}</span>} <span className="text-muted-foreground">{delta === 0 ? '' : 'vs '}{baseline.name}</span>
          </div>
        )}
        <CostBar parts={[
          { label: 'Cable', value: sum(b => b.cable_usd), tone: 'bg-foreground' },
          { label: 'Installation', value: sum(b => b.install_usd), tone: 'bg-brand' },
          ...(solution.tray_usd ? [{ label: 'New tray', value: solution.tray_usd, tone: 'bg-brand/40' }] : []),
          { label: 'Losses, 25 yr', value: v.lifetime_usd - v.cost_usd, tone: 'bg-warn' },
        ]} />
      </section>

      <section className="grid grid-cols-2 divide-y border-y *:nth-[-n+2]:border-t-0 [&>*:nth-child(odd)]:border-r [&>*:nth-child(odd)]:pr-4 [&>*:nth-child(even)]:pl-4">
        <Stat label={life ? 'Build cost' : 'Lifetime cost'} value={usd(life ? v.cost_usd : v.lifetime_usd)} sub={life ? undefined : '25 yr, present value'} />
        <Stat label="Worst voltage drop" value={`${worst.drop_pct.toFixed(2)} %`} sub={`${worst.id}, limit ${worst.limit_pct} %`} />
        <Stat label="Cable laid" value={`${solution.cable_m.toLocaleString('en-US')} m`} sub={`${solution.rows.length} runs`} />
        <Stat label="Losses at full load" value={`${(v.loss_w / 1000).toFixed(2)} kW`} />
      </section>

      {manual ? (
        <section className="flex flex-col gap-1">
          <Heading>Independent check</Heading>
          <div className="flex items-center gap-2 py-1 font-medium">
            {v.errors.length === 0 ? <CircleCheckIcon className="size-4 text-ok" /> : <TriangleAlertIcon className="size-4 text-destructive" />}
            {v.errors.length === 0 ? 'Meets every rule' : `${v.errors.length} ${v.errors.length === 1 ? 'violation' : 'violations'}`}
          </div>
          {v.errors.length > 0 && (
            <ul className="num flex flex-col gap-1 text-xs text-destructive" data-testid="violations">
              {v.errors.map(e => <li key={e}>{said(e)}</li>)}
            </ul>
          )}
        </section>
      ) : (
      <section className="flex flex-col gap-1">
        <Heading>Verification</Heading>
        <div className="flex items-center gap-2 py-1 font-medium">
          {live ? <Spinner role="presentation" aria-label={undefined} /> : proven ? <CircleCheckIcon className="size-4 text-ok" /> : <TriangleAlertIcon className="size-4 text-warn" />}
          {stale ? 'Searching for a design' : proving ? 'Proving optimality' : proven ? 'Proven optimal' : `Best found, ${solution.status.toLowerCase()}`}
        </div>
        <Convergence trace={trace} onReplay={onReplay} />
        <dl>
          <Fact k="Lower bound" v={usd(bound, 2)} />
          <Fact k="Gap to bound" v={gap == null ? '–' : `${gap.toFixed(2)} %`} />
          {solution.heuristic_cost_usd != null && <Fact k="Heuristic start" v={usd(solution.heuristic_cost_usd, 2)} />}
          <Fact k="Solve time" v={`${live ? (now?.[0] ?? 0).toFixed(1) : solution.solver_seconds} s`} />
          <Fact k="Independent check" v={v.errors.length === 0
            ? <span className="inline-flex items-center gap-1 text-ok"><CheckIcon className="size-3.5" />0 violations</span>
            : <span className="text-destructive">{v.errors.length} violations</span>} />
        </dl>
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
