/** Physical presentation of a printed insert inside a transparent pouch.
 *
 * Sizes are millimetres. These are configurable modelling defaults, not a
 * measurement of a historical object or a printer/laminator specification.
 * Laminate artwork has the same coordinate system as the insert; it is never
 * composited into the insert's production SVG.
 */
import { sanitizeSvgMarkup } from './svgSanitizer'

export type LaminateView = 'flat' | 'assembled' | 'exploded'
export type LaminateFace = 'front' | 'back'

export type LaminateConfig = {
  version: 1
  marginMm: number
  insertRadiusMm: number
  insertThicknessMm: number
  pouchRadiusMm: number
  filmThicknessMm: number
  /** Opacity of the clear film, from 0 (clear) to 1 (opaque). */
  opacity: number
  /** Surface gloss, from 0 (matte) to 1 (polished). */
  gloss: number
  tint: string
  /** Independently printed transparent layers, aligned to the insert. */
  frontArtworkSvg?: string
  backArtworkSvg?: string
}

export type LaminateInput = Partial<Omit<LaminateConfig, 'version'>> & { version?: 1 }

export const DEFAULT_LAMINATE: Readonly<LaminateConfig> = Object.freeze({
  version: 1,
  marginMm: 2.5,
  insertRadiusMm: 3,
  insertThicknessMm: 0.3,
  pouchRadiusMm: 5.5,
  filmThicknessMm: 0.125,
  opacity: 0.12,
  gloss: 0.8,
  tint: '#e7f0e9',
})

const MAX_ARTWORK_LENGTH = 8 * 1024 * 1024
const METADATA_ID = 'template-printer-laminate'

function finite(value: unknown, fallback: number, min: number, max: number, label: string): number {
  if (value === undefined) return fallback
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new Error(`${label} must be between ${min} and ${max}.`)
  }
  return value
}

export function validateInsertSize(widthMm: number, heightMm: number): void {
  if (widthMm === undefined || heightMm === undefined) throw new Error('Insert width and height are required.')
  finite(widthMm, 0, 1, 1000, 'Insert width in mm')
  finite(heightMm, 0, 1, 1000, 'Insert height in mm')
}

/** Validate finite numbers and bound the radii to the physical shapes. */
export function normaliseLaminate(value: unknown = {}, widthMm = 85.6, heightMm = 53.98): LaminateConfig {
  validateInsertSize(widthMm, heightMm)
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid laminate settings.')
  const input = value as Record<string, unknown>
  if (input.version !== undefined && input.version !== 1) throw new Error('Unsupported laminate settings version.')
  const marginMm = finite(input.marginMm, DEFAULT_LAMINATE.marginMm, 0, 30, 'Pouch margin in mm')
  const tint = input.tint ?? DEFAULT_LAMINATE.tint
  if (typeof tint !== 'string' || !/^#[\da-f]{6}$/i.test(tint)) throw new Error('Laminate tint must be a six-digit hex colour.')
  const config: LaminateConfig = {
    version: 1,
    marginMm,
    insertRadiusMm: Math.min(finite(input.insertRadiusMm, DEFAULT_LAMINATE.insertRadiusMm, 0, 500, 'Insert radius in mm'), widthMm / 2, heightMm / 2),
    insertThicknessMm: finite(input.insertThicknessMm, DEFAULT_LAMINATE.insertThicknessMm, 0.01, 10, 'Insert thickness in mm'),
    pouchRadiusMm: Math.min(finite(input.pouchRadiusMm, DEFAULT_LAMINATE.pouchRadiusMm, 0, 530, 'Pouch radius in mm'), widthMm / 2 + marginMm, heightMm / 2 + marginMm),
    filmThicknessMm: finite(input.filmThicknessMm, DEFAULT_LAMINATE.filmThicknessMm, 0.01, 2, 'Film thickness in mm'),
    opacity: finite(input.opacity, DEFAULT_LAMINATE.opacity, 0, 1, 'Film opacity'),
    gloss: finite(input.gloss, DEFAULT_LAMINATE.gloss, 0, 1, 'Surface gloss'),
    tint: tint.toLowerCase(),
  }
  for (const key of ['frontArtworkSvg', 'backArtworkSvg'] as const) {
    const svg = input[key]
    if (svg === undefined || svg === '') continue
    if (typeof svg !== 'string' || svg.length > MAX_ARTWORK_LENGTH) throw new Error('Laminate artwork must be SVG smaller than 8 MB.')
    config[key] = svg
  }
  return config
}

export type LaminatedGeometry = {
  widthMm: number
  heightMm: number
  pouchWidthMm: number
  pouchHeightMm: number
  totalThicknessMm: number
  insertRadiusMm: number
  pouchRadiusMm: number
  marginMm: number
  /** Positions of the film centres in an assembled card. */
  frontFilmZMm: number
  backFilmZMm: number
}

export function laminatedGeometry(widthMm: number, heightMm: number, input: LaminateInput = {}): LaminatedGeometry {
  validateInsertSize(widthMm, heightMm)
  const config = normaliseLaminate(input, widthMm, heightMm)
  const filmZ = (config.insertThicknessMm + config.filmThicknessMm) / 2
  return {
    widthMm,
    heightMm,
    pouchWidthMm: widthMm + 2 * config.marginMm,
    pouchHeightMm: heightMm + 2 * config.marginMm,
    totalThicknessMm: config.insertThicknessMm + 2 * config.filmThicknessMm,
    insertRadiusMm: config.insertRadiusMm,
    pouchRadiusMm: config.pouchRadiusMm,
    marginMm: config.marginMm,
    frontFilmZMm: filmZ,
    backFilmZMm: -filmZ,
  }
}

/**
 * A preview/export must not fetch third-party resources. Keep internal SVG
 * references and embedded raster/font data only, after normal SVG sanitation.
 */
export function sanitiseLaminatedArtwork(markup: string): string {
  if (typeof markup !== 'string' || markup.length > MAX_ARTWORK_LENGTH) throw new Error('Artwork must be SVG smaller than 8 MB.')
  const clean = sanitizeSvgMarkup(markup)
  const document = new DOMParser().parseFromString(clean, 'image/svg+xml')
  const root = document.documentElement
  if (root.localName !== 'svg' || document.querySelector('parsererror')) throw new Error('The artwork is not valid SVG.')
  const viewBox = root.getAttribute('viewBox')?.trim().split(/[\s,]+/).map(Number)
  if (viewBox && (viewBox.length !== 4 || viewBox.some(value => !Number.isFinite(value)) || viewBox[2] <= 0 || viewBox[3] <= 0)) throw new Error('Artwork needs a finite, positive SVG viewBox.')
  const safeResource = (url: string) => /^(?:#|data:(?:image\/(?:png|jpeg|jpg|gif|webp);base64,|font\/(?:woff2?|ttf|otf);base64,|application\/(?:font-woff|x-font-ttf|vnd\.ms-fontobject|octet-stream);base64,))/i.test(url.trim())
  const cleanCss = (css: string) => css
    .replace(/@import\s+(?:url\([^)]*\)|["'][^"']*["'])[^;]*;?/gi, '')
    .replace(/url\(\s*(["']?)(.*?)\1\s*\)/gi, (match, _quote, url: string) => safeResource(url) ? match : 'none')
  for (const node of [root, ...Array.from(root.querySelectorAll('*'))]) {
    for (const attribute of Array.from(node.attributes)) {
      if (/(?:^|:)href$/i.test(attribute.name) && !safeResource(attribute.value)) node.removeAttribute(attribute.name)
      else if (/url\(|@import/i.test(attribute.value)) node.setAttribute(attribute.name, cleanCss(attribute.value))
    }
    if (node.localName === 'style') node.textContent = cleanCss(node.textContent ?? '')
  }
  return new XMLSerializer().serializeToString(root)
}

export function sanitiseLaminate(input: unknown, widthMm = 85.6, heightMm = 53.98): LaminateConfig {
  const config = normaliseLaminate(input, widthMm, heightMm)
  for (const key of ['frontArtworkSvg', 'backArtworkSvg'] as const) {
    if (config[key]) config[key] = sanitiseLaminatedArtwork(config[key])
  }
  return config
}

/** Export only the ink for one transparent film, on a pouch-sized artboard.
 * No tint, sheen, insert artwork, reference scan or invented back is included.
 */
export function renderLaminateArtworkSvg(widthMm: number, heightMm: number, input: LaminateInput, face: LaminateFace = 'front'): string | null {
  const config = sanitiseLaminate(input, widthMm, heightMm)
  const artwork = face === 'front' ? config.frontArtworkSvg : config.backArtworkSvg
  if (!artwork) return null
  const geometry = laminatedGeometry(widthMm, heightMm, config)
  const doc = new DOMParser().parseFromString(artwork, 'image/svg+xml')
  const art = doc.documentElement
  const viewportLength = (value: string | null, fallback: number) => {
    const match = value?.trim().match(/^([\d.]+)(mm|cm|in|pt|pc|px)?$/i)
    if (!match) return fallback
    const units: Record<string, number> = { mm: 96 / 25.4, cm: 96 / 2.54, in: 96, pt: 96 / 72, pc: 16, px: 1 }
    return Number(match[1]) * (units[match[2]?.toLowerCase()] ?? 1)
  }
  const previousWidth = viewportLength(art.getAttribute('width'), 300)
  const previousHeight = viewportLength(art.getAttribute('height'), 150)
  art.setAttribute('x', String(config.marginMm))
  art.setAttribute('y', String(config.marginMm))
  art.setAttribute('width', String(widthMm))
  art.setAttribute('height', String(heightMm))
  art.setAttribute('preserveAspectRatio', 'none')
  // Artwork with physical dimensions but no viewBox needs an explicit user space.
  if (!art.hasAttribute('viewBox')) art.setAttribute('viewBox', `0 0 ${previousWidth} ${previousHeight}`)
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${geometry.pouchWidthMm}mm" height="${geometry.pouchHeightMm}mm" viewBox="0 0 ${geometry.pouchWidthMm} ${geometry.pouchHeightMm}"><title>${face === 'front' ? 'Front' : 'Back'} laminate artwork</title>${new XMLSerializer().serializeToString(art)}</svg>`
}

/** Metadata survives a saved SVG/package without becoming printed artwork. */
export function writeLaminateMetadata(svg: string, input: LaminateInput | null): string {
  const doc = new DOMParser().parseFromString(svg, 'image/svg+xml')
  const root = doc.documentElement
  if (root.localName !== 'svg' || doc.querySelector('parsererror')) throw new Error('Cannot attach laminate settings to invalid SVG.')
  root.querySelector(`metadata[id="${METADATA_ID}"]`)?.remove()
  if (input) {
    const node = doc.createElementNS('http://www.w3.org/2000/svg', 'metadata')
    node.setAttribute('id', METADATA_ID)
    node.textContent = JSON.stringify(sanitiseLaminate(input, 1000, 1000))
    root.insertBefore(node, root.firstChild)
  }
  return new XMLSerializer().serializeToString(root)
}

export function readLaminateMetadata(root: Element): LaminateConfig | undefined {
  const content = root.querySelector(`metadata[id="${METADATA_ID}"]`)?.textContent
  if (!content) return undefined
  try {
    return sanitiseLaminate(JSON.parse(content), 1000, 1000)
  } catch (error) {
    throw new Error(`The SVG's laminate settings could not be read: ${error instanceof Error ? error.message : 'invalid settings'}`)
  }
}
