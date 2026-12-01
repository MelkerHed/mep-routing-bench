import { RotateCcwIcon, XIcon } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import type { Floor, Objective, Rules } from '../api'
import { edgeKey, usd } from '../cables'
import { wave } from '../figures'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field'
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from '@/components/ui/input-group'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Separator } from '@/components/ui/separator'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { cn } from '@/lib/utils'

export const DEFAULT_RULES: Rules = { banned_edges: [], min_size_mm2: 0, vdrop_pct: { lighting: 3, power: 5 } }

type Props = {
  floor: Floor
  rules: Rules
  setRules: (f: (r: Rules) => Rules) => void
  objective: Objective
  setObjective: (o: Objective) => void
  onAllow: (a: string, b: string) => void
  onPick: (edge: string) => void
  onLoad?: (id: string) => void
  onDraw: (tray: [string, string]) => void
}

export function Heading({ children, action }: { children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="flex h-6 items-center justify-between">
      <h2 className="text-xs font-medium text-muted-foreground">{children}</h2>
      {action}
    </div>
  )
}

export function Fact({ k, v }: { k: string; v: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-1">
      <dt className="text-muted-foreground">{k}</dt>
      <dd className="num text-right">{v}</dd>
    </div>
  )
}

/** A percentage that only commits values the solver accepts (0.5 to 10), and says so when the text is not one. */
function Limit({ id, label, value, volts, onCommit }: { id: string; label: string; value: number; volts: number; onCommit: (v: number) => void }) {
  const [text, setText] = useState(String(value))
  useEffect(() => { setText(String(value)) }, [value])
  const n = Number(text), valid = text.trim() !== '' && n >= 0.5 && n <= 10
  return (
    <Field data-invalid={!valid || undefined}>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <InputGroup>
        <InputGroupInput id={id} name={id} autoComplete="off" type="number" inputMode="decimal" min={0.5} max={10} step={0.5} value={text} aria-invalid={!valid || undefined}
          className="num" onChange={e => { setText(e.target.value); const v = Number(e.target.value); if (e.target.value.trim() !== '' && v >= 0.5 && v <= 10) onCommit(v) }}
          onBlur={() => { if (!valid) setText(String(value)) }} />
        {/* What the percentage is in the cable: volts lost between the board and the load. */}
        <InputGroupAddon align="inline-end"><InputGroupText className="num">% · {+(value * volts / 100).toFixed(1)} V</InputGroupText></InputGroupAddon>
      </InputGroup>
    </Field>
  )
}

// The colours the three line conductors carry under IEC 60445: brown, black, grey.
const LINES: [string, number][] = [['#9aa0aa', 240], ['#1f2328', 120], ['#8a5a3c', 0]]

/** What the supply is: three voltages a third of a turn apart, in the colours of their conductors, and the first phase's
 *  current (dashed) running behind its voltage by the angle the power factor names. */
function Phases({ pf }: { pf: number }) {
  const W = 224, H = 28, lag = Math.acos(pf) * 180 / Math.PI
  return (
    <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="my-1 block h-7 w-full" role="img" data-testid="phases"
      aria-label={`Three phases a third of a turn apart; the current runs ${lag.toFixed(0)}° behind its voltage`}>
      {LINES.map(([c, at]) => <path key={at} d={wave(W, H, at)} fill="none" stroke={c} strokeWidth="1.25" vectorEffect="non-scaling-stroke" />)}
      <path d={wave(W, H, lag, 1.5, 0.6)} fill="none" stroke={LINES[2][0]} strokeWidth="1.25" strokeDasharray="2 2.5" vectorEffect="non-scaling-stroke" />
    </svg>
  )
}

/** What the load is: every circuit as a piece as wide as its kilowatts, room by room, the hungriest room first, lighting the
 *  lighter part of each. Point to read a circuit; a click finds it on the plan. */
function Demand({ floor, onLoad }: { floor: Floor; onLoad?: (id: string) => void }) {
  const [i, setI] = useState<number | null>(null)
  const rooms = useMemo(() => floor.spaces.filter(s => s.loads.length > 0)
    .map(s => ({ s, kw: s.loads.reduce((t, id) => t + floor.rooms[id].kw, 0), ids: [...s.loads].sort((a, b) => floor.rooms[b].kw - floor.rooms[a].kw) }))
    .sort((a, b) => b.kw - a.kw), [floor])
  const ids = rooms.flatMap(r => r.ids), total = Object.values(floor.rooms).reduce((t, r) => t + r.kw, 0)
  const id = i == null ? null : ids[Math.min(i, ids.length - 1)], l = id ? floor.rooms[id] : null
  const say = (k: string) => `${rooms.find(r => r.ids.includes(k))!.s.name} ${floor.rooms[k].category}`
  const under = (share: number) => { let kw = share * total; const k = ids.findIndex(x => (kw -= floor.rooms[x].kw) <= 0); return k < 0 ? ids.length - 1 : k }
  // The circuit under the pointer. A tap has no move before it, so the click reads its own place.
  const at = (e: React.PointerEvent | React.MouseEvent) => { const r = e.currentTarget.getBoundingClientRect(); return under(Math.max(0, Math.min(1, (e.clientX - r.left) / r.width))) }
  return (
    <div data-testid="demand">
      <div className="flex items-baseline justify-between gap-4 py-1">
        <span className="truncate text-muted-foreground">{id ? say(id) : 'Connected load'}</span>
        <span className="num shrink-0">{l ? l.kw : total.toFixed(1)} kW</span>
      </div>
      <div className="relative mb-1 flex h-3 cursor-pointer items-center gap-0.5 rounded-sm select-none has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring/50"
        onPointerMove={e => setI(at(e))} onPointerLeave={() => setI(null)} onClick={e => onLoad?.(ids[at(e)])}>
        {rooms.map(r => (
          <span key={r.s.id} aria-hidden className="flex h-2 min-w-px overflow-hidden rounded-xs" style={{ flex: `${r.kw} 0 0` }}>
            {r.ids.map(k => <span key={k} className={cn('transition-opacity duration-150', floor.rooms[k].category === 'lighting' ? 'bg-foreground/20' : 'bg-foreground/55', id && id !== k && 'opacity-30')} style={{ flex: `${floor.rooms[k].kw} 0 0` }} />)}
          </span>
        ))}
        <input type="range" className="sr-only" aria-label="Circuit, hungriest room first" min={0} max={ids.length - 1} value={i ?? 0}
          aria-valuetext={`${say(ids[i ?? 0])}: ${floor.rooms[ids[i ?? 0]].kw} kW`}
          onFocus={() => setI(v => v ?? 0)} onChange={e => setI(+e.target.value)} onBlur={() => setI(null)} onKeyDown={e => { if (e.key === 'Enter' && id) onLoad?.(id) }} />
      </div>
    </div>
  )
}

export function RulesPanel({ floor, rules, setRules, objective, setObjective, onAllow, onPick, onLoad, onDraw }: Props) {
  const open = Object.entries(floor.tray_options).filter(([k, o]) => o.why === null && !floor.routes[k]) // where a tray can still be drawn
  const changed = JSON.stringify(rules) !== JSON.stringify(DEFAULT_RULES)
  return (
    <div className="flex flex-col gap-5">
      <section className="flex flex-col gap-2">
        <Heading>Objective</Heading>
        <ToggleGroup type="single" variant="outline" spacing={0} value={objective} onValueChange={v => { if (v) setObjective(v as Objective) }} className="w-full" aria-label="Objective">
          <ToggleGroupItem value="build" className="flex-1">Build cost</ToggleGroupItem>
          <ToggleGroupItem value="lifetime" className="flex-1">Lifetime cost</ToggleGroupItem>
        </ToggleGroup>
      </section>

      <section className="flex flex-col gap-2">
        <Heading action={changed && (
          <Button variant="ghost" size="xs" onClick={() => setRules(() => DEFAULT_RULES)}>
            <RotateCcwIcon data-icon="inline-start" />Reset
          </Button>
        )}>Design rules</Heading>
        <FieldGroup className="gap-3">
          <div className="grid grid-cols-2 gap-3">
            <Limit id="limit-lighting" label="Lighting drop" value={rules.vdrop_pct.lighting} volts={floor.voltage_v} onCommit={v => setRules(r => ({ ...r, vdrop_pct: { ...r.vdrop_pct, lighting: v } }))} />
            <Limit id="limit-power" label="Power drop" value={rules.vdrop_pct.power} volts={floor.voltage_v} onCommit={v => setRules(r => ({ ...r, vdrop_pct: { ...r.vdrop_pct, power: v } }))} />
          </div>
          <Field>
            <FieldLabel htmlFor="min-size">Smallest cable</FieldLabel>
            <Select value={String(rules.min_size_mm2)} onValueChange={v => setRules(r => ({ ...r, min_size_mm2: Number(v) }))}>
              <SelectTrigger id="min-size" className="w-full"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  <SelectItem value="0">Any size</SelectItem>
                  {floor.cables.slice(0, 6).map(c => <SelectItem key={c.size_mm2} value={String(c.size_mm2)}>{c.size_mm2} mm²</SelectItem>)}
                </SelectGroup>
              </SelectContent>
            </Select>
          </Field>
        </FieldGroup>
      </section>

      <section className="flex flex-col gap-2">
        <Heading>Excluded tray runs</Heading>
        {rules.banned_edges.length === 0 ? (
          <p className="text-muted-foreground">Double-click a tray run on the plan.</p>
        ) : (
          <ul className="flex flex-col gap-1">
            {rules.banned_edges.map(([a, b]) => (
              <li key={edgeKey(a, b)} className="flex h-8 items-center justify-between rounded-md border bg-background pr-1 pl-2.5">
                <button type="button" className="num flex-1 text-left hover:underline" onClick={() => onPick(edgeKey(a, b))}>{a} – {b}</button>
                <Button variant="ghost" size="icon-xs" aria-label={`Allow ${a} to ${b} again`} onClick={() => onAllow(a, b)}><XIcon /></Button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {rules.pinned && rules.pinned.length > 0 && (
        <section className="flex flex-col gap-2">
          <Heading>Pinned runs</Heading>
          <ul className="flex flex-col gap-1">
            {rules.pinned.map(([a, b, size]) => (
              <li key={b} className="flex h-8 items-center justify-between rounded-md border bg-background pr-1 pl-2.5">
                <button type="button" className="num flex-1 text-left hover:underline" onClick={() => onPick(edgeKey(a, b))}>{a} → {b}{size != null && <span className="text-muted-foreground"> · {size} mm²</span>}</button>
                <Button variant="ghost" size="icon-xs" aria-label={`Unpin ${a} to ${b}`} onClick={() => setRules(r => ({ ...r, pinned: r.pinned?.filter(p => p[1] !== b) }))}><XIcon /></Button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="flex flex-col gap-2">
        <Heading>New trays</Heading>
        {rules.new_trays && rules.new_trays.length > 0 && (
          <ul className="flex flex-col gap-1">
            {rules.new_trays.map(([a, b]) => {
              const k = edgeKey(a, b), m = floor.tray_options[k]?.m ?? 0
              // Taking a tray away takes the rules that name it too, or they would name a run that is not there.
              const drop = () => setRules(r => ({ ...r, new_trays: r.new_trays?.filter(t => edgeKey(...t) !== k), banned_edges: r.banned_edges.filter(e => edgeKey(...e) !== k), pinned: r.pinned?.filter(p => edgeKey(p[0], p[1]) !== k) }))
              return (
                <li key={k} className="flex h-8 items-center justify-between rounded-md border bg-background pr-1 pl-2.5">
                  <button type="button" className="num flex-1 text-left hover:underline" onClick={() => onPick(k)}>{a} – {b}<span className="text-muted-foreground"> · {m} m · {usd(m * floor.tray_usd_m)}</span></button>
                  <Button variant="ghost" size="icon-xs" aria-label={`Remove the tray from ${a} to ${b}`} onClick={drop}><XIcon /></Button>
                </li>
              )
            })}
          </ul>
        )}
        {/* The same tray the plan's Draw tray tool draws, for a keyboard. */}
        {open.length > 0 && (
          <Select value="" onValueChange={k => onDraw(k.split('|') as [string, string])}>
            <SelectTrigger aria-label="Add a tray" className="w-full"><SelectValue placeholder="Add a tray" /></SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {open.map(([k, o]) => <SelectItem key={k} value={k}>{k.replace('|', ' – ')} · {o.m} m · {usd(o.m * floor.tray_usd_m)}</SelectItem>)}
              </SelectGroup>
            </SelectContent>
          </Select>
        )}
      </section>

      <Separator />

      <section className="flex flex-col gap-1">
        <Heading action={<Badge variant="secondary">IEC 60364-5-52</Badge>}>Design basis</Heading>
        <dl>
          <Fact k="Supply" v={`${floor.voltage_v} V, 3-phase`} />
          <Fact k="Power factor" v={floor.power_factor} />
        </dl>
        <Phases pf={floor.power_factor} />
        <Demand floor={floor} onLoad={onLoad} />
        <dl>
          <Fact k="Circuits" v={Object.keys(floor.rooms).length} />
          <Fact k="Cable sizes" v={`${floor.cables[0].size_mm2}–${floor.cables.at(-1)!.size_mm2} mm² Cu`} />
          <Fact k="Installation" v={`$${floor.install_usd_m}/m`} />
          {/* What the lifetime cost assumes: the price of a lost kilowatt-hour, the hours a year at full load, and the discounting. */}
          <Fact k="Energy" v={`$${floor.economics.energy_usd_kwh}/kWh, ${floor.economics.loss_hours_per_year.toLocaleString('en-US')} h/yr`} />
          <Fact k="Losses valued" v={`${floor.economics.years} yr at ${+(floor.economics.discount_rate * 100).toFixed(1)} %`} />
        </dl>
      </section>
    </div>
  )
}
