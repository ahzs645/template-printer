/** A source-embeddable, event-driven Three.js laminated card preview. */
import type * as ThreeNamespace from 'three'
import {
  laminatedGeometry,
  normaliseLaminate,
  sanitiseLaminatedArtwork,
  validateInsertSize,
  type LaminateInput,
  type LaminateView,
} from './laminate'

export type LaminatedPreviewOptions = {
  frontSvg: string
  /** No back means unprinted placeholder stock; no reverse is inferred. */
  backSvg?: string | null
  widthMm: number
  heightMm: number
  laminate?: LaminateInput
  view?: LaminateView
  onError?: (error: Error) => void
}

export type LaminatedPreviewHandle = {
  update(options: Partial<LaminatedPreviewOptions>): Promise<void>
  setView(view: LaminateView): void
  reset(): void
  flip(): void
  dispose(): void
}

type Three = typeof ThreeNamespace
type Disposable = { dispose(): void }

function roundedShape(THREE: Three, width: number, height: number, radius: number) {
  const shape = new THREE.Shape()
  const x = -width / 2, y = -height / 2
  const r = Math.min(radius, width / 2, height / 2)
  shape.moveTo(x + r, y)
  shape.lineTo(x + width - r, y)
  shape.quadraticCurveTo(x + width, y, x + width, y + r)
  shape.lineTo(x + width, y + height - r)
  shape.quadraticCurveTo(x + width, y + height, x + width - r, y + height)
  shape.lineTo(x + r, y + height)
  shape.quadraticCurveTo(x, y + height, x, y + height - r)
  shape.lineTo(x, y + r)
  shape.quadraticCurveTo(x, y, x + r, y)
  return shape
}

/** ShapeGeometry's default UVs are positions. Map them over the whole insert. */
function faceGeometry(THREE: Three, width: number, height: number, radius: number) {
  const geometry = new THREE.ShapeGeometry(roundedShape(THREE, width, height, radius), 20)
  const points = geometry.attributes.position
  const uv = geometry.attributes.uv
  for (let index = 0; index < points.count; index += 1) {
    uv.setXY(index, points.getX(index) / width + 0.5, points.getY(index) / height + 0.5)
  }
  return geometry
}

function rasterise(svg: string, widthMm: number, heightMm: number, opaque: boolean): Promise<HTMLCanvasElement> {
  return new Promise((resolve, reject) => {
    const scale = 2048 / Math.max(widthMm, heightMm)
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(widthMm * scale))
    canvas.height = Math.max(1, Math.round(heightMm * scale))
    const context = canvas.getContext('2d')
    if (!context) { reject(new Error('A 2D drawing context is unavailable.')); return }
    const url = URL.createObjectURL(new Blob([sanitiseLaminatedArtwork(svg)], { type: 'image/svg+xml' }))
    const image = new Image()
    image.onload = () => {
      try {
        if (opaque) { context.fillStyle = '#ffffff'; context.fillRect(0, 0, canvas.width, canvas.height) }
        context.drawImage(image, 0, 0, canvas.width, canvas.height)
        resolve(canvas)
      } catch (error) {
        reject(error)
      } finally { URL.revokeObjectURL(url) }
    }
    image.onerror = () => {
      URL.revokeObjectURL(url)
      reject(new Error('The card artwork could not be drawn. Embed its fonts and images in the SVG.'))
    }
    image.src = url
  })
}

/** Simple procedural studio strips: no environment image or network request. */
function studioEnvironment(THREE: Three, renderer: ThreeNamespace.WebGLRenderer) {
  const studio = new THREE.Scene()
  studio.background = new THREE.Color('#20252b')
  const resources: Disposable[] = []
  for (const [x, y, z, width, height, rotation, brightness] of [
    [-4, 4, 8, 2, 12, -0.4, 3],
    [5, -3, 6, 1, 12, -0.4, 2],
    [0, 7, 3, 12, 1, 0, 1],
  ]) {
    const geometry = new THREE.PlaneGeometry(width, height)
    const material = new THREE.MeshBasicMaterial({ color: new THREE.Color(brightness, brightness, brightness), side: THREE.DoubleSide })
    resources.push(geometry, material)
    const strip = new THREE.Mesh(geometry, material)
    strip.position.set(x, y, z)
    strip.rotation.z = rotation
    studio.add(strip)
  }
  const generator = new THREE.PMREMGenerator(renderer)
  const target = generator.fromScene(studio, 0.02)
  for (const item of resources) item.dispose()
  generator.dispose()
  return target
}

/**
 * Mount without React, Tailwind, storage or changing the host's DOM/styles.
 * The host supplies a sized container (e.g. height: 480px). The canvas is
 * rendered only after input/resize/update, so a still preview uses no loop.
 */
export async function mountLaminatedCardPreview(container: HTMLElement, initial: LaminatedPreviewOptions): Promise<LaminatedPreviewHandle> {
  if (!container || typeof container.appendChild !== 'function') throw new Error('A preview container is required.')
  let options: LaminatedPreviewOptions = { view: 'assembled', ...initial }
  validateInsertSize(options.widthMm, options.heightMm)
  normaliseLaminate(options.laminate, options.widthMm, options.heightMm)
  const THREE = await import('three')
  const canvas = document.createElement('canvas')
  canvas.dataset.laminatedPreview = 'true'
  canvas.tabIndex = 0
  canvas.setAttribute('aria-label', 'Laminated card preview. Drag or use arrow keys to rotate. Scroll or use plus and minus to zoom. Home resets the view.')
  canvas.setAttribute('role', 'img')
  canvas.style.cssText = 'display:block;width:100%;height:100%;touch-action:none;cursor:grab;'
  const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true })
  renderer.setClearColor(0, 0)
  renderer.outputColorSpace = THREE.SRGBColorSpace
  renderer.toneMapping = THREE.NoToneMapping
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
  container.appendChild(canvas)
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(30, 1, 1, 10000)
  const root = new THREE.Group()
  scene.add(root)
  scene.add(new THREE.AmbientLight(0xffffff, Math.PI * 0.72))
  const light = new THREE.DirectionalLight(0xffffff, Math.PI * 0.28)
  light.position.set(-40, 100, 300)
  scene.add(light)
  const environment = studioEnvironment(THREE, renderer)
  let current: { group: ThreeNamespace.Group; resources: Disposable[]; frontFilm: ThreeNamespace.Group; backFilm: ThreeNamespace.Group } | null = null
  let disposed = false
  let revision = 0
  let frame = 0
  let zoom = 1
  let showingBack = false

  const requestRender = () => {
    if (disposed || frame) return
    frame = requestAnimationFrame(() => { frame = 0; if (!disposed) renderer.render(scene, camera) })
  }
  const release = (part: typeof current) => { if (part) for (const resource of part.resources) resource.dispose() }

  function positionLayers() {
    if (!current) return
    const config = normaliseLaminate(options.laminate, options.widthMm, options.heightMm)
    const geometry = laminatedGeometry(options.widthMm, options.heightMm, config)
    // Separation is illustrative; the physical film/insert thickness stays true.
    const gap = options.view === 'exploded' ? Math.min(options.widthMm, options.heightMm) * 0.36 : 0
    current.frontFilm.position.z = geometry.frontFilmZMm + gap
    current.backFilm.position.z = geometry.backFilmZMm - gap
    requestRender()
  }

  function resize() {
    if (disposed) return
    const width = container.clientWidth, height = container.clientHeight
    if (width <= 0 || height <= 0) return
    renderer.setSize(width, height, false)
    camera.aspect = width / height
    const geometry = laminatedGeometry(options.widthMm, options.heightMm, options.laminate)
    const bounds = current ? new THREE.Box3().setFromObject(root).getSize(new THREE.Vector3()) : new THREE.Vector3(geometry.pouchWidthMm, geometry.pouchHeightMm, 0)
    const extent = Math.max(bounds.y, bounds.x / camera.aspect)
    camera.position.set(0, 0, (extent / (2 * Math.tan(Math.PI / 12)) * 1.18 + bounds.z / 2) / zoom)
    camera.lookAt(0, 0, 0)
    camera.updateProjectionMatrix()
    requestRender()
  }

  function reset() {
    zoom = 1
    showingBack = false
    root.rotation.set(options.view === 'flat' ? 0 : -0.22, options.view === 'flat' ? 0 : -0.25, 0)
    if (options.view === 'exploded') root.rotation.set(-0.65, -0.35, 0)
    resize()
  }

  async function rebuild() {
    const serial = ++revision
    const snapshot = options
    const config = normaliseLaminate(snapshot.laminate, snapshot.widthMm, snapshot.heightMm)
    const geometry = laminatedGeometry(snapshot.widthMm, snapshot.heightMm, config)
    const group = new THREE.Group()
    const resources: Disposable[] = []
    const frontFilm = new THREE.Group(), backFilm = new THREE.Group()
    const next = { group, resources, frontFilm, backFilm }
    const own = <T extends Disposable>(resource: T): T => { resources.push(resource); return resource }
    const texture = async (svg: string, opaque = false) => {
      const value = own(new THREE.CanvasTexture(await rasterise(svg, geometry.widthMm, geometry.heightMm, opaque)))
      value.colorSpace = THREE.SRGBColorSpace
      value.anisotropy = Math.min(renderer.capabilities.getMaxAnisotropy(), 8)
      return value
    }
    const slab = (width: number, height: number, radius: number, depth: number, material: ThreeNamespace.Material | ThreeNamespace.Material[]) => {
      const shape = roundedShape(THREE, width, height, radius)
      const slabGeometry = own(new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: false, curveSegments: 20 }))
      slabGeometry.translate(0, 0, -depth / 2)
      return new THREE.Mesh(slabGeometry, material)
    }
    const face = (map: ThreeNamespace.Texture | null, radius: number, z: number, back: boolean, transparent: boolean) => {
      const material = own(new THREE.MeshBasicMaterial({ map, color: map ? '#ffffff' : '#f4f1e6', transparent, depthWrite: !transparent, side: THREE.FrontSide }))
      const mesh = new THREE.Mesh(own(faceGeometry(THREE, geometry.widthMm, geometry.heightMm, radius)), material)
      mesh.position.z = z
      if (back) mesh.rotation.y = Math.PI
      return mesh
    }
    try {
      const results = await Promise.allSettled([
        texture(snapshot.frontSvg, true),
        snapshot.backSvg ? texture(snapshot.backSvg, true) : null,
        config.frontArtworkSvg ? texture(config.frontArtworkSvg) : null,
        config.backArtworkSvg ? texture(config.backArtworkSvg) : null,
      ])
      const failure = results.find(result => result.status === 'rejected')
      if (failure?.status === 'rejected') throw failure.reason
      const maps = results.map(result => result.status === 'fulfilled' ? result.value : null)
      if (disposed || serial !== revision) { release(next); return }
      const stock = own(new THREE.MeshStandardMaterial({ color: '#e2ddcf', roughness: 0.9 }))
      const hiddenCaps = own(new THREE.MeshBasicMaterial({ visible: false }))
      group.add(slab(geometry.widthMm, geometry.heightMm, geometry.insertRadiusMm, config.insertThicknessMm, [hiddenCaps, stock]))
      const epsilon = 0.008
      group.add(face(maps[0], geometry.insertRadiusMm, config.insertThicknessMm / 2 + epsilon, false, false))
      group.add(face(maps[1], geometry.insertRadiusMm, -config.insertThicknessMm / 2 - epsilon, true, false))
      for (const [film, back, art] of [[frontFilm, false, maps[2]], [backFilm, true, maps[3]]] as const) {
        const material = own(new THREE.MeshPhysicalMaterial({
          color: config.tint,
          transparent: true,
          opacity: config.opacity,
          roughness: 1 - config.gloss,
          metalness: 0,
          clearcoat: config.gloss,
          clearcoatRoughness: Math.max(0.025, 1 - config.gloss),
          envMap: environment.texture,
          envMapIntensity: 0.5,
          depthWrite: false,
          side: THREE.DoubleSide,
        }))
        const filmMesh = slab(geometry.pouchWidthMm, geometry.pouchHeightMm, geometry.pouchRadiusMm, config.filmThicknessMm, material)
        filmMesh.renderOrder = back ? 1 : 3
        film.add(filmMesh)
        // The outline makes the sealed transparent margin readable head-on.
        const lineGeometry = own(new THREE.BufferGeometry().setFromPoints(roundedShape(THREE, geometry.pouchWidthMm, geometry.pouchHeightMm, geometry.pouchRadiusMm).getPoints(96)))
        const lineMaterial = own(new THREE.LineBasicMaterial({ color: config.tint, opacity: Math.max(0.2, config.opacity), transparent: true, depthWrite: false }))
        const rim = new THREE.LineLoop(lineGeometry, lineMaterial)
        film.add(rim)
        if (art) {
          const overprint = face(art, geometry.insertRadiusMm, (back ? -1 : 1) * (config.filmThicknessMm / 2 + epsilon), back, true)
          overprint.renderOrder = back ? 2 : 4
          film.add(overprint)
        }
        group.add(film)
      }
      if (current) { root.remove(current.group); release(current) }
      current = next
      root.add(group)
      positionLayers()
      resize()
    } catch (error) {
      release(next)
      if (!disposed && serial === revision) throw error
    }
  }

  let pointer: { id: number; x: number; y: number } | null = null
  const pointerDown = (event: PointerEvent) => {
    if (event.button !== 0) return
    pointer = { id: event.pointerId, x: event.clientX, y: event.clientY }
    canvas.setPointerCapture(event.pointerId)
    canvas.style.cursor = 'grabbing'
  }
  const pointerMove = (event: PointerEvent) => {
    if (!pointer || pointer.id !== event.pointerId) return
    root.rotation.y += (event.clientX - pointer.x) * 0.009
    root.rotation.x += (event.clientY - pointer.y) * 0.009
    pointer = { id: event.pointerId, x: event.clientX, y: event.clientY }
    requestRender()
  }
  const pointerUp = () => { pointer = null; canvas.style.cursor = 'grab' }
  const wheel = (event: WheelEvent) => {
    event.preventDefault()
    zoom = Math.min(3, Math.max(0.5, zoom * Math.exp(-event.deltaY * 0.001)))
    resize()
  }
  const keyDown = (event: KeyboardEvent) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return
    if (event.key === 'ArrowLeft') root.rotation.y -= 0.12
    else if (event.key === 'ArrowRight') root.rotation.y += 0.12
    else if (event.key === 'ArrowUp') root.rotation.x -= 0.12
    else if (event.key === 'ArrowDown') root.rotation.x += 0.12
    else if (event.key === '+' || event.key === '=') zoom = Math.min(3, zoom * 1.1)
    else if (event.key === '-') zoom = Math.max(0.5, zoom / 1.1)
    else if (event.key === 'Home') { event.preventDefault(); reset(); return }
    else return
    event.preventDefault()
    resize()
  }
  canvas.addEventListener('pointerdown', pointerDown)
  canvas.addEventListener('pointermove', pointerMove)
  canvas.addEventListener('pointerup', pointerUp)
  canvas.addEventListener('pointercancel', pointerUp)
  canvas.addEventListener('lostpointercapture', pointerUp)
  canvas.addEventListener('wheel', wheel, { passive: false })
  canvas.addEventListener('keydown', keyDown)
  const observer = new ResizeObserver(resize)
  observer.observe(container)

  function dispose() {
    if (disposed) return
    disposed = true
    revision += 1
    cancelAnimationFrame(frame)
    observer.disconnect()
    canvas.removeEventListener('pointerdown', pointerDown)
    canvas.removeEventListener('pointermove', pointerMove)
    canvas.removeEventListener('pointerup', pointerUp)
    canvas.removeEventListener('pointercancel', pointerUp)
    canvas.removeEventListener('lostpointercapture', pointerUp)
    canvas.removeEventListener('wheel', wheel)
    canvas.removeEventListener('keydown', keyDown)
    release(current)
    environment.dispose()
    renderer.dispose()
    renderer.forceContextLoss()
    canvas.remove()
  }

  reset()
  try { await rebuild() } catch (error) { dispose(); throw error }
  return {
    async update(partial) {
      if (disposed) return
      const previous = options
      const next = { ...options, ...partial }
      // Validate before committing, so a bad update leaves the existing preview usable.
      validateInsertSize(next.widthMm, next.heightMm)
      const settings = normaliseLaminate(next.laminate, next.widthMm, next.heightMm)
      options = next
      const artworkChanged = next.frontSvg !== previous.frontSvg || next.backSvg !== previous.backSvg
      const formChanged = next.widthMm !== previous.widthMm || next.heightMm !== previous.heightMm
        || JSON.stringify(settings) !== JSON.stringify(normaliseLaminate(previous.laminate, previous.widthMm, previous.heightMm))
      if (!artworkChanged && !formChanged) {
        positionLayers()
        if (next.view !== previous.view) reset()
        return
      }
      try {
        await rebuild()
        if (next.view !== previous.view) reset()
      } catch (error) {
        if (options === next) { options = previous; positionLayers(); resize() }
        const failure = error instanceof Error ? error : new Error('Could not update the laminate preview.')
        options.onError?.(failure)
        throw failure
      }
    },
    setView(view) {
      if (disposed) return
      if (!['flat', 'assembled', 'exploded'].includes(view)) throw new Error('Unknown laminated-card view.')
      options = { ...options, view }
      positionLayers()
      reset()
    },
    reset,
    flip() {
      if (disposed) return
      showingBack = !showingBack
      root.rotation.y = (showingBack ? Math.PI : 0) + (options.view === 'flat' ? 0 : -0.25)
      requestRender()
    },
    dispose,
  }
}
