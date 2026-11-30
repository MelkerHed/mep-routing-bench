import { useCallback, useEffect, useRef, useState } from 'react'
import { cn } from '@/lib/utils'

const KEY = 'cable-design:layout:v1'
/** The panels a user can resize, in pixels. */
export const PANES = {
  left: { min: 220, max: 440, start: 280 },
  right: { min: 260, max: 560, start: 320 },
  bottom: { min: 120, max: 640, start: 272 },
} as const
export type Pane = keyof typeof PANES
export type Layout = Record<Pane, number> & { legend: boolean }

export const clampPane = (p: Pane, v: unknown) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(PANES[p].max, Math.max(PANES[p].min, Math.round(v))) : PANES[p].start

function stored(): Layout {
  let v: Partial<Layout> = {}
  try { v = JSON.parse(localStorage.getItem(KEY) ?? '{}') ?? {} } catch { /* private mode or a corrupt entry: the defaults */ }
  return { left: clampPane('left', v.left), right: clampPane('right', v.right), bottom: clampPane('bottom', v.bottom), legend: v.legend === true }
}

/** Panel sizes and whether the legend is out, kept per browser. */
export function useLayout() {
  const [layout, setLayout] = useState(stored)
  useEffect(() => { try { localStorage.setItem(KEY, JSON.stringify(layout)) } catch { /* storage is a convenience */ } }, [layout])
  const set = useCallback((patch: Partial<Layout>) => setLayout(l => ({ ...l, ...patch })), [])
  return [layout, set] as const
}

// Which way the pointer moves, and whether moving that way grows the pane.
const AXIS = { left: ['x', 1], right: ['x', -1], bottom: ['y', -1] } as const

/** The edge of a panel, dragged to resize it. Arrow keys move it, Home and End go to the limits, a double click resets. */
export function Splitter({ pane, label, value, onChange, className }: { pane: Pane; label: string; value: number; onChange: (v: number) => void; className?: string }) {
  const [axis, dir] = AXIS[pane], { min, max, start } = PANES[pane]
  const from = useRef<{ at: number; value: number } | null>(null)
  const [dragging, setDragging] = useState(false)
  const set = (v: number) => onChange(clampPane(pane, v))
  const stop = () => { from.current = null; setDragging(false); delete document.documentElement.dataset.resizing }
  return (
    <div role="separator" tabIndex={0} aria-label={label} aria-orientation={axis === 'x' ? 'vertical' : 'horizontal'}
      aria-valuenow={value} aria-valuemin={min} aria-valuemax={max} data-dragging={dragging || undefined}
      className={cn('group/split absolute z-20 flex touch-none items-center justify-center outline-none max-lg:hidden',
        axis === 'x' ? 'inset-y-0 w-2.5 -translate-x-1/2 cursor-col-resize' : 'inset-x-0 h-2.5 -translate-y-1/2 cursor-row-resize', className)}
      onPointerDown={e => {
        if (e.button !== 0) return
        e.preventDefault() // no text selection while dragging
        e.currentTarget.setPointerCapture(e.pointerId); e.currentTarget.focus()
        from.current = { at: axis === 'x' ? e.clientX : e.clientY, value }
        setDragging(true); document.documentElement.dataset.resizing = axis
      }}
      onPointerMove={e => { const f = from.current; if (f) set(f.value + dir * ((axis === 'x' ? e.clientX : e.clientY) - f.at)) }}
      onPointerUp={stop} onPointerCancel={stop} onLostPointerCapture={stop}
      onDoubleClick={() => onChange(start)}
      onKeyDown={e => {
        const step = e.shiftKey ? 48 : 16, [less, more] = axis === 'x' ? ['ArrowLeft', 'ArrowRight'] : ['ArrowUp', 'ArrowDown']
        const to = e.key === more ? value + dir * step : e.key === less ? value - dir * step : e.key === 'Home' ? min : e.key === 'End' ? max : null
        if (to != null) { e.preventDefault(); set(to) }
      }}>
      <span className={cn('bg-transparent transition-colors duration-150 group-hover/split:bg-brand/50 group-focus-visible/split:bg-brand group-data-dragging/split:bg-brand', axis === 'x' ? 'h-full w-0.5' : 'h-0.5 w-full')} />
      <span className={cn('absolute rounded-full border bg-background shadow-xs transition-colors duration-150 group-hover/split:border-brand group-hover/split:bg-brand group-focus-visible/split:border-brand group-focus-visible/split:bg-brand group-data-dragging/split:border-brand group-data-dragging/split:bg-brand',
        axis === 'x' ? 'h-9 w-1.5' : 'h-1.5 w-9')} />
    </div>
  )
}
