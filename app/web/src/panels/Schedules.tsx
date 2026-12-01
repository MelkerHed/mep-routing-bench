import { ChevronDownIcon, ChevronUpIcon, DownloadIcon } from 'lucide-react'
import { useEffect, useState } from 'react'
import { download, type BomLine, type Floor, type LoadResult, type Row, type Solved } from '../api'
import { edgeKey, headroom, measure, ramp, RAMP, scaleOf, toCsv, usd } from '../cables'
import { Splitter } from '../layout'
import type { Selection } from '../Plan'
import { Cut, Piece } from './Figures'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { cn } from '@/lib/utils'

type Tab = 'cables' | 'loads' | 'bom'
/** One column drives both the table cell and the CSV cell, so the export can never drift from the screen. */
type Col<T> = { head: string; value: (r: T) => string | number; cell?: (r: T) => React.ReactNode; text?: boolean }

function Bar({ used }: { used: number }) {
  return (
    <span className="flex h-5 items-center justify-end gap-2">
      <span className="h-1 w-10 overflow-hidden rounded-full bg-muted">
        <span className={cn('block h-full rounded-full', used > 0.9 ? 'bg-warn' : 'bg-brand')} style={{ width: `${Math.min(used, 1) * 100}%` }} />
      </span>
      <span className="w-8">{Math.round(used * 100)}</span>
    </span>
  )
}

const TITLES: Record<Tab, string> = { cables: 'Cable schedule', loads: 'Loads', bom: 'Bill of materials' }

function Sheet<T>({ cols, rows, id, kind, selected, onSelect, foot }: {
  cols: Col<T>[]; rows: T[]; id: (r: T) => string; kind?: 'arc' | 'load'
  selected: Selection; onSelect: (s: Selection) => void; foot?: (string | number)[]
}) {
  return (
    <Table className="">
      <TableHeader className="sticky top-0 bg-background shadow-[0_1px_0_var(--border)] [&_tr]:border-0">
        <TableRow className="hover:bg-transparent">
          {cols.map(c => <TableHead key={c.head} className={cn('h-8 px-3 text-xs font-medium text-muted-foreground', !c.text && 'text-right')}>{c.head}</TableHead>)}
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map(r => {
          const on = kind != null && selected?.kind === kind && selected.id === id(r)
          const pick = kind && (() => onSelect(on ? null : { kind, id: id(r) }))
          return (
            <TableRow key={id(r)} data-state={on ? 'selected' : undefined} aria-selected={kind ? on : undefined} tabIndex={kind ? 0 : undefined}
              ref={on ? el => el?.scrollIntoView({ block: 'nearest' }) : undefined}
              className={cn(kind && 'cursor-pointer outline-none focus-visible:bg-muted', on && 'bg-brand/8! shadow-[inset_2px_0_0_var(--brand)]')}
              onClick={pick} onKeyDown={pick && (e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick() } })}>
              {cols.map(c => <TableCell key={c.head} className={cn('h-8 px-3 py-0', !c.text && 'num text-right')}>{c.cell ? c.cell(r) : c.value(r)}</TableCell>)}
            </TableRow>
          )
        })}
      </TableBody>
      {foot && (
        <TableFooter className="sticky bottom-0 bg-background shadow-[0_-1px_0_var(--border)]">
          <TableRow className="hover:bg-transparent">
            {foot.map((v, i) => <TableCell key={i} className={cn('h-8 px-3 py-0 font-medium', i > 0 && 'num text-right')}>{v}</TableCell>)}
          </TableRow>
        </TableFooter>
      )}
    </Table>
  )
}

type Props = {
  floor: Floor; solution: Solved | null; busy: boolean; selected: Selection; onSelect: (s: Selection) => void
  /** Open height on a wide screen, the user's to drag; `away` folds the whole panel out of sight. */
  height: number; onHeight: (h: number) => void; away: boolean
}

export function Schedules({ floor, solution, busy, selected, onSelect, height, onHeight, away }: Props) {
  const [tab, setTab] = useState<Tab>('cables')
  const [open, setOpen] = useState(true)
  // A pick on the drawing brings its row into view, whichever sheet is open.
  useEffect(() => { if (selected?.kind === 'load') setTab('loads'); else if (selected?.kind === 'arc') setTab('cables') }, [selected])

  const swatch = (size: number) => <Piece size={size} cables={floor.cables} />
  const heat = solution ? scaleOf(solution.rows, solution.loads.map(l => l.limit_pct)) : { drop: 1, loss: 1 }
  const cables: Col<Row>[] = [
    { head: 'Ref', text: true, value: r => r.ref, cell: r => <span className="num flex h-5 items-center gap-2 font-medium">{swatch(r.size_mm2)}{r.ref}</span> },
    { head: 'From', text: true, value: r => r.from },
    { head: 'To', text: true, value: r => r.to },
    { head: 'mm²', value: r => r.size_mm2 },
    { head: 'Length m', value: r => r.length_m.toFixed(1) },
    { head: 'Current A', value: r => r.current_a.toFixed(1) },
    { head: 'Rating A', value: r => r.rating_a },
    { head: 'Loaded %', value: r => Math.round((r.current_a / r.rating_a) * 100), cell: r => <Bar used={r.current_a / r.rating_a} /> },
    { head: 'Drop %', value: r => r.drop_pct.toFixed(3) },
    { head: 'Riser %', value: r => r.drop_from_riser_pct.toFixed(3) },
    // Heat, on the ramp the plan uses for losses: how much this run sheds per metre beside the lossiest one.
    { head: 'Loss W', value: r => r.loss_w.toFixed(1), cell: r => {
      const m = Math.min(1, measure('loss', r, heat))
      return <span className="flex h-5 items-center justify-end gap-2"><span className="h-1 w-10 overflow-hidden rounded-full bg-muted"><span className="block h-full rounded-full" style={{ width: `${m * 100}%`, background: ramp(RAMP.loss, m) }} /></span><span className="w-10">{r.loss_w.toFixed(1)}</span></span>
    } },
  ]
  const loads: Col<LoadResult>[] = [
    { head: 'Load', text: true, value: r => r.id, cell: r => <span className="num font-medium">{r.id}</span> },
    { head: 'Name', text: true, value: r => r.name },
    { head: 'Circuit', text: true, value: r => r.category, cell: r => <span className="capitalize">{r.category}</span> },
    { head: 'Demand kW', value: r => r.kw },
    { head: 'Drop %', value: r => r.drop_pct.toFixed(2) },
    { head: 'Limit %', value: r => r.limit_pct },
    { head: 'Of limit %', value: r => Math.round(headroom(r.drop_pct, r.limit_pct) * 100), cell: r => <Bar used={headroom(r.drop_pct, r.limit_pct)} /> },
  ]
  const bom: Col<BomLine>[] = [
    { head: 'Size', text: true, value: r => `${r.size_mm2} mm² Cu`, cell: r => <span className="num flex h-5 items-center gap-2 font-medium"><Cut size={r.size_mm2} cables={floor.cables} top={Math.max(...s!.bom.map(b => b.size_mm2))} />{r.size_mm2} mm² Cu</span> },
    { head: 'Runs', value: r => r.runs },
    { head: 'Length m', value: r => r.length_m.toFixed(1) },
    { head: 'Cable', value: r => r.cable_usd.toFixed(2), cell: r => usd(r.cable_usd, 2) },
    { head: 'Installation', value: r => r.install_usd.toFixed(2), cell: r => usd(r.install_usd, 2) },
    { head: 'Total', value: r => (r.cable_usd + r.install_usd).toFixed(2), cell: r => usd(r.cable_usd + r.install_usd, 2) },
  ]
  const s = solution
  const byHeadroom = s ? [...s.loads].sort((a, b) => headroom(b.drop_pct, b.limit_pct) - headroom(a.drop_pct, a.limit_pct)) : []
  const sum = (f: (b: BomLine) => number) => (s ? s.bom.reduce((t, b) => t + f(b), 0) : 0)

  function exportCsv() {
    if (!s) return
    const csv = <T,>(cols: Col<T>[], rows: T[]) => toCsv(cols.map(c => c.head), rows.map(r => cols.map(c => c.value(r))))
    const text = tab === 'cables' ? csv(cables, s.rows) : tab === 'loads' ? csv(loads, byHeadroom) : csv(bom, s.bom)
    download(`${floor.id}_${tab}.csv`, text, 'text/csv')
  }

  const body = cn('min-h-0 flex-1 border-t transition-opacity duration-200 *:data-[slot=table-container]:h-full *:data-[slot=table-container]:overflow-auto', busy && s && 'opacity-50', !open && 'hidden')
  const none = busy
    ? <div className="flex flex-col gap-2 p-3" aria-busy>{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-5 w-full" />)}</div>
    : <p className="p-3 text-muted-foreground">No design to schedule.</p>
  return (
    <div data-dim className="relative shrink-0" inert={away}>
    {open && !away && <Splitter pane="bottom" label="Resize the schedules" value={height} onChange={onHeight} className="top-0" />}
    <section aria-label="Schedules" style={{ '--pane': `${height}px` } as React.CSSProperties}
      className={cn('overflow-hidden border-t bg-background transition-[height] duration-200 ease-out', away ? 'h-0 border-t-0' : open ? 'h-80 lg:h-(--pane) lg:max-h-[calc(100svh-12rem)]' : 'h-10')}>
      <Tabs value={tab} onValueChange={v => { setTab(v as Tab); setOpen(true) }} className="h-full gap-0">
        <div className="flex h-10 shrink-0 items-center justify-between gap-1 pr-1.5 pl-2">
          <TabsList variant="line" className="gap-4">
            {(Object.keys(TITLES) as Tab[]).map(t => <TabsTrigger key={t} value={t} className="h-full px-0 group-data-horizontal/tabs:after:bottom-[-7px]">{TITLES[t]}</TabsTrigger>)}
          </TabsList>
          <div className="flex items-center gap-1">
            <Button variant="ghost" size="sm" disabled={!s} onClick={exportCsv}><DownloadIcon data-icon="inline-start" /><span className="max-sm:sr-only">CSV</span></Button>
            <Button variant="ghost" size="icon-sm" aria-expanded={open} aria-label={open ? 'Collapse schedules' : 'Expand schedules'} onClick={() => setOpen(o => !o)}>
              {open ? <ChevronDownIcon /> : <ChevronUpIcon />}
            </Button>
          </div>
        </div>
        <TabsContent value="cables" className={body}>
          {s ? <Sheet cols={cables} rows={s.rows} id={r => edgeKey(r.from, r.to)} kind="arc" selected={selected} onSelect={onSelect} /> : none}
        </TabsContent>
        <TabsContent value="loads" className={body}>
          {s ? <Sheet cols={loads} rows={byHeadroom} id={r => r.id} kind="load" selected={selected} onSelect={onSelect} /> : none}
        </TabsContent>
        <TabsContent value="bom" className={body}>
          {s ? <Sheet cols={bom} rows={s.bom} id={r => String(r.size_mm2)} selected={selected} onSelect={onSelect}
            foot={[s.tray_usd ? `Total, with ${usd(s.tray_usd)} of new tray` : 'Total', sum(b => b.runs), sum(b => b.length_m).toFixed(1), usd(sum(b => b.cable_usd), 2), usd(sum(b => b.install_usd), 2), usd(s.verify.cost_usd, 2)]} /> : none}
        </TabsContent>
      </Tabs>
    </section>
    </div>
  )
}
