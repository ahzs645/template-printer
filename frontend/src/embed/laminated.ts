/** Minimal host entry: Three.js and SVG sanitation; no React or app state. */
export { mountLaminatedCardPreview } from '../lib/laminatedScene'
export type { LaminatedPreviewHandle, LaminatedPreviewOptions } from '../lib/laminatedScene'
export {
  DEFAULT_LAMINATE,
  laminatedGeometry,
  normaliseLaminate,
  readLaminateMetadata,
  renderLaminateArtworkSvg,
  sanitiseLaminate,
  sanitiseLaminatedArtwork,
  writeLaminateMetadata,
} from '../lib/laminate'
export type { LaminateConfig, LaminateFace, LaminateInput, LaminatedGeometry, LaminateView } from '../lib/laminate'
