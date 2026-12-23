import { describe, expect, test } from 'bun:test'
import { computeCarSpecs, DEFAULT_UPGRADES } from '../src/game/constructors'
import {
  computeDriveByWireSensitivity,
  createCarState,
  EMPTY_INPUT,
  MAX_KEY_STEER,
  resolveCarCollisions,
  stepCarPhysics,
  stepKeyboardSteering,
  type PhysicsOptions,
} from '../src/game/physics'
import {
  applyRaceResultToProfile,
  createDefaultProfile,
  purchaseUpgrade,
  unlockConstructor,
} from '../src/game/profile'
import { getCompiledTrack, TRACK_DEF_MAP, TRACK_ORDER } from '../src/game/tracks'
import type { CrashEvent, RaceSummary } from '../src/game/types'

const DT = 1 / 60

function baseOpts(overrides: Partial<PhysicsOptions> = {}): PhysicsOptions {
  return {
    mode: 'quick',
    arcadeDrs: true,
    rainIntensity: 0,
    raceTimeMs: 10_000,
    totalLaps: 3,
    allowMotion: true,
    ...overrides,
  }
}

describe('F1 Vehicle Physics & Systems', () => {
  test('accelerates briskly with continuous gearless drive, boosts on Shift, and brakes cleanly', () => {
    const track = getCompiledTrack('vegas')
    const car = createCarState({
      id: 'p1',
      name: 'Driver',
      tag: 'DRV',
      isPlayer: true,
      isHuman: true,
      constructorId: 'rosso',
      track,
      gridSlot: 0,
    })

    // Place at start of Vegas Strip straight aligned with centerline
    const s0 = track.samples[0]
    car.x = s0.x
    car.z = s0.z
    car.s = s0.s
    car.d = 0
    car.yaw = Math.atan2(s0.tx, s0.tz)

    for (let i = 0; i < 60 * 3.5; i++) {
      stepCarPhysics(car, { ...EMPTY_INPUT, throttle: 1 }, track, [car], baseOpts({ raceTimeMs: i * 16.6 }), DT)
    }
    const cruiseSpeed = car.speed
    // Normal W/Space cruise stays in a controllable ~200-270 km/h range so corners stay easy!
    expect(cruiseSpeed).toBeGreaterThan(55)
    expect(cruiseSpeed).toBeLessThan(76)
    expect(car.gear).toBe(1) // Continuous gearless drive!

    // Reset onto start of Vegas straight and hold Shift (Boost + DRS) -> surges to straightaway speed (>310 km/h)!
    car.x = s0.x
    car.z = s0.z
    car.s = s0.s
    car.d = 0
    car.yaw = Math.atan2(s0.tx, s0.tz)
    car.vx = s0.tx * cruiseSpeed
    car.vz = s0.tz * cruiseSpeed
    car.speed = cruiseSpeed
    for (let i = 0; i < 60 * 2.0; i++) {
      stepCarPhysics(
        car,
        { ...EMPTY_INPUT, throttle: 1, ers: true, drs: true },
        track,
        [car],
        baseOpts({ raceTimeMs: 3600 + i * 16.6 }),
        DT,
      )
    }
    const peakSpeed = car.speed
    expect(peakSpeed).toBeGreaterThan(cruiseSpeed + 22)
    expect(car.gear).toBe(1)

    // Releasing Shift while still holding W immediately closes DRS and settles speed back toward cornering cruise!
    for (let i = 0; i < 60 * 1.2; i++) {
      stepCarPhysics(car, { ...EMPTY_INPUT, throttle: 1 }, track, [car], baseOpts({ raceTimeMs: 6000 + i * 16.6 }), DT)
    }
    expect(car.drsOpen).toBe(false)
    expect(car.speed).toBeLessThan(peakSpeed - 15)

    // Hard braking
    for (let i = 0; i < 60 * 1.5; i++) {
      stepCarPhysics(car, { ...EMPTY_INPUT, brake: 1 }, track, [car], baseOpts({ raceTimeMs: 7000 + i * 16.6 }), DT)
    }
    expect(car.speed).toBeLessThan(peakSpeed * 0.45)
  })

  test('steering right decreases yaw and moves laterally right; left moves left', () => {
    const track = getCompiledTrack('milan')
    const rightCar = createCarState({
      id: 'r',
      name: 'R',
      tag: 'RRR',
      isPlayer: true,
      isHuman: true,
      constructorId: 'apex',
      track,
      gridSlot: 0,
    })
    const leftCar = createCarState({
      id: 'l',
      name: 'L',
      tag: 'LLL',
      isPlayer: true,
      isHuman: true,
      constructorId: 'apex',
      track,
      gridSlot: 0,
    })

    // Get both rolling at 35 m/s
    for (let i = 0; i < 90; i++) {
      stepCarPhysics(rightCar, { ...EMPTY_INPUT, throttle: 1 }, track, [rightCar], baseOpts(), DT)
      stepCarPhysics(leftCar, { ...EMPTY_INPUT, throttle: 1 }, track, [leftCar], baseOpts(), DT)
    }
    const startD = rightCar.d
    for (let i = 0; i < 42; i++) {
      stepCarPhysics(rightCar, { ...EMPTY_INPUT, throttle: 0.7, steer: 0.8 }, track, [rightCar], baseOpts(), DT)
      stepCarPhysics(leftCar, { ...EMPTY_INPUT, throttle: 0.7, steer: -0.8 }, track, [leftCar], baseOpts(), DT)
    }
    expect(rightCar.d).toBeGreaterThan(startD + 1.5)
    expect(leftCar.d).toBeLessThan(startD - 1.5)
  })

  test('DRS rear wing grants measurable straight-line speed delta and closes on braking', () => {
    const track = getCompiledTrack('vegas')
    const drsS = track.samples.find((s) => s.drsZone)!.s

    const makeStraightCar = (id: string) => {
      const c = createCarState({
        id,
        name: id,
        tag: id,
        isPlayer: true,
        isHuman: true,
        constructorId: 'silver',
        track,
        gridSlot: 0,
      })
      c.s = drsS
      const sp = track.samples.find((s) => s.drsZone)!
      c.x = sp.x
      c.z = sp.z
      c.yaw = Math.atan2(sp.tx, sp.tz)
      c.speed = 65
      c.vx = sp.tx * 65
      c.vz = sp.tz * 65
      return c
    }

    const withDrs = makeStraightCar('drs_on')
    const noDrs = makeStraightCar('drs_off')

    for (let i = 0; i < 120; i++) {
      stepCarPhysics(withDrs, { ...EMPTY_INPUT, throttle: 1, drs: true }, track, [withDrs], baseOpts(), DT)
      stepCarPhysics(noDrs, { ...EMPTY_INPUT, throttle: 1, drs: false }, track, [noDrs], baseOpts(), DT)
    }
    expect(withDrs.drsOpen).toBe(true)
    expect(noDrs.drsOpen).toBe(false)
    expect(withDrs.speed).toBeGreaterThan(noDrs.speed + 2.5)

    // Braking immediately closes DRS flap!
    stepCarPhysics(withDrs, { ...EMPTY_INPUT, brake: 0.8, drs: true }, track, [withDrs], baseOpts(), DT)
    expect(withDrs.drsOpen).toBe(false)
  })

  test('slipstream drafting behind a lead car boosts trailing car speed', () => {
    const track = getCompiledTrack('milan')
    const lead = createCarState({
      id: 'lead',
      name: 'Lead',
      tag: 'LED',
      isPlayer: false,
      isHuman: false,
      constructorId: 'apex',
      track,
      gridSlot: 0,
    })
    const draft = createCarState({
      id: 'draft',
      name: 'Draft',
      tag: 'DRF',
      isPlayer: true,
      isHuman: true,
      constructorId: 'apex',
      track,
      gridSlot: 2,
    })
    const solo = createCarState({
      id: 'solo',
      name: 'Solo',
      tag: 'SOL',
      isPlayer: true,
      isHuman: true,
      constructorId: 'apex',
      track,
      gridSlot: 2,
    })

    // Place draft directly behind lead (16m behind, same lateral d)
    draft.d = lead.d
    const pLead = track.samples[5]
    const pTrail = track.samples[1]
    lead.x = pLead.x
    lead.z = pLead.z
    lead.s = pLead.s
    lead.yaw = Math.atan2(pLead.tx, pLead.tz)
    lead.vx = pLead.tx * 58
    lead.vz = pLead.tz * 58
    lead.speed = 58

    for (const c of [draft, solo]) {
      c.x = pTrail.x
      c.z = pTrail.z
      c.s = pTrail.s
      c.d = 0
      c.yaw = Math.atan2(pTrail.tx, pTrail.tz)
      c.vx = pTrail.tx * 58
      c.vz = pTrail.tz * 58
      c.speed = 58
    }

    for (let i = 0; i < 90; i++) {
      // Keep lead slightly ahead at steady cruise
      lead.s = (draft.s + 16) % track.length
      lead.d = draft.d
      stepCarPhysics(draft, { ...EMPTY_INPUT, throttle: 1 }, track, [lead, draft], baseOpts(), DT)
      stepCarPhysics(solo, { ...EMPTY_INPUT, throttle: 1 }, track, [solo], baseOpts(), DT)
    }

    expect(draft.slipstreamStrength).toBeGreaterThan(0.35)
    expect(draft.speed).toBeGreaterThan(solo.speed + 2.0)
  })

  test('skill drifting (E) requires high steer commit, builds driftCharge, and recharges boost', () => {
    const track = getCompiledTrack('tokyo')
    const car = createCarState({
      id: 'drift_car',
      name: 'Drifter',
      tag: 'DRF',
      isPlayer: true,
      isHuman: true,
      constructorId: 'papaya',
      track,
      gridSlot: 0,
    })
    const s0 = track.samples[0]
    car.x = s0.x
    car.z = s0.z
    car.s = s0.s
    car.d = 0
    car.yaw = Math.atan2(s0.tx, s0.tz)
    car.ers = 35
    for (let i = 0; i < 90; i++) {
      stepCarPhysics(car, { ...EMPTY_INPUT, throttle: 1 }, track, [car], baseOpts(), DT)
    }

    // Light steering does NOT accidentally trigger drift (must commit hard > 0.48!)
    stepCarPhysics(car, { ...EMPTY_INPUT, throttle: 1, steer: 0.3, drift: true }, track, [car], baseOpts(), DT)
    expect(car.drifting).toBe(false)

    const ersBefore = car.ers
    let peakSlip = 0
    for (let i = 0; i < 32; i++) {
      stepCarPhysics(
        car,
        { ...EMPTY_INPUT, throttle: 1, steer: 0.65, drift: true },
        track,
        [car],
        baseOpts(),
        DT,
      )
      peakSlip = Math.max(peakSlip, Math.abs(car.slipAngle))
    }
    expect(car.drifting).toBe(true)
    expect(car.driftCharge).toBeGreaterThan(20)
    expect(car.ers).toBeGreaterThan(ersBefore + 8)
    expect(peakSlip).toBeGreaterThan(0.05)
  })

  test('pit stops and tire durability are disabled (tires stay 100% grip all race)', () => {
    const track = getCompiledTrack('monaco')
    const car = createCarState({
      id: 's',
      name: 'S',
      tag: 'SFT',
      isPlayer: true,
      isHuman: true,
      constructorId: 'apex',
      tireCompound: 'soft',
      track,
      gridSlot: 0,
    })

    for (let i = 0; i < 60 * 6; i++) {
      stepCarPhysics(car, { ...EMPTY_INPUT, throttle: 1, steer: 0.25 }, track, [car], baseOpts(), DT)
    }
    expect(car.tireGrip).toBe(100)

    const pitSample = track.samples.find((s) => s.pitZone)!
    car.s = pitSample.s
    car.x = pitSample.x
    car.z = pitSample.z
    car.speed = 30
    const res = stepCarPhysics(
      car,
      { ...EMPTY_INPUT, throttle: 1, pitRequest: true },
      track,
      [car],
      baseOpts(),
      DT,
    )
    expect(res.enteredPit).toBe(false)
    expect(car.pit.phase).toBe('none')
  })

  test('constructors, garage upgrades, and championship unlock progression work cleanly', () => {
    const baseSpecs = computeCarSpecs('apex', DEFAULT_UPGRADES)
    const silverSpecs = computeCarSpecs('silver', { power: 5, aero: 5, ers: 5, brakes: 5, chassis: 5 })
    expect(silverSpecs.topSpeedMps).toBeGreaterThan(baseSpecs.topSpeedMps + 8)
    expect(silverSpecs.gripFactor).toBeGreaterThan(baseSpecs.gripFactor + 0.15)

    const profile = createDefaultProfile('u1', 'Victor')
    profile.credits = 1000
    expect(unlockConstructor(profile, 'silver').ok).toBe(true)
    expect(profile.selectedConstructor).toBe('silver')
    expect(purchaseUpgrade(profile, 'power').ok).toBe(true)
    expect(profile.upgrades.power).toBe(1)

    // Winning all 6 campaign rounds unlocks Hyper Prototype!
    for (const trackId of TRACK_ORDER) {
      const dummySummary: RaceSummary = {
        trackId,
        mode: 'campaign',
        position: 1,
        totalCars: 10,
        laps: 3,
        bestLapMs: 27_500,
        totalTimeMs: 84_000,
        topSpeedKmh: 332,
        overtakes: 5,
        cleanLaps: 3,
        creditsEarned: 450,
        pointsEarned: 25,
        newPersonalBest: false,
        newRaceBest: false,
        dailyContractCompleted: false,
        championshipWon: false,
        unlockedHyper: false,
        standings: [
          {
            position: 1,
            id: 'u1',
            name: 'Victor',
            tag: 'VIC',
            constructorId: 'silver',
            isPlayer: true,
            isHuman: true,
            bestLapMs: 27_500,
            totalTimeMs: 84_000,
            gapMs: 0,
            tireCompound: 'soft',
            points: 25,
          },
        ],
        botKpis: [],
      }
      applyRaceResultToProfile(profile, dummySummary, null)
    }
    expect(profile.unlockedConstructors.includes('hyper')).toBe(true)
  })

  test('never auto-steers when driving straight, stays planted on normal turns, and widens turn radius at high speed', () => {
    const track = getCompiledTrack('venice')
    const car = createCarState({
      id: 'manual',
      name: 'Manual',
      tag: 'MAN',
      isPlayer: true,
      isHuman: true,
      constructorId: 'rosso',
      track,
      gridSlot: 0,
    })
    const s0 = track.samples[0]
    car.x = s0.x
    car.z = s0.z
    car.s = s0.s
    car.d = 0
    car.yaw = Math.atan2(s0.tx, s0.tz)
    const initialYaw = car.yaw

    // Drive straight with steer === 0 -> heading MUST NOT auto-turn!
    for (let i = 0; i < 45; i++) {
      stepCarPhysics(car, { ...EMPTY_INPUT, throttle: 1, steer: 0 }, track, [car], baseOpts(), DT)
    }
    expect(Math.abs(car.yaw - initialYaw)).toBeLessThan(0.0001)

    // Normal 200 km/h (56 m/s) turning with moderate-to-full A/D MUST stay planted (no spontaneous spin-out!)
    car.speed = 56
    car.vx = Math.sin(car.yaw) * 56
    car.vz = Math.cos(car.yaw) * 56
    for (let i = 0; i < 30; i++) {
      stepCarPhysics(car, { ...EMPTY_INPUT, throttle: 0.9, steer: 0.7 }, track, [car], baseOpts(), DT)
    }
    expect(car.spinning).toBe(false)
    expect(Math.abs(car.angularVel)).toBeLessThan(0.15)
    expect(Math.abs(car.slipAngle)).toBeLessThan(0.18)
  })

  test('car-to-car crashes transfer momentum, spin torque, chassis damage, and emit CrashEvents', () => {
    const track = getCompiledTrack('milan')
    const striker = createCarState({
      id: 'a',
      name: 'Striker',
      tag: 'STR',
      isPlayer: true,
      isHuman: true,
      constructorId: 'bull',
      track,
      gridSlot: 0,
    })
    const target = createCarState({
      id: 'b',
      name: 'Target',
      tag: 'TGT',
      isPlayer: false,
      isHuman: false,
      constructorId: 'rosso',
      track,
      gridSlot: 1,
    })
    const s0 = track.samples[10]
    const yaw = Math.atan2(s0.tx, s0.tz)
    // Position striker clipping the rear-right corner of slower target at 45 m/s delta!
    target.x = s0.x
    target.z = s0.z
    target.yaw = yaw
    target.vx = s0.tx * 35
    target.vz = s0.tz * 35
    target.speed = 35

    striker.x = s0.x - s0.tx * 2.2 + s0.nx * 1.1
    striker.z = s0.z - s0.tz * 2.2 + s0.nz * 1.1
    striker.yaw = yaw
    striker.vx = s0.tx * 80
    striker.vz = s0.tz * 80
    striker.speed = 80

    const crashes: CrashEvent[] = []
    resolveCarCollisions([striker, target], track, crashes)

    expect(crashes.length).toBeGreaterThan(0)
    expect(crashes[0].isCarHit).toBe(true)
    expect(crashes[0].involvesPlayer).toBe(true)
    expect(target.speed).toBeGreaterThan(42) // Shunted forward!
    expect(striker.speed).toBeLessThan(72) // Slowed by impact!
    expect(Math.abs(target.angularVel) + Math.abs(striker.angularVel)).toBeGreaterThan(1.5) // Punchy car-hit spin!
    expect(target.spinning || striker.spinning).toBe(true) // Car collisions trigger genuine spin-outs!
    expect(striker.damage).toBeGreaterThan(0)
    expect(target.damage).toBeGreaterThan(0)
  })

  test('keyboard steering uses exponential regression ramp (fast initially, slowing toward peak), glides back, and reverses swiftly', () => {
    // 1. Exponential regression: gain in first 0.12s MUST exceed gain in second 0.12s (concave curve!)
    let raw = 0
    for (let i = 0; i < 7; i++) {
      raw = stepKeyboardSteering(raw, 1, 0.65, DT).nextRaw
    }
    const deltaFirst = raw
    for (let i = 0; i < 7; i++) {
      raw = stepKeyboardSteering(raw, 1, 0.65, DT).nextRaw
    }
    const deltaSecond = raw - deltaFirst
    expect(deltaFirst).toBeGreaterThan(0.32)
    expect(deltaFirst).toBeGreaterThan(deltaSecond * 1.45)

    // 2. Sustained hold asymptotically approaches MAX_KEY_STEER smoothly
    for (let i = 0; i < 60; i++) {
      raw = stepKeyboardSteering(raw, 1, 0.65, DT).nextRaw
    }
    expect(raw).toBeGreaterThan(MAX_KEY_STEER * 0.94)
    expect(raw).toBeLessThanOrEqual(MAX_KEY_STEER)

    // 3. Natural release glides smoothly back toward center
    const beforeRelease = raw
    for (let i = 0; i < 15; i++) {
      raw = stepKeyboardSteering(raw, 0, 0.65, DT).nextRaw
    }
    expect(raw).toBeLessThan(beforeRelease * 0.45)
    expect(raw).toBeGreaterThan(0.15)

    // 4. Pressing the opposite arrow sweeps rapidly across center into the opposite direction!
    let rev = raw
    for (let i = 0; i < 6; i++) {
      rev = stepKeyboardSteering(rev, -1, 0.65, DT).nextRaw
    }
    expect(rev).toBeLessThan(-0.1)
  })

  test('engaging Turbo (Shift) stiffens steering so sharp turns require releasing Turbo, and stages escalate bot difficulty', () => {
    const track = getCompiledTrack('milan')
    const s0 = track.samples[0]
    const baseYaw = Math.atan2(s0.tx, s0.tz)

    const makeCar = (id: string) => {
      const c = createCarState({
        id,
        name: id,
        tag: id,
        isPlayer: true,
        isHuman: true,
        constructorId: 'silver',
        track,
        gridSlot: 0,
      })
      c.x = s0.x
      c.z = s0.z
      c.s = s0.s
      c.yaw = baseYaw
      c.speed = 62
      c.vx = s0.tx * 62
      c.vz = s0.tz * 62
      return c
    }

    const normalCar = makeCar('norm')
    const turboCar = makeCar('turb')
    for (let i = 0; i < 18; i++) {
      stepCarPhysics(normalCar, { ...EMPTY_INPUT, throttle: 1, steer: 0.7 }, track, [normalCar], baseOpts(), DT)
      stepCarPhysics(
        turboCar,
        { ...EMPTY_INPUT, throttle: 1, steer: 0.7, ers: true, drs: true },
        track,
        [turboCar],
        baseOpts(),
        DT,
      )
    }
    expect(Math.abs(normalCar.yaw - baseYaw)).toBeGreaterThan(Math.abs(turboCar.yaw - baseYaw) * 1.35)

    // Stage 1 -> Stage 7 campaign progression strictly increases bot difficulty!
    for (let i = 1; i < TRACK_ORDER.length; i++) {
      const prev = TRACK_DEF_MAP[TRACK_ORDER[i - 1]]
      const curr = TRACK_DEF_MAP[TRACK_ORDER[i]]
      expect(curr.stage).toBe(prev.stage + 1)
      expect(curr.botDifficultyMult).toBeGreaterThan(prev.botDifficultyMult)
    }
  })

  test('stationary car pivots quickly to reorient, and collision spin-outs naturally settle facing forward', () => {
    const track = getCompiledTrack('milan')
    const s0 = track.samples[10]
    const trackYaw = Math.atan2(s0.tx, s0.tz)

    // 1. Stationary car (0 m/s) pivots faster than cruising car (58 m/s) so reorientation is effortless
    const stationary = createCarState({
      id: 'st',
      name: 'St',
      tag: 'ST1',
      isPlayer: true,
      isHuman: true,
      constructorId: 'apex',
      track,
      gridSlot: 0,
    })
    stationary.x = s0.x
    stationary.z = s0.z
    stationary.s = s0.s
    stationary.yaw = trackYaw
    stationary.speed = 0
    stationary.vx = 0
    stationary.vz = 0

    const cruiser = createCarState({
      id: 'cr',
      name: 'Cr',
      tag: 'CR1',
      isPlayer: true,
      isHuman: true,
      constructorId: 'apex',
      track,
      gridSlot: 0,
    })
    cruiser.x = s0.x
    cruiser.z = s0.z
    cruiser.s = s0.s
    cruiser.yaw = trackYaw
    cruiser.speed = 58
    cruiser.vx = s0.tx * 58
    cruiser.vz = s0.tz * 58

    for (let i = 0; i < 20; i++) {
      stepCarPhysics(stationary, { ...EMPTY_INPUT, steer: 0.9 }, track, [stationary], baseOpts(), DT)
      stepCarPhysics(cruiser, { ...EMPTY_INPUT, throttle: 1, steer: 0.9 }, track, [cruiser], baseOpts(), DT)
    }
    const statTurn = Math.abs(stationary.yaw - trackYaw)
    const cruiseTurn = Math.abs(cruiser.yaw - trackYaw)
    expect(statTurn).toBeGreaterThan(cruiseTurn * 1.8)

    // 2. Car knocked into a hard spin naturally lands facing forward down the track (not backwards!)
    const spun = createCarState({
      id: 'sp',
      name: 'Sp',
      tag: 'SP1',
      isPlayer: true,
      isHuman: true,
      constructorId: 'rosso',
      track,
      gridSlot: 0,
    })
    spun.x = s0.x
    spun.z = s0.z
    spun.s = s0.s
    spun.yaw = trackYaw + 1.8 // Knocked >100 deg sideways!
    spun.angularVel = 4.2
    spun.spinning = true
    spun.vx = s0.tx * 45
    spun.vz = s0.tz * 45
    spun.speed = 45

    for (let i = 0; i < 100; i++) {
      stepCarPhysics(spun, { ...EMPTY_INPUT, throttle: 0.8 }, track, [spun], baseOpts(), DT)
    }
    const endSample = track.samples[spun.sampleIndex]
    const endTrackYaw = Math.atan2(endSample.tx, endSample.tz)
    let endErr = (spun.yaw - endTrackYaw) % (Math.PI * 2)
    if (endErr > Math.PI) endErr -= Math.PI * 2
    if (endErr < -Math.PI) endErr += Math.PI * 2
    expect(spun.spinning).toBe(false)
    expect(Math.abs(endErr)).toBeLessThan(0.5)
  })

  test('drive-by-wire steering is sharper at low speeds and calmer/finer at high speeds', () => {
    expect(computeDriveByWireSensitivity(15)).toBe(1.0)
    expect(computeDriveByWireSensitivity(30)).toBeGreaterThan(computeDriveByWireSensitivity(60))
    expect(computeDriveByWireSensitivity(60)).toBeGreaterThan(computeDriveByWireSensitivity(95))
    expect(computeDriveByWireSensitivity(95)).toBeLessThan(0.32)

    const track = getCompiledTrack('milan')
    const s0 = track.samples[0]
    const baseYaw = Math.atan2(s0.tx, s0.tz)

    const makeAtSpeed = (id: string, speedMps: number) => {
      const c = createCarState({
        id,
        name: id,
        tag: id,
        isPlayer: true,
        isHuman: true,
        constructorId: 'apex',
        track,
        gridSlot: 0,
      })
      c.x = s0.x
      c.z = s0.z
      c.s = s0.s
      c.d = 0
      c.yaw = baseYaw
      c.speed = speedMps
      c.vx = s0.tx * speedMps
      c.vz = s0.tz * speedMps
      return c
    }

    const slowCar = makeAtSpeed('slow', 24)
    const fastCar = makeAtSpeed('fast', 92)

    for (let i = 0; i < 15; i++) {
      stepCarPhysics(slowCar, { ...EMPTY_INPUT, throttle: 0.4, steer: 0.55 }, track, [slowCar], baseOpts(), DT)
      stepCarPhysics(fastCar, { ...EMPTY_INPUT, throttle: 0.4, steer: 0.55 }, track, [fastCar], baseOpts(), DT)
    }

    const slowTurn = Math.abs(slowCar.yaw - baseYaw)
    const fastTurn = Math.abs(fastCar.yaw - baseYaw)
    expect(slowTurn).toBeGreaterThan(fastTurn * 2.0)
  })

  test('unified straight-line DRS + ERS overdrive activates on straights and closes on sharp steering', () => {
    const track = getCompiledTrack('milan')
    const straightSample = track.samples.find((s) => !s.drsZone && Math.abs(s.curvature) < 0.004)!
    const car = createCarState({
      id: 'shift_car',
      name: 'Shift',
      tag: 'SHF',
      isPlayer: true,
      isHuman: true,
      constructorId: 'silver',
      track,
      gridSlot: 0,
    })
    car.s = straightSample.s
    car.x = straightSample.x
    car.z = straightSample.z
    car.yaw = Math.atan2(straightSample.tx, straightSample.tz)
    car.speed = 65
    car.vx = straightSample.tx * 65
    car.vz = straightSample.tz * 65

    // Holding Shift on a straight opens DRS + fires ERS simultaneously!
    for (let i = 0; i < 10; i++) {
      stepCarPhysics(
        car,
        { ...EMPTY_INPUT, throttle: 1, drs: true, ers: true },
        track,
        [car],
        baseOpts(),
        DT,
      )
    }
    expect(car.drsOpen).toBe(true)
    expect(car.ersActive).toBe(true)

    // Turning hard snaps DRS closed to restore cornering downforce
    for (let i = 0; i < 20; i++) {
      stepCarPhysics(
        car,
        { ...EMPTY_INPUT, throttle: 1, steer: 0.85, drs: true, ers: true },
        track,
        [car],
        baseOpts(),
        DT,
      )
    }
    expect(car.drsOpen).toBe(false)
  })
})
