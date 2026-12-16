// The hero [z], drawn from the strokes in logo/zotlet.svg (viewBox 64, radius-1 capsules).
// Static SVG stays in the page when WebGL is missing or motion is reduced.
const art = document.querySelector('.art')
const canvas = document.getElementById('zmark')
const reduce = matchMedia('(prefers-reduced-motion: reduce)')

function hasWebGL() {
  try {
    const c = document.createElement('canvas')
    return !!(c.getContext('webgl2') || c.getContext('webgl'))
  } catch (e) {
    return false
  }
}

if (art && canvas && !reduce.matches && hasWebGL()) {
  import('./vendor/three.module.min.js').then((THREE) => start(THREE)).catch(() => {})
}

// Centerlines of logo/zotlet.svg, in that file's coordinates. Each is a capsule of radius 1.
const STROKES = [
  [13, 13, 13, 51],
  [13, 13, 18, 13],
  [13, 51, 18, 51],
  [51, 13, 51, 51],
  [51, 13, 46, 13],
  [51, 51, 46, 51],
  [25.5, 23, 38.5, 23],
  [38.5, 23, 25.5, 39],
  [25.5, 39, 38.5, 39]
]

function start(THREE) {
  const { Scene, PerspectiveCamera, WebGLRenderer, Group, Mesh, MeshLambertMaterial,
    CapsuleGeometry, Vector3, AmbientLight, DirectionalLight, Color, Points,
    PointsMaterial, BufferGeometry, BufferAttribute } = THREE

  const scene = new Scene()
  const camera = new PerspectiveCamera(28, 1, 0.1, 400)
  camera.position.z = 108

  const renderer = new WebGLRenderer({ canvas, alpha: true, antialias: true, powerPreference: 'low-power' })
  renderer.setClearColor(0x000000, 0)
  renderer.outputColorSpace = 'srgb'

  const ink = new Color()
  const accent = new Color()
  const material = new MeshLambertMaterial({ color: 0x1f2328 })
  const up = new Vector3(0, 1, 0)
  const mark = new Group()
  for (const [x0, y0, x1, y1] of STROKES) mark.add(stroke(THREE, x0, y0, x1, y1, material))
  scene.add(mark)

  const N = 18
  const pos = new Float32Array(N * 3)
  const vel = new Float32Array(N)
  for (let i = 0; i < N; i++) {
    pos[i * 3] = (Math.random() - 0.5) * 56
    pos[i * 3 + 1] = (Math.random() - 0.5) * 56
    pos[i * 3 + 2] = -14 - Math.random() * 22
    vel[i] = 0.45 + Math.random() * 0.7
  }
  const dotsGeo = new BufferGeometry()
  dotsGeo.setAttribute('position', new BufferAttribute(pos, 3))
  const dotsMat = new PointsMaterial({ color: 0x1f2328, size: 0.7, transparent: true, opacity: 0.14, depthWrite: false, sizeAttenuation: true })
  const dots = new Points(dotsGeo, dotsMat)
  scene.add(dots)

  const amb = new AmbientLight(0xffffff, 0.9)
  const key = new DirectionalLight(0xffffff, 0.24)
  key.position.set(20, 30, 50)
  const rim = new DirectionalLight(0x1a73e8, 0.16)
  rim.position.set(-34, -12, 30)
  scene.add(amb, key, rim)

  function theme() {
    const dark = document.documentElement.dataset.theme === 'dark'
    ink.set(dark ? 0xf0f6fc : 0x1f2328)
    accent.set(dark ? 0x4c8df6 : 0x1a73e8)
    material.color.copy(ink)
    dotsMat.color.copy(ink)
    rim.color.copy(accent)
  }
  theme()
  new MutationObserver(theme).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })

  let pointerX = 0
  let pointerY = 0
  let drag = null
  art.addEventListener('pointermove', (e) => {
    const r = art.getBoundingClientRect()
    if (drag) {
      pointerY = drag.y + (e.clientX - drag.cx) / 200
      pointerX = drag.x + (e.clientY - drag.cy) / 260
      return
    }
    if (e.pointerType === 'touch') return
    pointerY = (((e.clientX - r.left) / r.width) * 2 - 1) * 0.32
    pointerX = (((e.clientY - r.top) / r.height) * 2 - 1) * 0.18
  })
  art.addEventListener('pointerleave', () => { if (!drag) { pointerX = 0; pointerY = 0 } })
  art.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse') return
    drag = { cx: e.clientX, cy: e.clientY, x: pointerX, y: pointerY }
  })
  addEventListener('pointerup', () => { if (!drag) return; drag = null; pointerX = 0; pointerY = 0 })
  addEventListener('pointercancel', () => { drag = null })
  if (matchMedia('(pointer: coarse)').matches) {
    addEventListener('deviceorientation', (e) => {
      if (drag || e.gamma == null) return
      pointerY = Math.max(-1, Math.min(1, e.gamma / 40)) * 0.28
      pointerX = Math.max(-1, Math.min(1, ((e.beta || 0) - 35) / 45)) * 0.16
    })
  }

  let running = false
  let raf = 0
  let on = true
  function resize() {
    const w = art.clientWidth
    const h = art.clientHeight
    if (!w || !h) return
    renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2))
    renderer.setSize(w, h, false)
    camera.aspect = w / h
    camera.updateProjectionMatrix()
  }
  resize()
  new ResizeObserver(resize).observe(art)

  const t0 = performance.now()
  function frame(now) {
    raf = 0
    if (!on || !running) return
    const t = (now - t0) / 1000
    const y = Math.sin(t * 0.42) * 0.3 + pointerY
    const x = Math.sin(t * 0.27) * 0.07 + pointerX
    mark.rotation.y += (y - mark.rotation.y) * 0.08
    mark.rotation.x += (x - mark.rotation.x) * 0.08
    for (let i = 0; i < N; i++) {
      let py = pos[i * 3 + 1] + vel[i] * 0.016
      if (py > 26) py = -26
      pos[i * 3 + 1] = py
    }
    dotsGeo.attributes.position.needsUpdate = true
    renderer.render(scene, camera)
    raf = requestAnimationFrame(frame)
  }
  function kick() {
    if (raf || !on || !running) return
    raf = requestAnimationFrame(frame)
  }
  function visible() {
    on = !document.hidden && inView
    if (on) kick()
  }
  let inView = true
  document.addEventListener('visibilitychange', visible)
  const io = new IntersectionObserver((entries) => {
    inView = entries[0].isIntersecting
    visible()
  })
  io.observe(art)

  function stop() {
    running = false
    on = false
    if (raf) cancelAnimationFrame(raf)
    raf = 0
    art.classList.remove('is-live')
    io.disconnect()
    renderer.dispose()
    material.dispose()
    dotsGeo.dispose()
    dotsMat.dispose()
    mark.traverse((o) => { if (o.geometry) o.geometry.dispose() })
  }
  reduce.addEventListener('change', () => { if (reduce.matches) stop() })

  running = true
  resize()
  renderer.render(scene, camera)
  art.classList.add('is-live')
  kick()

  function stroke(THREE, x0, y0, x1, y1, material) {
    const ax = x0 - 32, ay = 32 - y0
    const bx = x1 - 32, by = 32 - y1
    const dir = new Vector3(bx - ax, by - ay, 0)
    const len = dir.length()
    const geo = new CapsuleGeometry(1, len, 4, 16)
    geo.scale(1, 1, 0.38)
    const mesh = new Mesh(geo, material)
    mesh.position.set((ax + bx) / 2, (ay + by) / 2, 0)
    mesh.quaternion.setFromUnitVectors(up, dir.multiplyScalar(1 / len))
    return mesh
  }
}
