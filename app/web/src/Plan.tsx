import { ActivityIcon, BanIcon, EraserIcon, Grid3x3Icon, MaximizeIcon, MinusIcon, MousePointer2Icon, PlusIcon, ShieldCheckIcon, TagIcon, WaypointsIcon } from 'lucide-react'
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import type { Door, Floor, Pt, Row, Solved, Space } from './api'
import { cableColor, edgeKey, feedPath, headroom, measure, nearRating, scaleOf, strokeFor, usd, type ColorBy } from './cables'
import { Button } from '@/components/ui/button'
import { Separator } from '@/components/ui/separator'
import { Toggle } from '@/components/ui/toggle'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { Cut, Piece } from './panels/Figures'
import { cn } from '@/lib/utils'

export type Selection = { kind: 'load' | 'arc' | 'edge' | 'space' | 'board'; id: string } | null
/** The board's name on the drawing. */
export const BOARD = 'DB-L3'
/** One change by hand: a node supplied from another, a run on another size, a cable taken out so that its far end
 *  is supplied another way, or a new tray between two junctions. */
export type Change = { node: string; from: string } | { run: string; size: number } | { cut: string } | { tray: [string, string] }
/** The checker's word on a change before it is made. `refused` is set when strict placing would turn it away. */
export type Verdict = { delta: number; violations: number; refused?: string }
export type Edit = {
  /** The nodes that could supply a node instead of the one that does. */
  options: (node: string) => string[]
  /** Why a change cannot be made, in words for the person making it; null when it can. */
  why: (c: Change) => string | null
  /** Makes a change. Resolves to the reason when it was refused, else to null. */
  apply: (c: Change) => Promise<string | null>
  preview: (c: Change) => Promise<Verdict | null>
  /** Strict placing: a change that would break a rule is refused instead of flagged. */
  strict: boolean; setStrict: (on: boolean) => void
}

type Props = {
  floor: Floor
  solution: Solved | null
  colorBy: ColorBy
  banned: Set<string>
  /** Runs every design must keep, by edge key. */
  pinned?: Set<string>
  selected: Selection
  onSelect: (s: Selection) => void
  onToggleBan: (a: string, b: string) => void
  /** Set while the design is being edited by hand. */
  edit?: Edit
}

// Drawing colours. The sheet is white paper on a grey desk; ink is near-black, annotation is the brand blue.
const INK = '#17181c', WALL = '#2b2e36', MUTED = '#70757f', FAINT = '#b9bdc6', HAIR = '#dfe1e6', BLUE = '#2158d6', RED = '#d92d20', AMBER = '#d97706'
const MARGIN = { l: 4.2, r: 2.6, t: 4.2, b: 4.6 } // room for grid bubbles and dimension strings around the plate

const mm = (m: number) => (m * 1000).toLocaleString('en-US').replace(/,/g, ' ')

const LEAD = 0.62 // line spacing of a room tag, m

/** Distance from a point to a route, in metres. */
function distTo(pts: Pt[], x: number, y: number) {
  let m = Infinity
  for (let i = 1; i < pts.length; i++) {
    const [ax, ay] = pts[i - 1], dx = pts[i][0] - ax, dy = pts[i][1] - ay
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)))
    m = Math.min(m, Math.hypot(x - ax - t * dx, y - ay - t * dy))
  }
  return m
}

/** Where each room's name goes: the spot in the room furthest from every cable route, load symbol and door swing,
 *  so no design the solver can return runs a cable through a label. Long names wrap in narrow rooms. */
export function roomTags(floor: Floor) {
  const segs = Object.values(floor.routes).flatMap(pts => pts.slice(1).map((q, i) => [pts[i], q] as const))
  const points: Pt[] = [
    ...Object.keys(floor.rooms).map((id): Pt => [floor.nodes[id].x, floor.nodes[id].y]),
    ...floor.doors.map((dr): Pt => (dr.axis === 'h' ? [dr.at, dr.c] : [dr.c, dr.at])),
  ]
  const clear = (x: number, y: number) => {
    let m = Infinity
    for (const [[ax, ay], [bx, by]] of segs) {
      const dx = bx - ax, dy = by - ay, t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)))
      m = Math.min(m, Math.hypot(x - ax - t * dx, y - ay - t * dy))
    }
    for (const [px, py] of points) m = Math.min(m, Math.hypot(x - px, y - py) - 0.7)
    return m
  }
  return floor.spaces.filter(s => s.kind !== 'corridor').map(s => {
    const small = s.w < 4, size = small ? 0.42 : 0.5, name = (small ? s.id : s.name).toUpperCase()
    const width = (t: string) => t.length * size * 0.68
    let lines = [name]
    if (width(name) > s.w - 1 && name.includes(' ')) {
      const cuts = [...name.matchAll(/ /g)].map(m => m.index), cut = cuts.reduce((a, c) => (Math.abs(c - name.length / 2) < Math.abs(a - name.length / 2) ? c : a))
      lines = [name.slice(0, cut), name.slice(cut + 1)]
    }
    const hw = Math.max(...lines.map(width)) / 2, h = lines.length * LEAD + 0.45
    const top: Pt = [s.x + s.w / 2, s.y + s.d - (s.kind === 'open' ? 1.1 : 0.85) - h / 2] // the conventional place, used when it is clear
    let best = { x: top[0], y: top[1], score: -Infinity }
    for (let fy = 0; fy <= 1.001; fy += 0.125) for (let fx = 0; fx <= 1.001; fx += 0.125) {
      const x = s.x + hw + 0.5 + fx * Math.max(0, s.w - 2 * hw - 1), y = s.y + h / 2 + 0.5 + fy * Math.max(0, s.d - h - 1)
      let c = Infinity // sampled every 0.4 m or less, so a cable cannot pass between two samples
      for (let i = 0, n = Math.ceil(hw / 0.2); i <= n; i++) for (const oy of [-h / 2, 0, h / 2]) c = Math.min(c, clear(x - hw + (2 * hw * i) / n, y + oy))
      const score = Math.min(c, 0.5) - 0.004 * Math.hypot(x - top[0], y - top[1])
      if (score > best.score) best = { x, y, score }
    }
    if (s.kind === 'core') best = { ...best, x: top[0], y: top[1] } // the core is hatched and has its own fittings
    return { id: s.id, x: best.x, y: best.y, h, size, lines, area: s.area_m2.toFixed(0) }
  })
}

export function Plan({ floor, solution, colorBy, banned, pinned, selected, onSelect, onToggleBan, edit }: Props) {
  const { w, d } = floor.plate
  const host = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ w: 0, h: 0 })
  const [view, setView] = useState({ cx: w / 2, cy: d / 2, k: 0 }) // centre in sheet metres, k = pixels per metre
  const [layers, setLayers] = useState(['grid', 'tags', 'flow'])
  const [hover, setHover] = useState<string | null>(null)
  const [over, setOver] = useState<string | null>(null) // the room under the pointer
  const tip = useRef<HTMLDivElement>(null), pointer = useRef({ x: 0, y: 0 })
  /** Keeps the room card beside the pointer, inside the sheet. Written to the element directly: no render per mouse move. */
  const placeTip = useCallback((e?: { clientX: number; clientY: number }) => {
    const box = host.current, el = tip.current
    if (e && box) { const r = box.getBoundingClientRect(); pointer.current = { x: e.clientX - r.left, y: e.clientY - r.top } }
    if (!box || !el) return
    const { x, y } = pointer.current, tw = el.offsetWidth, th = el.offsetHeight
    el.style.left = `${Math.max(8, Math.min(box.clientWidth - tw - 8, x + 14))}px`
    el.style.top = `${y + 18 + th > box.clientHeight ? y - th - 10 : y + 18}px`
  }, [])
  useLayoutEffect(() => placeTip(), [over, placeTip])
  // What the last change of design dropped: those runs fade out in red while the new ones draw in, so a re-route reads as one.
  const [shown, setShown] = useState(solution)
  const [gone, setGone] = useState<{ rev: number; runs: { k: string; size: number }[] }>({ rev: 0, runs: [] })
  if (solution !== shown) {
    const now = new Set(solution?.rows.map(r => edgeKey(r.from, r.to)))
    const runs = shown && solution ? shown.rows.map(r => ({ k: edgeKey(r.from, r.to), size: r.size_mm2 })).filter(r => !now.has(r.k)) : []
    setShown(solution); setGone(g => ({ rev: g.rev + 1, runs }))
  }
  const drag = useRef<{ x: number; y: number; cx: number; cy: number } | null>(null)
  const moved = useRef(false) // a pan that ends over a cable must not select it
  const measured = useRef({ w: 0, h: 0 }) // the last size the observer saw, to tell a fitted view from a zoomed one
  // Editing by hand. A node is dragged onto another run to be supplied from there; a size is dragged from the palette onto a cable.
  const [tool, setTool] = useState<'move' | 'tray' | 'erase'>('move')
  if (!edit && tool !== 'move') setTool('move')
  const [grab, setGrab] = useState<{ v: string; tray: boolean; opts: { u: string; why: string | null }[] } | null>(null)
  const [aim, setAim] = useState<string | null>(null) // the supply the drag would take if released now
  const [held, setHeld] = useState(false) // a node is off its place and in the hand
  const [nope, setNope] = useState<{ why: string; n: number } | null>(null) // the last drop that was refused, and why
  const [carry, setCarry] = useState<{ size: number; on: boolean } | null>(null)
  const press = useRef({ x: 0, y: 0, size: 0 }), band = useRef<SVGLineElement>(null), ghost = useRef<HTMLDivElement>(null)
  // What letting go now would do, and the checker's word on it once it has answered.
  const want = useMemo<Change | null>(() => (
    grab && aim ? (grab.tray ? { tray: [grab.v, aim] } : { node: grab.v, from: aim })
    : carry?.on && hover ? { run: hover, size: carry.size }
    : tool === 'erase' && hover && solution?.rows.some(r => edgeKey(r.from, r.to) === hover) ? { cut: hover } : null
  ), [grab, aim, carry, hover, tool, solution])
  const [seen, setSeen] = useState<(Verdict & { of: Change }) | null>(null)
  const no = want && edit ? edit.why(want) : null // a place that cannot take it says so before the drop
  useEffect(() => {
    if (!want || !edit || 'tray' in want || edit.why(want)) return // a tray has a price, not a verdict
    let live = true
    edit.preview(want).then(r => { if (live) setSeen(r && { of: want, ...r }) }, () => {}) // a failed preview says nothing; the drop reports it
    return () => { live = false }
  }, [want, edit])
  const verdict = want && seen?.of === want ? seen : null
  const refused = no ?? verdict?.refused ?? null
  const span = want && 'tray' in want && !no ? floor.tray_options[edgeKey(...want.tray)] : null // the tray the drag would draw
  const hand = useRef({ x: 0, y: 0 })
  /** Keeps the tag by the hand and inside the sheet, whatever it has come to say. */
  const settle = () => {
    const g = ghost.current, box = host.current
    if (g && box) g.style.translate = `${Math.max(8, Math.min(box.clientWidth - g.offsetWidth - 8, hand.current.x - 30))}px ${Math.max(8, hand.current.y - 36)}px`
  }
  useLayoutEffect(settle)
  const follow = (e: { clientX: number; clientY: number }) => {
    const box = host.current!.getBoundingClientRect(), x = e.clientX - box.left, y = e.clientY - box.top
    hand.current = { x, y }; settle()
    host.current!.style.setProperty('--px', `${x}px`); host.current!.style.setProperty('--py', `${y}px`) // the spotlight
  }
  useEffect(() => {
    if (!nope) return
    const t = setTimeout(() => setNope(null), 2400)
    return () => clearTimeout(t)
  }, [nope])
  /** Lets go of a change where the pointer is. A refusal stays there for a moment, in red; without a pointer it is a toast. */
  const place = (c: Change, at?: { clientX: number; clientY: number }) => {
    const say = (why: string | null) => { if (!why) return; if (at) { follow(at); setNope(p => ({ why, n: (p?.n ?? 0) + 1 })) } else toast(why) }
    const why = edit!.why(c)
    if (why) say(why)
    else void edit!.apply(c).then(say)
  }
  // While something is in the hand the rest of the app steps back (index.css, [data-holding]).
  const holding = held || !!carry?.on
  useEffect(() => {
    const el = document.documentElement
    if (holding) el.dataset.holding = ''
    else delete el.dataset.holding
    return () => { delete el.dataset.holding }
  }, [holding])

  const Y = (y: number) => d - y // sheet y grows down, north is up
  const fitK = useCallback((s: { w: number; h: number }) =>
    Math.min(s.w / (w + MARGIN.l + MARGIN.r), s.h / (d + MARGIN.t + MARGIN.b)), [w, d])
  const fit = useCallback((s = size) => {
    setView({ cx: (w + MARGIN.r - MARGIN.l) / 2, cy: (d + MARGIN.b - MARGIN.t) / 2, k: fitK(s) })
  }, [size, w, d, fitK])

  useLayoutEffect(() => {
    const el = host.current!
    const ro = new ResizeObserver(() => {
      const r = el.getBoundingClientRect(), prev = measured.current, next = { w: r.width, h: r.height }
      measured.current = next
      setSize(next)
      // Keep "fit" fitted through a resize; leave a view the user zoomed alone.
      setView(v => (v.k === 0 || Math.abs(v.k - fitK(prev)) < 1e-6
        ? { cx: (w + MARGIN.r - MARGIN.l) / 2, cy: (d + MARGIN.b - MARGIN.t) / 2, k: fitK(next) } : v))
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [w, d, fitK])

  const zoom = useCallback((factor: number, at?: { x: number; y: number }) => {
    setView(v => {
      const k = Math.min(fitK(size) * 12, Math.max(fitK(size) * 0.6, v.k * factor))
      if (!at) return { ...v, k }
      // keep the sheet point under the cursor where it is
      const wx = v.cx + (at.x - size.w / 2) / v.k, wy = v.cy + (at.y - size.h / 2) / v.k
      return { cx: wx - (at.x - size.w / 2) / k, cy: wy - (at.y - size.h / 2) / k, k }
    })
  }, [fitK, size])

  useEffect(() => {
    const el = host.current!
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const r = el.getBoundingClientRect()
      zoom(Math.exp(-e.deltaY * 0.0015), { x: e.clientX - r.left, y: e.clientY - r.top })
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [zoom])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input, select, textarea, [role=combobox]')) return
      if (e.key === 'f' || e.key === 'F') fit()
      else if (e.key === '+' || e.key === '=') zoom(1.25)
      else if (e.key === '-') zoom(0.8)
      else if (e.key === 'Escape') onSelect(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [fit, zoom, onSelect])

  // A tray taken away takes its cable off the drawing at once; the design solved without it follows.
  const rows = useMemo(() => solution?.rows.filter(r => floor.routes[edgeKey(r.from, r.to)]), [solution, floor])
  const used = useMemo(() => new Map((rows ?? []).map(r => [edgeKey(r.from, r.to), r])), [rows])
  const feedOf = useMemo(() => new Map((rows ?? []).map(r => [r.to, edgeKey(r.from, r.to)])), [rows]) // node -> the run into it
  const tags = useMemo(() => roomTags(floor), [floor])
  const depth = useMemo(() => new Map((rows ?? []).map(r => [edgeKey(r.from, r.to), feedPath(rows ?? [], r.to).size - 1])), [rows]) // runs between it and the riser
  const loadRes = useMemo(() => new Map((solution?.loads ?? []).map(l => [l.id, l])), [solution])
  const scale = useMemo(() => scaleOf(rows ?? [], (solution?.loads ?? []).map(l => l.limit_pct)), [rows, solution])
  const peak = useMemo(() => Math.max(1, ...(rows ?? []).map(r => r.current_a)), [rows])
  const tint = (r: Row) => cableColor(colorBy, r, floor.cables, scale)
  // Only a node with somewhere else to be supplied from gets a handle.
  const movable = useMemo(() => (edit && rows ? rows.map(r => r.to).filter(v => edit.options(v).length > 0) : []), [edit, rows])
  const picked = !rows || !selected ? undefined : selected.kind === 'arc' ? used.get(selected.id) : selected.kind === 'load' ? rows.find(r => r.to === selected.id) : undefined
  const focus = useMemo(() => {
    if (rows && held && grab) return feedPath(rows, grab.v) // in the hand: only its own way back to the riser stays lit
    if (!rows || !selected) return null
    if (selected.kind === 'load') return feedPath(rows, selected.id)
    if (selected.kind === 'space') return new Set((floor.spaces.find(s => s.id === selected.id)?.loads ?? []).flatMap(l => [...feedPath(rows, l)]))
    const row = used.get(selected.id)
    return row ? feedPath(rows, row.to) : null
  }, [rows, selected, used, floor, held, grab])

  const vb = { x: view.cx - size.w / 2 / (view.k || 1), y: view.cy - size.h / 2 / (view.k || 1), w: size.w / (view.k || 1), h: size.h / (view.k || 1) }
  const room = over ? floor.spaces.find(x => x.id === over) : undefined
  const screen = (x: number, y: number) => ({ x: (x - vb.x) * view.k, y: (Y(y) - vb.y) * view.k })
  const line = (pts: Pt[]) => pts.map(([x, y]) => `${x},${Y(y)}`).join(' ')
  const mid = (pts: Pt[]): Pt => {
    // midpoint by length along the polyline
    const seg = pts.slice(1).map((p, i) => Math.hypot(p[0] - pts[i][0], p[1] - pts[i][1]))
    let half = seg.reduce((a, b) => a + b, 0) / 2
    for (let i = 0; i < seg.length; i++) {
      if (half <= seg[i]) { const t = seg[i] ? half / seg[i] : 0; return [pts[i][0] + (pts[i + 1][0] - pts[i][0]) * t, pts[i][1] + (pts[i + 1][1] - pts[i][1]) * t] }
      half -= seg[i]
    }
    return pts[0]
  }
  const isTray = (a: string, b: string) => floor.nodes[a].kind !== 'room' && floor.nodes[b].kind !== 'room'

  const far = (e: { clientX: number; clientY: number }) => Math.hypot(e.clientX - press.current.x, e.clientY - press.current.y) > 4
  /** Pointer handlers that let a node be dragged onto another supply. The nearest candidate run within reach is the aim. */
  const dragNode = (id: string, tray = false) => ({
    onPointerDown: (e: React.PointerEvent<SVGElement>) => {
      if (e.button !== 0) return
      e.stopPropagation(); e.currentTarget.setPointerCapture(e.pointerId)
      moved.current = false; press.current = { x: e.clientX, y: e.clientY, size: 0 }
      // Every tray node beside it is a place to try: the ones that cannot supply it say why.
      const now = rows?.find(r => r.to === id)?.from
      const opts = tray
        // Drawing a tray: the junction straight across is the place to try, and says why when it cannot be one.
        ? Object.keys(floor.tray_options).flatMap(k => { const [p, q] = k.split('|'), u = p === id ? q : q === id ? p : null; return u && !floor.routes[k] ? [{ u, why: edit!.why({ tray: [id, u] }) }] : [] })
        : floor.edges.flatMap(([a, b]) => { const u = a === id ? b : b === id ? a : null; return u && u !== now && floor.nodes[u].kind !== 'room' ? [{ u, why: edit!.why({ node: id, from: u }) }] : [] })
      setGrab({ v: id, tray, opts }); setAim(null); setNope(null)
    },
    onPointerMove: (e: React.PointerEvent<SVGElement>) => {
      if (grab?.v !== id || !(moved.current ||= far(e))) return
      if (!held) setHeld(true)
      const box = host.current!.getBoundingClientRect(), x = vb.x + (e.clientX - box.left) / view.k, y = d - (vb.y + (e.clientY - box.top) / view.k)
      let best: string | null = null, least = Infinity
      if (tray) for (const [u, n] of Object.entries(floor.nodes)) { // any junction can be aimed at; the ones that cannot take a tray say why
        const off = Math.hypot(x - n.x, y - n.y)
        if (u !== id && n.kind === 'waypoint' && off < 1.6 && off < least) { best = u; least = off }
      } else if (Math.hypot(x - floor.nodes[id].x, y - floor.nodes[id].y) > 0.8) for (const { u } of grab.opts) {
        const off = distTo(floor.routes[edgeKey(u, id)], x, y), score = off + 0.2 * Math.hypot(x - floor.nodes[u].x, y - floor.nodes[u].y)
        if (off < 2.5 && score < least) { best = u; least = score }
      }
      // The line to the pointer snaps onto the supply it would take.
      const b = band.current, to = best ? floor.nodes[best] : { x, y }
      if (b) { b.setAttribute('x2', String(to.x)); b.setAttribute('y2', String(Y(to.y))); b.setAttribute('opacity', '1') }
      follow(e); setAim(best)
    },
    onPointerUp: (e: React.PointerEvent<SVGElement>) => { if (grab?.v === id && aim && moved.current) place(tray ? { tray: [id, aim] } : { node: id, from: aim }, e); setGrab(null); setAim(null); setHeld(false) },
    onPointerCancel: () => { setGrab(null); setAim(null); setHeld(false) },
  })
  /** The run under the pointer, with or without cable: a size held over a bare tray is told so. */
  const runAt = (e: { clientX: number; clientY: number }) => document.elementFromPoint(e.clientX, e.clientY)?.closest('[data-edge]')?.getAttribute('data-edge') ?? null

  // Callout for the selection: what it is and the two numbers an engineer checks first.
  let callout: { x: number; y: number; title: string; line: string } | null = null
  if (selected?.kind === 'load' && floor.rooms[selected.id]) {
    const n = floor.nodes[selected.id], l = floor.rooms[selected.id], r = loadRes.get(selected.id)
    callout = { ...screen(n.x, n.y), title: `${selected.id} · ${l.kw} kW`, line: r ? `${r.drop_pct.toFixed(2)} % drop of ${r.limit_pct} % allowed` : l.name }
  } else if (selected && floor.routes[selected.id]) {
    const [x, y] = mid(floor.routes[selected.id]), row = used.get(selected.id)
    callout = {
      ...screen(x, y),
      title: row ? `${row.ref} · ${row.size_mm2} mm²` : selected.id.replace('|', ' – '),
      line: row ? `${row.current_a.toFixed(1)} A of ${row.rating_a} A · ${row.drop_pct.toFixed(2)} % drop` : banned.has(selected.id) ? 'Excluded from routing'
        : floor.tray_options[selected.id] ? `New tray · ${usd(floor.tray_options[selected.id].m * floor.tray_usd_m)} when used` : 'Tray without cable',
    }
  }

  // Scale bar: a round number of metres that lands between 64 and 150 px.
  const bar = [1, 2, 5, 10, 20].find(m => m * view.k >= 64) ?? 20

  return (
    <div
      ref={host}
      className="relative size-full touch-none overflow-hidden bg-canvas select-none"
      onPointerDown={e => {
        if (e.button !== 0 || (e.target as HTMLElement).closest('[data-chrome]')) return
        moved.current = false
        drag.current = { x: e.clientX, y: e.clientY, cx: view.cx, cy: view.cy }
      }}
      onPointerMove={e => {
        const g = drag.current
        if (!g) return
        if (Math.hypot(e.clientX - g.x, e.clientY - g.y) > 4) moved.current = true
        if (moved.current) setView(v => ({ ...v, cx: g.cx - (e.clientX - g.x) / v.k, cy: g.cy - (e.clientY - g.y) / v.k }))
      }}
      onPointerUp={() => { drag.current = null }}
      onPointerLeave={() => { drag.current = null }}
      onClick={e => { if (!moved.current && !(e.target as HTMLElement).closest('[data-chrome], [data-pick]')) onSelect(null) }}
    >
      {view.k > 0 && (
        <svg
          role="img"
          aria-label={`Power and lighting layout of ${floor.name}: ${used.size} cable runs to ${Object.keys(floor.rooms).length} loads`}
          className={`plan-sheet size-full ${drag.current && moved.current ? 'cursor-grabbing' : 'cursor-default'}`}
          viewBox={`${vb.x} ${vb.y} ${vb.w} ${vb.h}`}
          style={{ fontFamily: 'inherit' }}
        >
          <defs>
            <pattern id="desk" width="1" height="1" patternUnits="userSpaceOnUse">
              <circle cx="0.5" cy="0.5" r="0.035" fill="#c9ccd4" />
            </pattern>
            <pattern id="core" width="0.5" height="0.5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
              <line x1="0" y1="0" x2="0" y2="0.5" stroke={HAIR} strokeWidth="0.06" />
            </pattern>
            <filter id="heat" x="-10%" y="-10%" width="120%" height="120%"><feGaussianBlur stdDeviation="0.4" /></filter>
          </defs>
          <rect x={vb.x} y={vb.y} width={vb.w} height={vb.h} fill="url(#desk)" />
          <rect x={0} y={0} width={w} height={d} fill="#ffffff" />

          {/* floor finishes: corridor tint, core hatch, open-plan zone boundaries */}
          {floor.spaces.map(s => (
            <rect key={s.id} x={s.x} y={Y(s.y + s.d)} width={s.w} height={s.d}
              fill={s.kind === 'corridor' ? '#f6f7f9' : s.kind === 'core' ? 'url(#core)' : 'none'}
              stroke={s.kind === 'open' ? FAINT : 'none'} strokeWidth={0.04} strokeDasharray="0.3 0.3" />
          ))}

          {/* rooms with a load respond: a tint under the pointer, an outline when picked */}
          {floor.spaces.filter(s => s.loads.length > 0).map(s => {
            const sel = selected?.kind === 'space' && selected.id === s.id
            return (
              <rect key={s.id} data-space={s.id} data-pick x={s.x} y={Y(s.y + s.d)} width={s.w} height={s.d} className="cursor-pointer"
                fill={BLUE} fillOpacity={sel ? 0.07 : over === s.id ? 0.04 : 0} stroke={sel ? BLUE : 'none'} strokeWidth={0.08}
                style={{ transition: 'fill-opacity 120ms ease' }}
                onPointerEnter={e => { placeTip(e); setOver(s.id) }} onPointerMove={placeTip} onPointerLeave={() => setOver(o => (o === s.id ? null : o))}
                onClick={e => { e.stopPropagation(); if (!moved.current) onSelect(sel ? null : { kind: 'space', id: s.id }) }} />
            )
          })}

          {/* structural grid, extended past the facade to its bubbles */}
          {layers.includes('grid') && (
            <g>
              {floor.grid.x.map((gx, i) => (
                <g key={`x${gx}`}>
                  <line x1={gx} y1={-2.2} x2={gx} y2={d + 0.8} stroke="#9db8ea" strokeWidth={0.035} strokeDasharray="0.9 0.18 0.12 0.18" />
                  <circle cx={gx} cy={-2.9} r={0.7} fill="#fff" stroke={BLUE} strokeWidth={0.05} />
                  <text x={gx} y={-2.9} fontSize={0.62} textAnchor="middle" dominantBaseline="central" fill={BLUE} style={{ fontWeight: 600 }}>{i + 1}</text>
                </g>
              ))}
              {floor.grid.y.map((gy, i) => (
                <g key={`y${gy}`}>
                  <line x1={-2.2} y1={Y(gy)} x2={w + 0.8} y2={Y(gy)} stroke="#9db8ea" strokeWidth={0.035} strokeDasharray="0.9 0.18 0.12 0.18" />
                  <circle cx={-2.9} cy={Y(gy)} r={0.7} fill="#fff" stroke={BLUE} strokeWidth={0.05} />
                  <text x={-2.9} y={Y(gy)} fontSize={0.62} textAnchor="middle" dominantBaseline="central" fill={BLUE} style={{ fontWeight: 600 }}>{String.fromCharCode(65 + i)}</text>
                </g>
              ))}
            </g>
          )}

          {/* a tray drawn by hand keeps a blue edge */}
          {Object.keys(floor.tray_options).filter(k => floor.routes[k]).map(k => (
            <polyline key={k} data-new-tray={k} className="tag-in" points={line(floor.routes[k])} fill="none" stroke={BLUE} strokeOpacity={0.7} strokeWidth={0.58} />
          ))}
          {/* cable tray: two rails and rungs, the way a ladder tray is drawn on a layout */}
          {floor.trays.map((pts, i) => (
            <g key={i}>
              <polyline points={line(pts)} fill="none" stroke="#c4c8d0" strokeWidth={0.42} strokeLinejoin="miter" />
              <polyline points={line(pts)} fill="none" stroke="#f1f2f5" strokeWidth={0.34} strokeLinejoin="miter" />
              <polyline points={line(pts)} fill="none" stroke="#d3d6dd" strokeWidth={0.34} strokeDasharray="0.03 0.37" />
            </g>
          ))}

          {/* walls, cut solid; doors with their swing */}
          {floor.walls.map((wl, i) => (
            <rect key={i} x={Math.min(wl.x1, wl.x2) - wl.t / 2} y={Y(Math.max(wl.y1, wl.y2)) - wl.t / 2}
              width={Math.abs(wl.x2 - wl.x1) + wl.t} height={Math.abs(wl.y2 - wl.y1) + wl.t} fill={wl.kind === 'facade' ? INK : WALL} />
          ))}
          {floor.grid.x.flatMap(gx => floor.grid.y.map(gy => (
            <rect key={`${gx}-${gy}`} x={gx - 0.22} y={Y(gy) - 0.22} width={0.44} height={0.44} fill={INK} />
          )))}
          {floor.doors.filter(dr => dr.leaf).map(dr => <DoorSwing key={dr.room} door={dr} Y={Y} />)}
          {floor.spaces.filter(s => s.id === 'LFT' || s.id === 'STR').map(s => <CoreFitting key={s.id} s={s} Y={Y} />)}

          {/* room names */}
          {tags.map(t => (
            <text key={t.id} x={t.x} y={Y(t.y) - t.h / 2 + t.size * 0.82} textAnchor="middle" fill={INK} stroke="#fff" strokeWidth={0.16} strokeLinejoin="round"
              style={{ pointerEvents: 'none', paintOrder: 'stroke' }}>
              {t.lines.map((l, i) => <tspan key={l} x={t.x} dy={i ? LEAD : 0} fontSize={t.size} style={{ fontWeight: 600, letterSpacing: '0.04em' }}>{l}</tspan>)}
              <tspan x={t.x} dy={LEAD} fontSize={0.38} fill={MUTED}>{t.area} m²</tspan>
            </text>
          ))}

          {/* Losses are heat: coloured by losses, each run glows as wide and as strong as the watts it sheds per metre. */}
          {colorBy === 'loss' && (
            <g data-heat filter="url(#heat)" className="tag-in">
              {[...used].map(([k, row]) => {
                const m = Math.min(1, measure('loss', row, scale))
                return m > 0.08 && <polyline key={k} points={line(floor.routes[k])} fill="none" stroke={tint(row)} strokeOpacity={0.2 + 0.5 * m}
                  strokeWidth={strokeFor(row.size_mm2) + 0.3 + 1.1 * m} strokeLinecap="round" strokeLinejoin="round" />
              })}
            </g>
          )}
          {/* cables on their real route, white-cased so crossings stay readable */}
          {floor.edges.map(([a, b]) => {
            const k = edgeKey(a, b), row = used.get(k), pts = floor.routes[k]
            if (!row) {
              if (!banned.has(k)) return null
              const [mx, my] = mid(pts)
              return (
                <g key={k}>
                  <polyline points={line(pts)} fill="none" stroke={RED} strokeWidth={0.12} strokeDasharray="0.35 0.25" />
                  <circle cx={mx} cy={Y(my)} r={0.42} fill="#fff" stroke={RED} strokeWidth={0.08} />
                  <line x1={mx - 0.28} y1={Y(my) + 0.28} x2={mx + 0.28} y2={Y(my) - 0.28} stroke={RED} strokeWidth={0.08} />
                </g>
              )
            }
            const sw = strokeFor(row.size_mm2), on = !focus || focus.has(k), sel = selected?.id === k || (focus?.has(k) ?? false)
            // Drawn from the supply end, each run starting as the one feeding it lands: the design grows out of the riser.
            const from = floor.nodes[row.from], [x0, y0] = pts[0], [x1, y1] = pts[pts.length - 1]
            const run = line(Math.hypot(x0 - from.x, y0 - from.y) <= Math.hypot(x1 - from.x, y1 - from.y) ? pts : [...pts].reverse())
            const draw = { className: 'cable-draw', pathLength: 1, style: { animationDelay: `${(depth.get(k) ?? 0) * 70}ms` } }
            return (
              <g key={`${k}:${row.from}:${row.size_mm2}`} opacity={on ? 1 : 0.18} style={{ transition: 'opacity 160ms ease' }}>
                {sel && <polyline points={run} fill="none" stroke={BLUE} strokeOpacity={0.22} strokeWidth={sw + 0.34} strokeLinejoin="round" strokeLinecap="round" />}
                <polyline points={run} fill="none" stroke="#fff" strokeWidth={sw + 0.1} strokeLinejoin="round" strokeLinecap="round" {...draw} />
                <polyline points={run} fill="none" stroke={tint(row)} strokeWidth={sw} strokeLinejoin="round" strokeLinecap="round" {...draw} style={{ ...draw.style, transition: 'stroke 300ms ease' }} />
                {layers.includes('flow') && (
                  <polyline points={run} className="cable-flow" fill="none" stroke="#fff" strokeOpacity={0.85} strokeWidth={sw * 0.42} strokeLinecap="round" strokeLinejoin="round"
                    style={{ animationDuration: `${(2.6 - 1.9 * (row.current_a / peak)).toFixed(2)}s, 300ms`, animationDelay: `0s, ${(depth.get(k) ?? 0) * 70 + 350}ms` }} />
                )}
              </g>
            )
          })}
          {gone.runs.map(r => floor.routes[r.k] && (
            <polyline key={`${gone.rev}:${r.k}`} data-gone={r.k} className="cable-gone" points={line(floor.routes[r.k])} fill="none" stroke={RED}
              strokeWidth={strokeFor(r.size)} strokeDasharray="0.3 0.22" strokeLinejoin="round" style={{ pointerEvents: 'none' }} />
          ))}
          {hover && floor.routes[hover] && (
            <polyline points={line(floor.routes[hover])} fill="none" stroke={want && 'cut' in want ? RED : BLUE} strokeOpacity={0.35} strokeWidth={0.5} strokeLinecap="round" strokeLinejoin="round" style={{ pointerEvents: 'none' }} />
          )}

          {/* size tags on tray runs */}
          {layers.includes('tags') && [...used.values()].filter(r => isTray(r.from, r.to) && r.length_m >= 4).map(r => {
            const k = edgeKey(r.from, r.to), [mx, my] = mid(floor.routes[k]), label = String(r.size_mm2), tw = 0.5 + label.length * 0.3
            return (
              <g key={`${k}:${r.size_mm2}`} className="tag-in" opacity={!focus || focus.has(k) ? 1 : 0.18} style={{ pointerEvents: 'none', transition: 'opacity 160ms ease', animationDelay: `${(depth.get(k) ?? 0) * 70 + 250}ms` }}>
                <rect x={mx - tw / 2} y={Y(my) - 0.36} width={tw} height={0.72} rx={0.18} fill="#fff" stroke={tint(r)} strokeWidth={0.05} />
                <text x={mx} y={Y(my)} fontSize={0.44} textAnchor="middle" dominantBaseline="central" fill={INK} style={{ fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>{label}</text>
              </g>
            )
          })}

          {/* a padlock on each run the user pinned */}
          {pinned && [...used.values()].filter(r => pinned.has(edgeKey(r.from, r.to))).map(r => {
            const k = edgeKey(r.from, r.to), [mx, my] = mid(floor.routes[k]), x = mx + 0.62, y = Y(my) - 0.62
            return (
              <g key={k} data-pin={k} className="tag-in" opacity={!focus || focus.has(k) ? 1 : 0.18} style={{ pointerEvents: 'none' }}>
                <circle cx={x} cy={y} r={0.44} fill={INK} stroke="#fff" strokeWidth={0.07} />
                <rect x={x - 0.18} y={y - 0.04} width={0.36} height={0.26} rx={0.05} fill="#fff" />
                <path d={`M ${x - 0.1} ${y - 0.04} v -0.09 a 0.1 0.1 0 0 1 0.2 0 v 0.09`} fill="none" stroke="#fff" strokeWidth={0.06} />
              </g>
            )
          })}

          {/* anything within 10 % of a limit keeps a ring going, whatever the colours show */}
          {[...used.values()].filter(nearRating).map(r => {
            const k = edgeKey(r.from, r.to), [mx, my] = mid(floor.routes[k])
            return <circle key={k} data-near={k} className="pulse" cx={mx} cy={Y(my)} r={0.75} fill="none" stroke={r.current_a > r.rating_a ? RED : AMBER} strokeWidth={0.09} opacity={!focus || focus.has(k) ? 1 : 0.18} style={{ pointerEvents: 'none' }} />
          })}

          {/* terminals: a board for power, a luminaire circuit for lighting */}
          {Object.entries(floor.rooms).map(([id, l]) => {
            const n = floor.nodes[id], r = loadRes.get(id), h = r ? headroom(r.drop_pct, r.limit_pct) : 0
            const tone = h > 1 ? RED : h > 0.8 ? AMBER : INK
            const sel = selected?.kind === 'load' && selected.id === id, x = n.x, y = Y(n.y)
            const on = !focus || sel || focus.has(feedOf.get(id) ?? '')
            return (
              <g key={id} data-load={id} data-pick className="cursor-pointer" opacity={on ? 1 : 0.3} style={{ transition: 'opacity 160ms ease' }}
                onClick={e => { e.stopPropagation(); if (!moved.current) onSelect({ kind: 'load', id }) }}>
                <circle cx={x} cy={y} r={0.9} fill="transparent" />
                {sel && <circle cx={x} cy={y} r={0.72} fill={BLUE} fillOpacity={0.14} stroke={BLUE} strokeWidth={0.06} />}
                {h >= 0.9 && <circle className="pulse" cx={x} cy={y} r={0.75} fill="none" stroke={h > 1 ? RED : AMBER} strokeWidth={0.09} />}
                {l.category === 'power' ? (
                  <g>
                    <rect x={x - 0.4} y={y - 0.26} width={0.8} height={0.52} fill="#fff" stroke={tone} strokeWidth={0.08} />
                    <path d={`M${x - 0.4} ${y + 0.26} L${x + 0.4} ${y - 0.26} L${x + 0.4} ${y + 0.26} Z`} fill={tone} />
                  </g>
                ) : (
                  <g>
                    <circle cx={x} cy={y} r={0.34} fill="#fff" stroke={tone} strokeWidth={0.08} />
                    <path d={`M${x - 0.24} ${y - 0.24} L${x + 0.24} ${y + 0.24} M${x - 0.24} ${y + 0.24} L${x + 0.24} ${y - 0.24}`} stroke={tone} strokeWidth={0.07} />
                  </g>
                )}
                <title>{`${id} ${l.name}: ${l.kw} kW`}</title>
              </g>
            )
          })}

          {/* riser panel */}
          {(() => {
            const r = floor.nodes[floor.riser]
            return (
              <g style={{ pointerEvents: 'none' }}>
                {selected?.kind === 'board' && <rect x={r.x - 0.78} y={Y(r.y) - 1.03} width={1.56} height={2.06} rx={0.2} fill={BLUE} fillOpacity={0.14} stroke={BLUE} strokeWidth={0.06} />}
                <rect x={r.x - 0.5} y={Y(r.y) - 0.75} width={1} height={1.5} fill={INK} />
                <path d={`M${r.x + 0.12} ${Y(r.y) - 0.42} L${r.x - 0.2} ${Y(r.y) + 0.06} H${r.x + 0.02} L${r.x - 0.12} ${Y(r.y) + 0.42} L${r.x + 0.2} ${Y(r.y) - 0.06} H${r.x - 0.02} Z`} fill="#fff" />
                <text x={r.x} y={Y(r.y) + 1.3} textAnchor="middle" fontSize={0.4} fill={INK} stroke="#fff" strokeWidth={0.16} strokeLinejoin="round" style={{ fontWeight: 600, letterSpacing: '0.04em', paintOrder: 'stroke' }}>{BOARD}</text>
              </g>
            )
          })()}

          {/* dimension strings: bays, then overall */}
          {layers.includes('grid') && (
            <g stroke={MUTED} strokeWidth={0.04} fill={MUTED} fontSize={0.42} style={{ fontVariantNumeric: 'tabular-nums' }}>
              <line x1={0} y1={d + 1.6} x2={w} y2={d + 1.6} />
              <line x1={0} y1={d + 2.9} x2={w} y2={d + 2.9} />
              {floor.grid.x.map(gx => <path key={gx} d={`M${gx - 0.18} ${d + 1.78} L${gx + 0.18} ${d + 1.42} M${gx} ${d + 1.2} V${d + 1.9}`} fill="none" />)}
              {[0, w].map(gx => <path key={gx} d={`M${gx - 0.18} ${d + 3.08} L${gx + 0.18} ${d + 2.72} M${gx} ${d + 2.5} V${d + 3.2}`} fill="none" />)}
              {floor.grid.x.slice(1).map((gx, i) => (
                <text key={gx} x={(gx + floor.grid.x[i]) / 2} y={d + 1.42} textAnchor="middle" stroke="none">{mm(gx - floor.grid.x[i])}</text>
              ))}
              <text x={w / 2} y={d + 2.72} textAnchor="middle" stroke="none">{mm(w)}</text>
            </g>
          )}

          {/* hit targets, on top so a thin cable is still easy to click */}
          {floor.edges.map(([a, b]) => {
            const k = edgeKey(a, b), row = used.get(k)
            if (!row && !isTray(a, b) && !banned.has(k)) return null // an unused drop option is not drawn, so not clickable
            return (
              <polyline key={k} data-edge={k} data-pick points={line(floor.routes[k])} fill="none" stroke="transparent" strokeWidth={0.9}
                className="cursor-pointer" strokeLinejoin="round"
                onPointerEnter={() => setHover(k)} onPointerLeave={() => setHover(h => (h === k ? null : h))}
                onPointerMove={tool === 'erase' ? follow : undefined}
                onClick={e => {
                  e.stopPropagation()
                  if (moved.current) return
                  if (tool === 'erase' && row) place({ cut: k }, e) // the cable goes; its far end is supplied another way
                  else onSelect({ kind: row ? 'arc' : 'edge', id: k })
                }}
                onDoubleClick={e => { e.stopPropagation(); if (!edit) onToggleBan(a, b) }}>
                <title>{row ? `${row.ref}: ${row.size_mm2} mm², ${row.current_a.toFixed(1)} A` : `${a} – ${b}${banned.has(k) ? ' (excluded)' : ''}`}</title>
              </polyline>
            )
          })}

          {/* the board answers a click over the feeders that end in it */}
          <rect data-board data-pick x={floor.nodes[floor.riser].x - 0.5} y={Y(floor.nodes[floor.riser].y) - 0.75} width={1} height={1.5} fill="transparent" className="cursor-pointer"
            onClick={e => { e.stopPropagation(); if (!moved.current) onSelect(selected?.kind === 'board' ? null : { kind: 'board', id: floor.riser }) }}>
            <title>{`${BOARD}, the distribution board`}</title>
          </rect>

          {/* editing: the runs a grabbed node could be supplied from, the line to the pointer, and the handles */}
          {grab?.opts.map(({ u, why }) => {
            const on = aim === u, n = floor.nodes[u], x = n.x, y = Y(n.y), tone = why ? RED : BLUE
            return (
              <g key={u} className="tag-in" {...(why ? { 'data-refused': u } : { 'data-option': u })}>
                <polyline points={line(floor.routes[edgeKey(u, grab.v)] ?? [[n.x, n.y], [floor.nodes[grab.v].x, floor.nodes[grab.v].y]])} fill="none" stroke={tone} strokeLinecap="round" strokeLinejoin="round" strokeDasharray={on && !why ? undefined : '0.3 0.3'}
                  strokeWidth={on ? 0.34 : 0.14} strokeOpacity={on ? 0.9 : why ? 0.45 : 0.6} style={{ transition: 'stroke-width 120ms ease, stroke-opacity 120ms ease' }} />
                <circle cx={x} cy={y} r={on ? 0.62 : 0.4} fill={on ? tone : '#fff'} stroke={tone} strokeWidth={0.09} style={{ transition: 'r 120ms ease, fill 120ms ease' }} />
                {why && <path d={`M ${x - 0.17} ${y - 0.17} l 0.34 0.34 m 0 -0.34 l -0.34 0.34`} stroke={on ? '#fff' : RED} strokeWidth={0.08} strokeLinecap="round" />}
              </g>
            )
          })}
          {grab && <line ref={band} x1={floor.nodes[grab.v].x} y1={Y(floor.nodes[grab.v].y)} x2={floor.nodes[grab.v].x} y2={Y(floor.nodes[grab.v].y)} opacity={0} stroke={refused ? RED : BLUE} strokeWidth={0.07} strokeDasharray="0.18 0.18" />}
          {edit && tool === 'tray' && Object.entries(floor.nodes).filter(([, n]) => n.kind === 'waypoint').map(([id, n]) => (
            <rect key={id} data-junction={id} data-pick x={n.x - 0.32} y={Y(n.y) - 0.32} width={0.64} height={0.64} rx={0.1} fill="#fff" stroke={BLUE} strokeWidth={0.09}
              className={cn('node-grab', grab?.v === id ? 'cursor-grabbing' : 'cursor-crosshair')} {...dragNode(id, true)}>
              <title>{`Drag from ${id} to the junction across to draw a tray`}</title>
            </rect>
          ))}
          {tool === 'move' && movable.map(id => {
            const n = floor.nodes[id], load = n.kind === 'room'
            return (
              <circle key={id} data-grab={id} data-pick cx={n.x} cy={Y(n.y)} r={load ? 0.72 : 0.3} fill={load ? 'transparent' : '#fff'} stroke={BLUE} strokeWidth={load ? 0.07 : 0.09}
                strokeDasharray={load ? '0.16 0.14' : undefined} className={cn('node-grab', grab?.v === id ? 'cursor-grabbing' : 'cursor-grab')} {...dragNode(id)}
                onClick={e => { e.stopPropagation(); if (!moved.current) onSelect(load ? { kind: 'load', id } : { kind: 'arc', id: feedOf.get(id)! }) }}>
                <title>{`Drag ${id} onto another run to supply it from there`}</title>
              </circle>
            )
          })}
        </svg>
      )}

      {callout && (
        <div className="pointer-events-none absolute z-10 -translate-x-1/2 -translate-y-full pb-3" style={{ left: Math.round(callout.x), top: Math.round(callout.y) }}>
          <div className="animate-in rounded-lg border bg-popover px-2.5 py-1.5 text-xs whitespace-nowrap shadow-md duration-150 fade-in zoom-in-95">
            <div className="font-medium">{callout.title}</div>
            <div className="num text-muted-foreground">{callout.line}</div>
          </div>
          <div className="absolute bottom-1.5 left-1/2 size-3 -translate-x-1/2 rotate-45 border-r border-b bg-popover" />
        </div>
      )}

      {room && !drag.current && (
        <div ref={tip} role="tooltip" className="num pointer-events-none absolute z-10 flex w-max animate-in flex-col gap-1 rounded-lg border bg-popover px-2.5 py-2 text-xs shadow-md duration-150 fade-in">
          <div className="flex items-baseline justify-between gap-4"><span className="font-medium">{room.name}</span><span className="text-muted-foreground">{room.area_m2.toFixed(0)} m²</span></div>
          <div className="grid grid-cols-[auto_auto_auto_auto] gap-x-3 gap-y-0.5">
            {room.loads.map(id => {
              const l = floor.rooms[id], r = loadRes.get(id), feed = rows?.find(x => x.to === id)
              return (
                <Fragment key={id}>
                  <span className="text-muted-foreground capitalize">{l.category}</span>
                  <span className="text-right">{l.kw} kW</span>
                  <span className={r && headroom(r.drop_pct, r.limit_pct) >= 0.9 ? 'text-warn' : undefined}>{r ? `${r.drop_pct.toFixed(2)} % of ${r.limit_pct} %` : '–'}</span>
                  <span className="text-muted-foreground">{feed ? `${feed.ref} · ${feed.size_mm2} mm²` : 'not fed'}</span>
                </Fragment>
              )
            })}
          </div>
        </div>
      )}

      {edit && <>
        <div data-chrome data-fade={held ? '' : undefined} role="group" aria-label="Cable sizes" className="absolute top-14 right-3 flex animate-in flex-col gap-px @max-xl:top-36 rounded-lg border bg-background p-1 text-xs shadow-xs duration-200 fade-in slide-in-from-right-2">
          <span className="px-1.5 pb-0.5 text-muted-foreground">mm²</span>
          {floor.cables.map(c => (
            <Tip key={c.size_mm2} side="left" label={`${c.amp_a} A · ${usd(c.cost_usd_m, 2)} a metre`}>
              <Button variant="ghost" size="xs" aria-pressed={picked?.size_mm2 === c.size_mm2} className={cn('num h-6 cursor-grab touch-none justify-start gap-2 px-1.5 font-normal', picked?.size_mm2 === c.size_mm2 && 'bg-muted font-medium')}
                onPointerDown={e => { if (e.button === 0) { e.currentTarget.setPointerCapture(e.pointerId); moved.current = false; press.current = { x: e.clientX, y: e.clientY, size: c.size_mm2 } } }}
                onPointerMove={e => {
                  if (press.current.size !== c.size_mm2 || !(moved.current ||= far(e))) return
                  follow(e)
                  if (!carry?.on || carry.size !== c.size_mm2) { setCarry({ size: c.size_mm2, on: true }); setNope(null) }
                  setHover(runAt(e))
                }}
                onPointerUp={e => {
                  const k = runAt(e)
                  if (carry?.on && k) place({ run: k, size: c.size_mm2 }, e)
                  press.current.size = 0; setCarry(g => g && { ...g, on: false }); setHover(null)
                }}
                onPointerCancel={() => { press.current.size = 0; setCarry(g => g && { ...g, on: false }); setHover(null) }}
                onClick={() => {
                  if (moved.current) return
                  if (picked) place({ run: edgeKey(picked.from, picked.to), size: c.size_mm2 })
                  else toast('Pick a cable first, or drag a size onto one')
                }}>
                <Piece size={c.size_mm2} cables={floor.cables} />{c.size_mm2}
              </Button>
            </Tip>
          ))}
        </div>
        {/* carried level and at its own size, so its text stays sharp: the shadow alone says it is lifted */}
        <div ref={ghost} aria-hidden className={cn('num pointer-events-none absolute top-0 left-0 z-20 flex h-7 items-center gap-2 rounded-md border bg-background px-2 text-xs font-medium shadow-lg transition-[opacity,scale] duration-150 ease-out',
          nope ? 'border-destructive/40 opacity-100' : carry?.on || verdict || refused || span ? 'opacity-100' : 'scale-95 opacity-0', refused && !nope && 'border-destructive/40')} data-testid="drag-preview">
          {nope ? <span key={nope.n} className="nope flex items-center gap-1.5 text-destructive"><BanIcon className="size-3.5" />{nope.why}</span> : <>
            {carry && !grab && <><Cut size={carry.size} cables={floor.cables} />{carry.size} mm²</>}
            {span && <>New tray<span className="text-muted-foreground">{span.m} m · {usd(span.m * floor.tray_usd_m)} when used</span></>}
            {refused ? <span className="flex items-center gap-1.5 text-destructive"><BanIcon className="size-3.5" />{refused}</span> : verdict && <>
              <span className="text-muted-foreground">{verdict.delta === 0 ? 'same cost' : `${verdict.delta > 0 ? '+' : '−'}${usd(Math.abs(verdict.delta))}`}</span>
              <span className={verdict.violations ? 'text-destructive' : 'text-ok'}>{verdict.violations ? `${verdict.violations} ${verdict.violations === 1 ? 'violation' : 'violations'}` : 'meets the rules'}</span>
            </>}
          </>}
        </div>
        <span role="status" className="sr-only">{nope?.why}</span>
      </>}

      <div aria-hidden className="spot pointer-events-none absolute inset-0" />

      {edit && (
        <div data-chrome data-fade className="absolute top-14 left-3 flex animate-in flex-col gap-px rounded-lg border bg-background p-1 shadow-xs duration-200 fade-in slide-in-from-left-2 @max-xl:top-36">
          <ToggleGroup type="single" orientation="vertical" size="sm" spacing={0} value={tool} onValueChange={v => { if (v) setTool(v as typeof tool) }} aria-label="Tool">
            <Tip side="right" label="Move a load or a junction"><ToggleGroupItem value="move" aria-label="Move"><MousePointer2Icon /></ToggleGroupItem></Tip>
            <Tip side="right" label="Draw a tray between junctions"><ToggleGroupItem value="tray" aria-label="Draw tray"><WaypointsIcon /></ToggleGroupItem></Tip>
            <Tip side="right" label="Remove a cable"><ToggleGroupItem value="erase" aria-label="Remove cable"><EraserIcon /></ToggleGroupItem></Tip>
          </ToggleGroup>
          <Separator className="my-1" />
          <Tip side="right" label="Strict placing: refuse a drop that breaks a rule">
            <Toggle size="sm" aria-label="Strict placing" pressed={edit.strict} onPressedChange={edit.setStrict}><ShieldCheckIcon /></Toggle>
          </Tip>
        </div>
      )}

      <div data-chrome data-fade className="absolute top-3 right-3 flex items-center gap-2 @max-xl:top-14">
        <ToggleGroup type="multiple" variant="outline" size="sm" spacing={0} value={layers} onValueChange={setLayers} className="bg-background shadow-xs" aria-label="Drawing layers">
          <Tip label="Grid and dimensions"><ToggleGroupItem value="grid" aria-label="Grid and dimensions"><Grid3x3Icon /></ToggleGroupItem></Tip>
          <Tip label="Cable size tags"><ToggleGroupItem value="tags" aria-label="Cable size tags"><TagIcon /></ToggleGroupItem></Tip>
          <Tip label="Power flow"><ToggleGroupItem value="flow" aria-label="Power flow"><ActivityIcon /></ToggleGroupItem></Tip>
        </ToggleGroup>
        <div className="flex items-center rounded-lg border bg-background shadow-xs">
          <Tip label="Zoom out" keys="−"><Button variant="ghost" size="icon-sm" aria-label="Zoom out" onClick={() => zoom(0.8)}><MinusIcon /></Button></Tip>
          <span className="num w-11 text-center text-xs text-muted-foreground">{Math.round((view.k / (fitK(size) || 1)) * 100)}%</span>
          <Tip label="Zoom in" keys="+"><Button variant="ghost" size="icon-sm" aria-label="Zoom in" onClick={() => zoom(1.25)}><PlusIcon /></Button></Tip>
          <Tip label="Fit drawing" keys="F"><Button variant="ghost" size="icon-sm" aria-label="Fit drawing" onClick={() => fit()}><MaximizeIcon /></Button></Tip>
        </div>
      </div>

      <div className="pointer-events-none absolute right-3 bottom-3 flex items-end gap-4 text-[11px] text-muted-foreground">
        <span className="hidden sm:inline">E-301 · Power and lighting layout</span>
        <span className="flex flex-col items-center gap-1">
          <span className="num">{bar} m</span>
          <span className="block h-1.5 border-x border-b border-foreground/70" style={{ width: bar * view.k }} />
        </span>
      </div>
    </div>
  )
}

function Tip({ label, keys, side = 'bottom', children }: { label: string; keys?: string; side?: 'bottom' | 'left' | 'right'; children: React.ReactElement }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side={side}>{label}{keys && <kbd className="ml-2 opacity-70">{keys}</kbd>}</TooltipContent>
    </Tooltip>
  )
}

/** Leaf at 90 degrees and its quarter-circle swing, hinged at the low end of the opening. */
function DoorSwing({ door: dr, Y }: { door: Door; Y: (y: number) => number }) {
  const lo = dr.at - dr.w / 2, s = { fill: 'none', stroke: MUTED, strokeWidth: 0.05 }
  if (dr.axis === 'h') {
    const hx = lo, hy = Y(dr.c), tipY = Y(dr.c + dr.into * dr.w)
    return <g><line x1={hx} y1={hy} x2={hx} y2={tipY} {...s} strokeWidth={0.08} stroke={WALL} /><path d={`M${hx} ${tipY} A${dr.w} ${dr.w} 0 0 ${dr.into > 0 ? 1 : 0} ${hx + dr.w} ${hy}`} {...s} /></g>
  }
  const hx = dr.c, hy = Y(lo), tipX = dr.c + dr.into * dr.w
  return <g><line x1={hx} y1={hy} x2={tipX} y2={hy} {...s} strokeWidth={0.08} stroke={WALL} /><path d={`M${tipX} ${hy} A${dr.w} ${dr.w} 0 0 ${dr.into > 0 ? 0 : 1} ${hx} ${Y(lo + dr.w)}`} {...s} /></g>
}

/** Lift cars and stair treads, so the core reads as a core. */
function CoreFitting({ s, Y }: { s: Space; Y: (y: number) => number }) {
  const st = { fill: '#fff', stroke: MUTED, strokeWidth: 0.05 }
  if (s.id === 'LFT') {
    return (
      <g>
        {[0, 1].map(i => {
          const x = s.x + 0.35 + i * 1.3, y = Y(s.y + 3.2), cw = 1.1, ch = 2.4
          return <g key={i}><rect x={x} y={y} width={cw} height={ch} {...st} /><path d={`M${x} ${y} L${x + cw} ${y + ch} M${x + cw} ${y} L${x} ${y + ch}`} {...st} /></g>
        })}
      </g>
    )
  }
  return <g>{Array.from({ length: 9 }, (_, i) => <line key={i} x1={s.x + 0.25} x2={s.x + s.w - 0.25} y1={Y(s.y + 1 + i * 0.5)} y2={Y(s.y + 1 + i * 0.5)} {...st} />)}</g>
}
