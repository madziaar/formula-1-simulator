import type { CompiledTrack } from '../game/types'

export interface MapFrame {
  /** Maps world x/z to canvas pixels. */
  x: (x: number) => number
  y: (z: number) => number
  scale: number
}

/** Fits a circuit into a canvas (keeping its proportions) with `pad` pixels to spare. */
export function fitCircuit(track: CompiledTrack, w: number, h: number, pad: number): MapFrame {
  const b = track.bounds
  const spanX = Math.max(1, b.maxX - b.minX)
  const spanZ = Math.max(1, b.maxZ - b.minZ)
  const scale = Math.min((w - pad * 2) / spanX, (h - pad * 2) / spanZ)
  const cx = (b.minX + b.maxX) * 0.5
  const cz = (b.minZ + b.maxZ) * 0.5
  return {
    x: (x) => w * 0.5 + (x - cx) * scale,
    y: (z) => h * 0.5 + (z - cz) * scale,
    scale,
  }
}

/**
 * Draws a circuit map: the road, DRS straights in green, the start line, and (optionally) the
 * corner numbers on the inside of each bend. Used by the HUD minimap and the circuit previews.
 */
export function drawCircuit(
  ctx: CanvasRenderingContext2D,
  track: CompiledTrack,
  frame: MapFrame,
  opts: { road: number; corners?: boolean; cornerFont?: number; highlightCorner?: number | null },
): void {
  const samples = track.samples
  const n = samples.length
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'

  ctx.strokeStyle = '#3a3258'
  ctx.lineWidth = opts.road + 3
  ctx.beginPath()
  for (let i = 0; i <= n; i += 2) {
    const s = samples[i % n]!
    if (i === 0) ctx.moveTo(frame.x(s.x), frame.y(s.z))
    else ctx.lineTo(frame.x(s.x), frame.y(s.z))
  }
  ctx.closePath()
  ctx.stroke()

  ctx.strokeStyle = '#8c80b4'
  ctx.lineWidth = Math.max(1.5, opts.road * 0.45)
  ctx.stroke()

  ctx.strokeStyle = '#3fe0c5'
  ctx.lineWidth = Math.max(1.5, opts.road * 0.45)
  for (let i = 0; i < n; i += 2) {
    const a = samples[i]!
    const b = samples[(i + 2) % n]!
    if (!a.drsZone) continue
    ctx.beginPath()
    ctx.moveTo(frame.x(a.x), frame.y(a.z))
    ctx.lineTo(frame.x(b.x), frame.y(b.z))
    ctx.stroke()
  }

  // Start line: a short bar across the road.
  const s0 = samples[0]!
  const half = Math.max(3, opts.road * 0.9)
  ctx.strokeStyle = '#f8f3ff'
  ctx.lineWidth = 2
  ctx.beginPath()
  ctx.moveTo(frame.x(s0.x) - s0.nx * half, frame.y(s0.z) - s0.nz * half)
  ctx.lineTo(frame.x(s0.x) + s0.nx * half, frame.y(s0.z) + s0.nz * half)
  ctx.stroke()

  if (!opts.corners) return
  const font = opts.cornerFont ?? 10
  ctx.font = `600 ${font}px "DM Mono", ui-monospace, monospace`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  for (const c of track.corners) {
    const i = Math.floor(c.apexS / track.stepLen) % n
    const s = samples[i]!
    // Inside of the bend: right-handers turn toward +normal.
    const side = c.direction === 'right' ? 1 : -1
    const off = opts.road * 0.5 + font * 0.9
    const px = frame.x(s.x) + s.nx * side * off
    const py = frame.y(s.z) + s.nz * side * off
    const hot = opts.highlightCorner === c.number
    ctx.fillStyle = hot ? '#ffc845' : 'rgba(21, 17, 42, 0.86)'
    ctx.beginPath()
    ctx.roundRect(px - font * 0.85, py - font * 0.7, font * 1.7, font * 1.4, font * 0.35)
    ctx.fill()
    ctx.fillStyle = hot ? '#241a05' : '#f8f3ff'
    ctx.fillText(String(c.number), px, py + 0.5)
  }
}

/** A circuit's headline numbers for the previews. */
export function circuitFacts(track: CompiledTrack): { km: string; corners: number; hairpins: number } {
  return {
    km: (track.length / 1000).toFixed(2),
    corners: track.corners.length,
    hairpins: track.corners.filter((c) => c.angle >= 150).length,
  }
}
