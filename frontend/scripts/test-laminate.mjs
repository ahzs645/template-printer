import assert from 'node:assert/strict'
import { register } from 'node:module'
import { JSDOM } from 'jsdom'
import JSZip from 'jszip'

register('./ts-resolver.mjs', import.meta.url)
const dom = new JSDOM('')
globalThis.window = dom.window
globalThis.document = dom.window.document
globalThis.DOMParser = dom.window.DOMParser
globalThis.XMLSerializer = dom.window.XMLSerializer
globalThis.SVGElement = dom.window.SVGElement
globalThis.URL.createObjectURL = () => 'blob:laminate-test'
globalThis.URL.revokeObjectURL = () => {}
dom.window.HTMLCanvasElement.prototype.getContext = () => ({ measureText: text => ({ width: text.length * 7 }) })

const {
  laminatedGeometry, normaliseLaminate, renderLaminateArtworkSvg,
  sanitiseLaminatedArtwork, writeLaminateMetadata, readLaminateMetadata,
} = await import('../src/lib/laminate.ts')
const { createTemplatePackage, readTemplatePackage } = await import('../src/lib/templatePackage.ts')
const { parseTemplateString, renderSvgWithData } = await import('../src/lib/svgTemplate.ts')
const { readEditorDocument, portableEditorJson } = await import('../src/lib/editorDocument.ts')
const { sanitizeSvgMarkup } = await import('../src/lib/svgSanitizer.ts')
let passed = 0
const test = async (label, action) => { await action(); passed += 1; console.log(`ok ${label}`) }
const insert = '<svg xmlns="http://www.w3.org/2000/svg" width="80mm" height="55mm" viewBox="0 0 800 550"><rect id="insert-paper" width="800" height="550" fill="#f4ebc6"/><text id="name" x="400" y="280" data-field-id="name" data-field-type="text">Historic name</text></svg>'
const film = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 550"><path id="film-emblem" d="M200 40h50v50h-50z"/></svg>'
const config = { marginMm: 3, filmThicknessMm: 0.125, insertThicknessMm: 0.35, frontArtworkSvg: film, gloss: 0.65, tint: '#d9e7df' }

await test('dimensions keep the measured insert and add a margin on every side', () => {
  const value = laminatedGeometry(80, 55, config)
  assert.equal(value.pouchWidthMm, 86)
  assert.equal(value.pouchHeightMm, 61)
  assert.equal(value.totalThicknessMm, 0.6)
  assert.equal(value.frontFilmZMm, 0.2375)
  assert.equal(value.backFilmZMm, -0.2375)
  assert.equal(laminatedGeometry(53, 91, config).heightMm, 91)
})
await test('invalid physical inputs are rejected and radii stay inside the shape', () => {
  for (const value of [undefined, NaN, Infinity, -1, 0, 1001]) assert.throws(() => laminatedGeometry(value, 55, config))
  for (const value of [NaN, Infinity, -0.1, 31, '3']) assert.throws(() => normaliseLaminate({ marginMm: value }))
  assert.throws(() => normaliseLaminate({ opacity: 1.1 }))
  assert.throws(() => normaliseLaminate({ version: 2 }))
  assert.throws(() => normaliseLaminate({ tint: 'url(https://example.com)' }))
  assert.equal(laminatedGeometry(30, 20, { insertRadiusMm: 100, pouchRadiusMm: 100, marginMm: 2 }).pouchRadiusMm, 12)
})
await test('film export is independent ink, aligned to the insert on the larger pouch', () => {
  const result = renderLaminateArtworkSvg(80, 55, config)
  assert.match(result, /width="86mm" height="61mm"/)
  assert.match(result, /x="3" y="3" width="80" height="55"/)
  assert.match(result, /film-emblem/)
  assert.doesNotMatch(result, /insert-paper|Historic name|#d9e7df/)
  assert.equal(renderLaminateArtworkSvg(80, 55, config, 'back'), null)
})
await test('untrusted SVG cannot run code or fetch remote images, styles or fonts', () => {
  const result = sanitiseLaminatedArtwork('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script><style>@import "https://example.com/style.css"; .a{fill:url(https://example.com/x.svg#x)}</style><image href="https://example.com/photo.png"/><path id="good" d="M1 1h5v5z" onload="alert(2)"/><use href="https://example.com/x.svg#x"/><a href="javascript:alert(3)">x</a></svg>')
  assert.doesNotMatch(result, /https:|javascript:|onload|<script/)
  assert.match(result, /id="good"/)
  assert.throws(() => sanitiseLaminatedArtwork('<html>not svg</html>'))
  assert.throws(() => sanitiseLaminatedArtwork('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 0 55"/>'))
})
await test('saved SVG keeps nonprinting settings through the sanitizer and parser', async () => {
  const source = writeLaminateMetadata(insert, config)
  const clean = sanitizeSvgMarkup(source)
  const root = new DOMParser().parseFromString(clean, 'image/svg+xml').documentElement
  const restored = readLaminateMetadata(root)
  assert.equal(restored.marginMm, 3)
  assert.match(restored.frontArtworkSvg, /film-emblem/)
  const parsed = await parseTemplateString(clean)
  assert.equal(parsed.metadata.laminate.gloss, 0.65)
  const production = renderSvgWithData(parsed.metadata, [], {}, { mode: 'production' })
  assert.match(production, /insert-paper/)
  assert.doesNotMatch(production, /film-emblem|template-printer-laminate/)
})
await test('package roundtrip stores film separately and preserves bindings and size', async () => {
  const parsed = await parseTemplateString(insert)
  const front = { template: parsed.metadata, fields: parsed.autoFields, mappings: [{ svgLayerId: 'name', standardFieldName: 'lastName' }] }
  const built = await createTemplatePackage({ name: 'Historical card', front, availableFonts: [], laminate: config, sampleData: { name: 'Historic name' } })
  assert.equal(built.manifest.laminate.frontArtworkFile, 'laminate/front.svg')
  assert.equal(built.manifest.laminate.backArtworkFile, undefined)
  const zip = await JSZip.loadAsync(await built.blob.arrayBuffer())
  assert.match(await zip.file('laminate/front.svg').async('string'), /film-emblem/)
  assert.doesNotMatch(await zip.file('front.svg').async('string'), /film-emblem/)
  const loaded = await readTemplatePackage(built.blob)
  assert.equal(loaded.laminate.marginMm, 3)
  assert.equal(loaded.front.mappings[0].standardFieldName, 'lastName')
  const reopened = await parseTemplateString(loaded.front.svg)
  assert.equal(reopened.metadata.width, 80)
  assert.equal(reopened.metadata.height, 55)
  assert.match(reopened.metadata.laminate.frontArtworkSvg, /film-emblem/)
  const exportedAgain = await createTemplatePackage({ name: 'Again', front: { ...front, template: reopened.metadata }, availableFonts: [] })
  assert.equal(exportedAgain.manifest.laminate.frontArtworkFile, 'laminate/front.svg')
  assert.equal(exportedAgain.manifest.laminate.gloss, 0.65)
})
await test('missing film files fail visibly instead of silently dropping the emblem', async () => {
  const parsed = await parseTemplateString(insert)
  const built = await createTemplatePackage({ name: 'Card', front: { template: parsed.metadata, fields: [], mappings: [] }, availableFonts: [], laminate: config })
  const zip = await JSZip.loadAsync(await built.blob.arrayBuffer())
  zip.remove('laminate/front.svg')
  const broken = new Blob([await zip.generateAsync({ type: 'uint8array' })])
  await assert.rejects(() => readTemplatePackage(broken), /missing laminate\/front.svg/)
})
await test('editable document save and portable export retain film while excluding reference scans', () => {
  const json = JSON.stringify({ objects: [], cardEditor: { version: 1, laminate: normaliseLaminate(config), reference: { src: 'data:image/png;base64,AAAA', x: 0, y: 0, width: 100, height: 100, angle: 0, opacity: 0.5, visible: true } } })
  const stored = readEditorDocument(json)
  assert.equal(stored.cardEditor.laminate.gloss, 0.65)
  const portable = JSON.parse(portableEditorJson(json))
  assert.equal(portable.cardEditor.reference, undefined)
  assert.match(portable.cardEditor.laminate.frontArtworkSvg, /film-emblem/)
})
await test('package imports hydrate editor metadata and exports can recover it from a saved scene', async () => {
  const parsed = await parseTemplateString(insert)
  const front = { template: parsed.metadata, fields: [], mappings: [] }
  const editor = { version: 1, widthMm: 80, heightMm: 55, front: JSON.stringify({ objects: [], cardEditor: { version: 1 } }) }
  const built = await createTemplatePackage({ name: 'Scene', front, editor, laminate: config, availableFonts: [] })
  const opened = await readTemplatePackage(built.blob)
  assert.equal(JSON.parse(opened.editor.front).cardEditor.laminate.marginMm, 3)
  const rebuilt = await createTemplatePackage({ name: 'Scene again', front, editor: opened.editor, availableFonts: [] })
  assert.equal(rebuilt.manifest.laminate.marginMm, 3)
  assert.equal(rebuilt.manifest.laminate.frontArtworkFile, 'laminate/front.svg')
})
console.log(`${passed} laminated-card checks passed`)
