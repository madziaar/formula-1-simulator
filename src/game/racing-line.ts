import { computeCarSpecs } from './constructors'
import type { CarSpecs, CompiledTrack } from './types'

/**
 * The fast way round a circuit, worked out once per circuit:
 * - `d`: the racing line as a lateral offset from the centre line (outside, apex, outside),
 *   found by relaxing a band of points across the road until its curvature is as low as
 *   the road allows.
 * - Corner speed limits for a given car, from the same steering and grip limits the car
 *   physics apply (`STEER_YAW_GAIN`, `driveByWireSensitivity`, lateral grip).
 * The AI reads both; the track preview, braking boards and pace ghost read the profile.
 */

/** Yaw rate (rad/s) per unit of steering, before the drive-by-wire taper. Must match physics. */
export const STEER_YAW_GAIN = 1.78

/** How much of the steering range a driver plans to use in a bend, leaving room to correct. */
const STEER_USE = 0.88
/** Distance kept from the road edge by the line, so it uses the kerb but never the wall. */
const LINE_EDGE_MARGIN = 2.6
const TOP_SPEED_CAP = 120

export function driveByWireSensitivity(speedMps: number): number {
  const absSpeed = Math.max(0, Math.abs(speedMps))
  if (absSpeed <= 20) return 1.0
  return Math.max(0.22, 1 / (1 + Math.pow((absSpeed - 20) / 45, 2.05)))
}

/** Peak lateral acceleration (m/s²) the tyres hold at a speed, as in stepCarPhysics. */
export function lateralGripLimit(speed: number, specs: CarSpecs, gripScale = 1): number {
  const speedRatio = Math.min(1.4, Math.abs(speed) / 85)
  const aero = 1 + speedRatio * speedRatio * 0.38 * specs.downforceFactor
  return (54.0 + speedRatio * 18.0) * specs.gripFactor * aero * gripScale
}

/** Fastest speed a car can hold through a bend of this curvature (1/m). */
export function cornerSpeedLimit(curvature: number, specs: CarSpecs, gripScale = 1, steerScale = 1): number {
  const k = Math.abs(curvature)
  if (k < 1e-4) return TOP_SPEED_CAP
  let lo = 4
  let hi = TOP_SPEED_CAP
  if (fits(hi, k, specs, gripScale, steerScale)) return TOP_SPEED_CAP
  for (let it = 0; it < 22; it++) {
    const mid = (lo + hi) * 0.5
    if (fits(mid, k, specs, gripScale, steerScale)) lo = mid
    else hi = mid
  }
  return lo
}

const TABLE_K_MAX = 0.25
const TABLE_SIZE = 512
const limitTables = new Map<string, Float64Array>()
const limitTableBySpecs = new WeakMap<CarSpecs, Map<number, Float64Array>>()

function limitTable(specs: CarSpecs, steerScale: number): Float64Array {
  let bySteer = limitTableBySpecs.get(specs)
  const hit = bySteer?.get(steerScale)
  if (hit) return hit
  const key = `${specKey(specs)}@${steerScale}`
  let table = limitTables.get(key)
  if (!table) {
    table = new Float64Array(TABLE_SIZE + 1)
    for (let i = 0; i <= TABLE_SIZE; i++) {
      table[i] = cornerSpeedLimit((i / TABLE_SIZE) ** 2 * TABLE_K_MAX, specs, 1, steerScale)
    }
    limitTables.set(key, table)
  }
  if (!bySteer) {
    bySteer = new Map()
    limitTableBySpecs.set(specs, bySteer)
  }
  bySteer.set(steerScale, table)
  return table
}

/**
 * `cornerSpeedLimit` from a lookup table per car (fine steps where bends are tight).
 * `steerScale` < 1 is the limit with Turbo or DRS open, which take some steering away.
 */
export function cornerSpeedLimitFast(curvature: number, specs: CarSpecs, steerScale = 1): number {
  const table = limitTable(specs, steerScale)
  const u = Math.sqrt(Math.min(TABLE_K_MAX, Math.abs(curvature)) / TABLE_K_MAX) * TABLE_SIZE
  const i = Math.floor(u)
  if (i >= TABLE_SIZE) return table[TABLE_SIZE]!
  const f = u - i
  return table[i]! * (1 - f) + table[i + 1]! * f
}

function fits(v: number, k: number, specs: CarSpecs, gripScale: number, steerScale: number): boolean {
  const yawNeeded = v * k
  const yawAvailable = STEER_YAW_GAIN * STEER_USE * steerScale * driveByWireSensitivity(v)
  if (yawNeeded > yawAvailable) return false
  return v * v * k <= lateralGripLimit(v, specs, gripScale)
}

export interface RacingLine {
  /** Lateral offset of the line from the centre line at each track sample (m, + is right). */
  d: Float32Array
  /** Signed curvature of the line at each sample (1/m, + bends right). */
  curvature: Float32Array
}

const lineCache = new Map<string, RacingLine>()

export function getRacingLine(track: CompiledTrack): RacingLine {
  const key = `${track.def.id}:${track.samples.length}`
  let line = lineCache.get(key)
  if (!line) {
    line = computeRacingLine(track)
    lineCache.set(key, line)
  }
  return line
}

/**
 * Two steps: relax a band across the road toward low curvature (smooth bends), then improve it
 * bend by bend, keeping any small sideways nudge that makes the predicted lap quicker. The
 * second step is what opens hairpins up (outside, late apex, outside) instead of hugging them.
 */
function computeRacingLine(track: CompiledTrack): RacingLine {
  const samples = track.samples
  const n = samples.length
  const d = new Float64Array(n)
  const limit = new Float64Array(n)
  for (let i = 0; i < n; i++) limit[i] = Math.max(0, samples[i]!.halfWidth - LINE_EDGE_MARGIN)

  const px = new Float64Array(n)
  const pz = new Float64Array(n)
  const lx = new Float64Array(n)
  const lz = new Float64Array(n)
  const place = () => {
    for (let i = 0; i < n; i++) {
      const s = samples[i]!
      px[i] = s.x + s.nx * d[i]!
      pz[i] = s.z + s.nz * d[i]!
    }
  }
  // 1. Minimise squared curvature (a fourth-order relaxation), coarse to fine.
  for (const [span, iters] of [
    [8, 300],
    [4, 300],
    [2, 300],
  ] as const) {
    for (let it = 0; it < iters; it++) {
      place()
      for (let i = 0; i < n; i++) {
        const a = (i - span + n) % n
        const b = (i + span) % n
        lx[i] = px[a]! + px[b]! - 2 * px[i]!
        lz[i] = pz[a]! + pz[b]! - 2 * pz[i]!
      }
      for (let i = 0; i < n; i++) {
        const a = (i - span + n) % n
        const b = (i + span) % n
        const s = samples[i]!
        const gx = lx[a]! + lx[b]! - 2 * lx[i]!
        const gz = lz[a]! + lz[b]! - 2 * lz[i]!
        const next = d[i]! - (gx * s.nx + gz * s.nz) * 0.06
        d[i] = Math.max(-limit[i]!, Math.min(limit[i]!, next))
      }
    }
  }

  // 2. Hill-climb the predicted lap time with smooth sideways bumps.
  const lap = new LapTimer(track)
  let best = lap.time(d)
  const saved = new Float64Array(n)
  for (let pass = 0; pass < 2; pass++) {
    for (const width of [16, 8, 4]) {
      const reach = width * 2
      for (let c = 0; c < n; c += Math.max(2, width >> 1)) {
        for (const delta of [1.2, -1.2]) {
          for (let j = -reach; j <= reach; j++) {
            const i = (c + j + n) % n
            saved[i] = d[i]!
            const next = d[i]! + delta * Math.exp(-(j * j) / (width * width))
            d[i] = Math.max(-limit[i]!, Math.min(limit[i]!, next))
          }
          const t = lap.time(d)
          if (t < best - 1e-4) {
            best = t
          } else {
            for (let j = -reach; j <= reach; j++) {
              const i = (c + j + n) % n
              d[i] = saved[i]!
            }
          }
        }
      }
    }
  }
  place()
  const out = new Float32Array(n)
  for (let i = 0; i < n; i++) out[i] = d[i]!
  return { d: out, curvature: pathCurvature(px, pz, 2) }
}

/** Predicted flying lap for a line, reusing its buffers (the optimiser calls it thousands of times). */
class LapTimer {
  private px: Float64Array
  private pz: Float64Array
  private v: Float64Array
  private k: Float32Array
  constructor(private track: CompiledTrack) {
    const n = track.samples.length
    this.px = new Float64Array(n)
    this.pz = new Float64Array(n)
    this.v = new Float64Array(n)
    this.k = new Float32Array(n)
  }

  time(d: Float64Array): number {
    const { samples, stepLen: ds } = this.track
    const n = samples.length
    const { px, pz, v, k } = this
    for (let i = 0; i < n; i++) {
      const s = samples[i]!
      px[i] = s.x + s.nx * d[i]!
      pz[i] = s.z + s.nz * d[i]!
    }
    pathCurvatureInto(px, pz, 2, k)
    const specs = REFERENCE_SPECS
    const top = specs.topSpeedMps + specs.ersBoostMps * 0.6 + specs.drsBonusMps * 0.5
    const brake2 = 2 * specs.brakeMps2 * 0.92 * ds
    for (let i = 0; i < n; i++) {
      const grip = samples[i]!.onDirt ? 0.95 : 1
      v[i] = Math.min(top, cornerSpeedLimitFast(k[i]!, specs) * grip)
    }
    for (let pass = 0; pass < 2; pass++) {
      for (let j = 2 * n - 1; j >= 0; j--) {
        const i = j % n
        const nv = v[(i + 1) % n]!
        const cap = Math.sqrt(nv * nv + brake2)
        if (cap < v[i]!) v[i] = cap
      }
      for (let j = 0; j < 2 * n; j++) {
        const i = j % n
        const pv = v[(i - 1 + n) % n]!
        const accel = Math.max(2, specs.accelMps2 * 1.3 * Math.max(0.28, 1 - (pv / top) * 0.62) - pv * 0.1)
        const cap = Math.sqrt(pv * pv + 2 * accel * ds)
        if (cap < v[i]!) v[i] = cap
      }
    }
    let t = 0
    for (let i = 0; i < n; i++) t += ds / Math.max(4, v[i]!)
    return t
  }
}

/** Signed curvature of a closed polyline from the circle through points i-k, i, i+k, lightly smoothed. */
export function pathCurvature(px: ArrayLike<number>, pz: ArrayLike<number>, k: number): Float32Array {
  const out = new Float32Array(px.length)
  pathCurvatureInto(px, pz, k, out)
  return out
}

const rawScratch: { buf: Float32Array } = { buf: new Float32Array(0) }

function pathCurvatureInto(px: ArrayLike<number>, pz: ArrayLike<number>, k: number, out: Float32Array): void {
  const n = px.length
  if (rawScratch.buf.length !== n) rawScratch.buf = new Float32Array(n)
  const raw = rawScratch.buf
  for (let i = 0; i < n; i++) {
    const a = (i - k + n) % n
    const b = (i + k) % n
    const ax = px[i]! - px[a]!
    const az = pz[i]! - pz[a]!
    const bx = px[b]! - px[i]!
    const bz = pz[b]! - pz[i]!
    const cx = px[b]! - px[a]!
    const cz = pz[b]! - pz[a]!
    const cross = ax * bz - az * bx
    const den = Math.hypot(ax, az) * Math.hypot(bx, bz) * Math.hypot(cx, cz)
    raw[i] = den > 1e-9 ? (2 * cross) / den : 0
  }
  for (let i = 0; i < n; i++) {
    out[i] = (raw[(i - 1 + n) % n]! + 2 * raw[i]! + raw[(i + 1) % n]!) / 4
  }
}

export interface SpeedProfile {
  /** Steady cornering limit at each sample (m/s). */
  limit: Float32Array
  /** Speed at each sample on a flying lap: braking for what is ahead, accelerating out (m/s). */
  speed: Float32Array
  /** Flying-lap time following `speed` (ms). */
  lapMs: number
}

const profileCache = new Map<string, SpeedProfile>()

/**
 * Speed profile along the racing line for a car (default: a mid-grid works car with Turbo used
 * on the straights as the AI does). Cached per circuit and car.
 */
export function getSpeedProfile(track: CompiledTrack, specs: CarSpecs = REFERENCE_SPECS): SpeedProfile {
  const key = `${track.def.id}:${track.samples.length}:${specKey(specs)}`
  let profile = profileCache.get(key)
  if (!profile) {
    profile = computeSpeedProfile(track, specs)
    profileCache.set(key, profile)
  }
  return profile
}

export const REFERENCE_SPECS = computeCarSpecs('rosso')

export function specKey(specs: CarSpecs): string {
  return [specs.gripFactor, specs.downforceFactor, specs.brakeMps2, specs.topSpeedMps, specs.accelMps2]
    .map((v) => v.toFixed(3))
    .join('/')
}

function computeSpeedProfile(track: CompiledTrack, specs: CarSpecs): SpeedProfile {
  const line = getRacingLine(track)
  const n = track.samples.length
  const ds = track.stepLen
  const limit = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    const dirtGrip = track.samples[i]!.onDirt ? 0.89 : 1
    limit[i] = cornerSpeedLimitFast(line.curvature[i]!, specs) * (dirtGrip < 1 ? 0.95 : 1)
  }
  const top = specs.topSpeedMps + specs.ersBoostMps * 0.6 + specs.drsBonusMps * 0.5
  const speed = new Float32Array(n)
  for (let i = 0; i < n; i++) speed[i] = Math.min(limit[i]!, top)
  const brake = specs.brakeMps2 * 0.92
  // Two laps of each pass so the start line wraps cleanly.
  for (let pass = 0; pass < 2; pass++) {
    for (let j = 2 * n - 1; j >= 0; j--) {
      const i = j % n
      const next = speed[(i + 1) % n]!
      speed[i] = Math.min(speed[i]!, Math.sqrt(next * next + 2 * brake * ds))
    }
    for (let j = 0; j < 2 * n; j++) {
      const i = j % n
      const prev = speed[(i - 1 + n) % n]!
      const accel = Math.max(2, specs.accelMps2 * 1.3 * Math.max(0.28, 1 - (prev / top) * 0.62) - prev * 0.1)
      speed[i] = Math.min(speed[i]!, Math.sqrt(prev * prev + 2 * accel * ds))
    }
  }
  let t = 0
  for (let i = 0; i < n; i++) t += ds / Math.max(4, speed[i]!)
  return { limit, speed, lapMs: Math.round(t * 1000) }
}
