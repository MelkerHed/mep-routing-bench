// node scripts/cable-stills.mjs: one lit still of the cut end of each catalogue size, written to src/assets/cables/<size>.webp.
// The cable lies on the page seen from above: sheath in the size's colour, bedding, five cores in the IEC 60445
// colours for 400 V three-phase (L1 brown, L2 black, L3 grey, N blue, PE green-yellow) and their stripped copper.
// Every still has the same geometry, with the cable's diameter half the picture's height, so the page sizes it by its height.
// It is ten times as wide as it is high, so the thinnest cable still fills its place on the page.
import { chromium } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'

const web = path.resolve(import.meta.dirname, '..'), out = path.join(web, 'src/assets/cables')
const cables = JSON.parse(fs.readFileSync(path.resolve(web, '../../benchmark_data/office_floor.json'), 'utf8')).cables
const W = 1200, H = 120

const page = `<!doctype html><meta charset="utf-8"><script type="importmap">{"imports":{"three":"/three/build/three.module.js","three/addons/":"/three/examples/jsm/"}}</script>
<script type="module">
import * as THREE from 'three'
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js'
const W = ${W}, H = ${H}, R = H / 4, CUT = W - 134
const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true })
renderer.setPixelRatio(3); renderer.setSize(W, H)
renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.VSMShadowMap
renderer.toneMapping = THREE.NeutralToneMapping
const camera = new THREE.OrthographicCamera(0, W, 0, -H, -500, 2000); camera.position.z = 1000
const env = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.04).texture

// Protective earth: green with a yellow stripe along it.
function earth() {
  const c = document.createElement('canvas'); c.width = 64; c.height = 4
  const g = c.getContext('2d'); g.fillStyle = '#4f9a3a'; g.fillRect(0, 0, 64, 4); g.fillStyle = '#e8cf3a'; g.fillRect(0, 0, 22, 4)
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace
  return t
}
// A cylinder lying along x from x0 to x1.
const along = (r, x0, x1, material, seg = 32) => { const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, x1 - x0, seg).rotateZ(-Math.PI / 2), material); m.position.x = (x0 + x1) / 2; return m }

window.still = color => {
  const scene = new THREE.Scene(); scene.environment = env; scene.environmentIntensity = 0.7
  const key = new THREE.DirectionalLight('#ffffff', 1.8)
  key.castShadow = true; key.shadow.mapSize.set(4096, 1024); key.shadow.radius = 14; key.shadow.blurSamples = 20; key.shadow.bias = -0.0004
  // from the top left, as on the resume page, but steeper: the shadow has to stay inside a small picture
  key.position.set(W / 2 - 150, -H / 2 + 230, 600); key.target.position.set(W / 2, -H / 2, 0)
  Object.assign(key.shadow.camera, { left: -W * 0.6, right: W * 0.6, top: H * 2, bottom: -H * 2, near: 100, far: 2400 }); key.shadow.camera.updateProjectionMatrix()
  scene.add(key, key.target)
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(W * 3, H * 3), new THREE.ShadowMaterial({ opacity: 0.26 }))
  floor.position.set(W / 2, -H / 2, 0); floor.receiveShadow = true; scene.add(floor)

  const cable = new THREE.Group(); cable.position.set(0, -H / 2, R)
  const sheath = along(R, -60, CUT, new THREE.MeshPhysicalMaterial({ color, roughness: 0.42, clearcoat: 0.55, clearcoatRoughness: 0.3 }), 48)
  cable.add(sheath, along(R * 0.8, CUT - 4, CUT + R * 0.55, new THREE.MeshStandardMaterial({ color: '#e9e6df', roughness: 0.7 })))
  const copper = new THREE.MeshStandardMaterial({ color: '#c7763a', metalness: 1, roughness: 0.28 })
  // five cores round the middle, each bending a little away from it once it is free of the sheath
  const cores = [['#4f9a3a', 0], ['#8a5a3c', 72], ['#9aa0aa', -72], ['#1f2328', 144], ['#2f6fe0', -144]]
  for (const [c, deg] of cores) {
    const a = deg * Math.PI / 180, g = new THREE.Group(), rc = R * 0.25
    const ins = deg === 0 ? new THREE.MeshStandardMaterial({ map: earth(), roughness: 0.5 }) : new THREE.MeshStandardMaterial({ color: c, roughness: 0.5 })
    g.add(along(rc, -R * 0.4, R * 1.75, ins, 20), along(rc * 0.6, R * 1.7, R * 2.75, copper, 16))
    g.position.set(CUT + R * 0.3, Math.sin(a) * R * 0.5, Math.cos(a) * R * 0.5)
    g.rotation.set(0, -Math.cos(a) * 0.1, Math.sin(a) * 0.17) // out from the middle
    cable.add(g)
  }
  cable.traverse(o => { o.castShadow = true })
  scene.add(cable)
  renderer.render(scene, camera)
  const small = document.createElement('canvas'); small.width = W * 1.5; small.height = H * 1.5
  const g = small.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(renderer.domElement, 0, 0, small.width, small.height)
  scene.traverse(o => { o.geometry?.dispose() })
  return small.toDataURL('image/webp', 0.92)
}
window.ready = true
</script>`

const executablePath = process.env.PW_CHROMIUM ?? (fs.existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined) // as in playwright.config.ts
const browser = await chromium.launch({ executablePath, args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'] })
const tab = await browser.newPage()
tab.on('pageerror', e => { console.error(String(e)); process.exit(1) })
await tab.route('http://stills.local/**', route => {
  const p = new URL(route.request().url()).pathname
  return p === '/' ? route.fulfill({ contentType: 'text/html', body: page })
    : route.fulfill({ contentType: 'text/javascript', body: fs.readFileSync(path.join(web, 'node_modules', p)) })
})
await tab.goto('http://stills.local/')
await tab.waitForFunction('window.ready')
fs.mkdirSync(out, { recursive: true })
for (const c of cables) {
  const url = await tab.evaluate(color => window.still(color), c.color)
  fs.writeFileSync(path.join(out, `${c.size_mm2}.webp`), Buffer.from(url.split(',')[1], 'base64'))
}
await browser.close()
console.log(`${cables.length} stills in ${path.relative(web, out)}`)
