import { describe, expect, test } from 'bun:test'
import {
  AI_RIVALS,
  computeAiInput,
  DIFFICULTIES,
  driverTraits,
  normalizeDifficulty,
  rivalCarSpecs,
  rivalSkill,
  type AiStepContext,
} from '../src/game/ai'
import { computeCarSpecs } from '../src/game/constructors'
import { createCarState, resolveCarCollisions, stepCarPhysics } from '../src/game/physics'
import { getCompiledTrack, trackToWorld } from '../src/game/tracks'
import type { CarState, CompiledTrack, CrashEvent, TrackId } from '../src/game/types'
import { runPilotRace } from '../scripts/difficulty-bench'

function placeCar(
  track: CompiledTrack,
  id: string,
  skill: number,
  s: number,
  d: number,
  speed: number,
): CarState {
  const car = createCarState({
    id,
    name: id,
    tag: id.slice(0, 3).toUpperCase(),
    isPlayer: false,
    isHuman: false,
    constructorId: 'rosso',
    skill,
    personality: 'metronome',
    track,
    gridSlot: 0,
  })
  const pose = trackToWorld(track, s, d)
  Object.assign(car, {
    x: pose.x,
    y: pose.y,
    z: pose.z,
    yaw: pose.yaw,
    s,
    d,
    sampleIndex: pose.sample.index,
    vx: Math.sin(pose.yaw) * speed,
    vz: Math.cos(pose.yaw) * speed,
    speed,
    aiTargetD: d,
    totalDistance: s,
  })
  return car
}

function ctx(track: CompiledTrack, cars: CarState[], extra: Partial<AiStepContext> = {}): AiStepContext {
  return {
    track,
    allCars: cars,
    mode: 'quick',
    rainIntensity: 0,
    raceTimeMs: 20_000,
    totalLaps: 3,
    enableRubberBand: false,
    dt: 1 / 60,
    ...extra,
  }
}

/** Start of the longest straight-ish stretch (low curvature) on a circuit, in metres. */
function longStraightStart(track: CompiledTrack): number {
  let best = 0
  let bestLen = 0
  let runStart = 0
  let run = 0
  for (let i = 0; i < track.samples.length * 2; i++) {
    const smp = track.samples[i % track.samples.length]!
    if (Math.abs(smp.curvature) < 0.003 && smp.halfWidth > 8) {
      if (run === 0) runStart = i
      run++
      if (run > bestLen) {
        bestLen = run
        best = runStart
      }
    } else run = 0
  }
  return ((best % track.samples.length) + 2) * track.stepLen
}

describe('Difficulty maths', () => {
  test('rivals get stronger from Easy to Normal to Hard, within 0..1', () => {
    for (const rival of AI_RIVALS) {
      const [easy, normal, hard] = DIFFICULTIES.map((d) => rivalSkill(rival.baseSkill, d))
      expect(easy!).toBeLessThan(normal!)
      expect(normal!).toBeLessThan(hard!)
      expect(easy!).toBeGreaterThanOrEqual(0.3)
      expect(hard!).toBeLessThanOrEqual(1)
    }
    // The field has real tiers: aces well above backmarkers.
    expect(AI_RIVALS[0]!.baseSkill - AI_RIVALS[AI_RIVALS.length - 1]!.baseSkill).toBeGreaterThan(0.3)
  })

  test('better drivers corner closer to the limit, brake later and spend Turbo better', () => {
    const rookie = driverTraits(0.5)
    const ace = driverTraits(0.97)
    expect(ace.cornerMargin).toBeGreaterThan(rookie.cornerMargin)
    expect(ace.brakeFrac).toBeGreaterThan(rookie.brakeFrac)
    expect(ace.lineFidelity).toBeGreaterThan(rookie.lineFidelity)
    expect(ace.mistakesPerMin).toBeLessThan(rookie.mistakesPerMin)
    expect(ace.smartBoost && ace.aceBoost).toBe(true)
    expect(rookie.smartBoost).toBe(false)
    // Nobody drives past the car's limit.
    expect(driverTraits(1).cornerMargin).toBeLessThan(1)
  })

  test("rival cars match the player's car and are never quicker on any figure", () => {
    const player = computeCarSpecs('papaya', { power: 3, aero: 2, ers: 4, brakes: 1, chassis: 5 })
    for (const d of DIFFICULTIES) {
      const rival = rivalCarSpecs(player, d)
      for (const key of ['topSpeedMps', 'accelMps2', 'brakeMps2', 'gripFactor', 'ersBoostMps', 'drsBonusMps'] as const) {
        expect(rival[key]).toBeLessThanOrEqual(player[key] + 1e-9)
        expect(rival[key]).toBeGreaterThan(player[key] * 0.9)
      }
    }
    expect(rivalCarSpecs(player, 'hard').topSpeedMps).toBe(player.topSpeedMps)
  })

  test('a missing or unknown saved difficulty reads as Normal', () => {
    expect(normalizeDifficulty(undefined)).toBe('normal')
    expect(normalizeDifficulty('insane')).toBe('normal')
    expect(normalizeDifficulty('hard')).toBe('hard')
  })
})

describe('AI decisions', () => {
  test('spends Turbo down a long straight and not into a braking zone', () => {
    const track = getCompiledTrack('milan')
    const s = longStraightStart(track)
    const car = placeCar(track, 'ace', 0.97, s, 0, 55)
    const onStraight = computeAiInput(car, ctx(track, [car]))
    expect(onStraight.ers).toBe(true)
    expect(onStraight.brake).toBe(0)

    // Same car arriving at the first chicane at full speed: brakes, no Turbo.
    const chicane = track.corners[0]!
    const late = placeCar(track, 'late', 0.97, chicane.startS - 45, 0, 85)
    const braking = computeAiInput(late, ctx(track, [late]))
    expect(braking.brake).toBeGreaterThan(0)
    expect(braking.ers).toBe(false)
  })

  test('keeps Turbo in reserve with a rival on its tail, and empties it on the last lap', () => {
    const track = getCompiledTrack('milan')
    const s = longStraightStart(track)
    const leader = placeCar(track, 'lead', 0.97, s, 0, 60)
    const chaser = placeCar(track, 'chase', 0.7, s - 20, 3.5, 60)
    leader.ers = 20
    const midRace = computeAiInput(leader, ctx(track, [leader, chaser]))
    expect(midRace.ers).toBe(false)
    leader.lap = 3
    const lastLap = computeAiInput(leader, ctx(track, [leader, chaser], { totalLaps: 3 }))
    expect(lastLap.ers).toBe(true)
  })

  test('never drives into the back of a slower car in its lane', () => {
    const track = getCompiledTrack('vegas')
    const s = longStraightStart(track)
    const slow = placeCar(track, 'slow', 0.5, s + 18, 0, 35)
    const fast = placeCar(track, 'fast', 0.97, s, 0, 60)
    computeAiInput(fast, ctx(track, [slow, fast]))
    // Wants to brake to arrive behind it at its speed (it has no room to be alongside yet).
    expect(fast.aiTargetSpeed).toBeLessThan(55)
  })

  test('passes a much slower car without crashing into it', () => {
    const cases: Array<[TrackId, number]> = [
      ['milan', 350],
      ['silverstone', 1350],
      ['vegas', 100],
    ]
    for (const [trackId, startS] of cases) {
      const track = getCompiledTrack(trackId)
      const slow = placeCar(track, 'slow', 0.5, startS + 30, 0, 40)
      const fast = placeCar(track, 'fast', 0.9, startS, 0, 40)
      const cars = [slow, fast]
      const contacts: CrashEvent[] = []
      let passed = false
      let raceMs = 10_000
      for (let t = 0; t < 60 * 45 && !passed; t++) {
        raceMs += 1000 / 60
        for (const car of cars) {
          const input = computeAiInput(car, ctx(track, cars, { raceTimeMs: raceMs, totalLaps: 9 }))
          stepCarPhysics(car, input, track, cars, {
            mode: 'quick',
            arcadeDrs: true,
            rainIntensity: 0,
            raceTimeMs: raceMs,
            totalLaps: 9,
            allowMotion: true,
          }, 1 / 60)
        }
        resolveCarCollisions(cars, track, contacts, false, true)
        passed = fast.totalDistance > slow.totalDistance + 10
      }
      expect(passed).toBe(true)
      expect(contacts.filter((c) => c.isCarHit).length).toBeLessThanOrEqual(1)
    }
  })

  test('recovers when stuck nose-first against a wall', () => {
    const track = getCompiledTrack('monaco')
    const s = longStraightStart(track)
    const car = placeCar(track, 'stuck', 0.8, s, track.samples[0]!.halfWidth - 1, 0)
    // Point it straight at the wall.
    const smp = trackToWorld(track, s, 0).sample
    car.yaw = Math.atan2(smp.nx, smp.nz)
    car.vx = 0
    car.vz = 0
    let reset = false
    let raceMs = 10_000
    for (let t = 0; t < 60 * 6 && !reset; t++) {
      raceMs += 1000 / 60
      const input = computeAiInput(car, ctx(track, [car], { raceTimeMs: raceMs }))
      reset = input.reset
      stepCarPhysics(car, input, track, [car], {
        mode: 'quick',
        arcadeDrs: true,
        rainIntensity: 0,
        raceTimeMs: raceMs,
        totalLaps: 3,
        allowMotion: true,
      }, 1 / 60)
    }
    expect(reset || car.totalDistance > s + 20).toBe(true)
  })
})

describe('Difficulty outcomes (headless bot player)', () => {
  test('a competent bot player wins on Easy and is beaten on Hard', () => {
    const easy = [1, 2].map((seed) => runPilotRace({ trackId: 'milan', difficulty: 'easy', seed }))
    const hard = [1, 2].map((seed) => runPilotRace({ trackId: 'milan', difficulty: 'hard', seed }))
    const avg = (rows: Array<{ position: number }>) => rows.reduce((a, r) => a + r.position, 0) / rows.length
    expect(easy.every((r) => r.finished)).toBe(true)
    expect(avg(easy)).toBeLessThanOrEqual(2)
    expect(hard.every((r) => r.position > 1)).toBe(true)
    // On Hard the fastest rival lap beats the bot's best lap.
    expect(hard.every((r) => r.bestAiMs! < r.playerBestMs!)).toBe(true)
  })
})
