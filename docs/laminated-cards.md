# Laminated cards

A laminated identification card has a printed insert, two transparent films,
and sometimes artwork applied separately to the film. Template Printer keeps
those parts separate. A coat of arms in the film moves with that film in the
exploded preview; it does not become ink on the paper insert.

## In the application

Open a card in **Design → Import SVG**, then choose **Laminated card** below
the preview. The canvas **Card Designer** has the same button beside its
package controls.

The dialog provides:

- Flat, assembled 3D and exploded views; drag or arrow keys to rotate, scroll
  or +/− to zoom, Home to reset, and a flip control.
- Pouch margin, insert/pouch corner radii, insert thickness and thickness of
  each film, in millimetres.
- Film tint, opacity and gloss.
- Separate front/back film SVGs, with individual SVG downloads.

The insert size comes from **Card Area**, or from the canvas designer's width
and height. Printing bleed is cropped away for the SVG editor's physical
preview. The pouch adds the configured margin outside that insert; changing
the pouch does not resize the printed card.

Choose **Apply laminate** to apply changes. In the canvas designer, **Save
Design** stores them with the scene, including undo/redo history; **Download
editable package** carries them to another browser. In the SVG editor, save
the changed form through **Share → Download package**. Merely applying it does
not overwrite the stored original SVG. Opening that package imports its form
through the existing template storage adapter.

No reverse is inferred from a front-only source. The preview displays plain
stock when back artwork is absent and says so in the dialog. Film artwork
can still exist on either face independently.

## Preparing film artwork

Use a transparent SVG with the **same artboard/viewBox as the insert**. The
whole layer maps to the insert's physical width and height. A mark crossing a
portrait/paper seam therefore stays in registration without baking the photo
or the printed text into it.

The film's explicit download is on the **pouch-sized artboard**, with the
insert-aligned artwork translated by the pouch margin on each axis. It
contains only the ink for that film: no insert, tint, reflection, reference
image or simulated edge. `renderCardSvg` and the normal PDF exporter continue
to print the insert alone.

SVG imports use the application's sanitizer. The laminate preview also strips
remote images, external `use` references, stylesheet imports and external CSS
URLs. Embed raster photos and fonts needed for a texture in the SVG. Nested
SVG data URLs are not loaded; use vector elements directly. SVG source and
film SVGs are limited to 8 MB each.

## Embedding the renderer

The minimal entry point works with a non-React host and needs neither the
printer's stylesheet nor storage. It imports Three.js dynamically and uses
DOMPurify for SVG sanitation. The host must make those packages resolvable
from the submodule (or alias them to compatible host installations).

```ts
import {
  mountLaminatedCardPreview,
  renderLaminateArtworkSvg,
} from './vendor/template-printer/frontend/src/embed/laminated'

const preview = await mountLaminatedCardPreview(container, {
  frontSvg: insertSvg,
  // backSvg is optional. Do not fabricate a reverse that has not been seen.
  widthMm: 80,
  heightMm: 55,
  laminate: {
    marginMm: 3,
    insertRadiusMm: 5,
    pouchRadiusMm: 7,
    insertThicknessMm: 0.3,
    filmThicknessMm: 0.125,
    opacity: 0.12,
    gloss: 0.8,
    tint: '#e7f0e9',
    frontArtworkSvg: optionalFilmSvg,
  },
  view: 'assembled',
})

preview.setView('exploded')
await preview.update({ frontSvg: editedInsertSvg })
preview.reset()
preview.flip()
preview.dispose() // Removes canvas/listeners and releases GPU resources.
```

Give the container a size, such as `height: 480px`. `ResizeObserver` follows its
dimensions. Rendering is event driven; the viewer does not run a permanent
animation loop while it is still. The renderer requires WebGL; a host should
catch the rejected mount promise and keep its flat SVG visible if WebGL is
unavailable.

View-only updates reposition the existing meshes without rebuilding artwork
textures. The exploded separation is illustrative and does not change the
stored film/insert thickness. The camera frames all three layers.

`update` shallowly merges options: a supplied `laminate` object replaces the
old settings object, with omitted fields taking defaults. Hosts retaining
settings should pass their full object. Invalid numeric settings reject the
update. `setView` accepts `flat`, `assembled` or `exploded`. Disposal is
idempotent and updates after disposal do nothing.

The same entry exports `DEFAULT_LAMINATE`, `normaliseLaminate`,
`laminatedGeometry`, `sanitiseLaminate`, `sanitiseLaminatedArtwork`,
`readLaminateMetadata`, `writeLaminateMetadata` and the corresponding types.

## Portable format

The existing package remains version 1 with an optional additive `laminate`
member. Older readers still see the original insert SVG. Settings are
millimetres except for opacity/gloss (0–1) and tint (six-digit hex).

```json
{
  "laminate": {
    "version": 1,
    "marginMm": 3,
    "insertRadiusMm": 5,
    "insertThicknessMm": 0.3,
    "pouchRadiusMm": 7,
    "filmThicknessMm": 0.125,
    "opacity": 0.12,
    "gloss": 0.8,
    "tint": "#e7f0e9",
    "frontArtworkFile": "laminate/front.svg"
  }
}
```

`backArtworkFile` is optional. Files are sanitized on input; missing film files
are reported, not silently ignored. `openCardPackage` exposes `card.laminate`
with `frontArtworkSvg`/`backArtworkSvg` strings for the headless renderer.

On import, the front SVG carries inert JSON in
`<metadata id="template-printer-laminate">`; existing storage adapters can
therefore preserve it without a backend migration. Normal rendered faces
remove this metadata. Package creation writes the film SVGs separately and
strips duplicate film metadata out of the default `front.svg`.

Editable scene JSON uses `cardEditor.laminate`. Package and scene save/reopen
retain this setting independently of nonprinting reference images. Portable
editor JSON still excludes reference scans.

## Historical interpretation

The default stock/film dimensions and finish are modelling choices. They are
not recovered manufacturing specifications. A front scan may show an emblem
crossing a photograph seam; that alone cannot establish whether it was printed
on transparent laminate, stamped after assembly, or applied on another layer.
Use an independent film layer to explore that possibility and record the
attribution/uncertainty in the host catalogue.

The renderer approximates a transparent polymer pouch with physical
materials, rounded geometry, surface reflection and a visible sealed edge.
It does not simulate refraction, adhesive, ageing, creases, polarization,
microprinting or a verified security laminate.

## Checks

`pnpm test:laminate` verifies physical geometry, invalid settings, separate ink
exports, SVG sanitation, source metadata, package re-export, missing assets,
and scene/reference separation. It is included in `pnpm test`.

The implementation was also checked in Chromium with WebGL: mounting, drag,
keyboard rotation/zoom/reset, view changes without rerasterizing textures,
updating artwork/geometry, flip/reset and disposal. The actual designer was
used to import a film SVG, change its margin, download and reimport a package,
save the design, reload the app and reopen it; the settings and film survived.
The dialog was checked at desktop and 390 px widths.

A production build with `--base=./` was served below `/nested/editor/` and
opened `?url=../cards/laminated.zip`. The package, dynamic 3D code and artwork
loaded from that nested deployment, with the laminate restored. This is the
deployment shape used by submodule hosts that build the complete editor into
their own site. The TypeScript build and existing import/share/package/URL/
card-recreation suites also passed. Printer calibration and actual historical
measurements remain separate from the screen preview.
