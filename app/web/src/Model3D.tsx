import { BoxIcon, MaximizeIcon, ScissorsIcon, SquareIcon } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { CSS2DObject, CSS2DRenderer } from 'three/examples/jsm/renderers/CSS2DRenderer.js'
import {
  IfcAPI, IFCCABLECARRIERSEGMENT, IFCCABLESEGMENT, IFCCOLUMN, IFCELECTRICDISTRIBUTIONBOARD, IFCJUNCTIONBOX, IFCSLAB, IFCWALL,
} from 'web-ifc'
import { ifcBytes, type Floor, type Solved, type SolveRequest } from './api'
import { cableColor, edgeKey, scaleOf, type ColorBy } from './cables'
import type { Selection } from './Plan'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { Toggle } from '@/components/ui/toggle'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

type Props = {
  floor: Floor
  request: SolveRequest
  solvedKey: string
  solution: Solved | null
  colorBy: ColorBy
  selected: Selection
  focus: Set<string> | null
  onSelect: (s: Selection) => void
}

const CUT = 1.15 // walls are cut at this height (m) so the ceiling void stays visible, like a plan section
const BRAND = '#2158d6'
const CLASSES = [IFCSLAB, IFCWALL, IFCCOLUMN, IFCCABLECARRIERSEGMENT, IFCCABLESEGMENT, IFCELECTRICDISTRIBUTIONBOARD, IFCJUNCTIONBOX]

type View = 'iso' | 'top'
type Pick = { sel: NonNullable<Selection>; mat: THREE.MeshStandardMaterial; base: THREE.Color }
type Scene = { picks: Pick[]; cut: THREE.Plane; view: (v: View) => void; invalidate: () => void }

/** Renders the IFC file the API exports (not a re-drawing of the plan), so this is what Revit or Bonsai opens. */
export function Model3D({ floor, request, solvedKey, solution, colorBy, selected, focus, onSelect }: Props) {
  const host = useRef<HTMLDivElement>(null)
  const scene3 = useRef<Scene | null>(null)
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [stats, setStats] = useState('')
  const [cutWalls, setCutWalls] = useState(true)
  const [view, setView] = useState<View>('iso')
  const select = useRef(onSelect)
  useEffect(() => { select.current = onSelect }, [onSelect])

  useEffect(() => {
    const el = host.current!
    const ctl = new AbortController()
    setState('loading')
    const { w, d } = floor.plate
    const target = new THREE.Vector3(w / 2, 0.6, -d / 2) // web-ifc hands geometry over Y-up: IFC (x, y, z) -> (x, z, -y)

    const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true })
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio))
    renderer.setClearColor('#f3f4f6')
    renderer.shadowMap.enabled = true
    renderer.shadowMap.type = THREE.PCFSoftShadowMap
    renderer.localClippingEnabled = true
    el.appendChild(renderer.domElement)
    const labels = new CSS2DRenderer()
    Object.assign(labels.domElement.style, { position: 'absolute', inset: '0', pointerEvents: 'none' })
    el.appendChild(labels.domElement)

    const scene = new THREE.Scene()
    const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, -500, 500) // parallel projection, as a CAD axonometric
    const controls = new OrbitControls(camera, renderer.domElement)
    controls.enableDamping = true
    controls.dampingFactor = 0.12
    controls.maxPolarAngle = Math.PI / 2 - 0.05
    controls.target.copy(target)

    scene.add(new THREE.HemisphereLight('#ffffff', '#cfd3db', 1.9))
    const sun = new THREE.DirectionalLight('#ffffff', 1.7)
    sun.position.set(target.x - 30, 60, target.z + 34)
    sun.target.position.copy(target)
    sun.castShadow = true
    sun.shadow.mapSize.set(2048, 2048)
    Object.assign(sun.shadow.camera, { left: -40, right: 40, top: 30, bottom: -30, near: 1, far: 160 })
    sun.shadow.bias = -0.0005
    sun.shadow.radius = 4
    scene.add(sun, sun.target)

    const cut = new THREE.Plane(new THREE.Vector3(0, -1, 0), CUT)
    const picks: Pick[] = []
    const pickMeshes: THREE.Mesh[] = []
    let dirty = true
    const invalidate = () => { dirty = true }
    controls.addEventListener('change', invalidate)

    let current: View = 'iso'
    function frame() {
      const r = el.getBoundingClientRect(), aspect = r.width / Math.max(1, r.height)
      // world metres the view must show: the plate on its diagonal for iso, flat for top
      const need = current === 'iso' ? { x: (w + d) * 0.76, y: (w + d) * 0.4 + 6 } : { x: w + 6, y: d + 6 }
      const h = Math.max(need.y, need.x / aspect)
      Object.assign(camera, { left: (-h * aspect) / 2, right: (h * aspect) / 2, top: h / 2, bottom: -h / 2, zoom: 1 })
      camera.updateProjectionMatrix()
    }
    function setCamera(v: View) {
      current = v
      controls.target.copy(target)
      if (v === 'iso') { camera.up.set(0, 1, 0); camera.position.copy(target).add(new THREE.Vector3(-1, 0.82, 1).multiplyScalar(80)) }
      else { camera.up.set(0, 0, -1); camera.position.copy(target).add(new THREE.Vector3(0, 80, 0.001)) }
      frame()
      controls.update()
      invalidate()
    }
    function resize() {
      const r = el.getBoundingClientRect()
      renderer.setSize(r.width, r.height)
      labels.setSize(r.width, r.height)
      frame()
      invalidate()
    }
    const ro = new ResizeObserver(resize)
    ro.observe(el)
    setCamera('iso')
    resize()

    let raf = 0
    const loop = () => {
      controls.update()
      if (dirty) { dirty = false; renderer.render(scene, camera); labels.render(scene, camera) }
      raf = requestAnimationFrame(loop)
    }
    loop()

    const ray = new THREE.Raycaster(), mouse = new THREE.Vector2()
    const hit = (e: PointerEvent) => {
      const r = el.getBoundingClientRect()
      mouse.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1)
      ray.setFromCamera(mouse, camera)
      const h = ray.intersectObjects(pickMeshes)[0]
      return h ? (h.object.userData.pick as Pick) : null
    }
    let down = { x: 0, y: 0 }
    const onDown = (e: PointerEvent) => { down = { x: e.clientX, y: e.clientY } }
    const onUp = (e: PointerEvent) => {
      if (Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4) return // that was an orbit, not a click
      select.current(hit(e)?.sel ?? null)
    }
    const onMove = (e: PointerEvent) => { if (!e.buttons) renderer.domElement.style.cursor = hit(e) ? 'pointer' : 'grab' }
    renderer.domElement.addEventListener('pointerdown', onDown)
    renderer.domElement.addEventListener('pointerup', onUp)
    renderer.domElement.addEventListener('pointermove', onMove)

    for (const s of floor.spaces.filter(s => s.kind !== 'corridor')) {
      const div = document.createElement('div')
      div.textContent = s.w < 4 ? s.id : s.name.toUpperCase()
      div.style.cssText = 'font: 500 10px/1 "Inter Variable", sans-serif; letter-spacing: .03em; color: #3d4048; white-space: nowrap; padding: 3px 5px; border-radius: 4px; background: rgb(255 255 255 / .86); box-shadow: 0 0 0 1px rgb(23 24 28 / .08);'
      const o = new CSS2DObject(div)
      o.position.set(s.x + s.w / 2, 0.05, -(s.y + s.d / 2))
      scene.add(o)
    }

    scene3.current = { picks, cut, invalidate, view: setCamera }

    const api = new IfcAPI()
    api.SetWasmPath('/wasm/', true)
    ;(async () => {
      try {
        const [bytes] = await Promise.all([ifcBytes(request, ctl.signal), api.Init()])
        if (ctl.signal.aborted) return
        const id = api.OpenModel(bytes)
        const typeOf = new Map<number, number>()
        for (const t of CLASSES) {
          const ids = api.GetLineIDsWithType(id, t)
          for (let i = 0; i < ids.size(); i++) typeOf.set(ids.get(i), t)
        }
        const count = { cables: 0, elements: 0 }
        const edgeMat = new THREE.LineBasicMaterial({ color: '#3a3d45', clippingPlanes: [cut] })
        const capMat = new THREE.MeshBasicMaterial({ color: '#2b2e36', side: THREE.BackSide, clippingPlanes: [cut] })
        api.StreamAllMeshesWithTypes(id, CLASSES, mesh => {
          const t = typeOf.get(mesh.expressID)!
          const name: string = api.GetLine(id, mesh.expressID)?.Name?.value ?? ''
          count.elements++
          for (let g = 0; g < mesh.geometries.size(); g++) {
            const pg = mesh.geometries.get(g)
            const geo = api.GetGeometry(id, pg.geometryExpressID)
            const v = api.GetVertexArray(geo.GetVertexData(), geo.GetVertexDataSize())
            const ix = api.GetIndexArray(geo.GetIndexData(), geo.GetIndexDataSize())
            const pos = new Float32Array(v.length / 2), nor = new Float32Array(v.length / 2)
            for (let i = 0, j = 0; i < v.length; i += 6, j += 3) {
              pos[j] = v[i]; pos[j + 1] = v[i + 1]; pos[j + 2] = v[i + 2]
              nor[j] = v[i + 3]; nor[j + 1] = v[i + 4]; nor[j + 2] = v[i + 5]
            }
            const bg = new THREE.BufferGeometry()
            bg.setAttribute('position', new THREE.BufferAttribute(pos, 3))
            bg.setAttribute('normal', new THREE.BufferAttribute(nor, 3))
            bg.setIndex(new THREE.BufferAttribute(ix, 1))
            bg.applyMatrix4(new THREE.Matrix4().fromArray(pg.flatTransformation))
            geo.delete()

            // The colour is the surface style written into the IFC file.
            const color = new THREE.Color().setRGB(pg.color.x, pg.color.y, pg.color.z, THREE.SRGBColorSpace)
            const structure = t === IFCWALL || t === IFCCOLUMN
            const mat = new THREE.MeshStandardMaterial({
              color, roughness: t === IFCCABLESEGMENT ? 0.42 : 0.9, metalness: t === IFCCABLECARRIERSEGMENT ? 0.5 : 0,
              ...(structure ? { clippingPlanes: [cut], clipShadows: true } : {}),
            })
            const m = new THREE.Mesh(bg, mat)
            m.castShadow = structure // a tray's shadow on the floor reads as a second tray
            m.receiveShadow = t === IFCSLAB || structure
            if (structure) {
              m.add(new THREE.Mesh(bg, capMat)) // back faces show through the cut as a solid section fill
              m.add(new THREE.LineSegments(new THREE.EdgesGeometry(bg, 30), edgeMat))
            }
            let sel: Selection = null
            if (t === IFCCABLESEGMENT) {
              const i = name.indexOf('-') // "T0_1-OP1-P": tray ids have no dash, load ids do
              sel = { kind: 'arc', id: edgeKey(name.slice(0, i), name.slice(i + 1)) }
              count.cables++
            } else if ((t === IFCELECTRICDISTRIBUTIONBOARD || t === IFCJUNCTIONBOX) && floor.rooms[name]) {
              sel = { kind: 'load', id: name }
            }
            if (sel) {
              const pick = { sel, mat, base: color.clone() }
              m.userData.pick = pick
              picks.push(pick)
              pickMeshes.push(m)
            }
            scene.add(m)
          }
        })
        api.CloseModel(id)
        setStats(`${count.elements} elements · ${count.cables} cable segments`)
        setState('ready')
        invalidate()
      } catch (e) {
        if (!ctl.signal.aborted) { console.error(e); setState('error') }
      }
    })()

    return () => {
      ctl.abort()
      cancelAnimationFrame(raf)
      ro.disconnect()
      controls.dispose()
      renderer.domElement.removeEventListener('pointerdown', onDown)
      renderer.domElement.removeEventListener('pointerup', onUp)
      renderer.domElement.removeEventListener('pointermove', onMove)
      scene.traverse(o => {
        if (o instanceof THREE.Mesh || o instanceof THREE.LineSegments) { o.geometry.dispose(); (o.material as THREE.Material).dispose() }
      })
      renderer.dispose()
      el.removeChild(renderer.domElement)
      el.removeChild(labels.domElement)
      scene3.current = null
    }
    // A new solve means a new IFC file.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [solvedKey])

  // Selection: the picked element glows, and everything off its feed path fades back.
  useEffect(() => {
    const s = scene3.current
    if (!s) return
    for (const { sel, mat } of s.picks) {
      const isSel = selected?.kind === sel.kind && selected.id === sel.id
      const onPath = !focus || isSel || (sel.kind === 'arc' && focus.has(sel.id))
      mat.emissive.set(isSel ? BRAND : '#000000')
      mat.emissiveIntensity = isSel ? 0.55 : 0
      mat.transparent = !onPath
      mat.opacity = onPath ? 1 : 0.16
      mat.needsUpdate = true
    }
    s.invalidate()
  }, [selected, focus, state])

  // Colour by: the file's own size colours, or a ramp of loading, voltage drop or losses, as on the plan.
  useEffect(() => {
    const s = scene3.current
    if (!s) return
    const rows = new Map((solution?.rows ?? []).map(r => [edgeKey(r.from, r.to), r]))
    const scale = scaleOf(solution?.rows ?? [], (solution?.loads ?? []).map(l => l.limit_pct))
    for (const { sel, mat, base } of s.picks) {
      const row = sel?.kind === 'arc' ? rows.get(sel.id) : undefined
      if (row) mat.color.set(colorBy === 'size' ? base : cableColor(colorBy, row, floor.cables, scale))
    }
    s.invalidate()
  }, [colorBy, solution, floor, state])

  useEffect(() => {
    const s = scene3.current
    if (!s) return
    s.cut.constant = cutWalls ? CUT : 100
    s.invalidate()
  }, [cutWalls, state])

  const go = (v: View) => { setView(v); scene3.current?.view(v) }

  return (
    <div className="relative size-full bg-canvas">
      <div ref={host} className="size-full" role="img" aria-label="3D view of the exported IFC model" />
      <div className="absolute top-3 right-3 flex items-center gap-2">
        <Tooltip>
          <TooltipTrigger asChild>
            <Toggle variant="outline" size="sm" pressed={cutWalls} onPressedChange={setCutWalls} aria-label="Cut walls at 1.15 m" className="bg-background shadow-xs">
              <ScissorsIcon />
            </Toggle>
          </TooltipTrigger>
          <TooltipContent side="bottom">Cut walls at 1.15 m</TooltipContent>
        </Tooltip>
        <div className="flex items-center rounded-lg border bg-background shadow-xs">
          <Tooltip><TooltipTrigger asChild><Button variant="ghost" size="icon-sm" aria-label="Axonometric view" onClick={() => go('iso')}><BoxIcon /></Button></TooltipTrigger><TooltipContent side="bottom">Axonometric</TooltipContent></Tooltip>
          <Tooltip><TooltipTrigger asChild><Button variant="ghost" size="icon-sm" aria-label="Top view" onClick={() => go('top')}><SquareIcon /></Button></TooltipTrigger><TooltipContent side="bottom">Top</TooltipContent></Tooltip>
          <Tooltip><TooltipTrigger asChild><Button variant="ghost" size="icon-sm" aria-label="Fit model" onClick={() => go(view)}><MaximizeIcon /></Button></TooltipTrigger><TooltipContent side="bottom">Fit model</TooltipContent></Tooltip>
        </div>
      </div>
      <div className="pointer-events-none absolute right-3 bottom-3 text-[11px] text-muted-foreground">
        {state === 'ready' && <span className="num">IFC4 · {stats}</span>}
        {state === 'error' && <span className="text-destructive">The IFC model could not be loaded</span>}
      </div>
      {state === 'loading' && (
        <div className="absolute inset-0 grid place-items-center bg-canvas/70">
          <span className="flex items-center gap-2 text-sm text-muted-foreground"><Spinner /> Loading the IFC model</span>
        </div>
      )}
    </div>
  )
}
