import type { TrackControlPoint, TrackCorner, TrackZone } from './types'

/**
 * Circuits are drawn like a racing line on paper: straights and constant-radius corners, laid
 * end to end from the start line. The straights then stretch or shrink by the least total
 * amount that closes the loop exactly, so a layout never needs hand-tuned coordinates.
 *
 * Angles are degrees, positive to the right. A clockwise circuit's corners sum to +360.
 */
export interface SegmentOpts {
  /** Elevation (m) reached at the end of this segment. */
  y?: number
  /** Half the road width (m) reached at the end of this segment. */
  w?: number
  drs?: boolean
  tunnel?: boolean
  bridge?: boolean
  dirt?: boolean
  pit?: boolean
  /** A straight that keeps its exact length when the loop is closed (the others flex). */
  fixed?: boolean
}

export interface StraightSeg extends SegmentOpts {
  kind: 'straight'
  len: number
}

export interface CornerSeg extends SegmentOpts {
  kind: 'corner'
  radius: number
  angle: number
  /** Corner name for markers; unnamed arcs (kinks, the second half of a double apex) get none. */
  name?: string
}

export type PlanSegment = StraightSeg | CornerSeg

export interface CircuitPlan {
  /** Heading at the start line, degrees: 0 points along +z, 90 along +x. */
  heading: number
  halfWidth: number
  y: number
  segments: PlanSegment[]
}

export function straight(len: number, opts: SegmentOpts = {}): StraightSeg {
  return { kind: 'straight', len, ...opts }
}

export function corner(radius: number, angle: number, name?: string, opts: SegmentOpts = {}): CornerSeg {
  return { kind: 'corner', radius, angle, name, ...opts }
}

export interface BuiltCircuit {
  controlPoints: TrackControlPoint[]
  length: number
  corners: TrackCorner[]
  drsZones: TrackZone[]
  tunnelZones: TrackZone[]
  bridgeZones: TrackZone[]
  dirtZones: TrackZone[]
  pitZone: TrackZone
  /** Largest change (m) any straight took to close the loop. */
  maxStretch: number
}

const DEG = Math.PI / 180
const CONTROL_SPACING = 6
const MIN_STRAIGHT = 12

function smooth01(t: number): number {
  const c = Math.max(0, Math.min(1, t))
  return c * c * (3 - 2 * c)
}

/** Unit direction for a heading in degrees (forward = (sin h, cos h), as car yaw). */
function dir(headingDeg: number): [number, number] {
  return [Math.sin(headingDeg * DEG), Math.cos(headingDeg * DEG)]
}

/** Lays a plan out, closes it and returns evenly spaced control points plus its zones and corners. */
export function buildCircuit(plan: CircuitPlan): BuiltCircuit {
  const segs = plan.segments
  const turn = segs.reduce((sum, s) => sum + (s.kind === 'corner' ? s.angle : 0), 0)
  if (Math.abs(Math.abs(turn) - 360) > 0.01) {
    throw new Error(`circuit corners sum to ${turn}°, not ±360°`)
  }

  // Headings at the start of every segment do not depend on straight lengths.
  const startHeading: number[] = []
  let h = plan.heading
  for (const s of segs) {
    startHeading.push(h)
    if (s.kind === 'corner') h -= s.angle
  }

  const displacement = (s: PlanSegment, h0: number, len: number): [number, number] => {
    if (s.kind === 'straight') {
      const [dx, dz] = dir(h0)
      return [dx * len, dz * len]
    }
    return arcOffset(s, h0, Math.abs(s.angle) * DEG * s.radius)
  }

  // Close the loop by stretching or shrinking the straights as little as possible: the
  // least-squares change to their lengths that brings the end back onto the start.
  const flexIdx = segs.flatMap((s, i) => (s.kind === 'straight' && !s.fixed ? [i] : []))
  if (flexIdx.length < 2) throw new Error('a circuit plan needs at least two straights that may flex')
  let rx = 0
  let rz = 0
  segs.forEach((s, i) => {
    const [dx, dz] = displacement(s, startHeading[i]!, s.kind === 'straight' ? s.len : 0)
    rx += dx
    rz += dz
  })
  // Normal equations: lengths += Dᵀ (D Dᵀ)⁻¹ (−r), D the 2×k matrix of straight directions.
  let m00 = 0
  let m01 = 0
  let m11 = 0
  for (const i of flexIdx) {
    const [dx, dz] = dir(startHeading[i]!)
    m00 += dx * dx
    m01 += dx * dz
    m11 += dz * dz
  }
  const det = m00 * m11 - m01 * m01
  if (Math.abs(det) < 1e-6) throw new Error('flexible straights all run parallel: the loop cannot close')
  const lx = (m11 * -rx - m01 * -rz) / det
  const lz = (-m01 * -rx + m00 * -rz) / det
  const flexLen = new Map<number, number>()
  for (const i of flexIdx) {
    const seg = segs[i] as StraightSeg
    const [dx, dz] = dir(startHeading[i]!)
    const len = seg.len + dx * lx + dz * lz
    if (len < MIN_STRAIGHT) {
      throw new Error(`straight ${i} would shrink to ${len.toFixed(1)} m to close the loop`)
    }
    flexLen.set(i, len)
  }
  const lengthOf = (s: PlanSegment, i: number): number =>
    s.kind === 'corner' ? Math.abs(s.angle) * DEG * s.radius : (flexLen.get(i) ?? s.len)

  // Walk the closed path in 1 m steps, recording position, elevation and width.
  interface Fine {
    x: number
    z: number
    y: number
    w: number
  }
  const fine: Fine[] = []
  const segStart: number[] = []
  let x = 0
  let z = 0
  let y = plan.y
  let w = plan.halfWidth
  let arc = 0
  segs.forEach((s, i) => {
    const len = lengthOf(s, i)
    segStart.push(arc)
    const y0 = y
    const w0 = w
    const y1 = s.y ?? y0
    const w1 = s.w ?? w0
    const steps = Math.max(1, Math.round(len))
    const h0 = startHeading[i]!
    for (let k = 0; k < steps; k++) {
      const t = k / steps
      const d = t * len
      let px: number
      let pz: number
      if (s.kind === 'straight') {
        const [dx, dz] = dir(h0)
        px = x + dx * d
        pz = z + dz * d
      } else {
        const [ox, oz] = arcOffset(s, h0, d)
        px = x + ox
        pz = z + oz
      }
      const e = smooth01(t)
      fine.push({ x: px, z: pz, y: y0 + (y1 - y0) * e, w: w0 + (w1 - w0) * e })
    }
    if (s.kind === 'straight') {
      const [dx, dz] = dir(h0)
      x += dx * len
      z += dz * len
    } else {
      const [ox, oz] = arcOffset(s, h0, len)
      x += ox
      z += oz
    }
    y = y1
    w = w1
    arc += len
  })
  const total = arc
  if (Math.hypot(x, z) > 0.5) throw new Error(`circuit failed to close (${x.toFixed(2)}, ${z.toFixed(2)})`)
  if (Math.abs(y - plan.y) > 0.01) throw new Error('circuit must end at its start elevation')
  if (Math.abs(w - plan.halfWidth) > 0.01) throw new Error('circuit must end at its start width')

  // Resample to evenly spaced control points and centre the layout on the origin.
  const count = Math.max(60, Math.round(total / CONTROL_SPACING))
  const pts: TrackControlPoint[] = []
  for (let i = 0; i < count; i++) {
    const f = (i / count) * fine.length
    const i0 = Math.floor(f) % fine.length
    const i1 = (i0 + 1) % fine.length
    const t = f - Math.floor(f)
    const a = fine[i0]!
    const b = fine[i1]!
    pts.push({
      x: a.x + (b.x - a.x) * t,
      z: a.z + (b.z - a.z) * t,
      y: a.y + (b.y - a.y) * t,
      halfWidth: a.w + (b.w - a.w) * t,
    })
  }
  let minX = Infinity
  let maxX = -Infinity
  let minZ = Infinity
  let maxZ = -Infinity
  for (const p of pts) {
    minX = Math.min(minX, p.x)
    maxX = Math.max(maxX, p.x)
    minZ = Math.min(minZ, p.z)
    maxZ = Math.max(maxZ, p.z)
  }
  const cx = (minX + maxX) / 2
  const cz = (minZ + maxZ) / 2
  for (const p of pts) {
    p.x = Math.round((p.x - cx) * 100) / 100
    p.z = Math.round((p.z - cz) * 100) / 100
  }

  // Zones from segment flags (consecutive flagged segments merge; a run may wrap the line).
  const zonesFor = (flag: keyof SegmentOpts): TrackZone[] => {
    const runs: Array<[number, number]> = []
    segs.forEach((s, i) => {
      if (!s[flag]) return
      const a = segStart[i]!
      const b = a + lengthOf(s, i)
      const last = runs[runs.length - 1]
      if (last && Math.abs(last[1] - a) < 1e-6) last[1] = b
      else runs.push([a, b])
    })
    if (runs.length > 1 && runs[0]![0] === 0 && Math.abs(runs[runs.length - 1]![1] - total) < 1e-6) {
      const first = runs.shift()!
      runs[runs.length - 1]![1] = total + first[1]
    }
    return runs.map(([a, b]) => ({
      startFrac: round4(a / total),
      endFrac: round4(b > total ? (b - total) / total : b / total),
    }))
  }

  // Named corners: the apex is the middle of the named arc plus any unnamed arcs that follow
  // it in the same direction (a double apex reads as one corner).
  const corners: TrackCorner[] = []
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i]!
    if (s.kind !== 'corner' || !s.name) continue
    let end = segStart[i]! + lengthOf(s, i)
    let angle = s.angle
    let minRadius = s.radius
    for (let j = i + 1; j < segs.length; j++) {
      const n = segs[j]!
      if (n.kind !== 'corner' || n.name || Math.sign(n.angle) !== Math.sign(s.angle)) break
      end = segStart[j]! + lengthOf(n, j)
      angle += n.angle
      minRadius = Math.min(minRadius, n.radius)
    }
    const startS = segStart[i]!
    corners.push({
      number: corners.length + 1,
      name: s.name,
      startS: round1(startS),
      apexS: round1((startS + end) / 2),
      endS: round1(end),
      direction: angle > 0 ? 'right' : 'left',
      angle: Math.round(Math.abs(angle)),
      radius: Math.round(minRadius),
    })
  }

  const pitRuns = zonesFor('pit')
  return {
    controlPoints: pts,
    length: total,
    corners,
    drsZones: zonesFor('drs'),
    tunnelZones: zonesFor('tunnel'),
    bridgeZones: zonesFor('bridge'),
    dirtZones: zonesFor('dirt'),
    pitZone: pitRuns[0] ?? { startFrac: 0.9, endFrac: 0.98 },
    maxStretch: Math.max(...flexIdx.map((i) => Math.abs(flexLen.get(i)! - (segs[i] as StraightSeg).len))),
  }
}

/** Offset after driving `dist` metres along an arc that starts at heading h0 (degrees). */
function arcOffset(s: CornerSeg, h0: number, dist: number): [number, number] {
  const sign = Math.sign(s.angle)
  const h0r = h0 * DEG
  const h1r = h0r - (sign * dist) / s.radius
  return [sign * s.radius * (Math.cos(h1r) - Math.cos(h0r)), -sign * s.radius * (Math.sin(h1r) - Math.sin(h0r))]
}

function round4(v: number): number {
  return Math.round(v * 10_000) / 10_000
}

function round1(v: number): number {
  return Math.round(v * 10) / 10
}
