import type { Floor, Solved } from '../api'
import { nearRating, RAMP, headroom, scaleOf, sizeColor, type ColorBy } from '../cables'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'

const MODES: { value: ColorBy; label: string }[] = [
  { value: 'size', label: 'Size' }, { value: 'load', label: 'Loading' }, { value: 'drop', label: 'Drop' }, { value: 'loss', label: 'Losses' },
]

/** The key to the cable colours, and the switch for what they mean. */
export function Legend({ floor, solution, colorBy, onColorBy }: { floor: Floor; solution: Solved; colorBy: ColorBy; onColorBy: (c: ColorBy) => void }) {
  const scale = scaleOf(solution.rows, solution.loads.map(l => l.limit_pct))
  const near = solution.rows.some(nearRating) || solution.loads.some(l => headroom(l.drop_pct, l.limit_pct) >= 0.9)
  const ends = colorBy === 'load' ? ['0', '100 % of rating'] : colorBy === 'drop' ? ['0', `${scale.drop} % drop`] : ['0', `${scale.loss.toFixed(1)} W/m lost`]
  return (
    <div data-chrome className="absolute bottom-3 left-3 flex max-w-[calc(100%-1.5rem)] flex-col gap-1.5 rounded-lg border bg-background p-1.5 text-xs shadow-xs sm:max-w-[62%]">
      <ToggleGroup type="single" size="sm" value={colorBy} onValueChange={v => { if (v) onColorBy(v as ColorBy) }} aria-label="Colour cables by" className="w-full">
        {MODES.map(m => <ToggleGroupItem key={m.value} value={m.value} className="h-6 flex-1 px-2 text-xs">{m.label}</ToggleGroupItem>)}
      </ToggleGroup>
      <div className="num flex min-h-5 flex-wrap items-center gap-x-3 gap-y-1 px-1 pb-0.5" aria-label="Cable colours">
        {colorBy === 'size' ? <>
          <span className="text-muted-foreground">mm²</span>
          {solution.bom.map(b => (
            <span key={b.size_mm2} className="flex items-center gap-1.5">
              <span className="h-1.5 w-4 rounded-full" style={{ background: sizeColor(b.size_mm2, floor.cables) }} />{b.size_mm2}
            </span>
          ))}
        </> : <>
          <span>{ends[0]}</span>
          <span className="h-1.5 w-28 rounded-full" style={{ background: `linear-gradient(to right, ${RAMP[colorBy].map(([p, c]) => `${c} ${p * 100}%`).join(', ')})` }} />
          <span>{ends[1]}</span>
        </>}
        {near && <span className="flex items-center gap-1.5 text-muted-foreground"><span className="size-2 rounded-full border-[1.5px] border-warn" />within 10 % of a limit</span>}
      </div>
    </div>
  )
}
