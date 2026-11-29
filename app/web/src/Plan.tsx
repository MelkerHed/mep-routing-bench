import { useMemo, useRef, useState } from 'react'
import type { Floor, Solution } from './api'
import { edgeKey, headroom, sizeColor, strokeFor } from './cables'

export type Selection = { kind: 'load' | 'arc' | 'edge'; id: string } | null

type Props = {
  floor: Floor
  solution: Solution | null
  banned: Set<string>
  selected: Selection
  onSelect: (s: Selection) => void
  onToggleBan: (a: string, b: string) => void
}

const PAD = 3

export function Plan({ floor, solution, banned, selected, onSelect, onToggleBan }: Props) {
  const { w, d } = floor.plate
  const full = { x: -PAD, y: -PAD, w: w + 2 * PAD, h: d + 2 * PAD }
  const [view, setView] = useState(full)
  const drag = useRef<{ x: number; y: number; vx: number; vy: number } | null>(null)
  const moved = useRef(false) // a pan that ends over a cable must not select it
  const svg = useRef<SVGSVGElement>(null)

  const sizes = floor.cables.map(c => c.size_mm2)
  const used = useMemo(() => new Map((solution?.rows ?? []).map(r => [edgeKey(r.from, r.to), r])), [solution])
  const loadRes = useMemo(() => new Map((solution?.loads ?? []).map(l => [l.id, l])), [solution])
  const P = (n: string) => floor.nodes[n]
  const Y = (y: number) => d - y // north up

  function zoom(factor: number, cx = view.x + view.w / 2, cy = view.y + view.h / 2) {
    const nw = Math.min(full.w, Math.max(8, view.w * factor)), nh = nw * (full.h / full.w)
    setView({ x: cx - (cx - view.x) * (nw / view.w), y: cy - (cy - view.y) * (nh / view.h), w: nw, h: nh })
  }
  function toWorld(e: { clientX: number; clientY: number }) {
    const r = svg.current!.getBoundingClientRect()
    return { x: view.x + ((e.clientX - r.left) / r.width) * view.w, y: view.y + ((e.clientY - r.top) / r.height) * view.h }
  }

  return (
    <div className="relative h-full w-full select-none">
      <svg
        ref={svg}
        role="img"
        aria-label={`Floor plan of ${floor.name} with ${used.size} cable runs`}
        className="h-full w-full cursor-grab active:cursor-grabbing"
        viewBox={`${view.x} ${view.y} ${view.w} ${view.h}`}
        preserveAspectRatio="xMidYMid meet"
        onWheel={e => { const p = toWorld(e); zoom(e.deltaY > 0 ? 1.12 : 1 / 1.12, p.x, p.y) }}
        onPointerDown={e => { moved.current = false; if (e.button === 0) drag.current = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y } }}
        onPointerMove={e => {
          if (!drag.current) return
          if (Math.hypot(e.clientX - drag.current.x, e.clientY - drag.current.y) > 4) moved.current = true
          const r = svg.current!.getBoundingClientRect(), k = view.w / r.width
          setView(v => ({ ...v, x: drag.current!.vx - (e.clientX - drag.current!.x) * k, y: drag.current!.vy - (e.clientY - drag.current!.y) * k }))
        }}
        onPointerUp={() => { drag.current = null }}
        onPointerLeave={() => { drag.current = null }}
      >
        <defs>
          <pattern id="grid" width="1.2" height="1.2" patternUnits="userSpaceOnUse">
            <path d="M 1.2 0 L 0 0 0 1.2" fill="none" stroke="#e7e5de" strokeWidth="0.03" />
          </pattern>
        </defs>
        <rect x={-PAD} y={-PAD} width={w + 2 * PAD} height={d + 2 * PAD} fill="url(#grid)" />
        <rect x={0} y={0} width={w} height={d} fill="#fbfaf7" stroke="#1a1a18" strokeWidth="0.25" />

        {floor.spaces.map(s => (
          <g key={s.id}>
            <rect x={s.x} y={Y(s.y + s.d)} width={s.w} height={s.d} fill={s.corridor ? '#efede6' : 'transparent'}
              stroke="#8f8c82" strokeWidth={s.corridor ? 0.02 : 0.08} />
            {!s.corridor && s.w >= 2.5 && (
              <text x={s.x + 0.4} y={Y(s.y + s.d) + 0.9} fontSize={0.55} fill="#6b6a63" style={{ fontWeight: 600 }}>
                {s.id}
                <tspan x={s.x + 0.4} dy={0.7} fontSize={0.45} style={{ fontWeight: 400 }}>{s.w >= 5 ? s.name : ''}</tspan>
              </text>
            )}
          </g>
        ))}

        {/* corridor tray and drops: click to ban or unban */}
        {floor.edges.map(([a, b]) => {
          const k = edgeKey(a, b), A = P(a), B = P(b), isBanned = banned.has(k), run = used.get(k)
          const sel = selected?.id === k
          return (
            <g key={k}>
              {!run && (
                <line x1={A.x} y1={Y(A.y)} x2={B.x} y2={Y(B.y)} stroke={isBanned ? '#c2321f' : '#b9b6ac'}
                  strokeWidth={isBanned ? 0.14 : 0.06} strokeDasharray={isBanned ? '0.35 0.25' : '0.25 0.2'} />
              )}
              {run && (
                <line x1={A.x} y1={Y(A.y)} x2={B.x} y2={Y(B.y)} stroke={sizeColor(run.size_mm2, sizes)}
                  strokeWidth={strokeFor(run.size_mm2) / 10} strokeLinecap="round" />
              )}
              {sel && <line x1={A.x} y1={Y(A.y)} x2={B.x} y2={Y(B.y)} stroke="#1a1a18" strokeWidth={0.06} />}
              {isBanned && (
                <text x={(A.x + B.x) / 2} y={Y((A.y + B.y) / 2) + 0.25} fontSize={0.8} textAnchor="middle" fill="#c2321f" style={{ fontWeight: 700 }}>×</text>
              )}
              <line
                data-edge={k}
                x1={A.x} y1={Y(A.y)} x2={B.x} y2={Y(B.y)} stroke="transparent" strokeWidth={0.7} className="cursor-pointer"
                onClick={e => { e.stopPropagation(); if (moved.current) return; if (e.shiftKey || e.altKey) onToggleBan(a, b); else onSelect({ kind: run ? 'arc' : 'edge', id: k }) }}
                onDoubleClick={e => { e.stopPropagation(); onToggleBan(a, b) }}
              >
                <title>{`${a} – ${b}${run ? `: ${run.size_mm2} mm², ${run.current_a.toFixed(1)} A` : ''}${isBanned ? ' (banned)' : ''}`}</title>
              </line>
            </g>
          )
        })}

        {Object.entries(floor.rooms).map(([id, l]) => {
          const n = P(id), r = loadRes.get(id), h = r ? headroom(r.drop_pct, r.limit_pct) : 0
          const fill = !r ? '#ffffff' : h > 1 ? '#c2321f' : h > 0.8 ? '#b25e00' : '#1f7a4d'
          const sel = selected?.kind === 'load' && selected.id === id
          const cx = n.x, cy = Y(n.y)
          return (
            <g key={id} data-load={id} className="cursor-pointer" onClick={e => { e.stopPropagation(); if (!moved.current) onSelect({ kind: 'load', id }) }}>
              {sel && <circle cx={cx} cy={cy} r={0.75} fill="none" stroke="#1a1a18" strokeWidth={0.1} />}
              {l.category === 'lighting'
                ? <rect x={cx - 0.32} y={cy - 0.32} width={0.64} height={0.64} transform={`rotate(45 ${cx} ${cy})`} fill={fill} stroke="#1a1a18" strokeWidth={0.07} />
                : <circle cx={cx} cy={cy} r={0.38} fill={fill} stroke="#1a1a18" strokeWidth={0.07} />}
              <title>{`${id} ${l.name}: ${l.kw} kW${r ? `, drop ${r.drop_pct.toFixed(2)} % of ${r.limit_pct} %` : ''}`}</title>
            </g>
          )
        })}

        {(() => {
          const r = P(floor.riser)
          return (
            <g>
              <rect x={r.x - 0.6} y={Y(r.y) - 0.6} width={1.2} height={1.2} fill="#1a1a18" />
              <text x={r.x} y={Y(r.y) + 1.6} fontSize={0.55} textAnchor="middle" fill="#1a1a18" style={{ fontWeight: 600 }}>Riser panel</text>
            </g>
          )
        })()}
        {/* scale bar, 5 m */}
        <g transform={`translate(${w - 7} ${d + 1.6})`}>
          <rect width={5} height={0.25} fill="#1a1a18" />
          <text y={-0.3} fontSize={0.5} fill="#6b6a63">0</text>
          <text x={5} y={-0.3} fontSize={0.5} fill="#6b6a63" textAnchor="end">5 m</text>
        </g>
        <g transform={`translate(${-1.8} ${-1})`}>
          <path d="M0 1.2 L0.5 0 L1 1.2 Z" fill="#1a1a18" />
          <text x={0.5} y={2} fontSize={0.5} textAnchor="middle" fill="#1a1a18">N</text>
        </g>
      </svg>

      <div className="absolute right-3 top-3 flex overflow-hidden rounded-md border border-line bg-panel text-sm shadow-sm">
        <button className="h-8 w-8 hover:bg-paper" aria-label="Zoom in" onClick={() => zoom(1 / 1.3)}>+</button>
        <button className="h-8 w-8 border-l border-line hover:bg-paper" aria-label="Zoom out" onClick={() => zoom(1.3)}>−</button>
        <button className="h-8 border-l border-line px-2 text-xs hover:bg-paper" onClick={() => setView(full)}>Fit</button>
      </div>
    </div>
  )
}
