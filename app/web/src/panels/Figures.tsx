// The result panel's drawings. Each shows a quantity as the thing it is: money as it is spent over the years, voltage as it
// falls along the cables, cable as copper of a thickness and a length. All of them read the same way: point, or use the arrows.
import { useMemo, useState } from 'react'
import type { BomLine, Cable, LoadResult, Row } from '../api'
import { headroom, nearRating, sizeColor, thick, usd } from '../cables'
import { apart, falls, level, payback, route, spentBy, type Cost, type Econ } from '../figures'
import { Heading } from './Rules'
import { cn } from '@/lib/utils'

/** The column down the right of the panel: a chart's value labels, and what gives a figure its meaning (a change, a limit).
 *  Every chart and every value ends on its left edge. */
const ASIDE = 'num w-16 shrink-0 text-right text-xs text-muted-foreground'

/** A value with what gives it meaning beside it. */
export function Pair({ v, d, part }: { v: React.ReactNode; d?: React.ReactNode; part?: boolean }) {
  return <span className="flex items-baseline justify-end"><span className="num" data-part={part || undefined}>{v}</span><span className={ASIDE}>{d}</span></span>
}

/** One figure on a line. `mark` is the colour it has in the drawing above it; `small` is a part of the line before it. */
export function Line({ k, v, d, mark, small, inset, part }: { k: string; v: React.ReactNode; d?: React.ReactNode; mark?: string; small?: boolean; inset?: boolean; part?: boolean }) {
  return (
    <div className={cn('flex items-baseline justify-between gap-3', small ? 'pb-1 text-xs/5' : 'py-1')}>
      <dt className={cn('relative text-muted-foreground', inset && 'pl-3.5')}>{mark && <span className={cn('absolute top-1/2 left-0 size-1.5 -translate-y-1/2 rounded-full', mark)} />}{k}</dt>
      <dd><Pair v={v} d={d} part={part} /></dd>
    </div>
  )
}

type PlotProps = {
  h: number
  /** Where it is being read, as shares of the width and height: a hairline at `line`, a dot at each of `dots`. */
  line?: number
  dots?: { x: number; y: number; tone: string }[]
  /** Values at the right, top first. They keep a line's height apart. */
  labels: { y: number; text: string; tone?: string }[]
  /** The same reading from the keyboard. */
  range: { label: string; max: number; step?: number; value: number; text: string; set: (v: number) => void }
  onPoint: (at: { x: number; y: number } | null) => void
  onPick?: () => void
  children: React.ReactNode
}

/** What every chart in the panel shares: the drawing, the marks where it is being read, its values in the column at the
 *  right, and a range input so the arrow keys read it too. */
/** Reading a drawing by pointer: a finger has no hover, so a press reads too. */
export const press = (f: (e: React.PointerEvent<HTMLDivElement>) => void) => ({ onPointerDown: f, onPointerMove: f })

export function Plot({ h, line, dots = [], labels, range, onPoint, onPick, children }: PlotProps) {
  const ys = apart(labels.map(l => l.y * h), h), unit = (v: number) => Math.max(0, Math.min(1, v))
  return (
    <div className="flex">
      <div className={cn('relative min-w-0 flex-1 rounded-sm touch-pan-y select-none has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring/50', onPick ? 'cursor-pointer' : 'cursor-crosshair')} style={{ height: h }}
        {...press(e => { const r = e.currentTarget.getBoundingClientRect(); onPoint({ x: unit((e.clientX - r.left) / r.width), y: unit((e.clientY - r.top) / r.height) }) })}
        onPointerLeave={() => onPoint(null)} onClick={onPick}>
        {children}
        {line != null && <span className="pointer-events-none absolute inset-y-0 w-px bg-border" style={{ left: `${line * 100}%` }} />}
        {dots.map((d, i) => <span key={i} className={cn('pointer-events-none absolute size-1.5 -translate-1/2 rounded-full ring-2 ring-background', d.tone)} style={{ left: `${d.x * 100}%`, top: `${d.y * 100}%` }} />)}
        <input type="range" className="sr-only" aria-label={range.label} min={0} max={range.max} step={range.step ?? 1} value={range.value} aria-valuetext={range.text}
          onChange={e => range.set(+e.target.value)} onBlur={() => onPoint(null)} onKeyDown={e => { if (e.key === 'Enter') onPick?.() }} />
      </div>
      <div className={cn('relative', ASIDE)} aria-hidden>
        {labels.map((l, i) => <span key={i} className={cn('absolute right-0 -translate-y-1/2 leading-4', l.tone)} style={{ top: ys[i] }}>{l.text}</span>)}
      </div>
    </div>
  )
}

/** The line under a chart: what its ends are. It stops where the chart does. */
export function Ends({ children }: { children: React.ReactNode }) {
  return <figcaption className="num flex items-center justify-between gap-3 py-1 pr-16 text-xs whitespace-nowrap text-muted-foreground">{children}</figcaption>
}

/** What money looks like here: the build cost paid on day one, then the losses adding up year after year, in today's
 *  money. The dashed line is the design it is compared with; where the two cross, a dearer build has paid for itself. */
export function CostCurve({ now, was, econ, lead }: { now: Cost; was?: Cost & { name: string }; econ: Econ
  /** The figure already in the panel's headline: the chart does not say it a second time. */
  lead?: number }) {
  const W = 280, H = 72, N = econ.years
  const [yr, setYr] = useState<number | null>(null)
  const top = Math.max(now.life, was?.life ?? 0) || 1
  const x = (t: number) => +(t / N * W).toFixed(1), y = (v: number) => +(H - 8 - v / top * (H - 16)).toFixed(1)
  const line = (c: Cost) => Array.from({ length: N + 1 }, (_, t) => `${t ? 'L' : 'M'}${x(t)},${y(spentBy(c, t, econ))}`).join('')
  const t = yr ?? N, a = spentBy(now, t, econ), b = was ? spentBy(was, t, econ) : null, back = was ? payback(now, was, econ) : null
  const at = (v: number, tone: string) => ({ x: x(t) / W, y: y(v) / H, tone })
  // Chrome and Edge slide the shapes to a new design; elsewhere they change at once.
  const slide = '[transition:d_.3s_ease-out] motion-reduce:transition-none'
  return (
    <figure className="mt-2 flex flex-col" data-testid="cost-curve">
      <Plot h={H} line={yr == null ? undefined : x(t) / W}
        dots={yr != null ? [at(a, 'bg-foreground'), ...(b != null ? [at(b, 'bg-muted-foreground')] : [])]
          : back != null ? [{ x: back / N, y: y(spentBy(now, back, econ)) / H, tone: 'bg-foreground' }] : []}
        labels={[...(yr == null && lead != null && Math.round(lead) === Math.round(a) ? [] : [{ v: a, text: usd(a), tone: 'font-medium text-foreground' }]), ...(b != null ? [{ v: b, text: usd(b) }] : [])].sort((p, q) => q.v - p.v).map(l => ({ ...l, y: y(l.v) / H }))}
        range={{ label: 'Year', max: N, value: t, set: setYr, text: `Year ${t}: ${usd(a)}${b != null ? `, ${was!.name} ${usd(b)}` : ''}` }}
        onPoint={p => setYr(p && Math.round(p.x * N))}>
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="block size-full overflow-visible" role="img"
          aria-label={`Cost over ${N} years: ${usd(now.build)} to build, ${usd(now.life)} with losses${was ? `. ${was.name}: ${usd(was.build)} to build, ${usd(was.life)} with losses` : ''}`}>
          <path d={`M0,${y(now.build)}H${W}V${y(0)}H0Z`} className={cn('fill-foreground/10', slide)} />
          <path d={`${line(now)}V${y(now.build)}H0Z`} className={cn('fill-warn/25', slide)} />
          {was && <path d={line(was)} fill="none" strokeWidth="1.5" strokeDasharray="1 3" strokeLinecap="round" vectorEffect="non-scaling-stroke" className={cn('stroke-muted-foreground', slide)} />}
          <path d={line(now)} fill="none" strokeWidth="1.5" strokeLinejoin="round" vectorEffect="non-scaling-stroke" className={cn('stroke-foreground', slide)} />
        </svg>
      </Plot>
      <Ends>
        <span className="flex min-w-0 items-center gap-1.5">{was && <><span className="w-3 shrink-0 border-t-2 border-dotted border-muted-foreground" /><span className="truncate">{was.name}</span></>}</span>
        <span>{yr != null ? `Year ${t}` : `${N} yr`}</span>
      </Ends>
      {back != null && <dl data-testid="payback"><Line k="Pays for itself" v={`${back.toFixed(1)} yr`} /></dl>}
    </figure>
  )
}

type DropProps = { rows: Row[]; loads: LoadResult[]; cables: Cable[]; onPick?: (id: string) => void
  /** The load selected on the plan: the drawing reads that one until another is pointed at. */
  picked?: string }

/** What a voltage drop is: the voltage falling along the cable from the board to each load. Every run is drawn from how
 *  far along and how far down it starts to where it ends, as thick as its cable, so the network hangs from the supply as
 *  the tree it is. The dashed lines are the limits. Point at a load to read it; click to find it on the plan. */
export function DropTree({ rows, loads, cables, onPick, picked }: DropProps) {
  const W = 280, H = 80
  const [i, setI] = useState<number | null>(null)
  const runs = useMemo(() => falls(rows).sort((a, b) => b.size - a.size), [rows]) // thin runs drawn over thick ones
  const ends = useMemo(() => new Map(runs.map(r => [r.to, r])), [runs])
  const byDrop = useMemo(() => loads.filter(l => ends.has(l.id)).sort((a, b) => headroom(a.drop_pct, a.limit_pct) - headroom(b.drop_pct, b.limit_pct)), [loads, ends])
  if (!byDrop.length) return null
  const limits = [...new Set(loads.map(l => l.limit_pct))].sort((a, b) => a - b)
  // The deepest drop sets the scale, so the tree fills the chart; a limit comes into view as a design nears it.
  const far = Math.max(...runs.map(r => r.x1), 1), deep = Math.max(...runs.map(r => r.y1), 0.01) * 1.15, seen = limits.filter(v => v <= deep)
  const x = (m: number) => +(m / far * W).toFixed(1), y = (pct: number) => +(6 + pct / deep * (H - 12)).toFixed(1)
  const held = i ?? byDrop.findIndex(ld => ld.id === picked), n = held < 0 ? byDrop.length - 1 : Math.min(held, byDrop.length - 1)
  const l = byDrop[n], end = ends.get(l.id)!, lit = held < 0 ? null : route(runs, l.id)
  const over = l.drop_pct > l.limit_pct + 1e-6, read = `${l.drop_pct.toFixed(2)} % of ${l.limit_pct} %`
  // The load whose end is nearest the pointer. The chart is about three times as wide as it is tall.
  const near = (p: { x: number; y: number }) => byDrop.reduce((best, ld, k) => {
    const e = ends.get(ld.id)!, d = ((x(e.x1) / W - p.x) * 3) ** 2 + (y(e.y1) / H - p.y) ** 2
    return d < best.d ? { k, d } : best
  }, { k: 0, d: Infinity }).k
  return (
    <figure className="flex flex-col gap-1" data-testid="drop-tree">
      <Heading action={<Pair v={<><span className="mr-2 text-xs text-muted-foreground">{l.id}</span><span className={cn(over && 'text-destructive')}>{l.drop_pct.toFixed(2)} %</span></>} d={`of ${l.limit_pct} %`} />}>
        {held < 0 ? 'Worst voltage drop' : 'Voltage drop'}
      </Heading>
      <div className="flex flex-col">
      <Plot h={H} dots={[{ x: x(end.x1) / W, y: y(end.y1) / H, tone: over ? 'bg-destructive' : 'bg-foreground' }]}
        labels={seen.map(v => ({ y: y(v) / H, text: `${v} %` }))}
        range={{ label: 'Load, by voltage drop', max: byDrop.length - 1, value: n, set: setI, text: `${l.id}: ${read}` }}
        onPoint={p => setI(p && near(p))} onPick={onPick && (() => onPick(l.id))}>
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="block size-full overflow-visible" role="img"
          aria-label={`Voltage along the cables, ${far.toFixed(0)} m out from the board. Worst: ${byDrop[byDrop.length - 1].id}, ${read}`}>
          {seen.map(v => <path key={v} d={`M0,${y(v)}H${W}`} strokeWidth="1" strokeDasharray="1 3" strokeLinecap="round" vectorEffect="non-scaling-stroke" className="stroke-muted-foreground" />)}
          {runs.map(r => <path key={r.to} d={`M${x(r.x0)},${y(r.y0)}L${x(r.x1)},${y(r.y1)}`} stroke={sizeColor(r.size, cables)} strokeWidth={1 + Math.sqrt(r.size) / 5} strokeLinecap="round"
            vectorEffect="non-scaling-stroke" className="transition-opacity duration-150" opacity={lit && !lit.has(r.to) ? 0.2 : 1} />)}
        </svg>
      </Plot>
      <Ends><span>Board</span><span>{far.toFixed(0)} m</span></Ends>
      </div>
    </figure>
  )
}

/** What a cable is: copper of a thickness, laid for a length. Every size in the design end to end, thickest first, each as
 *  long as its metres and as thick as its conductor: the diameter goes with the square root of the cross-section. */
export function CableLaid({ bom, cables, aside }: { bom: BomLine[]; cables: Cable[]; aside?: React.ReactNode }) {
  const [i, setI] = useState<number | null>(null)
  const sizes = useMemo(() => bom.filter(b => b.length_m > 0).sort((a, b) => b.size_mm2 - a.size_mm2), [bom])
  const total = sizes.reduce((t, s) => t + s.length_m, 0), b = i == null ? null : sizes[Math.min(i, sizes.length - 1)]
  if (!sizes.length) return null
  const under = (share: number) => { let m = share * total; const k = sizes.findIndex(s => (m -= s.length_m) <= 0); return k < 0 ? sizes.length - 1 : k }
  const say = (s: BomLine) => `${s.size_mm2} mm²: ${s.length_m.toFixed(1)} m in ${s.runs} ${s.runs === 1 ? 'run' : 'runs'}`
  return (
    <div className="flex flex-col gap-1 pb-1" data-testid="cable-laid">
      <Heading action={<Pair v={b ? <><span className="mr-2 text-xs text-muted-foreground">{b.size_mm2} mm²</span>{b.length_m.toFixed(1)} m</> : `${(+total.toFixed(1)).toLocaleString('en-US')} m`}
        d={b ? `${b.runs} ${b.runs === 1 ? 'run' : 'runs'}` : aside} />}>Cable laid</Heading>
      <div className="relative mr-16 flex h-4 cursor-crosshair items-center gap-0.5 rounded-sm touch-pan-y select-none has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring/50"
        {...press(e => { const r = e.currentTarget.getBoundingClientRect(); setI(under(Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)))) })}
        onPointerLeave={() => setI(null)}>
        {sizes.map(s => <span key={s.size_mm2} aria-hidden className={cn('min-w-0.5 rounded-xs transition-opacity duration-150', b && b !== s && 'opacity-25')}
          style={{ flex: `${s.length_m} 0 0`, height: thick(s.size_mm2), background: sizeColor(s.size_mm2, cables) }} />)}
        <input type="range" className="sr-only" aria-label="Cable size, thickest first" min={0} max={sizes.length - 1} value={i ?? 0} aria-valuetext={say(b ?? sizes[0])}
          onChange={e => setI(+e.target.value)} onBlur={() => setI(null)} />
      </div>
    </div>
  )
}

/** What loading is: how much of the copper the current takes. The conductor's cross-section, to scale with the thickest
 *  cable in the design (`top`), filled by area to the share of its rating in use. It turns amber within a tenth of the rating and red past it. */
export function Loaded({ row, cables, top }: { row: Row; cables: Cable[]; top: number }) {
  const share = row.current_a / row.rating_a, d = Math.max(14, 2 * Math.round(18 * Math.sqrt(row.size_mm2 / top)))
  return (
    <span role="img" aria-label={`Loaded to ${Math.round(share * 100)} % of its rating`} data-testid="loaded"
      className="relative shrink-0 overflow-hidden rounded-full border-[1.5px] bg-background" style={{ width: d, height: d, borderColor: sizeColor(row.size_mm2, cables) }}>
      <span className={cn('absolute inset-x-0 bottom-0 transition-[height] duration-300 ease-out', share > 1 ? 'bg-destructive' : nearRating(row) ? 'bg-warn' : 'opacity-50')}
        style={{ height: `${level(share) * 100}%`, background: nearRating(row) ? undefined : sizeColor(row.size_mm2, cables) }} />
    </span>
  )
}

/** A piece of the cable itself: its colour on the plan, at its thickness beside the other sizes. */
export function Piece({ size, cables }: { size: number; cables: Cable[] }) {
  return <span className="flex h-3.5 w-4 shrink-0 items-center"><span className="w-full rounded-xs" style={{ height: thick(size), background: sizeColor(size, cables) }} /></span>
}

// One lit still of each size's cut end, drawn by scripts/cable-stills.mjs. The cable is half the picture's height and runs off its left edge.
const STILLS = import.meta.glob<string>('../assets/cables/*.webp', { eager: true, import: 'default' })

/** The cable as it comes off the drum: its cut end, the sheath in its colour on the plan, five cores and their copper, at its
 *  thickness beside the other sizes. `top` is the thickest size shown beside it when that is not the whole catalogue, so a
 *  short list fills its room. A size with no still falls back to the plain piece. */
export function Cut({ size, cables, top }: { size: number; cables: Cable[]; top?: number }) {
  const still = STILLS[`../assets/cables/${size}.webp`], t = top ? 20 * Math.sqrt(size / top) : thick(size)
  if (!still) return <Piece size={size} cables={cables} />
  return (
    <span className={cn('relative h-5 shrink-0', top ? 'w-16' : 'w-10')}>
      {/* the shadow may fall outside the line, but no further than a 32 px row */}
      <span className="absolute inset-x-0 -inset-y-1.5 overflow-hidden">
        <img src={still} alt="" draggable={false} className="absolute top-1/2 right-0 w-full max-w-none -translate-y-1/2 object-cover object-right" style={{ height: 2 * t }} />
      </span>
    </span>
  )
}

/** What feeds a load: the cables from the board to it, end to end at their thickness, and under them the voltage falling
 *  along the way. The dashed floor is the load's limit, so the room left under the line is its headroom. */
export function Route({ runs, limit, cables, onPick }: { runs: Row[]; limit: number; cables: Cable[]; onPick?: (r: Row) => void }) {
  const [i, setI] = useState<number | null>(null)
  if (!runs.length) return null
  const W = 280, H = 28, total = runs.reduce((t, r) => t + r.length_m, 0), r = i == null ? null : runs[Math.min(i, runs.length - 1)]
  const drop = runs[runs.length - 1].drop_from_riser_pct
  const ends = runs.reduce<number[]>((xs, x) => [...xs, (xs[xs.length - 1] ?? 0) + x.length_m], [])
  const d = 'M0,1' + runs.map((x, k) => `L${(ends[k] / total * W).toFixed(1)},${(1 + Math.min(1, x.drop_from_riser_pct / limit) * (H - 2)).toFixed(1)}`).join('')
  const at = (e: React.PointerEvent | React.MouseEvent) => { const b = e.currentTarget.getBoundingClientRect(), m = (e.clientX - b.left) / b.width * total, k = ends.findIndex(x => m <= x); return k < 0 ? runs.length - 1 : k }
  const say = (x: Row) => `${x.ref}, ${x.size_mm2} mm²: ${x.length_m.toFixed(1)} m, ${x.drop_pct.toFixed(2)} % drop`
  return (
    <figure className="flex flex-col" data-testid="route">
      <div className="relative cursor-pointer rounded-sm touch-pan-y select-none has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring/50"
        {...press(e => setI(at(e)))} onPointerLeave={() => setI(null)} onClick={e => onPick?.(runs[at(e)])}>
        <div className="flex h-4 items-center gap-0.5" aria-hidden>
          {runs.map(x => <span key={x.ref} className={cn('min-w-0.5 rounded-xs transition-opacity duration-150', r && r !== x && 'opacity-25')}
            style={{ flex: `${x.length_m} 0 0`, height: thick(x.size_mm2), background: sizeColor(x.size_mm2, cables) }} />)}
        </div>
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="block h-7 w-full overflow-visible border-b border-dashed" aria-hidden>
          <path d={d} fill="none" strokeWidth="1.5" strokeLinejoin="round" vectorEffect="non-scaling-stroke" className={drop > limit ? 'stroke-destructive' : drop >= 0.9 * limit ? 'stroke-warn' : 'stroke-foreground'} />
        </svg>
        <input type="range" className="sr-only" aria-label="Run, from the board" min={0} max={runs.length - 1} value={i ?? 0} aria-valuetext={say(runs[i ?? 0])}
          onFocus={() => setI(v => v ?? 0)} onChange={e => setI(+e.target.value)} onBlur={() => setI(null)} onKeyDown={e => { if (e.key === 'Enter' && r) onPick?.(r) }} />
      </div>
      <figcaption className="num flex items-center justify-between gap-3 py-1 text-xs whitespace-nowrap text-muted-foreground">
        {r ? <><span>{r.ref} · {r.size_mm2} mm²</span><span>{r.length_m.toFixed(1)} m · {r.drop_pct.toFixed(2)} %</span></> : <><span>Board</span><span>{total.toFixed(0)} m</span></>}
      </figcaption>
    </figure>
  )
}
