import { useRef } from 'react'
import { ChevronUpIcon, MinusIcon } from 'lucide-react'
import type { Floor, Solved } from '../api'
import { nearRating, RAMP, headroom, scaleOf, sizeColor, thick, type ColorBy } from '../cables'
import { Button } from '@/components/ui/button'
import { Separator } from '@/components/ui/separator'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { cn } from '@/lib/utils'

const MODES: { value: ColorBy; label: string }[] = [
  { value: 'size', label: 'Size' }, { value: 'load', label: 'Loading' }, { value: 'drop', label: 'Drop' }, { value: 'loss', label: 'Losses' },
]

type Props = { floor: Floor; solution: Solved; colorBy: ColorBy; onColorBy: (c: ColorBy) => void; open: boolean; onOpen: (open: boolean) => void; className?: string }

/** The key to the cable colours and the switch for what they mean: a chip that opens a vertical panel above itself. */
export function Legend({ floor, solution, colorBy, onColorBy, open, onOpen, className }: Props) {
  const chip = useRef<HTMLButtonElement>(null)
  const scale = scaleOf(solution.rows, solution.loads.map(l => l.limit_pct))
  const near = solution.rows.some(nearRating) || solution.loads.some(l => headroom(l.drop_pct, l.limit_pct) >= 0.9)
  const top = colorBy === 'load' ? '100 % of rating' : colorBy === 'drop' ? `${scale.drop} % drop` : `${scale.loss.toFixed(1)} W/m lost`
  const sizes = solution.bom.map(b => sizeColor(b.size_mm2, floor.cables))
  const swatch = colorBy === 'size'
    ? `linear-gradient(to right, ${sizes.map((c, i) => `${c} ${(i / sizes.length) * 100}% ${((i + 1) / sizes.length) * 100}%`).join(', ')})`
    : `linear-gradient(to right, ${RAMP[colorBy].map(([p, c]) => `${c} ${p * 100}%`).join(', ')})`
  return (
    <div data-chrome data-fade className={cn('absolute bottom-3 left-3 z-10 text-xs', className)}>
      <div id="legend" inert={!open}
        className={cn('absolute bottom-full left-0 mb-2 flex w-44 origin-bottom-left flex-col gap-1.5 rounded-lg border bg-background p-1.5 shadow-md transition-[opacity,scale,translate] duration-200 ease-out',
          !open && 'pointer-events-none translate-y-1.5 scale-95 opacity-0')}>
        <div className="flex items-center justify-between pl-2 text-muted-foreground">
          Colour by
          <Button variant="ghost" size="icon-xs" aria-label="Minimise the key" onClick={() => { onOpen(false); chip.current?.focus() }}><MinusIcon /></Button>
        </div>
        <ToggleGroup type="single" orientation="vertical" size="sm" value={colorBy} onValueChange={v => { if (v) onColorBy(v as ColorBy) }} aria-label="Colour cables by" className="w-full flex-col items-stretch gap-0.5">
          {MODES.map(m => <ToggleGroupItem key={m.value} value={m.value} className="h-7 justify-start px-2 text-xs">{m.label}</ToggleGroupItem>)}
        </ToggleGroup>
        <Separator />
        <div className="num flex flex-col gap-1.5 px-2 pt-1 pb-1.5" aria-label="Cable colours">
          {colorBy === 'size' ? <>
            <div className="flex justify-between text-muted-foreground"><span>mm²</span><span>laid</span></div>
            {solution.bom.map(b => (
              <div key={b.size_mm2} className="flex items-center gap-2">
                <span className="flex h-3.5 w-4 items-center"><span className="w-full rounded-xs" style={{ height: thick(b.size_mm2), background: sizeColor(b.size_mm2, floor.cables) }} /></span>{b.size_mm2}
                <span className="ml-auto text-muted-foreground">{b.length_m.toFixed(0)} m</span>
              </div>
            ))}
          </> : (
            <div className="flex h-28 gap-2.5">
              <span className="w-1.5 rounded-full" style={{ background: `linear-gradient(to top, ${RAMP[colorBy].map(([p, c]) => `${c} ${p * 100}%`).join(', ')})` }} />
              <div className="flex flex-col justify-between"><span>{top}</span><span>0</span></div>
            </div>
          )}
          {near && <div className="flex items-center gap-2 pt-0.5 text-muted-foreground"><span className="mx-1 size-2 shrink-0 rounded-full border-[1.5px] border-warn" />within 10 % of a limit</div>}
        </div>
      </div>
      <Button ref={chip} variant="outline" size="sm" aria-expanded={open} aria-controls="legend" className="bg-background shadow-xs" onClick={() => onOpen(!open)}>
        <span className="h-1.5 w-5 rounded-full" style={{ background: swatch }} />
        <span className="sr-only">Key, cables coloured by </span>{MODES.find(m => m.value === colorBy)!.label}
        <ChevronUpIcon data-icon="inline-end" className={cn('transition-transform duration-200', open && 'rotate-180')} />
      </Button>
    </div>
  )
}
