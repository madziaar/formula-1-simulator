import { buildCircuit, type BuiltCircuit } from './circuit-plan'
import { CIRCUIT_PLANS } from './circuits'
import { getSpeedProfile } from './racing-line'
import type {
  CompiledTrack,
  TrackDefinition,
  TrackId,
  TrackSample,
  TrackZone,
} from './types'

export const TRACK_ORDER: readonly TrackId[] = [
  'monaco',
  'venice',
  'milan',
  'vegas',
  'silverstone',
  'tokyo',
  'singapore',
] as const

/**
 * Seven world city circuits, one per Season round (Stage 1 Tutorial -> Stage 7 Master). Each
 * layout (src/game/circuits.ts) has its own character: a walled street circuit, canal esses,
 * a temple of speed, square city blocks, fast sweepers, an expressway in the rain and a
 * street finale. Leaderboards for these layouts use the `-v2` board keys (src/game/boards.ts).
 */
export const TRACK_DEFINITIONS: readonly TrackDefinition[] = [
  {
    id: 'monaco',
    name: 'Monte Carlo Harbor',
    city: 'Monaco',
    country: 'Monaco',
    flag: '🇲🇨',
    description:
      'Stage 1 Tutorial — A narrow harbour street circuit between walls: climb to the casino, drop into the tightest hairpin in the game, then through the tunnel and the chicanes.',
    character: ['Street circuit', 'Tightest hairpin', '3 chicanes', 'Tunnel'],
    difficulty: 'Tutorial',
    stage: 1,
    botDifficultyMult: 0.96,
    defaultLaps: 3,
    targetLapMs: 38_000,
    plan: CIRCUIT_PLANS.monaco,
    theme: {
      skyTop: '#2474c4',
      skyBottom: '#a7ddf7',
      fogColor: '#98d2f2',
      fogNear: 260,
      fogFar: 960,
      ambientColor: '#dbeeff',
      ambientIntensity: 0.84,
      sunColor: '#fff5dd',
      sunIntensity: 1.55,
      sunPosition: [180, 260, -140],
      asphaltColor: '#2c323d',
      kerbA: '#e11d48',
      kerbB: '#f8fafc',
      barrierA: '#1d4ed8',
      barrierB: '#f8fafc',
      groundColor: '#1488b8',
      isNight: false,
      rainIntensity: 0,
      dynamicRain: false,
      hasFireworks: false,
      roadStyle: 'street',
      sceneryKind: 'monaco',
    },
  },
  {
    id: 'venice',
    name: 'Venice Grand Canal',
    city: 'Venice',
    country: 'Italy',
    flag: '🇮🇹',
    description:
      'Stage 2 Rookie — Canal-side cobbles: two sets of rhythmic esses, a humpback Rialto bridge with a kink on its crest, and a heavy stop at the end of the long quay.',
    character: ['Flowing esses', 'Two bridges', 'Long quay', 'Cobbles'],
    difficulty: 'Rookie',
    stage: 2,
    botDifficultyMult: 0.967,
    defaultLaps: 3,
    targetLapMs: 28_000,
    plan: CIRCUIT_PLANS.venice,
    theme: {
      skyTop: '#1d6ec9',
      skyBottom: '#ffd6a5',
      fogColor: '#e9cfa8',
      fogNear: 250,
      fogFar: 940,
      ambientColor: '#fff0d6',
      ambientIntensity: 0.88,
      sunColor: '#ffe0a3',
      sunIntensity: 1.65,
      sunPosition: [210, 195, -130],
      asphaltColor: '#484a52',
      kerbA: '#dc2626',
      kerbB: '#fef08a',
      barrierA: '#b45309',
      barrierB: '#fef3c7',
      groundColor: '#0e8ea8',
      isNight: false,
      rainIntensity: 0,
      dynamicRain: false,
      hasFireworks: false,
      roadStyle: 'cobble',
      sceneryKind: 'venice',
    },
  },
  {
    id: 'milan',
    name: 'Streets of Italy (Milan)',
    city: 'Italy',
    country: 'Italy',
    flag: '🇮🇹',
    description:
      'Stage 3 Club — The temple of speed: three long straights, each ending in a hard stop, a fast Curva Grande, a park chicane on dirt and a long Parabolica.',
    character: ['Longest straights', 'Hard-braking chicanes', 'Dirt section', 'Fast sweepers'],
    difficulty: 'Club',
    stage: 3,
    botDifficultyMult: 0.973,
    defaultLaps: 3,
    targetLapMs: 32_000,
    plan: CIRCUIT_PLANS.milan,
    theme: {
      skyTop: '#2c6eb5',
      skyBottom: '#f7d8a8',
      fogColor: '#ebd4b5',
      fogNear: 250,
      fogFar: 940,
      ambientColor: '#ffe7c7',
      ambientIntensity: 0.82,
      sunColor: '#ffd28e',
      sunIntensity: 1.6,
      sunPosition: [220, 210, -90],
      asphaltColor: '#3f424a',
      kerbA: '#16a34a',
      kerbB: '#ef4444',
      barrierA: '#b91c1c',
      barrierB: '#fef3c7',
      groundColor: '#5c7c46',
      isNight: false,
      rainIntensity: 0,
      dynamicRain: false,
      hasFireworks: false,
      roadStyle: 'cobble',
      sceneryKind: 'milan',
    },
  },
  {
    id: 'vegas',
    name: 'Vegas Strip Night GP',
    city: 'Las Vegas',
    country: 'USA',
    flag: '🇺🇸',
    description:
      'Stage 4 Pro — The night Strip: a 500 m tunnel straight into a hairpin, an overpass sweep, and square city blocks where every corner is brake, turn, launch.',
    character: ['Square city blocks', 'Hairpin after the Strip', 'Overpass', 'Slipstream battles'],
    difficulty: 'Pro',
    stage: 4,
    botDifficultyMult: 0.98,
    defaultLaps: 3,
    targetLapMs: 30_500,
    plan: CIRCUIT_PLANS.vegas,
    theme: {
      skyTop: '#060712',
      skyBottom: '#1d1033',
      fogColor: '#140c26',
      fogNear: 200,
      fogFar: 820,
      ambientColor: '#7c5cbf',
      ambientIntensity: 0.66,
      sunColor: '#fde68a',
      sunIntensity: 0.9,
      sunPosition: [100, 220, -180],
      asphaltColor: '#1d202b',
      kerbA: '#f59e0b',
      kerbB: '#ec4899',
      barrierA: '#111827',
      barrierB: '#f59e0b',
      groundColor: '#161224',
      accentNeon: '#f43f5e',
      isNight: true,
      rainIntensity: 0,
      dynamicRain: false,
      hasFireworks: false,
      roadStyle: 'highway',
      sceneryKind: 'vegas',
    },
  },
  {
    id: 'silverstone',
    name: 'Silverstone Storm & Rally',
    city: 'Silverstone',
    country: 'UK',
    flag: '🇬🇧',
    description:
      'Stage 5 Pro+ — Fast and flowing in a passing storm: flat-out Copse, the Maggotts and Becketts esses at speed, a woodland rally stage and a long diagonal tunnel straight.',
    character: ['High-speed esses', 'Rain', 'Dirt rally stage', 'Long tunnel straight'],
    difficulty: 'Pro+',
    stage: 5,
    botDifficultyMult: 0.987,
    defaultLaps: 3,
    targetLapMs: 39_000,
    plan: CIRCUIT_PLANS.silverstone,
    theme: {
      skyTop: '#2f3d4f',
      skyBottom: '#8295ab',
      fogColor: '#73869c',
      fogNear: 200,
      fogFar: 800,
      ambientColor: '#b7c7d9',
      ambientIntensity: 0.8,
      sunColor: '#e2ecf5',
      sunIntensity: 1.18,
      sunPosition: [-160, 220, -140],
      asphaltColor: '#252a33',
      kerbA: '#dc2626',
      kerbB: '#ffffff',
      barrierA: '#1e3a8a',
      barrierB: '#e2e8f0',
      groundColor: '#3d6b3b',
      isNight: false,
      rainIntensity: 0.22,
      dynamicRain: true,
      hasFireworks: false,
      roadStyle: 'highway',
      sceneryKind: 'silverstone',
    },
  },
  {
    id: 'tokyo',
    name: 'Tokyo Neon Expressway',
    city: 'Tokyo',
    country: 'Japan',
    flag: '🇯🇵',
    description:
      'Stage 6 Expert — The rain-soaked expressway: uphill esses onto the sky bridge, the Ginza hairpin, the long double-right Spoon and the flat-out Neon Arc before the last chicane.',
    character: ['Uphill esses', 'Hairpin', 'Double-apex Spoon', 'Rain at night'],
    difficulty: 'Expert',
    stage: 6,
    botDifficultyMult: 0.993,
    defaultLaps: 3,
    targetLapMs: 27_500,
    plan: CIRCUIT_PLANS.tokyo,
    theme: {
      skyTop: '#070b1a',
      skyBottom: '#1c1538',
      fogColor: '#13122b',
      fogNear: 190,
      fogFar: 760,
      ambientColor: '#5c6bc0',
      ambientIntensity: 0.66,
      sunColor: '#a5b4fc',
      sunIntensity: 0.92,
      sunPosition: [-140, 200, 120],
      asphaltColor: '#1c2130',
      kerbA: '#06b6d4',
      kerbB: '#ec4899',
      barrierA: '#0f172a',
      barrierB: '#06b6d4',
      groundColor: '#0b1020',
      accentNeon: '#00f5ff',
      isNight: true,
      rainIntensity: 0.36,
      dynamicRain: false,
      hasFireworks: false,
      roadStyle: 'highway',
      sceneryKind: 'tokyo',
    },
  },
  {
    id: 'singapore',
    name: 'Marina Bay Finale',
    city: 'Singapore',
    country: 'Singapore',
    flag: '🇸🇬',
    description:
      'Stage 7 Master — The finale under the lights: a narrow walled street circuit of square corners, the bay bridge, a stair-step through the Esplanade and the Bay Hairpin.',
    character: ['Street circuit', 'Square corners', 'Bay Hairpin', 'Bridge'],
    difficulty: 'Master',
    stage: 7,
    botDifficultyMult: 1.0,
    defaultLaps: 3,
    targetLapMs: 34_500,
    plan: CIRCUIT_PLANS.singapore,
    theme: {
      skyTop: '#1e163b',
      skyBottom: '#f2784b',
      fogColor: '#693c52',
      fogNear: 200,
      fogFar: 820,
      ambientColor: '#ffba99',
      ambientIntensity: 0.75,
      sunColor: '#ff9457',
      sunIntensity: 1.45,
      sunPosition: [-220, 95, 160],
      asphaltColor: '#242733',
      kerbA: '#fb923c',
      kerbB: '#f8fafc',
      barrierA: '#1e1b4b',
      barrierB: '#fbbf24',
      groundColor: '#123859',
      accentNeon: '#fbbf24',
      isNight: true,
      rainIntensity: 0,
      dynamicRain: false,
      hasFireworks: true,
      roadStyle: 'street',
      sceneryKind: 'singapore',
    },
  },
] as const

export const TRACK_DEF_MAP: Record<TrackId, TrackDefinition> = Object.fromEntries(
  TRACK_DEFINITIONS.map((t) => [t.id, t]),
) as Record<TrackId, TrackDefinition>

function catmullRom(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const t2 = t * t
  const t3 = t2 * t
  return (
    0.5 *
    (2 * p1 +
      (-p0 + p2) * t +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
      (-p0 + 3 * p1 - 3 * p2 + p3) * t3)
  )
}

function inZones(frac: number, zones?: TrackZone[]): boolean {
  if (!zones) return false
  for (const z of zones) {
    if (z.startFrac <= z.endFrac) {
      if (frac >= z.startFrac && frac <= z.endFrac) return true
    } else {
      // Wraps around 1.0 -> 0.0 (e.g., start/finish straight!)
      if (frac >= z.startFrac || frac <= z.endFrac) return true
    }
  }
  return false
}

const compiledCache = new Map<TrackId, CompiledTrack>()

const circuitCache = new Map<TrackId, BuiltCircuit>()

/** The laid-out circuit (control points, zones, corners) for a definition, built once. */
export function getCircuit(def: TrackDefinition): BuiltCircuit {
  let built = circuitCache.get(def.id)
  if (!built) {
    built = buildCircuit(def.plan)
    circuitCache.set(def.id, built)
  }
  return built
}

/** About one sample every 4.5 m, so hairpins keep their shape in the road mesh. */
export function sampleCountFor(lengthM: number): number {
  return Math.max(420, Math.round(lengthM / 4.5))
}

export function compileTrack(def: TrackDefinition, sampleCountOverride?: number): CompiledTrack {
  const circuit = getCircuit(def)
  const pts = circuit.controlPoints
  const n = pts.length
  const sampleCount = sampleCountOverride ?? sampleCountFor(circuit.length)
  // Dense initial sampling for accurate arc-length reparameterization
  const denseCount = n * 16
  const dense: Array<{ x: number; y: number; z: number; hw: number; arc: number }> = []
  let totalArc = 0

  for (let i = 0; i < denseCount; i++) {
    const u = (i / denseCount) * n
    const seg = Math.floor(u) % n
    const t = u - Math.floor(u)
    const p0 = pts[(seg - 1 + n) % n]
    const p1 = pts[seg]
    const p2 = pts[(seg + 1) % n]
    const p3 = pts[(seg + 2) % n]

    const x = catmullRom(p0.x, p1.x, p2.x, p3.x, t)
    const y = catmullRom(p0.y, p1.y, p2.y, p3.y, t)
    const z = catmullRom(p0.z, p1.z, p2.z, p3.z, t)
    const hw = catmullRom(p0.halfWidth, p1.halfWidth, p2.halfWidth, p3.halfWidth, t)

    if (i > 0) {
      const prev = dense[i - 1]
      totalArc += Math.hypot(x - prev.x, z - prev.z)
    }
    dense.push({ x, y, z, hw, arc: totalArc })
  }
  // Close loop length
  const lastD = dense[dense.length - 1]
  const firstD = dense[0]
  totalArc += Math.hypot(firstD.x - lastD.x, firstD.z - lastD.z)

  const stepLen = totalArc / sampleCount
  const rawPts: Array<{ x: number; y: number; z: number; hw: number; s: number }> = []

  let di = 0
  for (let i = 0; i < sampleCount; i++) {
    const targetS = i * stepLen
    while (di < dense.length - 1 && dense[di + 1].arc < targetS) {
      di++
    }
    const a = dense[di]
    const b = di < dense.length - 1 ? dense[di + 1] : { ...firstD, arc: totalArc }
    const span = Math.max(1e-6, b.arc - a.arc)
    const f = Math.min(1, Math.max(0, (targetS - a.arc) / span))
    rawPts.push({
      s: targetS,
      x: a.x + (b.x - a.x) * f,
      y: a.y + (b.y - a.y) * f,
      z: a.z + (b.z - a.z) * f,
      hw: a.hw + (b.hw - a.hw) * f,
    })
  }

  let minX = Infinity
  let maxX = -Infinity
  let minZ = Infinity
  let maxZ = -Infinity

  const samples: TrackSample[] = []
  for (let i = 0; i < sampleCount; i++) {
    const prev = rawPts[(i - 1 + sampleCount) % sampleCount]
    const curr = rawPts[i]
    const next = rawPts[(i + 1) % sampleCount]

    minX = Math.min(minX, curr.x)
    maxX = Math.max(maxX, curr.x)
    minZ = Math.min(minZ, curr.z)
    maxZ = Math.max(maxZ, curr.z)

    const dx = next.x - prev.x
    const dz = next.z - prev.z
    const len = Math.hypot(dx, dz) || 1
    const tx = dx / len
    const tz = dz / len
    // Right normal in XZ plane (when forward = (sin yaw, cos yaw), right = (-cos yaw, sin yaw) or (cos yaw, -sin yaw))
    // Using Three.js right-handed Y-up: forward × up = (tx, 0, tz) × (0, 1, 0) = (-tz, 0, tx)!
    const nx = -tz
    const nz = tx

    // Signed curvature via angle difference over 2*stepLen
    const v1x = curr.x - prev.x
    const v1z = curr.z - prev.z
    const v2x = next.x - curr.x
    const v2z = next.z - curr.z
    const cross = v1x * v2z - v1z * v2x
    const dot = v1x * v2x + v1z * v2z
    const dTheta = Math.atan2(cross, dot)
    const curvature = dTheta / stepLen

    const slope = (next.y - prev.y) / (2 * stepLen)
    const frac = curr.s / totalArc

    // Safe cornering speed estimate: v = sqrt(a_lat / |kappa|)
    // F1 lateral acceleration budget ~38..48 m/s^2 in our arcade-sim scale
    const absK = Math.abs(curvature)
    const safeSpeedMps =
      absK < 0.0025 ? 105 : Math.min(105, Math.max(24, Math.sqrt(36.0 / absK)))

    const sector = Math.min(3, Math.floor(frac * 4)) as 0 | 1 | 2 | 3

    samples.push({
      index: i,
      s: curr.s,
      x: curr.x,
      y: curr.y,
      z: curr.z,
      tx,
      tz,
      nx,
      nz,
      slope,
      curvature,
      halfWidth: curr.hw,
      drsZone: inZones(frac, circuit.drsZones),
      inTunnel: inZones(frac, circuit.tunnelZones),
      onBridge: inZones(frac, circuit.bridgeZones),
      onDirt: inZones(frac, circuit.dirtZones),
      pitZone: inZones(frac, [circuit.pitZone]),
      brakingLevel: 0,
      safeSpeedMps,
      sector,
    })
  }

  // Compute smoothed safeSpeedMps + lookahead braking advisory levels (for asphalt chevrons & AI)
  const smoothSafe = new Float32Array(sampleCount)
  for (let i = 0; i < sampleCount; i++) {
    let minAhead = samples[i].safeSpeedMps
    for (let k = -2; k <= 2; k++) {
      minAhead = Math.min(minAhead, samples[(i + k + sampleCount) % sampleCount].safeSpeedMps)
    }
    smoothSafe[i] = minAhead
  }
  for (let i = 0; i < sampleCount; i++) {
    samples[i].safeSpeedMps = smoothSafe[i]
  }

  // Look ahead 15..55m to classify braking zones (amber/red)
  const lookMin = Math.max(3, Math.round(14 / stepLen))
  const lookMax = Math.max(10, Math.round(52 / stepLen))
  for (let i = 0; i < sampleCount; i++) {
    let sharpest = 105
    for (let k = lookMin; k <= lookMax; k++) {
      const ahead = samples[(i + k) % sampleCount]
      sharpest = Math.min(sharpest, ahead.safeSpeedMps)
    }
    if (sharpest < 42 && samples[i].safeSpeedMps > sharpest + 10) {
      samples[i].brakingLevel = 2
    } else if (sharpest < 58 && samples[i].safeSpeedMps > sharpest + 8) {
      samples[i].brakingLevel = 1
    } else {
      samples[i].brakingLevel = 0
    }
  }

  // Corner distances from the layout, rescaled onto the compiled loop's length.
  const scale = totalArc / circuit.length
  const corners = circuit.corners.map((c) => ({
    ...c,
    startS: c.startS * scale,
    apexS: c.apexS * scale,
    endS: c.endS * scale,
  }))

  return {
    def,
    samples,
    corners,
    length: totalArc,
    stepLen,
    bounds: { minX, maxX, minZ, maxZ },
  }
}

export function getCompiledTrack(id: TrackId): CompiledTrack {
  let cached = compiledCache.get(id)
  if (!cached) {
    cached = compileTrack(TRACK_DEF_MAP[id])
    annotateBraking(cached)
    compiledCache.set(id, cached)
  }
  return cached
}

/**
 * Marks braking zones from the racing-line speed profile: level 2 ahead of a hard stop
 * (a big speed drop into the corner), level 1 ahead of a lift. Corner speed limits replace
 * the centre-line estimate.
 */
function annotateBraking(track: CompiledTrack): void {
  const profile = getSpeedProfile(track)
  const n = track.samples.length
  const look = Math.max(4, Math.round(70 / track.stepLen))
  for (let i = 0; i < n; i++) {
    const here = profile.speed[i]!
    let lowest = here
    for (let k = 1; k <= look; k++) lowest = Math.min(lowest, profile.speed[(i + k) % n]!)
    const sample = track.samples[i]!
    sample.safeSpeedMps = profile.limit[i]!
    const slowing = profile.speed[(i + 1) % n]! < here - 0.05
    sample.brakingLevel = slowing && here - lowest > 22 ? 2 : slowing && here - lowest > 9 ? 1 : 0
  }
}

export function wrapS(s: number, length: number): number {
  const m = s % length
  return m < 0 ? m + length : m
}

/** Signed shortest delta from sA to sB on a closed loop in [-length/2, length/2]. */
export function deltaS(sA: number, sB: number, length: number): number {
  let d = (sB - sA) % length
  if (d > length * 0.5) d -= length
  if (d < -length * 0.5) d += length
  return d
}

/** Interpolates exact track pose at arc distance `s`. */
export function sampleTrackAtS(track: CompiledTrack, s: number): TrackSample {
  const n = track.samples.length
  const ws = wrapS(s, track.length)
  const exact = ws / track.stepLen
  const i0 = Math.floor(exact) % n
  const i1 = (i0 + 1) % n
  const f = exact - Math.floor(exact)
  const a = track.samples[i0]
  const b = track.samples[i1]

  const tx = a.tx + (b.tx - a.tx) * f
  const tz = a.tz + (b.tz - a.tz) * f
  const tLen = Math.hypot(tx, tz) || 1
  const utx = tx / tLen
  const utz = tz / tLen

  return {
    index: i0,
    s: ws,
    x: a.x + (b.x - a.x) * f,
    y: a.y + (b.y - a.y) * f,
    z: a.z + (b.z - a.z) * f,
    tx: utx,
    tz: utz,
    nx: -utz,
    nz: utx,
    slope: a.slope + (b.slope - a.slope) * f,
    curvature: a.curvature + (b.curvature - a.curvature) * f,
    halfWidth: a.halfWidth + (b.halfWidth - a.halfWidth) * f,
    drsZone: f < 0.5 ? a.drsZone : b.drsZone,
    inTunnel: f < 0.5 ? a.inTunnel : b.inTunnel,
    onBridge: f < 0.5 ? a.onBridge : b.onBridge,
    onDirt: f < 0.5 ? a.onDirt : b.onDirt,
    pitZone: f < 0.5 ? a.pitZone : b.pitZone,
    brakingLevel: f < 0.5 ? a.brakingLevel : b.brakingLevel,
    safeSpeedMps: a.safeSpeedMps + (b.safeSpeedMps - a.safeSpeedMps) * f,
    sector: a.sector,
  }
}

export interface TrackProjection {
  s: number
  d: number
  sampleIndex: number
  sample: TrackSample
}

/**
 * Projects a world (x, z) coordinate onto the track centerline.
 * Uses local window around hintIndex for O(1) speed; falls back to full scan if far.
 */
export function projectToTrack(
  track: CompiledTrack,
  x: number,
  z: number,
  hintIndex?: number,
): TrackProjection {
  const samples = track.samples
  const n = samples.length
  let bestIdx = 0
  let bestDistSq = Infinity

  if (hintIndex !== undefined && hintIndex >= 0 && hintIndex < n) {
    const window = 18
    for (let offset = -window; offset <= window; offset++) {
      const idx = (hintIndex + offset + n) % n
      const p = samples[idx]
      const dx = x - p.x
      const dz = z - p.z
      const dSq = dx * dx + dz * dz
      if (dSq < bestDistSq) {
        bestDistSq = dSq
        bestIdx = idx
      }
    }
  }

  // Fallback full scan if no hint or car moved far from hint
  if (bestDistSq > 48 * 48) {
    bestDistSq = Infinity
    for (let i = 0; i < n; i++) {
      const p = samples[i]
      const dx = x - p.x
      const dz = z - p.z
      const dSq = dx * dx + dz * dz
      if (dSq < bestDistSq) {
        bestDistSq = dSq
        bestIdx = i
      }
    }
  }

  const base = samples[bestIdx]
  const dx = x - base.x
  const dz = z - base.z
  // Longitudinal refinement along tangent
  const along = dx * base.tx + dz * base.tz
  const refinedS = wrapS(base.s + along, track.length)
  const refinedSample = sampleTrackAtS(track, refinedS)
  const rdx = x - refinedSample.x
  const rdz = z - refinedSample.z
  const d = rdx * refinedSample.nx + rdz * refinedSample.nz

  return {
    s: refinedS,
    d,
    sampleIndex: refinedSample.index,
    sample: refinedSample,
  }
}

/**
 * Where the title backdrop race should start so it shows streets, not a dirt section: just past
 * the end of the circuit's dirt run, or null when the circuit has none.
 */
export function showcaseStartS(track: CompiledTrack): number | null {
  const n = track.samples.length
  for (let i = 0; i < n; i++) {
    if (track.samples[i]!.onDirt && !track.samples[(i + 1) % n]!.onDirt) {
      return wrapS(track.samples[i]!.s + 30, track.length)
    }
  }
  return null
}

/** Returns world (x, y, z, yaw) for a track coordinate (s, d). */
export function trackToWorld(
  track: CompiledTrack,
  s: number,
  d: number,
): { x: number; y: number; z: number; yaw: number; sample: TrackSample } {
  const sample = sampleTrackAtS(track, s)
  const x = sample.x + sample.nx * d
  const z = sample.z + sample.nz * d
  const yaw = Math.atan2(sample.tx, sample.tz)
  return { x, y: sample.y, z, yaw, sample }
}

/** Helper used by tests to verify minimum clearance between non-adjacent road ribbons. */
export function computeTrackMinClearance(track: CompiledTrack): {
  minNonAdjacentGap: number
  maxKerbFoldRatio: number
} {
  const n = track.samples.length
  const skip = Math.max(20, Math.round(n * 0.1))
  let minGap = Infinity
  let maxFold = 0

  for (let i = 0; i < n; i++) {
    const a = track.samples[i]
    const fold = Math.abs(a.curvature) * (a.halfWidth + 2.0)
    if (fold > maxFold) maxFold = fold

    for (let j = i + skip; j < n; j++) {
      if (i + n - j < skip) continue
      const b = track.samples[j]
      const dist = Math.hypot(a.x - b.x, a.z - b.z)
      const clearance = dist - (a.halfWidth + b.halfWidth)
      if (clearance < minGap) minGap = clearance
    }
  }
  return { minNonAdjacentGap: minGap, maxKerbFoldRatio: maxFold }
}
