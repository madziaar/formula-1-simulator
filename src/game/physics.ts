import { computeCarSpecs, CONSTRUCTOR_MAP, DEFAULT_UPGRADES } from './constructors'
import { driveByWireSensitivity, STEER_YAW_GAIN } from './racing-line'
import { deltaS, projectToTrack, sampleTrackAtS, trackToWorld, wrapS } from './tracks'
import type {
  AiPersonality,
  CarInput,
  CarState,
  CompiledTrack,
  ConstructorId,
  CrashEvent,
  GameMode,
  TireCompound,
  UpgradeLevels,
} from './types'

export interface TireCompoundDef {
  id: TireCompound
  code: 'S' | 'M' | 'H'
  name: string
  color: string
  gripMult: number
  wearPerSec: number
  rainGripBonus: number
}

export const TIRE_COMPOUNDS: Record<TireCompound, TireCompoundDef> = {
  soft: {
    id: 'soft',
    code: 'S',
    name: 'Soft',
    color: '#ef4444',
    gripMult: 1.08,
    wearPerSec: 1.25,
    rainGripBonus: 0.78,
  },
  medium: {
    id: 'medium',
    code: 'M',
    name: 'Medium',
    color: '#facc15',
    gripMult: 1.0,
    wearPerSec: 0.74,
    rainGripBonus: 0.88,
  },
  hard: {
    id: 'hard',
    code: 'H',
    name: 'Hard / Wet',
    color: '#f8fafc',
    gripMult: 0.94,
    wearPerSec: 0.4,
    rainGripBonus: 1.06,
  },
}

export const EMPTY_INPUT: CarInput = {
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

export interface PhysicsOptions {
  mode: GameMode
  arcadeDrs: boolean
  rainIntensity: number
  raceTimeMs: number
  totalLaps: number
  allowMotion: boolean
  crashEvents?: CrashEvent[]
}

export function createCarState(params: {
  id: string
  name: string
  tag: string
  isPlayer: boolean
  isHuman: boolean
  isRemote?: boolean
  constructorId: ConstructorId
  upgrades?: UpgradeLevels
  personality?: AiPersonality
  skill?: number
  tireCompound?: TireCompound
  track: CompiledTrack
  gridSlot: number
}): CarState {
  const { track, gridSlot } = params
  const row = Math.floor(gridSlot / 2)
  const side = gridSlot % 2 === 0 ? -1 : 1
  const startS = wrapS(track.length - 16 - row * 11.5 - (side > 0 ? 4.2 : 0), track.length)
  const startD = side * 3.1
  const pose = trackToWorld(track, startS, startD)
  const specs = computeCarSpecs(params.constructorId, params.upgrades ?? DEFAULT_UPGRADES)

  return {
    id: params.id,
    name: params.name,
    tag: params.tag,
    isPlayer: params.isPlayer,
    isHuman: params.isHuman,
    isRemote: params.isRemote ?? false,
    constructorId: params.constructorId,
    personality: params.personality,
    skill: params.skill ?? 1.0,
    x: pose.x,
    y: pose.y,
    z: pose.z,
    yaw: pose.yaw,
    vx: 0,
    vz: 0,
    angularVel: 0,
    speed: 0,
    lateralSpeed: 0,
    steerAngle: 0,
    slipAngle: 0,
    s: startS,
    d: startD,
    sampleIndex: pose.sample.index,
    totalDistance: -(16 + row * 11.5 + (side > 0 ? 4.2 : 0)),
    lap: 1,
    checkpointMask: 0,
    lapStartTimeMs: 0,
    lastLapMs: null,
    bestLapMs: null,
    finished: false,
    finishTimeMs: null,
    position: gridSlot + 1,
    gapToLeaderMs: 0,
    gear: 1,
    rpm: 5400,
    throttlePedal: 0,
    brakePedal: 0,
    ers: 100,
    ersActive: false,
    drsAvailable: false,
    drsOpen: false,
    drifting: false,
    spinning: false,
    gripOverload: 0,
    driftCharge: 0,
    slipstreamStrength: 0,
    slipstreamTargetId: null,
    tireCompound: params.tireCompound ?? 'soft',
    tireGrip: 100,
    damage: 0,
    impactFlash: 0,
    onKerb: false,
    onDirt: false,
    wallScrape: 0,
    pit: {
      phase: 'none',
      timer: 0,
      duration: 2.1,
      qtePos: 0,
      qteTargetStart: 0.4,
      qteTargetEnd: 0.62,
      qteResolved: false,
      qteHit: false,
      targetCompound: 'medium',
    },
    topSpeedKmh: 0,
    overtakes: 0,
    wallHits: 0,
    crashes: 0,
    cleanLapFlag: true,
    cleanLaps: 0,
    ersUsedSec: 0,
    driftSec: 0,
    launchBonus: 0,
    aiTargetD: startD,
    aiLaneTimer: 0,
    aiDefendCooldown: 0,
    aiErrorTimer: 0,
    aiErrorBias: 0,
    aiReactionBuffer: 0,
    aiTargetSpeed: 0,
    aiCommitSide: 0,
    aiDefendSide: 0,
    aiMistake: 'none',
    aiMistakeTimer: 0,
    aiStuckTimer: 0,
    aiLastDistance: 0,
    aiFollowTime: 0,
    aiBoosting: false,
    aiRng: hashSeed(params.id),
    specs,
  }
}

/** Stable 32-bit seed from a string (car ids), for per-car random streams. */
export function hashSeed(text: string, salt = 0): number {
  let h = (2166136261 ^ salt) >>> 0
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 16777619) >>> 0
  }
  return h || 1
}

export function resetCarToTrack(car: CarState, track: CompiledTrack): void {
  const pose = trackToWorld(track, car.s, Math.max(-2, Math.min(2, car.d * 0.25)))
  car.x = pose.x
  car.y = pose.y
  car.z = pose.z
  car.yaw = pose.yaw
  const keepSpeed = Math.min(24, Math.max(8, Math.abs(car.speed) * 0.4))
  car.vx = Math.sin(pose.yaw) * keepSpeed
  car.vz = Math.cos(pose.yaw) * keepSpeed
  car.speed = keepSpeed
  car.lateralSpeed = 0
  car.angularVel = 0
  car.slipAngle = 0
  car.drifting = false
  car.spinning = false
  car.wallScrape = 0
}

function normalizeAngle(a: number): number {
  let r = a % (Math.PI * 2)
  if (r > Math.PI) r -= Math.PI * 2
  if (r < -Math.PI) r += Math.PI * 2
  return r
}

export function computeSlipstream(
  car: CarState,
  allCars: readonly CarState[],
  track: CompiledTrack,
): { strength: number; targetId: string | null } {
  if (car.speed < 36 || car.pit.phase !== 'none') {
    return { strength: 0, targetId: null }
  }
  let best = 0
  let bestId: string | null = null
  for (const other of allCars) {
    if (other.id === car.id || other.pit.phase !== 'none') continue
    const gapS = deltaS(car.s, other.s, track.length)
    if (gapS < 4.5 || gapS > 48) continue
    const gapD = Math.abs(car.d - other.d)
    if (gapD > 3.8) continue
    const distFactor = 1 - Math.abs(gapS - 19) / 30
    const latFactor = 1 - gapD / 3.8
    const strength = Math.max(0, Math.min(1, distFactor * latFactor * 1.25))
    if (strength > best) {
      best = strength
      bestId = other.id
    }
  }
  return { strength: best, targetId: bestId }
}

export const MAX_KEY_STEER = 0.96

/**
 * Exponential-regression drive-by-wire keyboard steering (quick initial bite, smoothly tapering!):
 * - Follows an asymptotic exponential curve `1 - exp(-k * t)` while held: fast initial response
 *   that gradually slows down as you approach the speed's maximum turn sharpness.
 * - Pressing the opposite arrow (A↔D) sweeps rapidly & continuously across center (~35ms).
 * - Glides smoothly back to straight-line driving via exponential decay when released.
 */
export function stepKeyboardSteering(
  currentRaw: number,
  keyDir: number,
  dbw: number,
  dt: number,
): { nextRaw: number; steer: number } {
  let nextRaw = currentRaw
  if (keyDir !== 0) {
    const reversing = keyDir * currentRaw < 0
    if (reversing) {
      // Rapid continuous sweep across center into the opposite direction (no abrupt jump)
      nextRaw += keyDir * dt * 11.0
    } else {
      // Exponential regression approach: rapid initial turn-in, smoothly slowing as it nears MAX_KEY_STEER!
      const target = keyDir * MAX_KEY_STEER
      const approachRate = 3.8 + 1.5 * dbw
      nextRaw += (target - nextRaw) * (1 - Math.exp(-approachRate * dt))
    }
    nextRaw = Math.max(-MAX_KEY_STEER, Math.min(MAX_KEY_STEER, nextRaw))
  } else {
    // Smooth exponential return back to straight-line driving on release
    nextRaw *= Math.exp(-4.4 * dt)
    if (Math.abs(nextRaw) < 0.004) nextRaw = 0
  }
  return { nextRaw, steer: nextRaw }
}

/**
 * Drive-by-wire steering ratio by speed: 1.00 up to 72 km/h (hairpins), 0.59 at 210 km/h,
 * 0.24 at 345 km/h (release Turbo before a bend). Every car, human or AI, steers through it.
 */
export function computeDriveByWireSensitivity(speedMps: number): number {
  return driveByWireSensitivity(speedMps)
}

/**
 * Steering authority multiplier: a quick pivot when nearly stopped, and less bite with Turbo or
 * DRS open (release them before a bend). Shared by the physics and the AI's steering model.
 */
export function steeringScale(car: CarState, vFwd: number): number {
  const stationaryPivotBoost = 1 + 0.55 * Math.max(0, 1 - Math.abs(vFwd) / 12)
  const turboTurnLock =
    car.ersActive && car.drsOpen ? 0.62 : car.ersActive ? 0.68 : car.drsOpen ? 0.8 : 1.0
  return stationaryPivotBoost * turboTurnLock
}

export function isDrsEligible(
  car: CarState,
  sampleDrsZone: boolean,
  sampleCurvature: number,
  allCars: readonly CarState[],
  track: CompiledTrack,
  opts: PhysicsOptions,
): boolean {
  if (!opts.allowMotion) return false
  // Available in marked DRS zones, or (arcade rules, every car alike) on any fast straight
  const onFastStraight =
    opts.arcadeDrs &&
    Math.abs(sampleCurvature) < 0.011 &&
    car.speed > 38 &&
    Math.abs(car.steerAngle) < 0.28
  if (!sampleDrsZone && !onFastStraight) return false
  if (opts.arcadeDrs || opts.mode === 'timetrial') return true
  const maxGapM = Math.max(52, car.speed * 1.25)
  for (const other of allCars) {
    if (other.id === car.id) continue
    const gap = deltaS(car.s, other.s, track.length)
    if (gap > 2 && gap <= maxGapM) return true
  }
  return false
}

export function stepCarPhysics(
  car: CarState,
  input: CarInput,
  track: CompiledTrack,
  allCars: readonly CarState[],
  opts: PhysicsOptions,
  dt: number,
): { lapCompleted: boolean; lapTimeMs: number | null; enteredPit: boolean; completedPit: boolean } {
  let lapCompleted = false
  let lapTimeMs: number | null = null
  let enteredPit = false
  let completedPit = false

  car.throttlePedal = input.throttle
  car.brakePedal = input.brake
  car.impactFlash = Math.max(0, car.impactFlash - dt * 3.2)

  if (input.reset && car.pit.phase === 'none' && opts.allowMotion) {
    resetCarToTrack(car, track)
  }

  // Countdown revving before lights out
  if (!opts.allowMotion) {
    const revTarget = 5200 + input.throttle * 8200
    car.rpm += (revTarget - car.rpm) * Math.min(1, dt * 10)
    car.gear = 1
    car.steerAngle = input.steer
    car.drsOpen = false
    car.drsAvailable = false
    car.ersActive = false
    return { lapCompleted, lapTimeMs, enteredPit, completedPit }
  }

  const prevS = car.s
  const curSample = sampleTrackAtS(track, car.s)

  // Pit stops & tire wear are disabled: tires stay 100% consistent all race!
  car.pit.phase = 'none'
  car.tireGrip = 100

  const specs = car.specs
  const tireDef = TIRE_COMPOUNDS[car.tireCompound]

  // 1. Slipstream & DRS
  const slip = computeSlipstream(car, allCars, track)
  car.slipstreamStrength += (slip.strength - car.slipstreamStrength) * Math.min(1, dt * 6)
  car.slipstreamTargetId = slip.targetId

  car.drsAvailable = isDrsEligible(
    car,
    curSample.drsZone,
    curSample.curvature,
    allCars,
    track,
    opts,
  )
  // Hold Shift to keep DRS wing open; releasing Shift, braking, or turning hard snaps it closed immediately!
  const sharpTurn = Math.abs(car.steerAngle) > 0.4 && !curSample.drsZone
  car.drsOpen =
    car.drsAvailable && input.drs && input.brake < 0.12 && car.speed > 28 && !sharpTurn

  // 2. Straightaway Boost (Shift) & Fast Automatic Recharge When Not Boosting
  const wantErs = input.ers && input.throttle > 0.15 && car.ers > 2 && !input.drift
  car.ersActive = wantErs
  if (car.ersActive) {
    car.ers = Math.max(0, car.ers - specs.ersDrainRate * dt)
    car.ersUsedSec += dt
  } else {
    const brakeHarvest = input.brake * specs.ersRegenRate * 1.8
    const cornerHarvest = Math.abs(car.steerAngle) > 0.25 && car.speed > 18 ? specs.ersRegenRate * 0.85 : 0
    const passiveHarvest = car.speed > 12 ? specs.ersRegenRate * 0.58 : 0
    car.ers = Math.min(specs.ersCapacity, car.ers + (brakeHarvest + cornerHarvest + passiveHarvest) * dt)
  }

  // 3. Local Forward & Right vectors (right = (-cos yaw, sin yaw))
  const fx = Math.sin(car.yaw)
  const fz = Math.cos(car.yaw)
  const rx = -fz
  const rz = fx

  let vFwd = car.vx * fx + car.vz * fz
  let vLat = car.vx * rx + car.vz * rz

  // 4. Planted F1 Downforce & Rain Envelope (zero tire wear!)
  const damageGrip = 1 - (car.damage / 100) * 0.12
  const rainPenalty =
    opts.rainIntensity * Math.max(0, 1 - specs.rainGripMult * tireDef.rainGripBonus)
  const rainGrip = Math.max(0.76, 1 - rainPenalty * 0.35)
  const speedRatio = Math.min(1.4, Math.abs(vFwd) / 85)
  const aeroDownforce = 1 + speedRatio * speedRatio * 0.38 * specs.downforceFactor
  const kerbGripFactor = car.onKerb ? 0.96 : 1.0
  const dirtGripFactor = car.onDirt ? 0.89 : 1.0
  const totalGrip =
    specs.gripFactor *
    damageGrip *
    rainGrip *
    aeroDownforce *
    kerbGripFactor *
    dirtGripFactor

  const maxLatAccel = (54.0 + speedRatio * 18.0) * totalGrip

  // 5. Drive-by-wire steering. The AI drives exactly this car (same steering, grip, Turbo and
  // DRS), so its pace comes from how it drives.
  const dbwSensitivity = computeDriveByWireSensitivity(vFwd)
  const reversingSteer = input.steer * car.steerAngle < 0 && Math.abs(input.steer) > 0.02
  const smoothSteerRate = reversingSteer ? 19.0 : 11.5
  car.steerAngle += (input.steer - car.steerAngle) * (1 - Math.exp(-smoothSteerRate * dt))

  const rawYawDemand =
    STEER_YAW_GAIN * dbwSensitivity * steeringScale(car, vFwd) * (vFwd >= -0.5 ? 1 : -1)
  let commandedYawRate = -car.steerAngle * rawYawDemand

  // Compute lateral centripetal G-load demanded by steering at current speed
  const latAccelDemand = Math.abs(vFwd * commandedYawRate)
  const overload = latAccelDemand / Math.max(12, maxLatAccel)
  car.gripOverload = overload

  // 6. Dedicated Harder-to-Do Skill Drift (E key) — Normal WASD+Shift driving NEVER spins out!
  let oversteerTorque = 0
  if (overload > 1.0) {
    // Pure smooth understeer when exceeding grip limit — pushes wider, NEVER snaps into an uncontrollable spin!
    const understeerScale = 1 / (1 + (overload - 1.0) * 1.1)
    commandedYawRate *= understeerScale
  }

  // Skill Drift requires: dedicated drift button (E) + speed > 32 m/s (115 km/h) + firm steering commit (>0.48) + NOT boosting
  const canDrift =
    input.drift &&
    !car.ersActive &&
    vFwd > 32 &&
    Math.abs(input.steer) > 0.48 &&
    !car.spinning
  let driftExitSurge = 0
  if (canDrift) {
    car.drifting = true
    car.driftSec += dt
    const chargeGain = (26 + Math.abs(input.steer) * 24) * specs.driftChargeMult * dt
    car.driftCharge = Math.min(100, car.driftCharge + chargeGain)
    car.ers = Math.min(specs.ersCapacity, car.ers + 18.0 * specs.driftChargeMult * dt)
    commandedYawRate *= 1.28 * Math.min(1.12, specs.driftControl)
    // Skill challenge while drifting: holding extreme steering lock too fast while drifting kicks the tail out!
    if (Math.abs(car.steerAngle) > 0.82 && vFwd > 50) {
      oversteerTorque = -Math.sign(car.steerAngle) * Math.min(2.8, (Math.abs(car.steerAngle) - 0.8) * 10.5)
    }
  } else {
    if (car.drifting && car.driftCharge >= 35) {
      driftExitSurge = (car.driftCharge / 100) * 7.5 * specs.driftControl
    }
    car.drifting = false
    car.driftCharge = Math.max(0, car.driftCharge - 55 * dt)
  }

  // Integrate angular velocity:
  // Normal steering stays completely calm (angularVel = 0), while car-to-car impacts
  // unleash a real spin-out that naturally settles facing forward down the track (brief delay, never stuck backwards!).
  car.angularVel += oversteerTorque * dt
  if (Math.abs(car.angularVel) > 0.08 && Math.sign(-car.steerAngle) !== Math.sign(car.angularVel)) {
    // Active counter-steering helps arrest a crash-induced spin
    car.angularVel *= Math.exp(-5.2 * dt)
  }
  const spinDamp = car.spinning ? 3.0 : 6.0
  car.angularVel *= Math.exp(-spinDamp * dt)
  car.angularVel = Math.max(-5.4, Math.min(5.4, car.angularVel))

  const trackYaw = Math.atan2(curSample.tx, curSample.tz)
  let spinForwardAlignRate = 0
  if (car.spinning) {
    // As a spin-out winds down, naturally settle the nose forward down the track instead of landing backwards!
    const settleWeight = Math.max(0, 1 - Math.abs(car.angularVel) / 3.6)
    const headingErr = normalizeAngle(trackYaw - car.yaw)
    spinForwardAlignRate = headingErr * (2.2 + 4.4 * settleWeight)
  }

  const totalYawRate = commandedYawRate + car.angularVel + spinForwardAlignRate
  car.yaw = normalizeAngle(car.yaw + totalYawRate * dt)

  // Recompute forward/right basis after yaw rotation
  const nfx = Math.sin(car.yaw)
  const nfz = Math.cos(car.yaw)
  const nrx = -nfz
  const nrz = nfx

  vFwd = car.vx * nfx + car.vz * nfz
  vLat = car.vx * nrx + car.vz * nrz

  // Spin state triggers cleanly on car-to-car collisions or overcooked E-drifts (never normal WASD steering!)
  const currentSlip = Math.abs(vFwd) > 5 ? Math.abs(Math.atan2(vLat, Math.abs(vFwd))) : 0
  const postHeadingErr = Math.abs(normalizeAngle(trackYaw - car.yaw))
  if ((currentSlip > 0.42 && Math.abs(vFwd) > 20) || Math.abs(car.angularVel) > 1.35) {
    car.spinning = true
  } else if (
    car.spinning &&
    currentSlip < 0.24 &&
    Math.abs(car.angularVel) < 0.65 &&
    postHeadingErr < 0.48
  ) {
    car.spinning = false
  }

  // 7. Managed Forward Speed (W/Space = planted cruise; Shift = blistering straightaway DRS+Boost!)
  let topSpeed = specs.topSpeedMps * (1 - (car.damage / 100) * 0.08)
  if (car.drsOpen) topSpeed += specs.drsBonusMps
  if (car.ersActive) topSpeed += specs.ersBoostMps
  if (car.slipstreamStrength > 0.02) topSpeed += car.slipstreamStrength * 7.5
  if (car.launchBonus > 0) {
    topSpeed += car.launchBonus * 6.0
    car.launchBonus = Math.max(0, car.launchBonus - dt * 0.55)
  }
  if (car.drifting) topSpeed *= 0.94
  if (car.onDirt) topSpeed *= 0.94

  let accel = 0
  if (input.throttle > 0.01) {
    if (vFwd > topSpeed + 0.5) {
      // Smoothly settles down from 360 km/h Shift boost back into ~225 km/h cornering speed when you let go of Shift!
      accel -= Math.min(34, 8.0 + (vFwd - topSpeed) * 1.35)
    } else {
      const ersMult = car.ersActive ? 1.7 : 1.0
      const drsAccelMult = car.drsOpen ? 1.15 : 1.0
      const slipMult = 1 + car.slipstreamStrength * 0.22
      const launchMult = 1 + car.launchBonus * 0.38
      const spinTractionLoss = car.spinning ? 0.55 : 1.0
      const powerCurve = Math.max(0.28, 1 - Math.max(0, vFwd / topSpeed) * 0.62)
      accel +=
        input.throttle *
        specs.accelMps2 *
        powerCurve *
        ersMult *
        drsAccelMult *
        slipMult *
        launchMult *
        spinTractionLoss
    }
  } else if (vFwd > 2) {
    // Natural coasting engine braking when lifting off W / Space
    accel -= 6.5 + vFwd * 0.15
  }

  if (input.brake > 0.01) {
    if (vFwd > 1.5) {
      const brakeGrip = Math.min(1.25, 0.85 + rainGrip * 0.2)
      accel -= input.brake * specs.brakeMps2 * brakeGrip
    } else {
      accel -= input.brake * 18.0
    }
  }

  // Gravity slope component
  accel -= curSample.slope * 9.81 * 0.5

  // Aerodynamic drag + rolling resistance
  const dragCoeff = (specs.accelMps2 * 0.28) / (topSpeed * topSpeed)
  accel -= vFwd * Math.abs(vFwd) * dragCoeff + vFwd * 0.1

  if (driftExitSurge > 0) {
    vFwd = Math.min(topSpeed + 12, vFwd + driftExitSurge)
  }

  vFwd += accel * dt
  vFwd = Math.max(-20, Math.min(116, vFwd))

  // 8. Planted Lateral Glide (playful light gravel slide on dirt paths; real slide on E-drift or car-hit spin!)
  let lateralStiffness = (car.onDirt ? 13.5 : 18.0) * Math.min(1.35, totalGrip)
  if (car.drifting) {
    lateralStiffness = 2.9 * specs.driftControl
  } else if (car.spinning) {
    lateralStiffness = 2.6
  }
  vLat *= Math.exp(-lateralStiffness * dt)

  if (car.drifting) {
    // Natural tail-out drift slip direction (turning right shifts velocity outward to the left!)
    const targetDriftLat = -car.steerAngle * Math.min(14, vFwd * 0.24)
    vLat += (targetDriftLat - vLat) * Math.min(1, dt * 4.5)
  }

  // Gentle corner scrub only when sliding/drifting
  const scrubMult = car.spinning ? 0.55 : car.drifting ? 0.18 : 0.22
  const cornerScrub = Math.min(20, Math.abs(vLat) * scrubMult)
  if (vFwd > 4) {
    vFwd = Math.max(4, vFwd - cornerScrub * dt)
  }

  car.vx = nfx * vFwd + nrx * vLat
  car.vz = nfz * vFwd + nrz * vLat
  car.speed = vFwd
  car.lateralSpeed = vLat
  car.slipAngle = Math.abs(vFwd) > 2 ? Math.atan2(vLat, Math.abs(vFwd)) : 0

  // 9. Integrate World Position
  car.x += car.vx * dt
  car.z += car.vz * dt

  // 10. Project onto Track Spline & Handle REAL Physical Barrier Crashes (NO Auto-Steering!)
  const proj = projectToTrack(track, car.x, car.z, car.sampleIndex)
  car.s = proj.s
  car.d = proj.d
  car.sampleIndex = proj.sampleIndex
  car.y = proj.sample.y

  const kerbEdge = proj.sample.halfWidth - 2.35
  const wallLimit = proj.sample.halfWidth - 0.95
  car.onKerb = Math.abs(car.d) > kerbEdge
  car.onDirt = proj.sample.onDirt

  const wasScraping = car.wallScrape > 0.25
  if (Math.abs(car.d) > wallLimit) {
    const sign = car.d > 0 ? 1 : -1
    car.d = sign * wallLimit
    car.x = proj.sample.x + proj.sample.nx * car.d
    car.z = proj.sample.z + proj.sample.nz * car.d

    // Compute true impact speed perpendicular to barrier normal
    const vTang = car.vx * proj.sample.tx + car.vz * proj.sample.tz
    const vNorm = car.vx * proj.sample.nx + car.vz * proj.sample.nz
    const impactNormal = sign * vNorm > 0 ? Math.abs(vNorm) : 0

    // Smooth forgiving barrier glide (hard to spin out from rubbing or glancing walls!)
    const restitution = impactNormal > 20 ? 0.24 : 0.14
    const bouncedNorm = sign * vNorm > 0 ? -vNorm * restitution : vNorm * 0.25
    const speedKeep = impactNormal > 22 ? 0.82 : impactNormal > 12 ? 0.90 : 0.96

    car.vx = proj.sample.tx * (vTang * speedKeep) + proj.sample.nx * bouncedNorm
    car.vz = proj.sample.tz * (vTang * speedKeep) + proj.sample.nz * bouncedNorm
    car.speed = car.vx * nfx + car.vz * nfz

    // Gentle deflection only on extreme head-on wall impacts; normal wall rubs glide smoothly without spinning!
    if (impactNormal > 24) {
      const hitSpin = sign * Math.min(0.85, (impactNormal - 23) * 0.05)
      car.angularVel += hitSpin
      car.impactFlash = Math.min(1, impactNormal / 32)
      car.damage = Math.min(100, car.damage + Math.max(0, (impactNormal - 23) * 0.55))
      if (!wasScraping) {
        car.crashes++
        opts.crashEvents?.push({
          x: car.x,
          y: car.y + 0.45,
          z: car.z,
          severity: Math.min(1, impactNormal / 32),
          isCarHit: false,
          color: CONSTRUCTOR_MAP[car.constructorId].primaryColor,
          involvesPlayer: car.isPlayer,
        })
      }
    }

    car.wallScrape = Math.min(1, impactNormal * 0.08 + 0.42)
    if (!wasScraping && (impactNormal > 4 || Math.abs(vTang) > 15)) {
      car.wallHits++
      car.cleanLapFlag = false
    }
  } else {
    car.wallScrape = Math.max(0, car.wallScrape - dt * 4.5)
  }

  // 11. Tire durability removed: keep consistent 100% grip every lap!
  car.tireGrip = 100

  // 12. Smooth Continuous Speed Telemetry (NO gear-shifting concept!)
  const kmh = Math.max(0, car.speed * 3.6)
  if (kmh > car.topSpeedKmh) car.topSpeedKmh = kmh
  car.gear = 1
  const speedNorm = Math.max(0, Math.min(1, kmh / 360))
  car.rpm = 5400 + speedNorm * 9400

  // 13. Anti-Cheat Checkpoint & Lap Counting
  const lapRes = updateLapAndCheckpoints(car, prevS, car.s, track, opts)
  lapCompleted = lapRes.lapCompleted
  lapTimeMs = lapRes.lapTimeMs

  return { lapCompleted, lapTimeMs, enteredPit, completedPit }
}

function updateLapAndCheckpoints(
  car: CarState,
  prevS: number,
  nextS: number,
  track: CompiledTrack,
  opts: PhysicsOptions,
): { lapCompleted: boolean; lapTimeMs: number | null } {
  const ds = deltaS(prevS, nextS, track.length)
  car.totalDistance += ds

  const sample = sampleTrackAtS(track, nextS)
  car.checkpointMask |= 1 << sample.sector

  if (prevS > track.length * 0.78 && nextS < track.length * 0.22) {
    const validLap = (car.checkpointMask & 0b1110) === 0b1110
    if (validLap) {
      const lapMs = Math.max(5000, opts.raceTimeMs - car.lapStartTimeMs)
      car.lastLapMs = lapMs
      if (car.bestLapMs === null || lapMs < car.bestLapMs) {
        car.bestLapMs = lapMs
      }
      if (car.cleanLapFlag) {
        car.cleanLaps++
      }
      car.cleanLapFlag = true
      car.lapStartTimeMs = opts.raceTimeMs
      car.checkpointMask = 1
      car.lap++

      if (!car.finished && opts.mode !== 'timetrial' && car.lap > opts.totalLaps) {
        car.finished = true
        car.finishTimeMs = opts.raceTimeMs
      }
      return { lapCompleted: true, lapTimeMs: lapMs }
    }
  }
  return { lapCompleted: false, lapTimeMs: null }
}

/**
 * Realistic rigid-body car-to-car collision physics using dual front/rear chassis spheres:
 * transfers real linear impulse + off-center spin torque (angularVel), knocks cars sideways,
 * applies damage on heavy crashes, and emits CrashEvents for flying carbon debris & crash SFX!
 */
export function resolveCarCollisions(
  cars: CarState[],
  track: CompiledTrack,
  crashEvents?: CrashEvent[],
  onlyInvolvingPlayer = false,
  contactDamage = true,
): void {
  const n = cars.length
  const sphereRadius = 1.06
  const minDist = sphereRadius * 2 // 2.12m physical wheel-to-wheel width
  const offsets = [-1.45, 0, 1.45]

  for (let i = 0; i < n; i++) {
    const a = cars[i]
    if (a.pit.phase !== 'none') continue
    const afx = Math.sin(a.yaw)
    const afz = Math.cos(a.yaw)

    for (let j = i + 1; j < n; j++) {
      const b = cars[j]
      if (b.pit.phase !== 'none') continue
      if (onlyInvolvingPlayer && !a.isPlayer && !b.isPlayer) continue
      const cdx = b.x - a.x
      const cdz = b.z - a.z
      if (cdx * cdx + cdz * cdz > 32) continue

      const bfx = Math.sin(b.yaw)
      const bfz = Math.cos(b.yaw)

      let bestOverlap = 0
      let hitNx = 0
      let hitNz = 0
      let contactX = (a.x + b.x) * 0.5
      let contactZ = (a.z + b.z) * 0.5

      for (const sa of offsets) {
        const ax = a.x + afx * sa
        const az = a.z + afz * sa
        for (const sb of offsets) {
          const bx = b.x + bfx * sb
          const bz = b.z + bfz * sb
          const dx = bx - ax
          const dz = bz - az
          const dSq = dx * dx + dz * dz
          if (dSq >= minDist * minDist || dSq < 1e-6) continue
          const dist = Math.sqrt(dSq)
          const overlap = minDist - dist
          if (overlap > bestOverlap) {
            bestOverlap = overlap
            // Always orient normal outward from car A's center toward car B's center
            let nx = dx / dist
            let nz = dz / dist
            if (nx * cdx + nz * cdz < 0) {
              const cLen = Math.hypot(cdx, cdz) || 1
              nx = cdx / cLen
              nz = cdz / cLen
            }
            hitNx = nx
            hitNz = nz
            contactX = (ax + bx) * 0.5
            contactZ = (az + bz) * 0.5
          }
        }
      }

      if (bestOverlap <= 0) continue

      // Separate cleanly along contact normal (on non-host clients, push only the local player car so remote interpolation stays authoritative)
      const moveA = !onlyInvolvingPlayer || a.isPlayer
      const moveB = !onlyInvolvingPlayer || b.isPlayer
      const pushA = moveA ? (moveB ? bestOverlap * 0.54 : bestOverlap) : 0
      const pushB = moveB ? (moveA ? bestOverlap * 0.54 : bestOverlap) : 0
      a.x -= hitNx * pushA
      a.z -= hitNz * pushA
      b.x += hitNx * pushB
      b.z += hitNz * pushB

      // Relative velocity along contact normal
      const rvx = b.vx - a.vx
      const rvz = b.vz - a.vz
      const relNormal = rvx * hitNx + rvz * hitNz

      if (relNormal < 0) {
        const closingSpeed = -relNormal
        // Rivals racing each other trade paint, not wrecks: bot-on-bot contact is a soft nudge
        // (no spin kick, no damage), so the field does not pile up. Anything involving a human
        // stays fully physical.
        const involvesHuman = a.isHuman || b.isHuman
        const restitution = !involvesHuman ? 0.12 : closingSpeed > 14 ? 0.62 : 0.45
        const jImp = (1 + restitution) * closingSpeed * 0.56

        // Real 2D rigid-body impulse: normal bounce + tangential scrape transfer
        const impNx = hitNx * jImp
        const impNz = hitNz * jImp
        const tangX = rvx - relNormal * hitNx
        const tangZ = rvz - relNormal * hitNz
        const impTx = -tangX * 0.32
        const impTz = -tangZ * 0.32
        const totalImpX = impNx + impTx
        const totalImpZ = impNz + impTz

        if (moveA) {
          a.vx -= totalImpX
          a.vz -= totalImpZ
        }
        if (moveB) {
          b.vx += totalImpX
          b.vz += totalImpZ
        }

        // Punchy off-center lever arm torque (r × F): clipping or ramming another car easily spins them (or you) out!
        const raX = contactX - a.x
        const raZ = contactZ - a.z
        const rbX = contactX - b.x
        const rbZ = contactZ - b.z
        const torqueFx = totalImpX - rvx * 0.28
        const torqueFz = totalImpZ - rvz * 0.28
        const crossA = raX * -torqueFz - raZ * -torqueFx
        const crossB = rbX * torqueFz - rbZ * torqueFx
        const torqueGain = involvesHuman ? 0.12 : 0.02
        let spinDeltaA = crossA * torqueGain
        let spinDeltaB = crossB * torqueGain
        // Guarantee noticeable spin kick on high-energy car-to-car bangs even near dead-center
        if (involvesHuman && closingSpeed > 8 && Math.abs(spinDeltaA) < 0.7 && Math.abs(spinDeltaB) < 0.7) {
          const fallbackSign = cdx * afz - cdz * afx >= 0 ? 1 : -1
          const kick = Math.min(2.6, (closingSpeed - 6) * (involvesHuman ? 0.12 : 0.07))
          spinDeltaA += -fallbackSign * kick * 0.7
          spinDeltaB += fallbackSign * kick
        }
        if (moveA) {
          a.angularVel = Math.max(-5.4, Math.min(5.4, a.angularVel + spinDeltaA))
          if (Math.abs(a.angularVel) > 1.35) a.spinning = true
          a.speed = a.vx * afx + a.vz * afz
        }
        if (moveB) {
          b.angularVel = Math.max(-5.4, Math.min(5.4, b.angularVel + spinDeltaB))
          if (Math.abs(b.angularVel) > 1.35) b.spinning = true
          b.speed = b.vx * bfx + b.vz * bfz
        }

        const severity = Math.min(1, closingSpeed / 22)
        if (moveA) a.wallScrape = Math.max(a.wallScrape, 0.55 + severity * 0.45)
        if (moveB) b.wallScrape = Math.max(b.wallScrape, 0.55 + severity * 0.45)

        if (closingSpeed > 5.5) {
          if (moveA) a.impactFlash = Math.max(a.impactFlash, severity)
          if (moveB) b.impactFlash = Math.max(b.impactFlash, severity)
          const dmg = contactDamage && involvesHuman ? Math.max(0, (closingSpeed - 6.5) * 1.15) : 0
          if (dmg > 0) {
            if (moveA) {
              a.damage = Math.min(100, a.damage + dmg)
              a.crashes++
              a.cleanLapFlag = false
            }
            if (moveB) {
              b.damage = Math.min(100, b.damage + dmg)
              b.crashes++
              b.cleanLapFlag = false
            }
          }
          crashEvents?.push({
            x: contactX,
            y: (a.y + b.y) * 0.5 + 0.45,
            z: contactZ,
            severity,
            isCarHit: true,
            color: CONSTRUCTOR_MAP[a.isPlayer ? b.constructorId : a.constructorId].primaryColor,
            involvesPlayer: a.isPlayer || b.isPlayer,
          })
        }
      }

      // Keep moved cars inside track barriers
      for (const car of [a, b]) {
        if (onlyInvolvingPlayer && !car.isPlayer) continue
        const p = projectToTrack(track, car.x, car.z, car.sampleIndex)
        const limit = p.sample.halfWidth - 0.95
        if (Math.abs(p.d) > limit) {
          const clampedD = Math.sign(p.d) * limit
          car.x = p.sample.x + p.sample.nx * clampedD
          car.z = p.sample.z + p.sample.nz * clampedD
          car.d = clampedD
        }
      }
    }
  }
}
