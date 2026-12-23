import { steeringScale } from './physics'
import {
  cornerSpeedLimitFast,
  driveByWireSensitivity,
  getRacingLine,
  specKey,
  STEER_YAW_GAIN,
} from './racing-line'
import { deltaS, sampleTrackAtS, wrapS } from './tracks'
import type {
  AiPersonality,
  CarInput,
  CarSpecs,
  CarState,
  CompiledTrack,
  ConstructorId,
  Difficulty,
  GameMode,
  PaddockMember,
} from './types'

/**
 * Rival drivers. They drive the same car physics as the player; what separates them is how they
 * drive it (src/game/ai.ts `driverTraits`): how close to the grip limit they corner, how late they
 * brake, how faithfully they hold the racing line, how they spend Turbo, and how often they make
 * mistakes. `baseSkill` sets the tier; difficulty and the Season round scale it.
 */
export interface AiRivalDef {
  id: string
  handle: string
  displayName: string
  tag: string
  constructorId: ConstructorId
  personality: AiPersonality
  baseSkill: number
  elo: number
}

export type RivalTier = 'Elite' | 'Contender' | 'Midfield' | 'Backmarker'

export const AI_RIVALS: readonly AiRivalDef[] = [
  { id: 'ai_max', handle: 'vex_marlow', displayName: 'vex_marlow', tag: 'VEX', constructorId: 'bull', personality: 'late_braker', baseSkill: 0.99, elo: 2145 },
  { id: 'ai_lewis', handle: 'juno_strade', displayName: 'juno_strade', tag: 'JUN', constructorId: 'silver', personality: 'metronome', baseSkill: 0.97, elo: 2090 },
  { id: 'ai_charles', handle: 'cass_volta', displayName: 'cass_volta', tag: 'CAS', constructorId: 'rosso', personality: 'slipstream_hunter', baseSkill: 0.92, elo: 2015 },
  { id: 'ai_lando', handle: 'dax_drift', displayName: 'dax_drift', tag: 'DAX', constructorId: 'papaya', personality: 'street_drifter', baseSkill: 0.89, elo: 1940 },
  { id: 'ai_carlos', handle: 'mira_kade', displayName: 'mira_kade', tag: 'MIR', constructorId: 'rosso', personality: 'defensive_blocker', baseSkill: 0.86, elo: 1865 },
  { id: 'ai_oscar', handle: 'tove_ice', displayName: 'tove_ice', tag: 'TOV', constructorId: 'papaya', personality: 'metronome', baseSkill: 0.81, elo: 1790 },
  { id: 'ai_fernando', handle: 'remy_gale', displayName: 'remy_gale', tag: 'REM', constructorId: 'emerald', personality: 'defensive_blocker', baseSkill: 0.78, elo: 1710 },
  { id: 'ai_george', handle: 'quinn_arrow', displayName: 'quinn_arrow', tag: 'QUI', constructorId: 'silver', personality: 'slipstream_hunter', baseSkill: 0.74, elo: 1620 },
  { id: 'ai_yuki', handle: 'kit_late', displayName: 'kit_late', tag: 'KIT', constructorId: 'apex', personality: 'late_braker', baseSkill: 0.68, elo: 1530 },
  { id: 'ai_nina', handle: 'nova_rook', displayName: 'nova_rook', tag: 'NOV', constructorId: 'emerald', personality: 'rookie_wildcard', baseSkill: 0.6, elo: 1440 },
] as const

export const DIFFICULTIES: readonly Difficulty[] = ['easy', 'normal', 'hard']

export const DIFFICULTY_LABELS: Record<Difficulty, string> = {
  easy: 'Easy',
  normal: 'Normal',
  hard: 'Hard',
}

/** Rival skill multiplier per difficulty. */
export const DIFFICULTY_SKILL: Record<Difficulty, number> = {
  easy: 0.6,
  normal: 0.86,
  hard: 1.0,
}

/**
 * Modest rubber band, single-player only: how much a rival far ahead of the player may ease off,
 * and how much one far behind may push (never past the car's limit).
 */
export const RUBBER_BAND: Record<Difficulty, { ease: number; push: number }> = {
  easy: { ease: 0.05, push: 0 },
  normal: { ease: 0.02, push: 0.01 },
  hard: { ease: 0, push: 0.01 },
}

export function normalizeDifficulty(value: unknown): Difficulty {
  return value === 'easy' || value === 'hard' ? value : 'normal'
}

/** A rival's skill (0..1) for a difficulty and Season round. */
export function rivalSkill(baseSkill: number, difficulty: Difficulty, roundMult = 1): number {
  return Math.max(0.3, Math.min(1, baseSkill * DIFFICULTY_SKILL[difficulty] * roundMult))
}

/** Car class per difficulty: rival cars run at this share of the player's car performance. */
export const DIFFICULTY_CAR_CLASS: Record<Difficulty, number> = {
  easy: 0.95,
  normal: 0.975,
  hard: 1.0,
}

const PERF_FIELDS = [
  'topSpeedMps',
  'accelMps2',
  'brakeMps2',
  'gripFactor',
  'downforceFactor',
  'ersBoostMps',
  'drsBonusMps',
] as const

/**
 * A rival's car: the player's own car performance (same class, so a race is won by driving,
 * not by garage spending), scaled by the difficulty's car class. Easy and Normal run the field a
 * touch below the player's car, Hard level with it; never above it. Liveries and names stay.
 */
export function rivalCarSpecs(playerSpecs: CarSpecs, difficulty: Difficulty): CarSpecs {
  const cls = DIFFICULTY_CAR_CLASS[difficulty]
  const out: CarSpecs = { ...playerSpecs }
  for (const f of PERF_FIELDS) out[f] = playerSpecs[f] * cls
  return out
}

export function rivalTier(baseSkill: number): RivalTier {
  if (baseSkill >= 0.95) return 'Elite'
  if (baseSkill >= 0.85) return 'Contender'
  if (baseSkill >= 0.72) return 'Midfield'
  return 'Backmarker'
}

/**
 * How a skill level drives:
 * - cornerMargin: share of the car's cornering limit used (0.93 rookie .. 0.975 ace).
 * - brakeFrac: share of the car's braking used when planning a stop (later braking).
 * - lineFidelity: how closely the racing line is held (the rest is the centre of the road).
 * - mistakesPerMin: how often a driving error happens (late brake, running wide, a lift).
 * - startDelaySec: reaction to the lights.
 */
export interface DriverTraits {
  cornerMargin: number
  brakeFrac: number
  lineFidelity: number
  mistakesPerMin: number
  startDelaySec: number
  smartBoost: boolean
  aceBoost: boolean
}

export function driverTraits(skill: number, personality: AiPersonality = 'metronome'): DriverTraits {
  const s = Math.max(0, Math.min(1, skill))
  return {
    cornerMargin: 0.85 + 0.125 * s + (personality === 'street_drifter' ? 0.004 : 0),
    brakeFrac: Math.min(0.96, 0.7 + 0.25 * s + (personality === 'late_braker' ? 0.02 : 0)),
    lineFidelity: 0.72 + 0.28 * s,
    mistakesPerMin: (1 - s) * (personality === 'rookie_wildcard' ? 3.4 : personality === 'metronome' ? 1.6 : 2.4),
    startDelaySec: 0.42 - 0.3 * s,
    smartBoost: s >= 0.8,
    aceBoost: s >= 0.93,
  }
}

export function buildPaddockRoster(
  humanMembers: Array<{ id: string; handle: string; displayName: string; constructorId?: ConstructorId }>,
): PaddockMember[] {
  const roster: PaddockMember[] = humanMembers.map((h) => ({
    id: h.id,
    handle: h.handle,
    displayName: h.displayName,
    constructorId: h.constructorId ?? 'apex',
    elo: 1950,
    isHuman: true,
    status: 'in_race',
  }))

  for (const r of AI_RIVALS) {
    roster.push({
      id: r.id,
      handle: r.handle,
      displayName: r.displayName,
      constructorId: r.constructorId,
      elo: r.elo,
      isHuman: false,
      status: 'in_race',
    })
  }
  return roster
}

function normalizeAngle(a: number): number {
  let r = a % (Math.PI * 2)
  if (r > Math.PI) r -= Math.PI * 2
  if (r < -Math.PI) r += Math.PI * 2
  return r
}

/** xorshift32 step on the car's own stream; returns 0..1. */
function nextRandom(car: CarState): number {
  let x = car.aiRng | 0 || 1
  x ^= x << 13
  x ^= x >>> 17
  x ^= x << 5
  car.aiRng = x >>> 0
  return (x >>> 0) / 4294967296
}

export interface AiStepContext {
  track: CompiledTrack
  allCars: readonly CarState[]
  mode: GameMode
  rainIntensity: number
  raceTimeMs: number
  totalLaps: number
  enableRubberBand: boolean
  dt: number
  difficulty?: Difficulty
  /**
   * 'smart' spends Turbo on exits and long straights and keeps some to attack and defend;
   * 'always' holds it whenever on full power and not in a tight bend, as most players do (the
   * difficulty bench's bot player).
   */
  boostPolicy?: 'smart' | 'always'
}

interface CarLimits {
  line: Float32Array
  centre: Float32Array
  /** Line limit with Turbo deployed (less steering), for deciding where Turbo fits. */
  lineTurbo: Float32Array
}

/** Steering left with Turbo deployed (physics `steeringScale`). */
const TURBO_STEER = 0.68

const limitCache = new Map<string, CarLimits>()

/** Cornering limits along the racing line and the centre line for one car, cached per circuit. */
export function carLimits(track: CompiledTrack, specs: CarSpecs): CarLimits {
  const key = `${track.def.id}:${track.samples.length}:${specKey(specs)}`
  let limits = limitCache.get(key)
  if (!limits) {
    const line = getRacingLine(track)
    const n = track.samples.length
    const lineL = new Float32Array(n)
    const centre = new Float32Array(n)
    const lineTurbo = new Float32Array(n)
    for (let i = 0; i < n; i++) {
      const dirt = track.samples[i]!.onDirt ? 0.95 : 1
      lineL[i] = cornerSpeedLimitFast(line.curvature[i]!, specs) * dirt
      centre[i] = cornerSpeedLimitFast(track.samples[i]!.curvature, specs) * dirt
      lineTurbo[i] = cornerSpeedLimitFast(line.curvature[i]!, specs, TURBO_STEER) * dirt
    }
    limits = { line: lineL, centre, lineTurbo }
    limitCache.set(key, limits)
  }
  return limits
}

const IDLE_INPUT: CarInput = {
  throttle: 0,
  brake: 0,
  steer: 0,
  ers: false,
  drift: false,
  drs: false,
  pitRequest: false,
  pitQteTrigger: false,
  reset: false,
}

/** Car width plus room: two cars side by side keep their centres at least this far apart. */
const SIDE_GAP = 2.9

/**
 * One AI driving decision: where to place the car, how fast to take what is ahead, when to spend
 * Turbo, and how to race the cars around it.
 */
export function computeAiInput(car: CarState, ctx: AiStepContext): CarInput {
  const { track, allCars, mode, rainIntensity, raceTimeMs, totalLaps, enableRubberBand, dt } = ctx
  const difficulty = ctx.difficulty ?? 'normal'
  const personality: AiPersonality = car.personality ?? 'metronome'
  const traits = driverTraits(car.skill, personality)
  const n = track.samples.length
  const stepLen = track.stepLen
  const line = getRacingLine(track)
  const limits = carLimits(track, car.specs)
  const curSample = sampleTrackAtS(track, car.s)
  const roadLimit = Math.max(0.5, curSample.halfWidth - 2.4)
  const speed = Math.max(0, car.speed)
  const isLastLap = car.lap >= totalLaps

  // Start reaction: nothing for a beat after the lights go out.
  if (raceTimeMs < traits.startDelaySec * 1000) {
    return { ...IDLE_INPUT, throttle: 0 }
  }

  // --- Mistakes: occasional late brakes, wide moments and lifts, rarer for better drivers.
  car.aiMistakeTimer = Math.max(0, car.aiMistakeTimer - dt)
  if (car.aiMistakeTimer <= 0) car.aiMistake = 'none'
  // Errors happen in clean air; in close company drivers are on their toes.
  const crowded = allCars.some((o) => o !== car && Math.abs(deltaS(car.s, o.s, track.length)) < 18)
  if (car.aiMistake === 'none' && raceTimeMs > 6000 && traits.mistakesPerMin > 0 && !crowded) {
    if (nextRandom(car) < (traits.mistakesPerMin / 60) * dt) {
      const r = nextRandom(car)
      car.aiMistake = r < 0.45 ? 'late_brake' : r < 0.8 ? 'wide' : 'lift'
      car.aiMistakeTimer = car.aiMistake === 'late_brake' ? 2.2 : 1.6
      car.aiErrorBias = (nextRandom(car) < 0.5 ? -1 : 1) * (1.5 + nextRandom(car) * 2)
    }
  }

  // --- Pace: share of the limit, a lift during a mistake, and the modest rubber band.
  let pace = traits.cornerMargin
  if (car.aiMistake === 'lift') pace *= 0.93
  if (enableRubberBand && (mode === 'quick' || mode === 'campaign')) {
    const human = allCars.find((c) => c.isPlayer && c.isHuman)
    if (human && !human.finished && raceTimeMs > 8000) {
      const band = RUBBER_BAND[difficulty]
      const lead = car.totalDistance - human.totalDistance
      if (lead > 150) pace *= 1 - Math.min(band.ease, (lead - 150) / 3000)
      else if (lead < -150) pace = Math.min(1, pace * (1 + Math.min(band.push, (-lead - 150) / 4000)))
    }
  }
  const rainScale = 1 - rainIntensity * (1 - car.specs.rainGripMult * 0.88) * 0.3
  const damageScale = 1 - (car.damage / 100) * 0.08
  const cornerScale = pace * rainScale * damageScale
  const brakeDecel =
    car.specs.brakeMps2 * traits.brakeFrac * (car.aiMistake === 'late_brake' ? 1.14 : 1) * (0.9 + 0.1 * rainScale)

  // --- Look ahead: the slowest speed the road allows from here, given how hard we brake.
  // Off the line, cars hold their grid lane for a few seconds before taking the racing line.
  const startBlend = Math.max(0, Math.min(1, (raceTimeMs - 1500) / 2500))
  const fidelity = traits.lineFidelity * startBlend
  // Off the racing line (passing, defending, side by side) a bend is tighter: plan for it.
  const offLine = Math.min(1, Math.abs(car.aiReactionBuffer) / 3.5)
  const planFidelity = fidelity * (1 - 0.5 * offLine)
  const idx = Math.floor(wrapS(car.s, track.length) / stepLen) % n
  const lookSamples = Math.min(n - 1, Math.ceil((speed * speed / (2 * brakeDecel) + 40) / stepLen))
  let targetSpeed = 130
  let distToBrake = Infinity
  // Lowest Turbo-steering limit over the next half second: Turbo fits only where it stays above it.
  const turboWindow = Math.ceil((speed * 0.5 + 8) / stepLen)
  let turboRoom = Infinity
  for (let k = 0; k <= Math.max(lookSamples, turboWindow); k += 2) {
    const i = (idx + k) % n
    if (k <= turboWindow) turboRoom = Math.min(turboRoom, limits.lineTurbo[i]! * cornerScale)
    if (k > lookSamples) continue
    const lim = limits.centre[i]! + (limits.line[i]! - limits.centre[i]!) * planFidelity
    const vCorner = lim * cornerScale
    const dist = Math.max(0, k * stepLen - 4)
    const entry = Math.sqrt(vCorner * vCorner + 2 * brakeDecel * dist)
    if (entry < targetSpeed) targetSpeed = entry
    if (distToBrake === Infinity && entry < speed + 6) distToBrake = k * stepLen
  }

  // --- Where to be on the road: the racing line, then racecraft on top of it.
  const lookAheadM = Math.max(9, Math.min(28, 7 + speed * 0.26))
  const aheadIdx = (idx + Math.round(lookAheadM / stepLen)) % n
  let lineAhead = line.d[aheadIdx]! * fidelity
  // Off the line, hold the grid lane until the field has spread out.
  if (startBlend < 1) lineAhead = car.aiTargetD * (1 - startBlend) + lineAhead * startBlend
  let wantD = lineAhead
  if (car.aiMistake === 'wide') wantD += car.aiErrorBias

  car.aiDefendCooldown = Math.max(0, car.aiDefendCooldown - dt)
  car.aiLaneTimer = Math.max(0, car.aiLaneTimer - dt)

  let carAhead: CarState | null = null
  let gapAhead = Infinity
  let carBehind: CarState | null = null
  let gapBehind = Infinity
  for (const other of allCars) {
    if (other === car || other.finished) continue
    const gs = deltaS(car.s, other.s, track.length)
    if (gs > 0.5 && gs < gapAhead && gs < 60) {
      gapAhead = gs
      carAhead = other
    } else if (gs <= 0.5 && -gs < gapBehind && -gs < 40) {
      gapBehind = -gs
      carBehind = other
    }
  }

  const nextCorner = upcomingCorner(track, car.s)
  const distToCorner = nextCorner ? deltaS(car.s, nextCorner.startS, track.length) : Infinity
  const insideOfNext = nextCorner ? (nextCorner.direction === 'right' ? 1 : -1) : 0
  let attacking = false
  let defending = false
  let capSpeed = Infinity

  if (carAhead && gapAhead < 30) car.aiFollowTime += dt
  else car.aiFollowTime = Math.max(0, car.aiFollowTime - dt * 2)
  // A pass in progress lasts until the car is cleared or the gap opens up again.
  if (car.aiCommitSide !== 0 && (!carAhead || gapAhead > 28)) car.aiCommitSide = 0
  // After a few seconds stuck behind someone, a good driver goes for it from further back.
  const bold = car.aiFollowTime > 3 && traits.cornerMargin > 0.9

  if (carAhead && gapAhead < 45) {
    const closing = speed - Math.max(0, carAhead.speed)
    const straightAhead = turboRoom > speed + 10 && distToBrake > 50
    const towRange = personality === 'slipstream_hunter' ? 45 : 32
    const strikeRange = (bold ? 22 : 14) + Math.max(0, closing) * 1.2
    const roomRight = roadLimit - carAhead.d
    const roomLeft = carAhead.d + roadLimit
    if (gapAhead <= strikeRange && closing > -3) {
      attacking = true
      if (car.aiCommitSide === 0) {
        // Pick a side once: the inside of the coming bend if there is room, else the roomier side.
        let side = roomRight >= roomLeft ? 1 : -1
        if (distToCorner < 160 && insideOfNext !== 0) {
          const insideRoom = insideOfNext > 0 ? roomRight : roomLeft
          if (insideRoom > SIDE_GAP + 0.6) side = insideOfNext
        }
        car.aiCommitSide = side
        car.aiLaneTimer = 2
      } else if (car.aiLaneTimer <= 0 && gapAhead > 6) {
        // The car ahead moved across (setting up for a bend, or covering): take the side it left.
        const room = car.aiCommitSide > 0 ? roomRight : roomLeft
        const otherRoom = car.aiCommitSide > 0 ? roomLeft : roomRight
        if (room < SIDE_GAP + 0.2 && otherRoom > SIDE_GAP + 1.5) {
          car.aiCommitSide = -car.aiCommitSide
          car.aiLaneTimer = 2
        }
      }
      // Around the outside into a bend rarely works: unless nearly alongside, wait behind. And
      // in a chicane or a tight bend there is no room for two: follow through and try after.
      const outsideIntoBend = distToCorner < 45 && insideOfNext !== 0 && car.aiCommitSide !== insideOfNext
      const singleFile = curSample.halfWidth < 7.6 && limits.line[idx]! < speed + 6
      if ((outsideIntoBend && gapAhead > 5 && !bold) || (singleFile && gapAhead > 3)) {
        attacking = false
      } else {
        wantD = carAhead.d + car.aiCommitSide * (SIDE_GAP + 0.5)
      }
    } else if (straightAhead && gapAhead < towRange && closing > -3) {
      // On a straight, tuck into the tow to close in, and pull out once near enough.
      wantD = carAhead.d
    }
  }

  // Never drive into the back of a car: for anyone ahead in our lane (or about to be), brake in
  // time to arrive no faster than they are going, a car length behind.
  for (const other of allCars) {
    if (other === car) continue
    const gs = deltaS(car.s, other.s, track.length)
    if (gs < 0.5 || gs > 70) continue
    const lat = Math.abs(car.d - other.d)
    if (gs < 5.5) {
      // Overlapping a car that is a nose ahead: drop back behind it rather than ride its flank.
      if (lat < SIDE_GAP - 0.3) capSpeed = Math.min(capSpeed, Math.max(0, other.speed - 3))
      continue
    }
    // Where this car will be in about half a second, given how it is moving across the road.
    const latSoon = Math.abs(car.d + (car.aiTargetD - car.d) * 0.5 - other.d)
    if (lat > SIDE_GAP + 0.2 && latSoon > SIDE_GAP + 0.2) continue
    const room = Math.max(0, gs - 6.5)
    const safe = Math.sqrt(Math.max(0, other.speed) ** 2 + 2 * brakeDecel * 0.8 * room)
    if (safe < capSpeed) capSpeed = safe
  }

  // Defend once, toward the inside of the coming bend, against a car closing from behind; hold
  // that lane until the bend, then take the line through it.
  if (
    !attacking &&
    car.aiDefendSide === 0 &&
    car.aiDefendCooldown <= 0 &&
    carBehind &&
    gapBehind < (personality === 'defensive_blocker' ? 24 : 15) &&
    carBehind.speed > speed - 0.5 &&
    traits.smartBoost &&
    distToCorner < 170 &&
    distToCorner > 25
  ) {
    car.aiDefendSide = insideOfNext || (carBehind.d >= car.d ? 1 : -1)
    car.aiDefendCooldown = 6
  }
  if (car.aiDefendSide !== 0) {
    if (attacking || distToCorner > 170 || distToCorner < 8 || !carBehind || gapBehind > 30) {
      car.aiDefendSide = 0
    } else {
      defending = true
      wantD = car.aiDefendSide * Math.min(roadLimit * 0.7, 4.5)
    }
  }

  // Keep a car's width from anyone alongside.
  let sideBySide = false
  for (const other of allCars) {
    if (other === car) continue
    const gs = deltaS(car.s, other.s, track.length)
    if (Math.abs(gs) > 6) continue
    const lat = car.d - other.d
    if (Math.abs(lat) < SIDE_GAP + 0.6) {
      sideBySide = true
      const away = lat === 0 ? (car.d > 0 ? -1 : 1) : Math.sign(lat)
      wantD = other.d + away * (SIDE_GAP + 0.6)
    }
  }

  // Racecraft moves (passing, defending, a wide moment) ease in; the line itself has no lag.
  wantD = Math.max(-roadLimit, Math.min(roadLimit, wantD))
  const offsetWanted = wantD - lineAhead
  car.aiErrorBias = car.aiMistake === 'wide' ? car.aiErrorBias : car.aiErrorBias * Math.max(0, 1 - dt * 3)
  // Moves to make room for a car alongside happen at once; others ease in.
  const ease = sideBySide ? 9 : 2.2 + car.skill * 2.4
  car.aiReactionBuffer += (offsetWanted - car.aiReactionBuffer) * Math.min(1, dt * ease)
  const alongside = sideBySide ? carsAlongside(car, allCars, track.length) : []
  const aimD = keepClear(lineAhead + car.aiReactionBuffer, alongside, roadLimit)
  if (startBlend >= 1) car.aiTargetD = aimD

  targetSpeed = Math.min(targetSpeed, capSpeed)
  car.aiTargetSpeed = targetSpeed

  // --- Steering: pure pursuit to a point on the chosen line, through the car's own steering ratio.
  const tgt = sampleTrackAtS(track, car.s + lookAheadM)
  const tx = tgt.x + tgt.nx * aimD
  const tz = tgt.z + tgt.nz * aimD
  const fx = Math.sin(car.yaw)
  const fz = Math.cos(car.yaw)
  const relX = tx - car.x
  const relZ = tz - car.z
  const fwd = relX * fx + relZ * fz
  const right = relX * -fz + relZ * fx
  const dist = Math.max(4, Math.hypot(relX, relZ))
  const alpha = Math.atan2(right, Math.max(0.5, fwd))
  // Plus a pull back onto the line where the car is now, so exits do not drift wide.
  let lineHere = line.d[idx]! * fidelity
  if (startBlend < 1) lineHere = car.aiTargetD * (1 - startBlend) + lineHere * startBlend
  lineHere = keepClear(lineHere + car.aiReactionBuffer, alongside, roadLimit)
  const crossTrack = Math.max(-2, Math.min(2, lineHere - car.d))
  const crossGain = alongside.length > 0 ? 0.8 : curSample.halfWidth < 7.6 ? 0.35 : 0.22
  const yawRateWanted = (Math.max(6, speed) * 2 * Math.sin(alpha)) / dist + crossTrack * crossGain
  const authority = STEER_YAW_GAIN * driveByWireSensitivity(speed) * steeringScale(car, speed)
  let steer = Math.max(-1, Math.min(1, yawRateWanted / Math.max(0.05, authority)))

  // --- Pedals.
  let throttle = 1
  let brake = 0
  if (speed > targetSpeed + 1.2) {
    throttle = 0
    brake = Math.min(1, Math.max(0.25, (speed - targetSpeed) / 7))
  } else if (speed > targetSpeed - 0.6) {
    throttle = 0.55
  }

  // Running out of steering lock: lift (and brush the brakes if already wide) to tighten the line.
  const wantedSteer = yawRateWanted / Math.max(0.05, authority)
  const inBend = limits.line[idx]! < speed + 8
  if (Math.abs(wantedSteer) > 1 && speed > 12 && inBend) {
    throttle = 0
    if (Math.abs(wantedSteer) > 1.25 || Math.abs(crossTrack) > 0.8) brake = Math.max(brake, 0.3)
  }

  // --- Recovery: spun or pointing the wrong way, and stuck against something.
  const trackYaw = Math.atan2(curSample.tx, curSample.tz)
  const headingErr = normalizeAngle(trackYaw - car.yaw)
  if (Math.abs(headingErr) > 0.9 && speed > 14) {
    throttle = 0
    brake = 0.6
  }
  if (Math.abs(headingErr) > 1.4) {
    steer = -Math.sign(headingErr)
    throttle = 0.5
    brake = 0
  }
  // Scraping a wall: steer off it.
  if (car.wallScrape > 0.3 && Math.abs(car.d) > curSample.halfWidth - 1.4 && Math.sign(steer) === Math.sign(car.d)) {
    steer = -Math.sign(car.d) * 0.6
  }
  // Stuck (no progress along the track for a while, e.g. nose into a wall): reset to the road.
  const progress = car.totalDistance - car.aiLastDistance
  car.aiLastDistance = car.totalDistance
  if (raceTimeMs > 4000 && !car.finished && progress < 1.5 * dt) car.aiStuckTimer += dt
  else car.aiStuckTimer = Math.max(0, car.aiStuckTimer - dt * 2)
  const reset = car.aiStuckTimer > 2.2
  if (reset) car.aiStuckTimer = 0

  // --- Turbo and DRS.
  // Turbo takes a third of the steering away, so it goes on only where the road just ahead allows:
  // the better the driver, the more of the lap that is (aces carry it through fast bends). Weaker
  // drivers wait for a fuller meter and a straighter road. The racecraft-minded keep some back
  // when a fight is close, except on the last lap; once alongside, Turbo is the passing weapon.
  const wantsPower = throttle >= 1 && brake === 0
  const skill = Math.max(0, Math.min(1, car.skill))
  let ers = false
  if (ctx.boostPolicy === 'always') {
    ers = throttle >= 0.5 && brake === 0 && Math.abs(steer) < 0.45
  } else if (attacking && brake === 0 && Math.abs(steer) < 0.6 && car.ers > 3) {
    ers = true
  } else if (wantsPower && car.ers > 3) {
    const steerLimit = 0.15 + 0.32 * skill
    const bendOk = Math.abs(steer) < steerLimit || (traits.aceBoost && turboRoom > speed + 2)
    const startLevel = (1 - skill) * 70
    const nearFight = (carBehind !== null && gapBehind < 30) || (carAhead !== null && gapAhead < 50)
    const reserve = traits.smartBoost && nearFight && !isLastLap && !defending ? 25 : 0
    ers = bendOk && (car.aiBoosting ? car.ers > Math.max(3, reserve) : car.ers > Math.max(startLevel, reserve))
  }
  car.aiBoosting = ers
  const drs = car.drsAvailable && Math.abs(steer) < 0.2 && brake === 0 && distToBrake > 40

  return {
    throttle,
    brake,
    steer,
    ers,
    drift: false,
    drs,
    pitRequest: false,
    pitQteTrigger: false,
    reset,
  }
}

/** Cars overlapping this one along the track (within a car length or so). */
function carsAlongside(car: CarState, allCars: readonly CarState[], length: number): CarState[] {
  const out: CarState[] = []
  for (const other of allCars) {
    if (other === car) continue
    if (Math.abs(deltaS(car.s, other.s, length)) < 7) out.push(other)
  }
  return out
}

/** Moves a lateral target out of the way of cars alongside (a car's width apart), within the road. */
function keepClear(d: number, alongside: readonly CarState[], roadLimit: number): number {
  let out = Math.max(-roadLimit, Math.min(roadLimit, d))
  for (const other of alongside) {
    const gap = out - other.d
    if (Math.abs(gap) >= SIDE_GAP + 0.3) continue
    let away = gap === 0 ? (other.d > 0 ? -1 : 1) : Math.sign(gap)
    // No room on that side of them: go the other way.
    if (Math.abs(other.d + away * (SIDE_GAP + 0.3)) > roadLimit) away = -away
    out = Math.max(-roadLimit, Math.min(roadLimit, other.d + away * (SIDE_GAP + 0.3)))
  }
  return out
}

/** The next named corner whose arc starts ahead of `s` (wrapping past the line). */
export function upcomingCorner(track: CompiledTrack, s: number): CompiledTrack['corners'][number] | null {
  const corners = track.corners
  if (corners.length === 0) return null
  let best: CompiledTrack['corners'][number] | null = null
  let bestGap = Infinity
  for (const c of corners) {
    let gap = c.startS - s
    if (gap < -5) gap += track.length
    if (gap < bestGap) {
      bestGap = gap
      best = c
    }
  }
  return best
}
