import { getRacingLine, getSpeedProfile } from './racing-line'
import { trackToWorld, wrapS } from './tracks'
import type {
  CarState,
  CompiledTrack,
  ConstructorId,
  GhostLap,
  GhostSample,
  TrackId,
} from './types'

const SAMPLE_INTERVAL_MS = 125 // 8 Hz -> ~240 samples for a 30s lap (~2.2 KiB delta-encoded!)
const MAX_GHOST_SAMPLES = 750

export class GhostRecorder {
  private samples: GhostSample[] = []
  private lastSampleMs = -SAMPLE_INTERVAL_MS

  reset(): void {
    this.samples = []
    this.lastSampleMs = -SAMPLE_INTERVAL_MS
  }

  record(car: CarState, lapElapsedMs: number): void {
    if (this.samples.length >= MAX_GHOST_SAMPLES) return
    if (lapElapsedMs - this.lastSampleMs < SAMPLE_INTERVAL_MS) return
    this.lastSampleMs = lapElapsedMs
    this.samples.push({
      tMs: Math.round(lapElapsedMs),
      s: Math.round(car.s * 10) / 10,
      d: Math.round(car.d * 100) / 100,
      yaw: Math.round(car.yaw * 1000) / 1000,
      drs: car.drsOpen,
      ers: car.ersActive,
    })
  }

  finish(
    trackId: TrackId,
    constructorId: ConstructorId,
    driverName: string,
    lapMs: number,
  ): GhostLap | null {
    if (this.samples.length < 10) return null
    return {
      trackId,
      constructorId,
      driverName: driverName.slice(0, 24),
      lapMs: Math.round(lapMs),
      samples: this.samples.slice(),
    }
  }
}

/**
 * Compact quantized delta-encoded ghost serialization (stays well under 4 KiB per lap
 * so D1 leaderboard storage & network transmission stay fast and cheap!).
 */
interface CompactGhostPayload {
  v: 1
  t: TrackId
  c: ConstructorId
  n: string
  l: number
  // Quantized interleaved delta-encoded flat array: [dtMs, dsQ, ddQ, dyawQ, flags]
  p: number[]
}

export function encodeGhostLap(ghost: GhostLap): string {
  const flat: number[] = []
  let prevT = 0
  let prevSQ = 0
  let prevDQ = 0
  let prevYawQ = 0
  for (let i = 0; i < ghost.samples.length; i++) {
    const sample = ghost.samples[i]
    const t = Math.round(sample.tMs)
    const dt = i === 0 ? t : Math.max(0, t - prevT)
    const sQ = Math.round(sample.s * 10)
    const dsQ = i === 0 ? sQ : sQ - prevSQ
    const dQ = Math.round(sample.d * 20)
    const ddQ = i === 0 ? dQ : dQ - prevDQ
    const yawQ = Math.round(sample.yaw * 100)
    const dyawQ = i === 0 ? yawQ : yawQ - prevYawQ
    const flags = (sample.drs ? 1 : 0) | (sample.ers ? 2 : 0)
    flat.push(dt, dsQ, ddQ, dyawQ, flags)
    prevT = t
    prevSQ = sQ
    prevDQ = dQ
    prevYawQ = yawQ
  }
  const payload: CompactGhostPayload = {
    v: 1,
    t: ghost.trackId,
    c: ghost.constructorId,
    n: ghost.driverName.slice(0, 24),
    l: Math.round(ghost.lapMs),
    p: flat,
  }
  return JSON.stringify(payload)
}

export function decodeGhostLap(raw: string): GhostLap | null {
  try {
    if (!raw || raw.length > 16_000) return null
    const parsed = JSON.parse(raw) as Partial<CompactGhostPayload>
    if (
      parsed.v !== 1 ||
      typeof parsed.t !== 'string' ||
      typeof parsed.c !== 'string' ||
      typeof parsed.n !== 'string' ||
      typeof parsed.l !== 'number' ||
      !Array.isArray(parsed.p) ||
      parsed.p.length < 15 ||
      parsed.p.length % 5 !== 0
    ) {
      return null
    }
    const samples: GhostSample[] = []
    let tMs = 0
    let sQ = 0
    let dQ = 0
    let yawQ = 0
    for (let i = 0; i < parsed.p.length; i += 5) {
      const dt = Number(parsed.p[i])
      const dsQ = Number(parsed.p[i + 1])
      const ddQ = Number(parsed.p[i + 2])
      const dyawQ = Number(parsed.p[i + 3])
      const flags = Number(parsed.p[i + 4])
      if (!Number.isFinite(dt) || !Number.isFinite(dsQ) || !Number.isFinite(ddQ)) return null
      tMs = i === 0 ? dt : tMs + dt
      sQ = i === 0 ? dsQ : sQ + dsQ
      dQ = i === 0 ? ddQ : dQ + ddQ
      yawQ = i === 0 ? dyawQ : yawQ + dyawQ
      samples.push({
        tMs,
        s: sQ / 10,
        d: dQ / 20,
        yaw: yawQ / 100,
        drs: (flags & 1) !== 0,
        ers: (flags & 2) !== 0,
      })
    }
    return {
      trackId: parsed.t as TrackId,
      constructorId: parsed.c as ConstructorId,
      driverName: parsed.n.slice(0, 24),
      lapMs: parsed.l,
      samples,
    }
  } catch {
    return null
  }
}

export interface GhostPose {
  x: number
  y: number
  z: number
  yaw: number
  s: number
  d: number
  drs: boolean
  ers: boolean
}

function lerpAngle(a: number, b: number, f: number): number {
  let diff = (b - a) % (Math.PI * 2)
  if (diff > Math.PI) diff -= Math.PI * 2
  if (diff < -Math.PI) diff += Math.PI * 2
  return a + diff * f
}

export function sampleGhostAtTime(
  ghost: GhostLap,
  elapsedMs: number,
  track: CompiledTrack,
): GhostPose | null {
  const arr = ghost.samples
  if (arr.length === 0) return null
  const loopMs = Math.max(1000, ghost.lapMs)
  const t = ((elapsedMs % loopMs) + loopMs) % loopMs

  // Binary search for bracketing samples
  let lo = 0
  let hi = arr.length - 1
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1
    if (arr[mid].tMs <= t) lo = mid
    else hi = mid
  }
  const a = arr[lo]
  const b = arr[hi]
  const span = Math.max(1, b.tMs - a.tMs)
  const f = Math.max(0, Math.min(1, (t - a.tMs) / span))

  // Handle s wraparound cleanly
  let ds = b.s - a.s
  if (ds < -track.length * 0.5) ds += track.length
  if (ds > track.length * 0.5) ds -= track.length
  const s = wrapS(a.s + ds * f, track.length)
  const d = a.d + (b.d - a.d) * f
  const world = trackToWorld(track, s, d)
  const yaw = lerpAngle(a.yaw, b.yaw, f)

  return {
    x: world.x,
    y: world.y,
    z: world.z,
    yaw,
    s,
    d,
    drs: f < 0.5 ? a.drs : b.drs,
    ers: f < 0.5 ? a.ers : b.ers,
  }
}

/**
 * The pace lap a Time Trial races before you have a ghost of your own: the racing line, at the
 * speed profile's pace (braking for every bend, Turbo out of them), stretched to the circuit's
 * target lap time.
 */
export function buildReferenceGhost(track: CompiledTrack, driverName = 'Pace lap'): GhostLap {
  const samples: GhostSample[] = []
  const targetMs = track.def.targetLapMs
  const line = getRacingLine(track)
  const profile = getSpeedProfile(track)
  const n = track.samples.length
  // Time to reach each sample along the line, scaled so the lap takes targetMs.
  const at = new Float64Array(n + 1)
  for (let i = 0; i < n; i++) at[i + 1] = at[i]! + (track.stepLen / Math.max(4, profile.speed[i]!)) * 1000
  const scale = targetMs / at[n]!
  let i = 0
  for (let tMs = 0; tMs < targetMs; tMs += SAMPLE_INTERVAL_MS) {
    while (i < n - 1 && at[i + 1]! * scale <= tMs) i++
    const f = Math.min(1, Math.max(0, (tMs - at[i]! * scale) / ((at[i + 1]! - at[i]!) * scale)))
    const s = (i + f) * track.stepLen
    const d = line.d[i]! + (line.d[(i + 1) % n]! - line.d[i]!) * f
    const pose = trackToWorld(track, s, d)
    samples.push({
      tMs: Math.round(tMs),
      s: Math.round(s * 10) / 10,
      d: Math.round(d * 100) / 100,
      yaw: Math.round(pose.yaw * 1000) / 1000,
      drs: pose.sample.drsZone,
      ers: profile.speed[i]! > 70 && Math.abs(line.curvature[i]!) < 0.004,
    })
  }
  return {
    trackId: track.def.id,
    constructorId: 'bull',
    driverName,
    lapMs: targetMs,
    samples,
  }
}
