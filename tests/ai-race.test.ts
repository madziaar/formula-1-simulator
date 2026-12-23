import { describe, expect, test } from 'bun:test'
import { AI_RIVALS } from '../src/game/ai'
import { DEFAULT_UPGRADES } from '../src/game/constructors'
import { EMPTY_INPUT } from '../src/game/physics'
import { RaceSimulation } from '../src/game/race'
import { TRACK_ORDER } from '../src/game/tracks'

describe('Headless 10-car 3-lap AI races on every circuit', () => {
  for (const trackId of TRACK_ORDER) {
    test(`${trackId}: the whole field finishes, races cleanly and finishes roughly by skill`, () => {
      const sim = new RaceSimulation({
        trackId,
        mode: 'quick',
        laps: 3,
        playerId: 'ai_sim',
        playerName: 'ai_sim',
        playerTag: 'SIM',
        playerConstructor: 'apex',
        playerUpgrades: DEFAULT_UPGRADES,
        arcadeDrs: true,
        aiOnlyShowcase: true,
        enableRubberBand: false,
        gridSize: 10,
        difficulty: 'hard',
      })

      for (let t = 0; t < 60 * 180; t++) {
        sim.step(EMPTY_INPUT, 1 / 60)
        if (sim.cars.every((c) => c.finished)) break
      }

      const summary = sim.buildSummary()
      expect(sim.cars.length).toBe(10)

      let wallHits = 0
      for (const car of sim.cars) {
        // Nobody gets stuck on a barrier or loses minutes behind another car.
        expect(car.finished).toBe(true)
        expect(car.bestLapMs!).toBeGreaterThan(20_000)
        expect(car.bestLapMs!).toBeLessThan(55_000)
        expect(car.wallHits).toBeLessThanOrEqual(15)
        wallHits += car.wallHits
      }
      // Wall touches (any brush at speed) stay occasional: under three a lap per car.
      expect(wallHits).toBeLessThanOrEqual(80)

      // The two aces finish ahead of the two backmarkers on average.
      const pos = (id: string) => summary.standings.find((s) => s.id === id)!.position
      const aces = AI_RIVALS.slice(0, 2).map((r) => pos(r.id))
      const backmarkers = AI_RIVALS.slice(-2).map((r) => pos(r.id))
      expect(aces[0]! + aces[1]!).toBeLessThan(backmarkers[0]! + backmarkers[1]!)

      const firstMs = summary.standings[0]!.totalTimeMs
      const lastMs = summary.standings[summary.standings.length - 1]!.totalTimeMs
      expect(lastMs - firstMs).toBeGreaterThan(1500)
      expect(lastMs - firstMs).toBeLessThan(40_000)

      expect(summary.botKpis.length).toBe(10)
      expect(summary.botKpis.every((b) => !b.dnf && b.avgLapMs > 20_000)).toBe(true)
    })
  }
})
