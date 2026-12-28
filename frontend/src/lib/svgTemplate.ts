import { parseAbsoluteSvgLength, coordinatePercent, normalizeCardFields, isBoundField, hasCardValue, validateProductionCard, replaceCardImage } from './cardRecreation'
import opentype from 'opentype.js'

import { generateBarcodeSvg, isBarcodeFontFamily } from './barcode'
import { detectTrimCandidates, isWorthSuggesting, readDeclaredCardArea } from './cardTrim'
import { findTemplatePunch, removeNonPrintingLayers } from './layerRoles'
import { readLaminateMetadata } from './laminate'
import { isImageFieldName } from './standardFields'
import { parseBarcodeLayerId } from './standardFields'
import type {
  CardData,
  CardDataValue,
  FieldDefinition,
  FieldType,
  ImageValue,
  TemplateExtractionResult,
  TemplateMeta,
} from './types'

const GENERIC_FONT_FAMILIES = new Set(['serif', 'sans-serif', 'monospace', 'cursive', 'fantasy', 'system-ui'])
const PLACEHOLDER_PATTERN = /\{\{(field|image|barcode|date):([a-zA-Z0-9_-]+)\}\}/
const SVG_NS = 'http://www.w3.org/2000/svg'

export function readNumeric(value: string | null | undefined): number | undefined {
  if (!value) return undefined
  const sanitized = value.trim()
  if (!sanitized) return undefined
  const numeric = parseFloat(sanitized)
  return Number.isFinite(numeric) ? numeric : undefined
}

export function parseUnit(value: string | null | undefined): { numeric?: number; unit?: 'mm' | 'px' } { return parseAbsoluteSvgLength(value) }

function detectFieldType(rawType: string): FieldType {
  switch (rawType) {
    case 'image':
      return 'image'
    case 'barcode':
      return 'barcode'
    case 'date':
      return 'date'
    default:
      return 'text'
  }
}

export function toPercent(value: number | undefined, total: number | undefined, fallback: number): number { return coordinatePercent(value,total,fallback) }

export function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max)
}

function ensureNodeId(node: Element, prefix: string, index: number): string {
  const existing = node.getAttribute('id')?.trim()
  if (existing) return existing
  const generated = `${prefix}-${index}`
  node.setAttribute('id', generated)
  return generated
}

function parseTranslate(value: string | null | undefined): { x?: number; y?: number } {
  if (!value) return {}
  const match = value.match(/translate\(([^)]+)\)/i)
  if (!match) return {}
  const parts = match[1]
    .split(/[\s,]+/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map(parseFloat)
  if (parts.length === 0) return {}
  return { x: Number.isFinite(parts[0]) ? parts[0] : undefined, y: Number.isFinite(parts[1]) ? parts[1] : undefined }
}

function parseFontFamily(value: string | null | undefined): string | undefined {
  if (!value) return undefined
  const entries = value
    .split(',')
    .map((part) => part.replace(/['";]/g, '').trim())
    .filter(Boolean)
  return entries[0]
}

function parseFontWeight(value: string | null | undefined): number | undefined {
  if (!value) return undefined
  const normalized = value.replace(/['";]/g, '').trim().toLowerCase()
  if (normalized === 'bold') return 700
  if (normalized === 'normal') return 400
  const parsed = Number.parseInt(normalized, 10)
  return Number.isFinite(parsed) ? parsed : undefined
}

function getFontFamily(node: Element, cssStyles?: CssTextStyles): string | undefined {
  const direct = parseFontFamily(node.getAttribute('font-family'))
  if (direct) return direct
  const styleAttr = node.getAttribute('style')
  if (styleAttr) {
    const styleMatch = styleAttr.match(/font-family\s*:\s*([^;]+)/i)
    const parsed = styleMatch ? parseFontFamily(styleMatch[1]) : undefined
    if (parsed) return parsed
  }
  return cssStyles ? readCssTextStyle(node, cssStyles, 'fontFamily') : undefined
}

function getFontWeight(node: Element, cssStyles?: CssTextStyles): number | undefined {
  const attr = parseFontWeight(node.getAttribute('font-weight'))
  if (attr !== undefined) return attr
  const styleAttr = node.getAttribute('style')
  if (styleAttr) {
    const styleMatch = styleAttr.match(/font-weight\s*:\s*([^;]+)/i)
    const parsed = styleMatch ? parseFontWeight(styleMatch[1]) : undefined
    if (parsed !== undefined) return parsed
  }
  return cssStyles ? readCssTextStyle(node, cssStyles, 'fontWeight') : undefined
}

function getFillColor(node: Element, cssStyles?: CssTextStyles): string | undefined {
  const attr = node.getAttribute('fill')
  if (attr && attr.toLowerCase() !== 'none') return attr
  const styleAttr = node.getAttribute('style')
  if (styleAttr) {
    const styleMatch = styleAttr.match(/fill\s*:\s*([^;]+)/i)
    const color = styleMatch ? styleMatch[1].trim() : undefined
    if (color && color.toLowerCase() !== 'none') return color
  }
  return cssStyles ? readCssTextStyle(node, cssStyles, 'fill') : undefined
}

function getTextPosition(node: Element): { x?: number; y?: number } {
  const translate = parseTranslate(node.getAttribute('transform'))
  const xAttr = readNumeric(node.getAttribute('x'))
  const yAttr = readNumeric(node.getAttribute('y'))

  let x = translate.x ?? 0
  let y = translate.y ?? 0

  if (xAttr !== undefined) x += xAttr
  if (yAttr !== undefined) y += yAttr

  const tspan = node.querySelector('tspan')
  if (tspan) {
    const tspanX = readNumeric(tspan.getAttribute('x'))
    const tspanY = readNumeric(tspan.getAttribute('y'))
    if (tspanX !== undefined) x = (translate.x ?? 0) + tspanX
    if (tspanY !== undefined) y = (translate.y ?? 0) + tspanY
  }

  return { x, y }
}

function sanitizeIdentifier(value: string | null | undefined): string {
  if (!value) return ''
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

function slugify(value: string): string {
  const normalized = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return normalized || 'text'
}

function asImageValue(value: CardDataValue | undefined): ImageValue | undefined {
  if (!value || typeof value !== 'object') return undefined
  if (!('src' in value)) return undefined
  return value as ImageValue
}

type CssTextStyle = {
  fontSize?: number
  fontFamily?: string
  fontWeight?: number
  fill?: string
}

type CssTextStyles = Map<string, CssTextStyle>

/**
 * Parse CSS rules from SVG <style> blocks and build a map of class -> text styles.
 *
 * Illustrator (and most vector editors) exports text styling as `.cls-1 { ... }`
 * rules rather than inline attributes, so anything that reads styling straight
 * off an element has to consult this map as well.
 */
function parseCssTextStyles(svg: Document): CssTextStyles {
  const styleMap: CssTextStyles = new Map()
  const styleElements = svg.querySelectorAll('style')

  for (const styleEl of styleElements) {
    const cssText = styleEl.textContent || ''
    // Match CSS rules like: .cls-5 { font-size: 10.6px; } or .cls-3, .cls-4, .cls-5 { font-size: 10.6px; }
    const rulePattern = /([^{}]+)\{([^}]*)\}/g
    let match
    while ((match = rulePattern.exec(cssText)) !== null) {
      const selectors = match[1]
      const declarations = match[2]

      const declared: CssTextStyle = {}

      const fontSizeMatch = declarations.match(/font-size\s*:\s*([0-9.]+)(?:px)?/i)
      if (fontSizeMatch) {
        const fontSize = parseFloat(fontSizeMatch[1])
        if (Number.isFinite(fontSize)) declared.fontSize = fontSize
      }

      const fontFamilyMatch = declarations.match(/font-family\s*:\s*([^;]+)/i)
      if (fontFamilyMatch) {
        const fontFamily = parseFontFamily(fontFamilyMatch[1])
        if (fontFamily) declared.fontFamily = fontFamily
      }

      const fontWeightMatch = declarations.match(/font-weight\s*:\s*([^;]+)/i)
      if (fontWeightMatch) {
        const fontWeight = parseFontWeight(fontWeightMatch[1])
        if (fontWeight !== undefined) declared.fontWeight = fontWeight
      }

      const fillMatch = declarations.match(/fill\s*:\s*([^;]+)/i)
      if (fillMatch) {
        const fill = fillMatch[1].trim()
        if (fill && fill.toLowerCase() !== 'none') declared.fill = fill
      }

      if (Object.keys(declared).length === 0) continue

      // Extract class names from selectors (e.g., ".cls-5" -> "cls-5")
      const classPattern = /\.([a-zA-Z0-9_-]+)/g
      let classMatch
      while ((classMatch = classPattern.exec(selectors)) !== null) {
        const className = classMatch[1]
        styleMap.set(className, { ...styleMap.get(className), ...declared })
      }
    }
  }

  return styleMap
}

/**
 * Look up a single CSS text property for an element, checking the element's own
 * classes first and then the classes of its first tspan (Illustrator often puts
 * the styling on the tspan rather than the <text> wrapper).
 */
function readCssTextStyle<K extends keyof CssTextStyle>(
  node: Element,
  cssStyles: CssTextStyles,
  property: K,
): CssTextStyle[K] | undefined {
  const own = readCssTextStyleForElement(node, cssStyles, property)
  if (own !== undefined) return own

  const tspan = node.querySelector('tspan')
  return tspan ? readCssTextStyleForElement(tspan, cssStyles, property) : undefined
}

/**
 * Look up a CSS text property using only the classes declared on this element.
 */
function readCssTextStyleForElement<K extends keyof CssTextStyle>(
  element: Element,
  cssStyles: CssTextStyles,
  property: K,
): CssTextStyle[K] | undefined {
  const classAttr = element.getAttribute('class')
  if (!classAttr) return undefined

  const classes = classAttr.split(/\s+/)
  // Later classes win, mirroring how the browser resolves equal-specificity rules.
  for (let i = classes.length - 1; i >= 0; i -= 1) {
    const value = cssStyles.get(classes[i])?.[property]
    if (value !== undefined) return value
  }
  return undefined
}

/**
 * Get font size for an element, checking attributes, style attribute, and CSS classes
 */
function getFontSize(node: Element, cssStyles: CssTextStyles): number | undefined {
  // 1. Check direct font-size attribute
  const attrSize = readNumeric(node.getAttribute('font-size'))
  if (attrSize !== undefined) return attrSize

  // 2. Check style attribute
  const styleAttr = node.getAttribute('style')
  if (styleAttr) {
    const styleMatch = styleAttr.match(/font-size\s*:\s*([0-9.]+)(?:px)?/i)
    if (styleMatch) {
      const size = parseFloat(styleMatch[1])
      if (Number.isFinite(size)) return size
    }
  }

  // 3. Check CSS classes on the element, then on its first tspan
  return readCssTextStyle(node, cssStyles, 'fontSize')
}

/**
 * Read the visual line layout of a text element.
 *
 * tspans are grouped by their effective y position, so words that an editor
 * split for kerning are rejoined, and the spacing between the first two lines
 * is reported so replacement text can keep the template's own leading.
 */
function readTextLayout(textElement: Element): { lines: string[]; lineHeight?: number } {
  const tspans = Array.from(textElement.querySelectorAll('tspan'))
  if (tspans.length === 0) {
    const content = textElement.textContent?.trim()
    return { lines: content ? [content] : [] }
  }

  const lineGroups = new Map<number, string[]>()
  let currentY = 0

  for (const tspan of tspans) {
    const yAttr = readNumeric(tspan.getAttribute('y'))
    const dyAttr = readNumeric(tspan.getAttribute('dy'))

    if (yAttr !== undefined) {
      currentY = yAttr
    } else if (dyAttr !== undefined) {
      currentY += dyAttr
    }

    const roundedY = Math.round(currentY * 100) / 100
    const existing = lineGroups.get(roundedY) || []
    existing.push(tspan.textContent || '')
    lineGroups.set(roundedY, existing)
  }

  const ordered = Array.from(lineGroups.entries()).sort(([a], [b]) => a - b)
  const lines = ordered.map(([, texts]) => texts.join('').trim()).filter((line) => line.length > 0)

  let lineHeight: number | undefined
  if (ordered.length > 1) {
    const spacing = ordered[1][0] - ordered[0][0]
    if (Number.isFinite(spacing) && spacing > 0) lineHeight = spacing
  }

  return { lines, lineHeight }
}

/**
 * Read the visual lines of a text element, rejoining tspans that belong to the
 * same line. Exported for the field mapping UI, which shows the placeholder
 * text sitting in each layer.
 */
export function readTextElementLines(textElement: Element): string[] {
  return readTextLayout(textElement).lines
}

/**
 * Measure the widest line of text using an offscreen canvas.
 * Returns width in the same units as fontSize (SVG user units).
 */
function measureWidestLine(
  lines: string[],
  fontFamily: string | undefined,
  fontSize: number,
  fontWeight: number | undefined,
): number | undefined {
  try {
    const canvas = document.createElement('canvas')
    const ctx = canvas.getContext('2d')
    if (!ctx) return undefined

    ctx.font = buildCanvasFontString(fontFamily, fontWeight, fontSize)

    let maxWidth = 0
    for (const line of lines) {
      const width = ctx.measureText(line).width
      if (width > maxWidth) maxWidth = width
    }

    return maxWidth > 0 ? maxWidth : undefined
  } catch {
    return undefined
  }
}

/**
 * Word-wrap text to fit within maxWidth using canvas text measurement.
 */
function wrapTextToLines(
  text: string,
  maxWidth: number,
  fontFamily: string | undefined,
  fontWeight: number | undefined,
  fontSize: number,
): string[] {
  try {
    const canvas = document.createElement('canvas')
    const ctx = canvas.getContext('2d')
    if (!ctx) return text.split(/\r?\n/)

    ctx.font = buildCanvasFontString(fontFamily, fontWeight, fontSize)

    const paragraphs = text.split(/\r?\n/)
    const result: string[] = []

    for (const paragraph of paragraphs) {
      if (!paragraph.trim()) {
        result.push('')
        continue
      }

      const words = paragraph.split(/\s+/)
      let currentLine = ''

      for (const word of words) {
        const testLine = currentLine ? `${currentLine} ${word}` : word
        if (ctx.measureText(testLine).width <= maxWidth || !currentLine) {
          currentLine = testLine
        } else {
          result.push(currentLine)
          currentLine = word
        }
      }

      if (currentLine) result.push(currentLine)
    }

    return result.length > 0 ? result : ['']
  } catch {
    return text.split(/\r?\n/)
  }
}

function extractTextFields(svg: Document, dimensions: { width?: number; height?: number }): FieldDefinition[] {
  const textNodes = Array.from(svg.querySelectorAll('text'))
  const fields: FieldDefinition[] = []
  const cssStyles = parseCssTextStyles(svg)
  let index = 1

  for (const node of textNodes) {
    if (node.closest('defs')) continue
    const content = node.textContent?.replace(/\s+/g, ' ').trim()
    if (!content) continue

    const { x, y } = getTextPosition(node)
    const fontFamily = getFontFamily(node, cssStyles)
    const fontSize = getFontSize(node, cssStyles) ?? 16
    const fontWeight = getFontWeight(node, cssStyles)
    const color = getFillColor(node, cssStyles) ?? '#000000'
    const anchor = node.getAttribute('text-anchor')?.toLowerCase()
    const align: FieldDefinition['align'] = anchor === 'middle' ? 'center' : anchor === 'end' ? 'right' : 'left'

    // Detect multi-line tspan layout, and reuse the template's own line spacing
    // and widest line as the wrap budget.
    const { lines: lineTexts, lineHeight } = readTextLayout(node)
    const isMultiLine = lineTexts.length > 1
    let wrapWidth: number | undefined
    if (isMultiLine) {
      wrapWidth = measureWidestLine(lineTexts, fontFamily, fontSize, fontWeight)
    }

    const sourceId = ensureNodeId(node, 'text-field', index)
    const idBaseFromSource = sanitizeIdentifier(sourceId)
    const idBase = idBaseFromSource || slugify(content)
    const id = `${idBase || 'text'}_${index}`

    const barcodeLayer = parseBarcodeLayerId(sourceId)

    fields.push({
      id,
      // Editors split a single word across tspans to apply kerning, so the raw
      // textContent runs them together ("ParniyaPeykamiyan"). Rebuild the label
      // from the grouped lines instead.
      label: lineTexts.join(' ') || content,
      type: 'text',
      x: toPercent(x, dimensions.width, 10 + index * 5),
      y: toPercent(y, dimensions.height, 10 + index * 5),
      fontSize,
      color,
      align,
      auto: true,
      fontFamily,
      fontWeight,
      sourceId,
      wrapWidth: barcodeLayer ? undefined : wrapWidth,
      lineHeight,
      ...(barcodeLayer
        ? { type: 'barcode' as const, barcodeSymbology: barcodeLayer.symbology }
        : {}),
    })

    index += 1
  }

  return dedupeFields(fields)
}

/**
 * Find the placeholders that hold an image.
 *
 * A designer might draw one as a group, as a plain rectangle, or as an empty
 * <image>, so all three count. The id has to name an image field (photo,
 * signature, logo) or read like one.
 */
function extractImagePlaceholders(svg: Document, dimensions: { width?: number; height?: number }): FieldDefinition[] {
  const candidates = Array.from(svg.querySelectorAll('g[id], rect[id], image[id]'))
  const fields: FieldDefinition[] = []
  const claimed: Element[] = []
  let index = 1

  for (const node of candidates) {
    const id = node.getAttribute('id')
    if (!id) continue
    if (node.closest('defs')) continue
    if (PLACEHOLDER_PATTERN.test(id)) continue
    if (!/photo|image/i.test(id) && !isImageFieldName(id)) continue
    // A group and a rectangle inside it are the same placeholder, not two.
    if (claimed.some((element) => element !== node && element.contains(node))) continue

    // A group carries its geometry on the first rectangle inside it.
    const box = node.tagName.toLowerCase() === 'g' ? node.querySelector('rect') : node
    const width = readNumeric(box?.getAttribute('width'))
    const height = readNumeric(box?.getAttribute('height'))
    if (width === undefined || height === undefined) continue

    const x = readNumeric(box?.getAttribute('x'))
    const y = readNumeric(box?.getAttribute('y'))
    const sourceId = ensureNodeId(node, 'image-field', index)
    claimed.push(node)

    fields.push({
      id: slugify(id) || `image_${index}`,
      label: toLabel(id),
      type: 'image',
      x: toPercent(x, dimensions.width, 10 + index * 5),
      y: toPercent(y, dimensions.height, 10 + index * 5),
      width: toPercent(width, dimensions.width, 20),
      height: toPercent(height, dimensions.height, 20),
      auto: true,
      sourceId,
    })

    index += 1
  }

  return dedupeFields(fields)
}

/**
 * Font families that only appear on layers which are replaced by generated
 * barcodes. Those layers never render as text, so the font is not needed.
 */
function collectRedundantBarcodeFonts(svg: Document, cssStyles: CssTextStyles): Set<string> {
  const barcodeOnly = new Set<string>()
  const usedElsewhere = new Set<string>()

  for (const node of Array.from(svg.querySelectorAll('text'))) {
    if (node.closest('defs')) continue
    const family = getFontFamily(node, cssStyles)
    if (!family) continue
    if (parseBarcodeLayerId(node.getAttribute('id') || '')) barcodeOnly.add(family)
    else usedElsewhere.add(family)
  }

  for (const family of usedElsewhere) barcodeOnly.delete(family)
  return barcodeOnly
}

export function extractFontFamilies(svg: Document): string[] {
  const fonts = new Set<string>()

  // Extract from font-family attributes and inline styles on elements
  const candidateNodes = svg.querySelectorAll('[font-family], text')
  candidateNodes.forEach((node) => {
    if (node instanceof SVGElement && node.closest('defs')) return
    const family = getFontFamily(node as Element)
    if (family) fonts.add(family)
  })

  // Extract from <style> blocks (CSS rules)
  const styleElements = svg.querySelectorAll('style')
  styleElements.forEach((styleEl) => {
    const cssText = styleEl.textContent || ''
    // Match font-family declarations in CSS
    const fontFamilyRegex = /font-family\s*:\s*([^;}\n]+)/gi
    let match: RegExpExecArray | null
    while ((match = fontFamilyRegex.exec(cssText)) !== null) {
      const parsed = parseFontFamily(match[1])
      if (parsed) fonts.add(parsed)
    }
  })

  // Drop families only used by layers that become generated barcodes.
  for (const family of collectRedundantBarcodeFonts(svg, parseCssTextStyles(svg))) {
    fonts.delete(family)
  }

  // A generic family is whatever the browser picks: nothing to load or embed.
  for (const family of Array.from(fonts)) {
    if (GENERIC_FONT_FAMILIES.has(family.toLowerCase())) fonts.delete(family)
  }

  return Array.from(fonts)
}

export function buildFontFamilyStack(fontFamily?: string): string {
  if (!fontFamily) {
    return 'Inter, "Segoe UI", sans-serif'
  }
  const sanitized = fontFamily.replace(/['"]/g, '').trim()
  if (!sanitized) {
    return 'Inter, "Segoe UI", sans-serif'
  }
  const needsQuotes = /\s/.test(sanitized)
  const primary = needsQuotes ? `"${sanitized}"` : sanitized
  return `${primary}, "Inter", "Segoe UI", sans-serif`
}

export function buildCanvasFontString(fontFamily: string | undefined, fontWeight: number | undefined, fontSize: number): string {
  const weight = typeof fontWeight === 'number' && Number.isFinite(fontWeight) ? fontWeight : 400
  const stack = buildFontFamilyStack(fontFamily)
  return `${weight} ${fontSize}px ${stack}`
}

function extractPlaceholders(svg: Document, dimensions: { width?: number; height?: number }): FieldDefinition[] {
  const nodes = Array.from(svg.querySelectorAll('[id]'))
  const fields: FieldDefinition[] = []
  const cssStyles = parseCssTextStyles(svg)
  let fallbackOffset = 10
  let index = 0

  for (const node of nodes) {
    const rawId = node.getAttribute('id')
    if (!rawId) continue
    const match = rawId.match(PLACEHOLDER_PATTERN)
    if (!match) continue

    const [, type, name] = match
    const fieldType = detectFieldType(type)

    const x = readNumeric(node.getAttribute('x'))
    const y = readNumeric(node.getAttribute('y'))
    const width = readNumeric(node.getAttribute('width'))
    const height = readNumeric(node.getAttribute('height'))

    const xPercent = toPercent(x, dimensions.width, fallbackOffset)
    const yPercent = toPercent(y, dimensions.height, fallbackOffset)
    const widthPercent = width !== undefined ? toPercent(width, dimensions.width, 20) : undefined
    const heightPercent = height !== undefined ? toPercent(height, dimensions.height, 10) : undefined
    const fontFamily = getFontFamily(node, cssStyles)
    const fontWeight = getFontWeight(node, cssStyles)
    const color = getFillColor(node, cssStyles) ?? '#000000'
    const anchor = node.getAttribute('text-anchor')?.toLowerCase()
    const align: FieldDefinition['align'] = anchor === 'middle' ? 'center' : anchor === 'end' ? 'right' : 'left'
    const sourceId = ensureNodeId(node, 'placeholder-field', index)

    fields.push({
      id: name,
      label: toLabel(name),
      type: fieldType,
      x: xPercent,
      y: yPercent,
      width: widthPercent,
      height: heightPercent,
      fontSize: getFontSize(node, cssStyles) ?? 16,
      color,
      align,
      auto: true,
      fontFamily,
      fontWeight,
      sourceId,
    })

    fallbackOffset += 8
    index += 1
  }

  return dedupeFields(fields)
}

function dedupeFields(fields: FieldDefinition[]): FieldDefinition[] {
  const seen = new Map<string, number>()
  return fields.map((field) => {
    const key = field.sourceId ?? field.id
    const existing = seen.get(key)
    if (existing === undefined) {
      seen.set(key, 1)
      return field
    }
    const newCount = existing + 1
    seen.set(key, newCount)
    return {
      ...field,
      id: `${field.id}-${newCount}`,
      label: `${field.label} (${newCount})`,
      auto: field.auto,
      sourceId: field.sourceId,
    }
  })
}

function toLabel(value: string): string {
  return value
    .replace(/[-_]+/g, ' ')
    .replace(/\b\w/g, (letter) => letter.toUpperCase())
}

export async function parseTemplate(file: File): Promise<TemplateExtractionResult> {
  const rawSvg = await file.text()
  return parseTemplateString(rawSvg, file.name)
}

export async function parseTemplateString(rawSvg: string, fileName = 'template.svg'): Promise<TemplateExtractionResult> {
  const doc = new DOMParser().parseFromString(rawSvg, 'image/svg+xml')
  const svgNode = doc.querySelector('svg')
  if (!svgNode || doc.querySelector('parsererror')) throw new Error('Uploaded file does not contain valid SVG.')
  const widthInfo = parseUnit(svgNode.getAttribute('width'))
  const heightInfo = parseUnit(svgNode.getAttribute('height'))
  const numbers = svgNode.getAttribute('viewBox')?.trim().split(/[\s,]+/).map(Number)
  if (numbers && (numbers.length !== 4 || numbers.some(n => !Number.isFinite(n)) || numbers[2] <= 0 || numbers[3] <= 0)) throw new Error('The SVG viewBox must have finite coordinates and positive dimensions.')
  const viewBox = numbers ? {x:numbers[0],y:numbers[1],width:numbers[2],height:numbers[3]} : undefined
  const unit: 'mm' | 'px' = widthInfo.unit === 'mm' || heightInfo.unit === 'mm' ? 'mm' : 'px'
  const convert = (value: typeof widthInfo, fallback: number) => value.numeric !== undefined ? value.numeric * (unit === 'mm' && value.unit === 'px' ? 25.4 / 96 : 1) : fallback * (unit === 'mm' ? 25.4 / 96 : 1)
  const width = convert(widthInfo, viewBox?.width ?? 85.6*96/25.4)
  const height = convert(heightInfo, viewBox?.height ?? 53.98*96/25.4)
  if (width <= 0 || height <= 0) throw new Error('The SVG must have a positive width and height.')
  const fonts = extractFontFamilies(doc), warnings = collectTemplateWarnings(doc, fonts)
  const canvasBox = viewBox ?? {x:0,y:0,width:width*(unit==='mm'?96/25.4:1),height:height*(unit==='mm'?96/25.4:1)}
  const trimCandidates = detectTrimCandidates(doc,canvasBox).filter(candidate=>isWorthSuggesting(candidate,canvasBox))
  // Placeholder templates name their text fields explicitly, so their other text stays artwork.
  const placeholders = extractPlaceholders(doc,canvasBox)
  const legacy = [...placeholders,...(placeholders.length > 0 ? [] : extractTextFields(doc,canvasBox)),...extractImagePlaceholders(doc,canvasBox)]
  const autoFields = normalizeCardFields(doc,{width,height,unit,viewBox},legacy)
  const laminate = readLaminateMetadata(svgNode)
  const normalizedSvg = new XMLSerializer().serializeToString(svgNode)
  const objectUrl = URL.createObjectURL(new Blob([normalizedSvg],{type:'image/svg+xml'}))
  // A template that already says which rectangle is the card (and where it is
  // punched) carries that with it, so it prints at the right size every time it
  // is opened rather than only in the session the card area was set.
  const cardArea = readDeclaredCardArea(svgNode, canvasBox, {width, height, unit})
  const punch = findTemplatePunch(doc) ?? undefined
  return {metadata:{name:fileName,width,height,unit,rawSvg:normalizedSvg,objectUrl,viewBox,fonts,warnings:warnings.length?warnings:undefined,trimCandidates:trimCandidates.length&&!cardArea?trimCandidates:undefined,...(cardArea?{cardArea}:{}),...(punch?{punch}:{}),...(laminate?{laminate}:{})},autoFields}
}

/**
 * Rewrite the ids and CSS class names inside an SVG so several of them can
 * share one HTML document without colliding.
 *
 * Illustrator names every class `cls-1`, `cls-2`, ... and every layer `Layer_1`,
 * so a card front and a card back inlined side by side end up fighting over the
 * same names: an inline <style> block is document-global, and the last one
 * loaded wins. On the reference artwork this makes the back card's
 * `.cls-1 { fill: none }` erase the name on the front card.
 *
 * Handles ids, `url(#...)` and `href="#..."` references (in attributes and
 * inside <style> text), and class names declared in the SVG's own stylesheet.
 */
export function scopeSvgElement(root: Element, prefix: string): void {
  if (!prefix) return

  const elements: Element[] = [root, ...Array.from(root.querySelectorAll('*'))]

  // 1. Collect and rename ids.
  const idMap = new Map<string, string>()
  for (const element of elements) {
    const id = element.getAttribute('id')
    if (!id) continue
    const scopedId = `${prefix}${id}`
    idMap.set(id, scopedId)
    element.setAttribute('id', scopedId)
  }

  // 2. Collect the class names this SVG's own stylesheet declares. Classes that
  //    only appear in a class attribute carry no styling, so leave them alone.
  const styleElements = elements.filter((element) => element.tagName.toLowerCase() === 'style')
  const classMap = new Map<string, string>()
  for (const styleEl of styleElements) {
    const css = styleEl.textContent || ''
    for (const match of css.matchAll(CSS_CLASS_SELECTOR_PATTERN)) {
      classMap.set(match[1], `${prefix}${match[1]}`)
    }
  }

  // 3. Rewrite the stylesheet itself.
  for (const styleEl of styleElements) {
    let css = styleEl.textContent || ''
    css = css.replace(CSS_CLASS_SELECTOR_PATTERN, (match, name: string) => {
      const scoped = classMap.get(name)
      return scoped ? `.${scoped}` : match
    })
    css = css.replace(URL_REFERENCE_PATTERN, (match, id: string) => {
      const scoped = idMap.get(id)
      return scoped ? `url(#${scoped})` : match
    })
    styleEl.textContent = css
  }

  // 4. Rewrite class attributes and any attribute referencing an id.
  for (const element of elements) {
    const classAttr = element.getAttribute('class')
    if (classAttr) {
      const scoped = classAttr
        .split(/\s+/)
        .filter(Boolean)
        .map((name) => classMap.get(name) ?? name)
        .join(' ')
      element.setAttribute('class', scoped)
    }

    if (idMap.size === 0) continue

    for (const attr of Array.from(element.attributes)) {
      const { name, value } = attr
      if ((name === 'href' || name === 'xlink:href') && value.startsWith('#')) {
        const scoped = idMap.get(value.slice(1))
        if (scoped) element.setAttribute(name, `#${scoped}`)
        continue
      }
      if (value.includes('url(#')) {
        element.setAttribute(
          name,
          value.replace(URL_REFERENCE_PATTERN, (match, id: string) => {
            const scoped = idMap.get(id)
            return scoped ? `url(#${scoped})` : match
          }),
        )
      }
    }
  }
}

// A CSS class selector: a dot followed by an identifier. The leading
// [_a-zA-Z-] requirement keeps it from matching decimals such as `.26px`.
const CSS_CLASS_SELECTOR_PATTERN = /\.(-?[_a-zA-Z][\w-]*)/g
const URL_REFERENCE_PATTERN = /url\(\s*#([^)\s]+)\s*\)/g

/**
 * String form of {@link scopeSvgElement}, for markup that is about to be
 * injected into a page alongside other SVGs.
 */
export function scopeSvgMarkup(svgMarkup: string, prefix: string): string {
  if (!svgMarkup || !prefix) return svgMarkup
  try {
    const doc = new DOMParser().parseFromString(svgMarkup, 'image/svg+xml')
    const root = doc.documentElement
    if (!root || root.querySelector('parsererror')) return svgMarkup
    scopeSvgElement(root, prefix)
    return new XMLSerializer().serializeToString(root)
  } catch (error) {
    console.error('Failed to scope SVG markup', error)
    return svgMarkup
  }
}

/**
 * Turn an arbitrary string into something usable as an id and class prefix.
 */
export function toSvgScopePrefix(value: string): string {
  const cleaned = value.replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '')
  return cleaned ? `${cleaned}-` : ''
}

/**
 * Problems worth raising as soon as a template is imported.
 */
function collectTemplateWarnings(doc: Document, fonts: string[]): string[] {
  const warnings: string[] = []

  const barcodeFonts = fonts.filter(isBarcodeFontFamily)
  if (barcodeFonts.length > 0) {
    const cssStyles = parseCssTextStyles(doc)
    const drawnWithFont = Array.from(doc.querySelectorAll('text')).filter((node) => {
      if (node.closest('defs')) return false
      const family = getFontFamily(node, cssStyles)
      return isBarcodeFontFamily(family) && !parseBarcodeLayerId(node.getAttribute('id') || '')
    })

    if (drawnWithFont.length > 0) {
      warnings.push(
        `This template draws ${drawnWithFont.length} barcode${drawnWithFont.length === 1 ? '' : 's'} ` +
          `with the "${barcodeFonts.join('", "')}" font. Rename the layer to barcode_<symbology> ` +
          '(e.g. barcode_codabar_studentId) to generate a real barcode instead — a font-drawn barcode ' +
          'prints as plain text if the font is missing, and carries no start/stop characters or quiet zone.',
      )
    }
  }

  return warnings
}

export type RenderOptions = {
  mode?: 'preview' | 'production'
  /**
   * Keep guide layers (bleed, safe area) in the output. Defaults to true while
   * previewing and is always false in production: guides are for the designer,
   * not the card.
   */
  guides?: boolean
}

export function renderSvgWithData(template: TemplateMeta, fields: FieldDefinition[], cardData: CardData, options: RenderOptions = {}): string {
  const doc = new DOMParser().parseFromString(template.rawSvg, 'image/svg+xml')
  const svgRoot = doc.documentElement, production = options.mode === 'production'
  // Presentation metadata belongs to saved sources, never a rendered print face.
  svgRoot.querySelector('metadata[id="template-printer-laminate"]')?.remove()
  removeNonPrintingLayers(svgRoot, {keepGuides: !production && options.guides !== false})
  if (production) validateProductionCard(fields,cardData)
  bakeCssTextStyles(doc)
  for (const field of fields) {
    if (!field.sourceId) continue
    const target = doc.getElementById(field.sourceId)
    if (!target) continue
    const hasKey = Object.prototype.hasOwnProperty.call(cardData,field.id), supplied = cardData[field.id]
    if (!hasCardValue(supplied) && (hasKey || (production && isBoundField(field))) && !field.defaultValue?.trim()) {
      if (field.type === 'image') {
        target.querySelectorAll('image').forEach(image=>image.remove())
        if (target.tagName.toLowerCase() === 'image') {target.removeAttribute('href');target.removeAttribute('xlink:href')}
      } else target.textContent = ''
      continue
    }
    if (field.type === 'image') {applySvgImageField(doc,target,asImageValue(supplied));continue}
    if (field.type === 'barcode') {
      applySvgBarcodeField(doc,target,field,resolveFieldText(field,supplied),{width:template.viewBox?.width??template.width,height:template.viewBox?.height??template.height})
      continue
    }
    if (field.type === 'text' || field.type === 'date') {
      applySvgTextField(doc,target,field,resolveFieldText(field,supplied))
      if (production && field.maxLines && (target.querySelectorAll('tspan').length||1)>field.maxLines) throw new Error('Card export blocked. '+field.label+': text exceeds '+field.maxLines+' lines')
    }
  }
  svgRoot.querySelectorAll('[data-editor-only="true"]').forEach(node=>node.remove())
  return new XMLSerializer().serializeToString(svgRoot)
}

/**
 * A saved template drawn the way it will print with no person's data: barcodes
 * as bars, the punch and guides handled, sample values in place.
 *
 * Showing the raw file instead is what made a barcode layer look broken
 * whenever its side was not the one being edited — the placeholder digits were
 * drawn in whatever font the browser fell back to.
 */
export async function renderTemplatePreview(
  svgText: string,
  name: string,
  fields?: FieldDefinition[],
  options: RenderOptions = {},
): Promise<string> {
  try {
    const { metadata, autoFields } = await parseTemplateString(svgText, name)
    URL.revokeObjectURL(metadata.objectUrl)
    return renderSvgWithData(metadata, fields && fields.length > 0 ? fields : autoFields, {}, options)
  } catch (error) {
    console.error(`Could not render a preview of "${name}"`, error)
    return svgText
  }
}

/**
 * The values a design already shows for its fields, read from its own artwork.
 * Printing a design without a person uses these, so production mode draws the
 * design as laid out instead of blanking every bound layer.
 */
export function readDesignedCardData(template: TemplateMeta, fields: FieldDefinition[]): CardData {
  const doc = new DOMParser().parseFromString(template.rawSvg, 'image/svg+xml')
  const data: CardData = {}
  for (const field of fields) {
    const target = field.sourceId ? doc.getElementById(field.sourceId) : null
    if (!target) continue
    if (field.type === 'image') {
      const image = target.tagName.toLowerCase() === 'image' ? target : target.querySelector('image')
      const src = image?.getAttribute('href') || image?.getAttribute('xlink:href')
      if (src) data[field.id] = { src }
      continue
    }
    const text = target.textContent?.trim()
    if (text) data[field.id] = text
  }
  return data
}

/**
 * The text a field should draw: the card's own value, or the field's default
 * when that value is missing.
 */
function resolveFieldText(field: FieldDefinition, value: CardDataValue | undefined): string | undefined {
  if (typeof value === 'string' && value.trim().length > 0) return value
  const fallback = field.defaultValue?.trim()
  return fallback ? fallback : undefined
}

/**
 * Bake CSS text styling (font-size, font-family, font-weight and fill) into
 * inline attributes for every text element and tspan.
 *
 * Illustrator exports put this styling in a <style> block keyed by class. Those
 * rules are lost as soon as the tspan structure is rewritten during text
 * replacement, and downstream consumers (svg2pdf, the text-to-outlines pass)
 * read presentation attributes rather than resolving the stylesheet, so the
 * values are pinned onto the elements up front.
 */
function bakeCssTextStyles(doc: Document): void {
  const cssStyles = parseCssTextStyles(doc)
  if (cssStyles.size === 0) return

  const textElements = doc.querySelectorAll('text')
  for (const textEl of textElements) {
    bakeCssTextStylesForElement(textEl, cssStyles)

    const tspans = textEl.querySelectorAll('tspan')
    for (const tspan of tspans) {
      bakeCssTextStylesForElement(tspan, cssStyles)
    }
  }
}

const BAKED_TEXT_STYLES: Array<[keyof CssTextStyle, string]> = [
  ['fontSize', 'font-size'],
  ['fontFamily', 'font-family'],
  ['fontWeight', 'font-weight'],
  ['fill', 'fill'],
]

function bakeCssTextStylesForElement(element: Element, cssStyles: CssTextStyles): void {
  for (const [property, attribute] of BAKED_TEXT_STYLES) {
    // Anything already set inline was authored deliberately, so leave it alone.
    if (element.hasAttribute(attribute)) continue
    const value = readCssTextStyleForElement(element, cssStyles, property)
    if (value !== undefined) {
      element.setAttribute(attribute, String(value))
    }
  }
}

/**
 * Replace a barcode layer with generated bars.
 *
 * The placeholder in the artwork is a <text> element, so its font size is what
 * the designer sized the barcode to. The generated barcode is scaled to that
 * height and sits on the same baseline, which is where a barcode font would
 * have drawn it.
 */
function applySvgBarcodeField(
  doc: Document,
  element: Element,
  field: FieldDefinition,
  rawValue: string | undefined,
  dimensions?: { width?: number; height?: number },
): void {
  // The placeholder in the artwork is a sample value, so use it until real data
  // arrives — otherwise the designer only ever sees the un-encoded digits.
  const value = (rawValue?.trim() || field.label?.trim()) ?? ''
  const symbology = field.barcodeSymbology
  if (!value || !symbology) return

  const cssStyles = parseCssTextStyles(doc)
  const targetHeight = field.fontSize ?? getFontSize(element, cssStyles) ?? 16
  // Width and height are optional overrides expressed as a percentage of the
  // card, for when the natural aspect of the symbology is not what the artwork
  // needs. A wider barcode has wider bars, which scans more reliably.
  const targetWidth =
    field.width !== undefined && dimensions?.width
      ? (field.width / 100) * dimensions.width
      : undefined
  const explicitHeight =
    field.height !== undefined && dimensions?.height
      ? (field.height / 100) * dimensions.height
      : undefined

  let barcode
  try {
    barcode = generateBarcodeSvg({
      symbology,
      text: value,
      color: field.color,
    })
  } catch (error) {
    // A barcode that cannot be encoded must not silently become something that
    // looks like one, so leave the placeholder in place and say why.
    console.error(`Could not generate the ${symbology} barcode for "${value}"`, error)
    return
  }

  const barcodeDoc = new DOMParser().parseFromString(barcode.svg, 'image/svg+xml')
  const barcodeRoot = barcodeDoc.documentElement
  if (!barcodeRoot || barcodeRoot.querySelector('parsererror')) return

  const localWidth = readNumeric(element.getAttribute('data-barcode-width')) ?? targetWidth
  const localHeight = readNumeric(element.getAttribute('data-barcode-height')) ?? explicitHeight ?? targetHeight
  const heightScale = localHeight / barcode.height
  const widthScale = localWidth !== undefined ? localWidth / barcode.width : heightScale
  const scaleX = symbology === 'qrcode' ? Math.min(widthScale, heightScale) : widthScale
  const scaleY = symbology === 'qrcode' ? Math.min(widthScale, heightScale) : heightScale
  const scaledWidth = barcode.width * scaleX

  // Match the placeholder's alignment.
  const anchor = element.getAttribute('text-anchor')?.toLowerCase() ?? (field.align === 'center' ? 'middle' : field.align === 'right' ? 'end' : 'start')
  const anchorShift = anchor === 'middle' ? -scaledWidth / 2 : anchor === 'end' ? -scaledWidth : 0

  const firstTspan = element.querySelector('tspan')
  const baseX = element.getAttribute('x') ?? firstTspan?.getAttribute('x') ?? '0'
  const baseY = element.getAttribute('y') ?? firstTspan?.getAttribute('y') ?? '0'

  const group = doc.createElementNS(SVG_NS, 'g')
  group.setAttribute('data-idcard-barcode', symbology)
  group.setAttribute(
    'transform',
    [
      element.getAttribute('transform'),
      `translate(${baseX} ${baseY})`,
      `translate(${anchorShift} 0)`,
      `scale(${scaleX} ${scaleY})`,
      // bwip-js draws downward from the origin; lift it onto the baseline.
      `translate(0 ${-barcode.height})`,
    ]
      .filter(Boolean)
      .join(' '),
  )

  // Keep the layer id on the replacement so a re-render still finds it.
  const id = element.getAttribute('id')
  if (id) group.setAttribute('id', id)

  for (const child of Array.from(barcodeRoot.children)) {
    group.appendChild(doc.importNode(child, true))
  }

  element.parentNode?.replaceChild(group, element)
}

/**
 * Floor for the automatic shrink applied to text that overflows its box. Below
 * this the text stops being readable at card size, and overflowing is the more
 * honest failure.
 */
const MIN_AUTO_SHRINK_SCALE = 0.6

function roundFontSize(value: number): number {
  return Math.round(value * 100) / 100
}

function applySvgTextField(
  doc: Document,
  element: Element,
  field: FieldDefinition,
  rawValue: string | undefined,
) {
  // If no custom value provided, preserve the original element structure
  // This keeps tspans with their baked inline font-sizes intact
  if (!rawValue || rawValue.trim().length === 0) {
    return
  }

  const value = rawValue.trim()

  // Capture the original font-size from CSS before removing children
  // This preserves styling from <style> blocks that would be lost when tspans are removed
  const cssStyles = parseCssTextStyles(doc)
  const originalFontSize = getFontSize(element, cssStyles)

  // Capture baseline position from the first tspan before clearing children.
  // Many SVGs use transform="translate(...)" on the <text> element with tspans
  // at x="0" y="0", so we fall back to the first tspan's coordinates.
  const firstTspan = element.querySelector('tspan')
  const baseX = element.getAttribute('x') ?? firstTspan?.getAttribute('x') ?? '0'
  const baseY = element.getAttribute('y') ?? firstTspan?.getAttribute('y') ?? '0'

  while (element.firstChild) {
    element.removeChild(element.firstChild)
  }

  // Use the original CSS font-size if available, otherwise fall back to field.fontSize
  const effectiveFontSize = field.fontSize ?? originalFontSize ?? 16

  // Determine lines: use word wrapping if a wrapWidth was detected, otherwise split on newlines
  let lines: string[]
  let renderedFontSize = effectiveFontSize
  if (field.wrapWidth && field.wrapWidth > 0) {
    lines = wrapTextToLines(value, field.wrapWidth, field.fontFamily, field.fontWeight, renderedFontSize)

    // Word wrapping cannot break a single long word, so a name like
    // "Vandersteenhoven" would otherwise run off the edge of the card. Scale the
    // text down to the width the artwork allows for, within reason.
    const widest = measureWidestLine(lines, field.fontFamily, renderedFontSize, field.fontWeight)
    if (widest && widest > field.wrapWidth) {
      const scale = Math.min(1, Math.max(field.wrapWidth / widest, field.minFontSize ? field.minFontSize / effectiveFontSize : MIN_AUTO_SHRINK_SCALE))
      renderedFontSize = renderedFontSize * scale
      lines = wrapTextToLines(value, field.wrapWidth, field.fontFamily, field.fontWeight, renderedFontSize)
    }
  } else {
    lines = value.split(/\r?\n/)
  }

  if (lines.length <= 1) {
    element.textContent = lines[0] ?? ''
    // The position may have lived on the tspan just removed (Illustrator offsets
    // a word within a line that way); keep it, or the text jumps to the origin.
    if (!element.hasAttribute('x') && baseX !== '0') element.setAttribute('x', baseX)
    if (!element.hasAttribute('y') && baseY !== '0') element.setAttribute('y', baseY)
  } else {
    // Prefer the spacing the template itself used; only fall back to a ratio
    // when the original was a single line and has nothing to copy.
    const lineHeight =
      field.lineHeight && field.lineHeight > 0 ? field.lineHeight : renderedFontSize * 1.2

    lines.forEach((line, index) => {
      const tspan = doc.createElementNS(SVG_NS, 'tspan')
      if (index === 0) {
        tspan.setAttribute('x', baseX)
        tspan.setAttribute('y', baseY)
      } else {
        tspan.setAttribute('x', baseX)
        tspan.setAttribute('dy', `${lineHeight}`)
      }
      tspan.textContent = line || ' '
      element.appendChild(tspan)
    })
  }

  if (field.fontFamily !== undefined) {
    setOrRemoveAttribute(element, 'font-family', field.fontFamily)
  }
  // Always set font-size as inline attribute to preserve it after CSS classes are removed
  element.setAttribute('font-size', String(roundFontSize(renderedFontSize)))
  setOrRemoveAttribute(element, 'font-weight', field.fontWeight ? String(field.fontWeight) : undefined)
  if (field.color !== undefined) {
    setOrRemoveAttribute(element, 'fill', field.color)
  }

  if (field.letterSpacing !== undefined) element.setAttribute('letter-spacing', String(field.letterSpacing))
  const anchor = field.align === 'center' ? 'middle' : field.align === 'right' ? 'end' : 'start'
  if (anchor === 'start') {
    element.removeAttribute('text-anchor')
  } else {
    element.setAttribute('text-anchor', anchor)
  }

  if (value.trim().length === 0) {
    element.setAttribute('aria-hidden', 'true')
  } else {
    element.removeAttribute('aria-hidden')
  }
}

function setOrRemoveAttribute(element: Element, attribute: string, value: string | undefined) {
  if (value === undefined || value === null || value.trim() === '') {
    element.removeAttribute(attribute)
  } else {
    element.setAttribute(attribute, value)
  }
}

export function getDefaultField(id: string): FieldDefinition {
  return {
    id,
    label: toLabel(id),
    type: 'text',
    x: 10,
    y: 10,
    width: 20,
    height: 6,
    fontSize: 16,
    color: '#000000',
    align: 'left',
    auto: false,
    fontFamily: 'Inter',
    fontWeight: 400,
    sourceId: undefined,
  }
}

export function nextFieldId(existing: FieldDefinition[]): string {
  const base = 'field'
  let index = existing.length + 1
  let candidate = `${base}_${index}`
  while (existing.some((field) => field.id === candidate)) {
    index += 1
    candidate = `${base}_${index}`
  }
  return candidate
}

export async function loadImageElement(source: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.decoding = 'async'
    image.crossOrigin = 'anonymous'
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error('Unable to load image'))
    image.src = source
  })
}

export async function loadSvgAsImage(svgMarkup: string): Promise<HTMLImageElement> {
  const blob = new Blob([svgMarkup], { type: 'image/svg+xml' })
  const url = URL.createObjectURL(blob)
  try {
    const image = await loadImageElement(url)
    return image
  } finally {
    URL.revokeObjectURL(url)
  }
}

function applySvgImageField(doc: Document, element: Element, value: ImageValue | undefined) {
  if (!value) return
  const fit = element.getAttribute('data-photo-fit')
  replaceCardImage(doc,element,{
    scale: Number(element.getAttribute('data-photo-scale')) || 1,
    offsetX: Number(element.getAttribute('data-photo-x')) || 0,
    offsetY: Number(element.getAttribute('data-photo-y')) || 0,
    fit: fit === 'contain' || fit === 'fill' ? fit : 'cover',
    ...Object.fromEntries(Object.entries(value).filter(([,value]) => value !== undefined)),
    src: value.src,
  })
}

/**
 * Convert all <text> elements in SVG markup to <path> outlines using opentype.js.
 * This preserves the exact font appearance as vector paths without requiring
 * the fonts to be installed when viewing the PDF.
 */
export async function convertTextToOutlines(
  svgMarkup: string,
  fontBuffers: Map<string, ArrayBuffer>,
): Promise<string> {
  const parsedFonts = new Map<string, opentype.Font>()
  for (const [name, buffer] of fontBuffers) {
    try {
      const font = opentype.parse(buffer.slice(0))
      parsedFonts.set(name, font)
    } catch (e) {
      console.warn(`Could not parse font "${name}" for outline conversion:`, e)
    }
  }
  if (parsedFonts.size === 0) return svgMarkup

  const parser = new DOMParser()
  const doc = parser.parseFromString(svgMarkup, 'image/svg+xml')
  const root = doc.documentElement

  // Markup reaching this point normally has its styling baked in already, but
  // canvas designs and untouched layers can still rely on <style> classes.
  const cssStyles = parseCssTextStyles(doc)

  const textElements = Array.from(root.querySelectorAll('text'))
  for (const textEl of textElements) {
    if (textEl.closest('defs')) continue

    const fontName = getFontFamily(textEl, cssStyles)
    const font = resolveOutlineFont(fontName, parsedFonts)
    if (!font) continue

    const fontSize = getFontSize(textEl, cssStyles) ?? 16
    const transform = textEl.getAttribute('transform')
    const fill = getFillColor(textEl, cssStyles) || '#000000'
    const textAnchor = textEl.getAttribute('text-anchor')?.toLowerCase()

    const group = doc.createElementNS(SVG_NS, 'g')
    if (transform) group.setAttribute('transform', transform)

    const tspans = Array.from(textEl.children).filter(
      (child) => child.tagName.toLowerCase() === 'tspan',
    )

    if (tspans.length === 0) {
      const text = textEl.textContent || ''
      if (!text.trim()) continue

      let x = parseFloat(textEl.getAttribute('x') || '0')
      const y = parseFloat(textEl.getAttribute('y') || '0')

      if (textAnchor === 'middle') {
        x -= font.getAdvanceWidth(text, fontSize) / 2
      } else if (textAnchor === 'end') {
        x -= font.getAdvanceWidth(text, fontSize)
      }

      const path = font.getPath(text, x, y, fontSize)
      const d = path.toPathData(2)
      if (d) {
        const pathEl = doc.createElementNS(SVG_NS, 'path')
        pathEl.setAttribute('d', d)
        pathEl.setAttribute('fill', fill)
        group.appendChild(pathEl)
      }
    } else {
      let currentY = parseFloat(textEl.getAttribute('y') || '0')

      for (const tspan of tspans) {
        const text = tspan.textContent || ''
        if (!text.trim()) continue

        const tspanFontFamily = getFontFamily(tspan, cssStyles)
        const tspanFont = tspanFontFamily ? resolveOutlineFont(tspanFontFamily, parsedFonts) || font : font
        const tspanFontSize = getFontSize(tspan, cssStyles) ?? fontSize
        const tspanFill = getFillColor(tspan, cssStyles) || fill

        const yAttr = tspan.getAttribute('y')
        const dyAttr = tspan.getAttribute('dy')
        if (yAttr !== null && yAttr !== '') {
          currentY = parseFloat(yAttr)
        } else if (dyAttr !== null && dyAttr !== '') {
          currentY += parseFloat(dyAttr)
        }

        let x = parseFloat(
          tspan.getAttribute('x') ?? textEl.getAttribute('x') ?? '0',
        )

        const anchor =
          tspan.getAttribute('text-anchor')?.toLowerCase() || textAnchor
        if (anchor === 'middle') {
          x -= tspanFont.getAdvanceWidth(text, tspanFontSize) / 2
        } else if (anchor === 'end') {
          x -= tspanFont.getAdvanceWidth(text, tspanFontSize)
        }

        const path = tspanFont.getPath(text, x, currentY, tspanFontSize)
        const d = path.toPathData(2)
        if (d) {
          const pathEl = doc.createElementNS(SVG_NS, 'path')
          pathEl.setAttribute('d', d)
          pathEl.setAttribute('fill', tspanFill)
          group.appendChild(pathEl)
        }
      }
    }

    textEl.parentNode?.replaceChild(group, textEl)
  }

  return new XMLSerializer().serializeToString(root)
}

function resolveOutlineFont(
  fontFamily: string | undefined,
  parsedFonts: Map<string, opentype.Font>,
): opentype.Font | undefined {
  if (!fontFamily) {
    const first = parsedFonts.values().next()
    return first.done ? undefined : first.value
  }

  const normalized = fontFamily.replace(/['"]/g, '').trim()

  // Exact match (case-insensitive)
  for (const [name, font] of parsedFonts) {
    if (name.toLowerCase() === normalized.toLowerCase()) return font
  }

  // Partial match
  for (const [name, font] of parsedFonts) {
    if (
      name.toLowerCase().includes(normalized.toLowerCase()) ||
      normalized.toLowerCase().includes(name.toLowerCase())
    ) {
      return font
    }
  }

  return undefined
}
