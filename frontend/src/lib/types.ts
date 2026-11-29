import type { BarcodeSymbology } from './barcode'
import type { TrimCandidate } from './cardTrim'
import type { TemplateSummary } from './templates'
import type { TemplatePunch } from './layerRoles'
import type { CardDesignVariant } from './designVariants'
import type { LaminateConfig } from './laminate'

export type FieldType = 'text' | 'image' | 'barcode' | 'date'

export type TemplateMeta = {
  /** Physical preview and independent film artwork; never insert ink. */
  laminate?: LaminateConfig
  name: string
  width: number
  height: number
  unit: 'px' | 'mm'
  viewBox?: {
    x: number
    y: number
    width: number
    height: number
  }
  rawSvg: string
  objectUrl: string
  fonts: string[]
  /** Problems worth telling the user about after import. */
  warnings?: string[]
  /**
   * Rectangles in the artwork that could be the card's trim line. Detected, never
   * applied — what counts as the card changes what gets printed.
   */
  trimCandidates?: TrimCandidate[]
  /**
   * Where the card is punched for a lanyard, when the artwork says so with a
   * `punch` layer. Drives the Punch guide; the layer itself is never printed.
   */
  punch?: TemplatePunch
  /** The card area currently in force, once one has been chosen. */
  cardArea?: {
    formatId: string
    keepBleed: boolean
    bleedMm?: { top: number; right: number; bottom: number; left: number }
    /** The card's rectangle in this template's own units. */
    trimBox: { x: number; y: number; width: number; height: number }
    /** Physical size of that rectangle. */
    trimWidthMm: number
    trimHeightMm: number
  }
}

export type ImageValue = {
  fit?: 'cover' | 'contain' | 'fill'
  src: string
  offsetX?: number
  offsetY?: number
  scale?: number
}

export type CardDataValue = string | ImageValue

export type FieldDefinition = {
  dataSource?: string
  required?: boolean
  maxLines?: number
  minFontSize?: number
  letterSpacing?: number
  id: string
  label: string
  type: FieldType
  x: number
  y: number
  width?: number
  height?: number
  fontSize?: number
  color?: string
  align?: 'left' | 'center' | 'right'
  auto?: boolean
  fontFamily?: string
  fontWeight?: number
  sourceId?: string
  wrapWidth?: number
  /** Line spacing taken from the template's own tspan layout, in SVG user units. */
  lineHeight?: number
  /** For `type: 'barcode'`, which symbology to generate. */
  barcodeSymbology?: BarcodeSymbology
  /**
   * Used when the mapped value is empty — a card with no student number still
   * needs something in the barcode, and a blank one is worse than a known
   * placeholder.
   */
  defaultValue?: string
}

export type CardData = Record<string, CardDataValue>

export type TemplateExtractionResult = {
  metadata: TemplateMeta
  autoFields: FieldDefinition[]
}

export type CardDesignMode = 'template' | 'canvas'

export type PrintLayout = {
  id: string
  sourceId?: number | null
  name: string
  pageWidth: string
  pageHeight: string
  orientation: 'P' | 'L'
  cardsPerRow: number
  cardsPerPage: number
  pageMarginTop: string
  pageMarginLeft: string
  cardMarginRight: string
  cardMarginBottom: string
  cardWidth: string
  cardHeight: string
  bleedWidth: string
  bleedHeight: string
  paperSize?: string | null
  printMedia?: string | null
  instructions?: string | null
  isBuiltin: boolean
  createdAt?: string | null
}

export type CardDesign = {
  id: string
  name: string
  description?: string | null
  // Template-based design (existing)
  frontTemplateId: string | null
  backTemplateId: string | null
  frontTemplate?: TemplateSummary | null
  backTemplate?: TemplateSummary | null
  // Canvas-based design (new)
  designerMode?: CardDesignMode
  frontCanvasData?: string | null   // Fabric.js JSON
  backCanvasData?: string | null    // Fabric.js JSON
  cardWidth?: number                // mm (default: 86)
  cardHeight?: number               // mm (default: 54)
  /**
   * Alternative fronts that share this design's fields and back. The first is
   * the default and mirrors `frontTemplateId`. See lib/designVariants.ts.
   */
  variants?: CardDesignVariant[] | null
  /** Record field (position, department, grade) that picks each person's variant. */
  variantField?: string | null
  // Timestamps
  createdAt?: string | null
  updatedAt?: string | null
}
