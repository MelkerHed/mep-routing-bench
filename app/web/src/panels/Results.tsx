import { BanIcon, CheckIcon, CircleCheckIcon, TriangleAlertIcon } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { Floor, Solved } from '../api'
import { edgeKey, headroom, sizeColor, usd } from '../cables'
import type { Selection } from '../Plan'
import { Fact, Heading } from './Rules'
import { Button } from '@/components/ui/button'
import { Separator } from '@/components/ui/separator'
import { Skeleton } from '@/components/ui/skeleton'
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

type ResultProps = { solution: Solved | null; stale: boolean; proving: boolean; baseline?: { name: string; build: number; life: number } }

export function ResultPanel({ solution, stale, proving, baseline }: ResultProps) {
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
  const sum = (f: (b: Solved['bom'][number]) => number) => solution.bom.reduce((t, b) => t + f(b), 0)
  const headline = life ? v.lifetime_usd : v.cost_usd, delta = baseline && Math.round(headline - (life ? baseline.life : baseline.build))
  return (
    <div className={cn('flex flex-col gap-5 transition-opacity duration-200', stale && 'opacity-50')} aria-busy={stale}>
      <section className="flex flex-col gap-1">
        <Heading>{life ? 'Lifetime cost' : 'Build cost'}</Heading>
        <div className="num text-3xl font-semibold tracking-tight" data-testid="headline"><Roll value={headline} /></div>
        <div className="text-muted-foreground">{life ? 'Build plus 25 years of losses, present value' : 'Cable and installation'}</div>
        {baseline && delta != null && (
          <div className="num" data-testid="delta">
            {delta === 0 ? 'Same as' : <span className="font-medium">{delta > 0 ? '+' : '−'}{usd(Math.abs(delta))}</span>} <span className="text-muted-foreground">{delta === 0 ? '' : 'vs '}{baseline.name}</span>
          </div>
        )}
        <CostBar parts={[
          { label: 'Cable', value: sum(b => b.cable_usd), tone: 'bg-foreground' },
          { label: 'Installation', value: sum(b => b.install_usd), tone: 'bg-brand' },
          { label: 'Losses, 25 yr', value: v.lifetime_usd - v.cost_usd, tone: 'bg-warn' },
        ]} />
      </section>

      <section className="grid grid-cols-2 gap-x-4 divide-y border-y *:nth-[-n+2]:border-t-0 [&>*:nth-child(odd)]:border-r [&>*:nth-child(even)]:pl-4">
        <Stat label={life ? 'Build cost' : 'Lifetime cost'} value={usd(life ? v.cost_usd : v.lifetime_usd)} sub={life ? undefined : '25 yr, present value'} />
        <Stat label="Worst voltage drop" value={`${worst.drop_pct.toFixed(2)} %`} sub={`${worst.id}, limit ${worst.limit_pct} %`} />
        <Stat label="Cable laid" value={`${solution.cable_m.toLocaleString('en-US')} m`} sub={`${solution.rows.length} runs`} />
        <Stat label="Losses at full load" value={`${(v.loss_w / 1000).toFixed(2)} kW`} />
      </section>

      <section className="flex flex-col gap-1">
        <Heading>Verification</Heading>
        <div className="flex items-center gap-2 py-1 font-medium">
          {proven ? <CircleCheckIcon className="size-4 text-ok" /> : <TriangleAlertIcon className="size-4 text-warn" />}
          {proving ? 'Heuristic design, proof running' : proven ? 'Proven optimal' : `Best found, ${solution.status.toLowerCase()}`}
        </div>
        <dl>
          <Fact k="Lower bound" v={usd(solution.bound_usd, 2)} />
          <Fact k="Gap to bound" v={solution.gap_pct == null ? '–' : `${solution.gap_pct.toFixed(2)} %`} />
          {solution.heuristic_cost_usd != null && <Fact k="Heuristic start" v={usd(solution.heuristic_cost_usd, 2)} />}
          <Fact k="Solve time" v={`${solution.solver_seconds} s`} />
          <Fact k="Independent check" v={v.errors.length === 0
            ? <span className="inline-flex items-center gap-1 text-ok"><CheckIcon className="size-3.5" />0 violations</span>
            : <span className="text-destructive">{v.errors.length} violations</span>} />
        </dl>
      </section>
    </div>
  )
}

type InspectorProps = {
  floor: Floor
  solution: Solved | null
  selected: Selection
  banned: Set<string>
  onToggleBan: (a: string, b: string) => void
}

export function Inspector({ floor, solution, selected, banned, onToggleBan }: InspectorProps) {
  if (!selected) return null
  if (selected.kind === 'load') {
    const l = floor.rooms[selected.id]
    if (!l) return null
    const r = solution?.loads.find(x => x.id === selected.id), feed = solution?.rows.find(x => x.to === selected.id)
    return (
      <section className="flex animate-in flex-col gap-1 duration-200 fade-in slide-in-from-bottom-1" aria-label="Selected load">
        <Separator className="mb-4" />
        <Heading>Selection</Heading>
        <div className="font-medium">{selected.id} <span className="font-normal text-muted-foreground">{l.name}</span></div>
        <dl>
          <Fact k="Demand" v={`${l.kw} kW`} />
          <Fact k="Circuit" v={l.category} />
          {r && <Fact k="Voltage drop" v={`${r.drop_pct.toFixed(2)} % of ${r.limit_pct} %`} />}
          {feed && <Fact k="Fed by" v={`${feed.ref}, ${feed.size_mm2} mm²`} />}
        </dl>
      </section>
    )
  }
  const [a, b] = selected.id.split('|')
  const row = solution?.rows.find(x => edgeKey(x.from, x.to) === selected.id)
  const len = floor.edges.find(e => edgeKey(e[0], e[1]) === selected.id)?.[2]
  const tray = floor.nodes[a]?.kind !== 'room' && floor.nodes[b]?.kind !== 'room', off = banned.has(selected.id)
  return (
    <section className="flex animate-in flex-col gap-1 duration-200 fade-in slide-in-from-bottom-1" aria-label="Selected run">
      <Separator className="mb-4" />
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
      {tray && (
        <Button variant="outline" size="sm" className="mt-2 self-start" onClick={() => onToggleBan(a, b)}>
          {off ? <CheckIcon data-icon="inline-start" /> : <BanIcon data-icon="inline-start" />}
          {off ? 'Allow this run' : 'Exclude this run'}
        </Button>
      )}
    </section>
  )
}
