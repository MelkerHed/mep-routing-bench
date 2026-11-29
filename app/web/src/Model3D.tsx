import { useEffect, useRef, useState } from 'react'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { IfcAPI, IFCCABLESEGMENT, IFCELECTRICDISTRIBUTIONBOARD, IFCSPACE } from 'web-ifc'
import { ifcBytes, type Floor, type SolveRequest } from './api'
import { edgeKey, sizeColor } from './cables'

type Props = {
  floor: Floor; request: SolveRequest; solvedKey: string; sizeOf: Map<string, number>
  onPick: (arcKey: string | null) => void; selectedArc: string | null
}

/** Renders the IFC file the API exports (not a re-drawing of the plan), so what you see is what Revit or Bonsai opens. */
export function Model3D({ floor, request, solvedKey, sizeOf, onPick, selectedArc }: Props) {
  const host = useRef<HTMLDivElement>(null)
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [stats, setStats] = useState('')
  const sceneRef = useRef<{ meshes: Map<string, THREE.Mesh[]> } | null>(null)

  useEffect(() => {
    const el = host.current!
    const ctl = new AbortController()
    const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true })
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio))
    renderer.setClearColor('#f6f5f1')
    el.appendChild(renderer.domElement)
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(35, 1, 0.1, 500)
    const { w, d } = floor.plate
    // web-ifc hands geometry over Y-up: IFC (x, y, z) arrives as (x, z, -y).
    camera.position.set(w * 0.5 - 18, 30, 30)
    const controls = new OrbitControls(camera, renderer.domElement)
    controls.target.set(w / 2, 1.2, -d / 2)
    controls.enableDamping = true
    scene.add(new THREE.HemisphereLight('#ffffff', '#d8d4c8', 2.2))
    const sun = new THREE.DirectionalLight('#ffffff', 1.4)
    sun.position.set(-20, 60, 30)
    scene.add(sun)
    const slab = new THREE.Mesh(new THREE.BoxGeometry(w + 1, 0.3, d + 1), new THREE.MeshStandardMaterial({ color: '#e7e4db' }))
    slab.position.set(w / 2, -0.15, -d / 2)
    scene.add(slab)
    const grid = new THREE.GridHelper(80, 80, '#d6d2c6', '#e6e3da')
    grid.position.set(w / 2, -0.31, -d / 2)
    scene.add(grid)

    const meshes = new Map<string, THREE.Mesh[]>()
    sceneRef.current = { meshes }
    const sizes = floor.cables.map(c => c.size_mm2)
    const pickable: THREE.Mesh[] = []

    function resize() {
      const r = el.getBoundingClientRect()
      renderer.setSize(r.width, r.height)
      camera.aspect = r.width / Math.max(1, r.height)
      camera.updateProjectionMatrix()
    }
    const ro = new ResizeObserver(resize)
    ro.observe(el)
    resize()
    let raf = 0
    const loop = () => { controls.update(); renderer.render(scene, camera); raf = requestAnimationFrame(loop) }
    loop()

    const ray = new THREE.Raycaster(), mouse = new THREE.Vector2()
    let down = { x: 0, y: 0 }
    const onDown = (e: PointerEvent) => { down = { x: e.clientX, y: e.clientY } }
    const onUp = (e: PointerEvent) => {
      if (Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4) return // that was an orbit, not a click
      const r = el.getBoundingClientRect()
      mouse.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1)
      ray.setFromCamera(mouse, camera)
      const hit = ray.intersectObjects(pickable)[0]
      onPick(hit ? (hit.object.userData.arc as string) : null)
    }
    renderer.domElement.addEventListener('pointerdown', onDown)
    renderer.domElement.addEventListener('pointerup', onUp)

    const api = new IfcAPI()
    api.SetWasmPath('/wasm/', true)
    ;(async () => {
      try {
        const [bytes] = await Promise.all([ifcBytes(request, ctl.signal), api.Init()])
        const id = api.OpenModel(bytes)
        const typeOf = new Map<number, number>()
        for (const t of [IFCSPACE, IFCCABLESEGMENT, IFCELECTRICDISTRIBUTIONBOARD]) {
          const ids = api.GetLineIDsWithType(id, t)
          for (let i = 0; i < ids.size(); i++) typeOf.set(ids.get(i), t)
        }
        let tris = 0, segs = 0
        // IfcSpace is skipped by the default stream, so ask for the three classes explicitly.
        api.StreamAllMeshesWithTypes(id, [IFCSPACE, IFCCABLESEGMENT, IFCELECTRICDISTRIBUTIONBOARD], mesh => {
          const t = typeOf.get(mesh.expressID)
          const line = api.GetLine(id, mesh.expressID)
          const name: string = line?.Name?.value ?? ''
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
            tris += ix.length / 3
            geo.delete()
            let mat: THREE.Material
            let arc: string | null = null
            if (t === IFCCABLESEGMENT) {
              const i = name.indexOf('-') // "T0_1-OP1-P": tray ids have no dash, load ids do
              arc = edgeKey(name.slice(0, i), name.slice(i + 1))
              mat = new THREE.MeshStandardMaterial({ color: sizeColor(sizeOf.get(arc) ?? -1, sizes), roughness: 0.45 })
              segs++
            } else if (t === IFCELECTRICDISTRIBUTIONBOARD) {
              mat = new THREE.MeshStandardMaterial({ color: '#1a1a18' })
            } else {
              const corridor = name.startsWith('C') && name.length === 2
              mat = new THREE.MeshStandardMaterial({ color: corridor ? '#d9d5ca' : '#ffffff', transparent: true, opacity: corridor ? 0.25 : 0.32, depthWrite: false })
            }
            const m = new THREE.Mesh(bg, mat)
            if (t === IFCSPACE) {
              m.add(new THREE.LineSegments(new THREE.EdgesGeometry(bg), new THREE.LineBasicMaterial({ color: '#9b998f', transparent: true, opacity: 0.6 })))
            }
            if (arc) {
              m.userData.arc = arc
              pickable.push(m)
              meshes.set(arc, [...(meshes.get(arc) ?? []), m])
            }
            scene.add(m)
          }
        })
        api.CloseModel(id)
        setStats(`${segs} cable segments · ${Math.round(tris).toLocaleString()} triangles`)
        setState('ready')
      } catch (e) {
        if (!ctl.signal.aborted) { console.error(e); setState('error') }
      }
    })()

    return () => {
      ctl.abort()
      cancelAnimationFrame(raf)
      ro.disconnect()
      renderer.domElement.removeEventListener('pointerdown', onDown)
      renderer.domElement.removeEventListener('pointerup', onUp)
      renderer.dispose()
      scene.traverse(o => { if (o instanceof THREE.Mesh) { o.geometry.dispose(); (o.material as THREE.Material).dispose() } })
      el.removeChild(renderer.domElement)
      sceneRef.current = null
    }
    // A new solve means a new IFC file.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [solvedKey])

  useEffect(() => {
    const s = sceneRef.current
    if (!s) return
    for (const [arc, ms] of s.meshes) for (const m of ms) {
      const mat = m.material as THREE.MeshStandardMaterial
      mat.emissive.set(arc === selectedArc ? '#3a2a00' : '#000000')
    }
  }, [selectedArc, state])

  return (
    <div className="relative h-full w-full">
      <div ref={host} className="h-full w-full" aria-label="3D view of the exported IFC model" role="img" />
      <div className="pointer-events-none absolute left-3 top-3 rounded border border-line bg-panel/90 px-2 py-1 text-xs text-muted">
        {state === 'loading' ? 'Loading IFC…' : state === 'error' ? 'Could not load the IFC model' : `IFC4 · ${stats}`}
      </div>
    </div>
  )
}
