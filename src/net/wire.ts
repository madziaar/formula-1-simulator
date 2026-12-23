import type { RaceKeyframe } from '../game/race'
import { sampleTrackAtS } from '../game/tracks'
import type {
  CarState,
  CompiledTrack,
  ConstructorId,
  Difficulty,
  GameMode,
  TireCompound,
  TrackId,
} from '../game/types'

/** Strict Freebuff Sites Realtime frame bounds (cap at <=12 KiB, below 16 KiB DO limit). */
export const MAX_FRAME_BYTES = 12_000
export const MAX_PRESENCE_BYTES = 950
export const FLUSH_INTERVAL_MS = 72 // ~13.9 Hz (safely under 20 incoming frames/sec DO limit)
export const KEYFRAME_INTERVAL_MS = 2_000

const TIRE_LIST: TireCompound[] = ['soft', 'medium', 'hard']

/** Compact quantized wire pose for a single car (~72 bytes in JSON!). */
export type QuantizedCarPose = [
  id: string,
  sQ: number, // s * 10
  dQ: number, // d * 100
  xQ: number, // x * 100
  zQ: number, // z * 100
  yawQ: number, // yaw * 1000
  spdQ: number, // speed * 10
  flags: number, // bit0=drs, bit1=ers, bit2=drift, bit3=finished
  lap: number,
  cm: number,
  tdQ: number, // totalDistance * 10
  tireIdx: number, // 0=soft,1=medium,2=hard
  tg: number, // tireGrip 0..100
  steerQ?: number, // steerAngle * 100
]

export interface NetPoseTarget {
  id: string
  s: number
  d: number
  x: number
  z: number
  yaw: number
  speed: number
  vx: number
  vz: number
  steerAngle: number
  drsOpen: boolean
  ersActive: boolean
  drifting: boolean
  finished: boolean
  lap: number
  checkpointMask: number
  totalDistance: number
  tireCompound: TireCompound
  tireGrip: number
  receivedAtMs: number
}

export interface PresenceIdentity {
  session: string
  generation: string
  revision: number
  joinedAt: number
  handle: string
  tag: string
  constructorId: ConstructorId
  trackId: TrackId
  mode: GameMode
  laps?: number
  withBots?: boolean
  /** Friends rooms: where this player is (lobby, racing, or on the results card) and ready-up. */
  stage?: RoomStage
  ready?: boolean
  /** The room's rival strength (set by the host). */
  diff?: Difficulty
}

export type RoomStage = 'lobby' | 'race' | 'results'

export type RaceNetPacket =
  | { t: 'pose'; p: QuantizedCarPose }
  | { t: 'ai'; ms: number; ph: string; lt: number; cars: QuantizedCarPose[] }
  | { t: 'kf'; kf: RaceKeyframe }
  | {
      t: 'start'
      trackId: TrackId
      mode: GameMode
      laps: number
      seed: number
      withBots?: boolean
      /** Rival strength for everyone in the room (older clients leave it out: Normal). */
      diff?: Difficulty
      /** Sessions in grid order, so every client lines the humans up the same way. */
      grid?: string[]
    }
  /** A human crossed the line: their race time and best lap, for everyone's results. */
  | { t: 'fin'; id: string; ft: number; bl: number | null }
  | { t: 'chat'; id: string; sender: string; tag: string; color: string; text: string; isBot?: boolean }

export function quantizeCar(c: CarState): QuantizedCarPose {
  const flags =
    (c.drsOpen ? 1 : 0) |
    (c.ersActive ? 2 : 0) |
    (c.drifting ? 4 : 0) |
    (c.finished ? 8 : 0)
  const tireIdx = Math.max(0, TIRE_LIST.indexOf(c.tireCompound))
  return [
    c.id,
    Math.round(c.s * 10),
    Math.round(c.d * 100),
    Math.round(c.x * 100),
    Math.round(c.z * 100),
    Math.round(c.yaw * 1000),
    Math.round(c.speed * 10),
    flags,
    c.lap,
    c.checkpointMask,
    Math.round(c.totalDistance * 10),
    tireIdx,
    Math.round(c.tireGrip),
    Math.round(c.steerAngle * 100),
  ]
}

export function decodeQuantizedPose(
  q: QuantizedCarPose,
  receivedAtMs = typeof performance !== 'undefined' ? performance.now() : Date.now(),
): NetPoseTarget {
  const [id, sQ, dQ, xQ, zQ, yawQ, spdQ, flags, lap, cm, tdQ, tireIdx, tg, steerQ] = q
  const yaw = yawQ / 1000
  const speed = spdQ / 10
  return {
    id,
    s: sQ / 10,
    d: dQ / 100,
    x: xQ / 100,
    z: zQ / 100,
    yaw,
    speed,
    vx: Math.sin(yaw) * speed,
    vz: Math.cos(yaw) * speed,
    steerAngle: typeof steerQ === 'number' ? Math.max(-1, Math.min(1, steerQ / 100)) : 0,
    drsOpen: (flags & 1) !== 0,
    ersActive: (flags & 2) !== 0,
    drifting: (flags & 4) !== 0,
    finished: (flags & 8) !== 0,
    lap,
    checkpointMask: cm,
    totalDistance: tdQ / 10,
    tireCompound: TIRE_LIST[tireIdx] ?? 'soft',
    tireGrip: tg,
    receivedAtMs,
  }
}

export function applyQuantizedPose(
  c: CarState,
  q: QuantizedCarPose,
  blend = 0.45,
  track?: CompiledTrack,
): void {
  const t = decodeQuantizedPose(q)

  // Smooth client-side interpolation for remote cars (snap if far)
  const dist = Math.hypot(t.x - c.x, t.z - c.z)
  const f = dist > 18 ? 1 : blend
  c.x += (t.x - c.x) * f
  c.z += (t.z - c.z) * f
  let dyaw = (t.yaw - c.yaw) % (Math.PI * 2)
  if (dyaw > Math.PI) dyaw -= Math.PI * 2
  if (dyaw < -Math.PI) dyaw += Math.PI * 2
  c.yaw += dyaw * f

  c.s = t.s
  c.d = t.d
  c.speed = t.speed
  c.vx = Math.sin(c.yaw) * c.speed
  c.vz = Math.cos(c.yaw) * c.speed
  c.steerAngle += (t.steerAngle - c.steerAngle) * f
  c.drsOpen = t.drsOpen
  c.ersActive = t.ersActive
  c.drifting = t.drifting
  c.finished = t.finished
  c.lap = t.lap
  c.checkpointMask = t.checkpointMask
  c.totalDistance = t.totalDistance
  c.tireCompound = t.tireCompound
  c.tireGrip = t.tireGrip

  if (track) {
    const sample = sampleTrackAtS(track, c.s)
    c.y = sample.y
    c.sampleIndex = sample.index
  }
}

const encoder = new TextEncoder()

export function byteLength(payload: unknown): number {
  return encoder.encode(JSON.stringify(payload)).byteLength
}

export function fitsFrameBudget(payload: unknown): boolean {
  return byteLength(payload) <= MAX_FRAME_BYTES
}

const BLOCKED_WORDS = /\b(fuck|shit|bitch|asshole|cunt|slur|nigger|faggot)\b/gi

export function sanitizeChatText(raw: string): string {
  return raw
    .trim()
    .slice(0, 140)
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(BLOCKED_WORDS, '****')
}
