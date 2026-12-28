import { useEffect, useRef, useState } from 'react'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from './ui/dialog'
import {
  DEFAULT_LAMINATE,
  laminatedGeometry,
  normaliseLaminate,
  renderLaminateArtworkSvg,
  sanitiseLaminatedArtwork,
  type LaminateConfig,
  type LaminateInput,
  type LaminateView,
} from '../lib/laminate'
import type { LaminatedPreviewHandle } from '../lib/laminatedScene'

type Props = {
  open: boolean
  onOpenChange(open: boolean): void
  frontSvg: string | null
  backSvg?: string | null
  widthMm: number
  heightMm: number
  initialLaminate?: LaminateInput
  onApply(config: LaminateConfig): void
}

function download(svg: string, name: string) {
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }))
  const link = document.createElement('a')
  link.href = url
  link.download = name
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/** Shared by the original SVG editor and the editable canvas designer. */
export function LaminatedCardDialog({ open, onOpenChange, frontSvg, backSvg, widthMm, heightMm, initialLaminate, onApply }: Props) {
  const [config, setConfig] = useState<LaminateConfig>(() => normaliseLaminate(initialLaminate, widthMm, heightMm))
  const [view, setView] = useState<LaminateView>('assembled')
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [ready, setReady] = useState(0)
  const stage = useRef<HTMLDivElement>(null)
  const handle = useRef<LaminatedPreviewHandle | null>(null)
  const latest = useRef({ frontSvg, backSvg, widthMm, heightMm, initialLaminate })
  latest.current = { frontSvg, backSvg, widthMm, heightMm, initialLaminate }

  useEffect(() => {
    if (!open || !stage.current || !latest.current.frontSvg) return
    const container = stage.current
    let cancelled = false
    const data = latest.current
    const initial = normaliseLaminate(data.initialLaminate, data.widthMm, data.heightMm)
    setConfig(initial)
    setView('assembled')
    setError(null)
    setLoading(true)
    import('../lib/laminatedScene').then(({ mountLaminatedCardPreview }) =>
      mountLaminatedCardPreview(container, { ...data, frontSvg: data.frontSvg!, laminate: initial, view: 'assembled' }),
    ).then((created) => {
      if (cancelled) created.dispose()
      else { handle.current = created; setReady(value => value + 1); setLoading(false) }
    }).catch(reason => { if (!cancelled) { setError(reason instanceof Error ? reason.message : String(reason)); setLoading(false) } })
    return () => { cancelled = true; handle.current?.dispose(); handle.current = null }
  }, [open])

  useEffect(() => {
    if (!open || !handle.current) return
    let cancelled = false
    // Numeric controls can emit several inputs in one gesture. Rebuild once the
    // gesture pauses; rotation and view changes remain immediate.
    const timer = setTimeout(() => {
      void handle.current?.update({ laminate: config }).catch(reason => { if (!cancelled) setError(reason instanceof Error ? reason.message : String(reason)) })
    }, 100)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [config, open, ready])

  const change = (patch: Partial<LaminateConfig>) => {
    try { setConfig(normaliseLaminate({ ...config, ...patch }, widthMm, heightMm)); setError(null) }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)) }
  }
  const geometry = laminatedGeometry(widthMm, heightMm, config)
  const numberField = (label: string, key: keyof LaminateConfig, min: number, max: number, step: number) => (
    <label className="laminate-field" key={key}>
      <span>{label}</span>
      <input type="number" aria-label={label} value={config[key] as number} min={min} max={max} step={step}
        onChange={event => { if (event.target.value !== '') change({ [key]: event.target.valueAsNumber }) }} />
    </label>
  )
  const upload = async (file: File, face: 'front' | 'back') => {
    try {
      if (file.size > 8 * 1024 * 1024) throw new Error('Laminate artwork must be smaller than 8 MB.')
      const svg = sanitiseLaminatedArtwork(await file.text())
      change(face === 'front' ? { frontArtworkSvg: svg } : { backArtworkSvg: svg })
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)) }
  }

  return <Dialog open={open} onOpenChange={onOpenChange}>
    <DialogContent className="laminate-dialog">
      <DialogHeader><DialogTitle>Laminated card</DialogTitle>
        <DialogDescription>Printed insert, transparent pouch and optional artwork printed on the film.</DialogDescription>
      </DialogHeader>
      <div className="laminate-layout">
        <div className="laminate-view">
          <div className="laminate-stage" ref={stage} />
          {loading && <p className="laminate-stage-message" role="status">Building laminated preview…</p>}
          {error && <p className="laminate-error" role="alert">{error}</p>}
          <div className="laminate-toolbar" aria-label="Laminated card view">
            {(['flat', 'assembled', 'exploded'] as const).map(value => <button key={value} type="button" aria-pressed={view === value} onClick={() => { setView(value); handle.current?.setView(value) }}>{value === 'flat' ? 'Flat' : value === 'assembled' ? '3D' : 'Exploded'}</button>)}
            <button type="button" onClick={() => handle.current?.flip()}>Flip</button>
            <button type="button" onClick={() => handle.current?.reset()}>Reset view</button>
          </div>
          <p className="laminate-note">Drag or arrow keys to rotate · scroll or +/− to zoom · Home resets. Exploded view separates the two films from the printed insert.</p>
          {!backSvg && <p className="laminate-note">No back artwork supplied. The reverse shows plain stock as a display placeholder.</p>}
        </div>
        <div className="laminate-controls">
          <fieldset><legend>Physical form</legend>
            <p className="laminate-note">Insert: {widthMm.toFixed(2)} × {heightMm.toFixed(2)} mm. Change its size in Card Area or the designer.</p>
            {numberField('Pouch margin (mm)', 'marginMm', 0, 30, 0.1)}
            {numberField('Insert corner radius (mm)', 'insertRadiusMm', 0, Math.min(widthMm, heightMm) / 2, 0.1)}
            {numberField('Pouch corner radius (mm)', 'pouchRadiusMm', 0, Math.min(widthMm, heightMm) / 2 + config.marginMm, 0.1)}
            {numberField('Insert thickness (mm)', 'insertThicknessMm', 0.01, 10, 0.05)}
            {numberField('Each film thickness (mm)', 'filmThicknessMm', 0.01, 2, 0.025)}
            <p className="laminate-note">Assembled: {geometry.pouchWidthMm.toFixed(2)} × {geometry.pouchHeightMm.toFixed(2)} × {geometry.totalThicknessMm.toFixed(3)} mm.</p>
          </fieldset>
          <fieldset><legend>Surface</legend>
            <label className="laminate-field"><span>Film tint</span><input type="color" aria-label="Film tint" value={config.tint} onChange={event => change({ tint: event.target.value })} /></label>
            <label className="laminate-field"><span>Film opacity: {Math.round(config.opacity * 100)}%</span><input type="range" aria-label="Film opacity" min="0" max="1" step="0.01" value={config.opacity} onChange={event => change({ opacity: event.target.valueAsNumber })} /></label>
            <label className="laminate-field"><span>Gloss: {Math.round(config.gloss * 100)}%</span><input type="range" aria-label="Laminate gloss" min="0" max="1" step="0.01" value={config.gloss} onChange={event => change({ gloss: event.target.valueAsNumber })} /></label>
          </fieldset>
          <fieldset><legend>Artwork on the film</legend>
            <p className="laminate-note">Supply transparent SVGs aligned to the insert's artboard. These layers travel with the pouch and export separately from the insert.</p>
            {(['front', 'back'] as const).map(face => {
              const exists = face === 'front' ? config.frontArtworkSvg : config.backArtworkSvg
              return <div className="laminate-artwork" key={face}>
                <label className="laminate-field"><span>{face === 'front' ? 'Front' : 'Back'} film artwork</span><input type="file" aria-label={`${face} laminate SVG`} accept=".svg,image/svg+xml" onChange={event => { const file = event.target.files?.[0]; if (file) void upload(file, face); event.target.value = '' }} /></label>
                {exists && <div className="laminate-toolbar"><button type="button" onClick={() => { const svg = renderLaminateArtworkSvg(widthMm, heightMm, config, face); if (svg) download(svg, `laminate-${face}.svg`) }}>Download {face} laminate SVG</button><button type="button" onClick={() => change(face === 'front' ? { frontArtworkSvg: '' } : { backArtworkSvg: '' })}>Remove {face} artwork</button></div>}
              </div>
            })}
          </fieldset>
          <p className="laminate-note">Dimensions and finish are modelling choices until measured. A scan alone cannot establish which physical surface carries an emblem.</p>
        </div>
      </div>
      <div className="laminate-footer laminate-toolbar"><button type="button" onClick={() => change({ ...DEFAULT_LAMINATE, frontArtworkSvg: '', backArtworkSvg: '' })}>Reset form</button><button type="button" className="laminate-primary" onClick={() => { onApply(config); onOpenChange(false) }}>Apply laminate</button></div>
    </DialogContent>
  </Dialog>
}
