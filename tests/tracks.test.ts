import { describe, expect, test } from 'bun:test'
import { computeAiInput } from '../src/game/ai'
import { buildCircuit, corner, straight } from '../src/game/circuit-plan'
import { CIRCUIT_PLANS } from '../src/game/circuits'
import { createCarState, EMPTY_INPUT, stepCarPhysics } from '../src/game/physics'
import { getRacingLine, getSpeedProfile } from '../src/game/racing-line'
import {
  computeTrackMinClearance,
  getCircuit,
  getCompiledTrack,
  TRACK_DEF_MAP,
  TRACK_ORDER,
  trackToWorld,
} from '../src/game/tracks'
import type { CompiledTrack, TrackId } from '../src/game/types'

/** Edge-to-edge gap between any two stretches of road that are not the same stretch. */
function minEdgeClearance(track: CompiledTrack): number {
  const n = track.samples.length
  let min = Infinity
  for (let i = 0; i < n; i++) {
    const a = track.samples[i]!
    for (let j = i + 1; j < n; j++) {
      const b = track.samples[j]!
      let ds = Math.abs(a.s - b.s)
      ds = Math.min(ds, track.length - ds)
      // Along a bend the same ribbon curls back on itself; only distant stretches count.
      if (ds < (Math.PI / 2) * (a.halfWidth + b.halfWidth) + 10) continue
      const gap = Math.hypot(a.x - b.x, a.z - b.z) - a.halfWidth - b.halfWidth
      if (gap < min) min = gap
    }
  }
  return min
}

/** True when the centre line crosses itself anywhere. */
function selfIntersects(track: CompiledTrack): boolean {
  const s = track.samples
  const n = s.length
  const cross = (ax: number, az: number, bx: number, bz: number, cx: number, cz: number) =>
    (bx - ax) * (cz - az) - (bz - az) * (cx - ax)
  for (let i = 0; i < n; i++) {
    const a = s[i]!
    const b = s[(i + 1) % n]!
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue
      const c = s[j]!
      const d = s[(j + 1) % n]!
      const d1 = cross(a.x, a.z, b.x, b.z, c.x, c.z)
      const d2 = cross(a.x, a.z, b.x, b.z, d.x, d.z)
      const d3 = cross(c.x, c.z, d.x, d.z, a.x, a.z)
      const d4 = cross(c.x, c.z, d.x, d.z, b.x, b.z)
      if (d1 * d2 < 0 && d3 * d4 < 0) return true
    }
  }
  return false
}

/** A layout fingerprint: length, named corners, hairpins, chicanes and the longest straight. */
function signature(id: TrackId): string {
  const plan = CIRCUIT_PLANS[id]
  const built = getCircuit(TRACK_DEF_MAP[id])
  const hairpins = built.corners.filter((c) => c.angle >= 150).length
  const chicanes = plan.segments.filter(
    (seg, i) =>
      seg.kind === 'corner' &&
      seg.name !== undefined &&
      plan.segments.slice(i + 1, i + 3).some((n) => n.kind === 'corner' && Math.sign(n.angle) !== Math.sign(seg.angle)),
  ).length
  const longest = Math.max(...plan.segments.map((seg) => (seg.kind === 'straight' ? seg.len : 0)))
  return `${Math.round(built.length / 100)}|${built.corners.length}|${hairpins}|${chicanes}|${Math.round(longest / 50)}`
}

describe('Circuit layouts', () => {
  for (const trackId of TRACK_ORDER) {
    test(`${trackId}: a closed, sensible circuit with no crossings`, () => {
      const track = getCompiledTrack(trackId)
      const built = getCircuit(track.def)
      expect(track.length).toBeGreaterThan(1500)
      expect(track.length).toBeLessThan(3000)
      // The builder closed the loop with small changes to the straights it was given.
      expect(built.maxStretch).toBeLessThan(80)

      // Closed loop continuity
      const first = track.samples[0]!
      const last = track.samples[track.samples.length - 1]!
      expect(Math.hypot(first.x - last.x, first.z - last.z)).toBeLessThan(track.stepLen * 1.6)
      expect(Math.abs(first.y - last.y)).toBeLessThan(0.6)

      // Road widths: 12-24 m, never folding over itself on the inside of a bend.
      for (const s of track.samples) {
        expect(s.halfWidth).toBeGreaterThanOrEqual(6)
        expect(s.halfWidth).toBeLessThanOrEqual(12)
      }
      const { maxKerbFoldRatio } = computeTrackMinClearance(track)
      expect(maxKerbFoldRatio).toBeLessThan(0.95)

      // Corner radii from the plan: tight enough to brake for, open enough to drive.
      for (const seg of CIRCUIT_PLANS[trackId].segments) {
        if (seg.kind === 'corner') expect(seg.radius).toBeGreaterThanOrEqual(12)
      }

      expect(selfIntersects(track)).toBe(false)
      expect(minEdgeClearance(track)).toBeGreaterThan(3)

      expect(track.samples.some((s) => s.drsZone)).toBe(true)
      expect(track.samples.some((s) => s.pitZone)).toBe(true)
      expect(track.samples.some((s) => s.brakingLevel === 2)).toBe(true)
      // The start line sits on a straight long enough for the grid behind it.
      const gridEnd = track.length - 16 - 4 * 11.5 - 4.2
      for (let s = gridEnd; s < track.length; s += 5) {
        expect(Math.abs(track.samples[Math.floor(s / track.stepLen) % track.samples.length]!.curvature)).toBeLessThan(0.004)
      }
    })

    test(`${trackId}: has real corners and a racing line through them`, () => {
      const track = getCompiledTrack(trackId)
      expect(track.corners.length).toBeGreaterThanOrEqual(6)
      // At least one genuinely sharp turn (hairpin, chicane or a square street corner).
      expect(track.corners.some((c) => c.radius <= 18)).toBe(true)
      for (const c of track.corners) {
        expect(c.startS).toBeLessThanOrEqual(c.apexS)
        expect(c.apexS).toBeLessThanOrEqual(c.endS)
        expect(c.endS).toBeLessThanOrEqual(track.length + 1)
      }
      const line = getRacingLine(track)
      for (let i = 0; i < track.samples.length; i++) {
        expect(Math.abs(line.d[i]!)).toBeLessThanOrEqual(track.samples[i]!.halfWidth - 2.3)
      }
      // The line opens corners up: its tightest bend is wider than the road's.
      const tightestLine = Math.max(...Array.from(line.curvature, Math.abs))
      const tightestRoad = Math.max(...track.samples.map((s) => Math.abs(s.curvature)))
      expect(tightestLine).toBeLessThan(tightestRoad)
      const profile = getSpeedProfile(track)
      expect(Math.max(...profile.speed)).toBeGreaterThan(75) // somewhere to use Turbo
      // Somewhere to brake hard: a single stop that sheds at least 35 m/s (126 km/h).
      const n = profile.speed.length
      let biggestStop = 0
      for (let i = 0; i < n; i++) {
        let low = profile.speed[i]!
        for (let k = 1; k < 40; k++) low = Math.min(low, profile.speed[(i + k) % n]!)
        biggestStop = Math.max(biggestStop, profile.speed[i]! - low)
      }
      expect(biggestStop).toBeGreaterThan(35)
    })

    test(`${trackId}: an AI driver laps it cleanly`, () => {
      const track = getCompiledTrack(trackId)
      const car = createCarState({
        id: 'lapper',
        name: 'lapper',
        tag: 'LAP',
        isPlayer: false,
        isHuman: false,
        constructorId: 'rosso',
        skill: 0.9,
        personality: 'metronome',
        track,
        gridSlot: 0,
      })
      const dt = 1 / 60
      let raceMs = 0
      for (let t = 0; t < 60 * 140 && car.lap <= 2; t++) {
        raceMs += dt * 1000
        const input = computeAiInput(car, {
          track,
          allCars: [car],
          mode: 'quick',
          rainIntensity: 0,
          raceTimeMs: raceMs,
          totalLaps: 9,
          enableRubberBand: false,
          dt,
        })
        stepCarPhysics(car, input, track, [car], {
          mode: 'quick',
          arcadeDrs: true,
          rainIntensity: 0,
          raceTimeMs: raceMs,
          totalLaps: 9,
          allowMotion: true,
        }, dt)
      }
      expect(car.lap).toBeGreaterThanOrEqual(3)
      expect(car.wallHits).toBeLessThanOrEqual(2)
      expect(car.bestLapMs!).toBeGreaterThan(20_000)
      expect(car.bestLapMs!).toBeLessThan(55_000)
      // The board bound (half the target) stays well below a real lap.
      expect(car.bestLapMs!).toBeGreaterThan(TRACK_DEF_MAP[trackId].targetLapMs * 0.75)
    })
  }

  test('every circuit has its own layout', () => {
    const sigs = TRACK_ORDER.map(signature)
    expect(new Set(sigs).size).toBe(TRACK_ORDER.length)
  })

  test('the plan builder closes a loop exactly and refuses one that cannot close', () => {
    const square = buildCircuit({
      heading: 90,
      halfWidth: 8,
      y: 0,
      segments: [
        straight(200),
        corner(20, 90, 'One'),
        straight(150),
        corner(20, 90, 'Two'),
        straight(180),
        corner(20, 90, 'Three'),
        straight(140),
        corner(20, 90, 'Four'),
        straight(40),
      ],
    })
    expect(square.corners.map((c) => c.name)).toEqual(['One', 'Two', 'Three', 'Four'])
    const p0 = square.controlPoints[0]!
    const pN = square.controlPoints[square.controlPoints.length - 1]!
    expect(Math.hypot(p0.x - pN.x, p0.z - pN.z)).toBeLessThan(8)
    expect(() =>
      buildCircuit({ heading: 0, halfWidth: 8, y: 0, segments: [straight(100), corner(20, 180), straight(100)] }),
    ).toThrow()
  })

  test('checkpoint anti-cheat blocks lap increment if sectors 1..3 were skipped', () => {
    const track = getCompiledTrack('monaco')
    const car = createCarState({
      id: 'cheat',
      name: 'Cheater',
      tag: 'CHT',
      isPlayer: true,
      isHuman: true,
      constructorId: 'apex',
      track,
      gridSlot: 0,
    })

    // Place right behind start/finish line with empty checkpointMask (trying to reverse & cross!)
    const pre = trackToWorld(track, track.length - 4, 0)
    car.x = pre.x
    car.z = pre.z
    car.s = track.length - 4
    car.yaw = pre.yaw
    car.vx = Math.sin(pre.yaw) * 40
    car.vz = Math.cos(pre.yaw) * 40
    car.speed = 40
    car.checkpointMask = 0b0001 // Only sector 0!

    let crossed = false
    for (let i = 0; i < 30; i++) {
      const r = stepCarPhysics(
        car,
        { ...EMPTY_INPUT, throttle: 1 },
        track,
        [car],
        {
          mode: 'quick',
          arcadeDrs: true,
          rainIntensity: 0,
          raceTimeMs: 12_000 + i * 16.6,
          totalLaps: 3,
          allowMotion: true,
        },
        1 / 60,
      )
      if (r.lapCompleted) crossed = true
    }
    expect(crossed).toBe(false)
    expect(car.lap).toBe(1)

    // Now set full valid checkpoints (sectors 0, 1, 2, 3) and cross again!
    const pre2 = trackToWorld(track, track.length - 4, 0)
    car.x = pre2.x
    car.z = pre2.z
    car.s = track.length - 4
    car.yaw = pre2.yaw
    car.vx = Math.sin(pre2.yaw) * 40
    car.vz = Math.cos(pre2.yaw) * 40
    car.speed = 40
    car.checkpointMask = 0b1111

    let validCrossed = false
    for (let i = 0; i < 30; i++) {
      const r = stepCarPhysics(
        car,
        { ...EMPTY_INPUT, throttle: 1 },
        track,
        [car],
        {
          mode: 'quick',
          arcadeDrs: true,
          rainIntensity: 0,
          raceTimeMs: 32_000 + i * 16.6,
          totalLaps: 3,
          allowMotion: true,
        },
        1 / 60,
      )
      if (r.lapCompleted) validCrossed = true
    }
    expect(validCrossed).toBe(true)
    expect(car.lap).toBe(2)
  })
})
