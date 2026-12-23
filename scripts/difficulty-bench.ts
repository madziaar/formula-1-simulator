// Headless difficulty bench (`bun run bench:difficulty`): a competent bot player races the AI
// field on every circuit at every difficulty, from the usual P6 grid slot, over 3 laps.
//
// The bot player drives the player's car with the AI's own line, braking, steering and Turbo use
// at skill PILOT_SKILL (a clean, competent player who is not an ace). With `naive` it instead
// holds Turbo whenever it is not braking or turning hard, as many players do. It reports win
// rate, podiums, average finish and the gap from the bot's best lap to the fastest AI lap.
//
//   bun scripts/difficulty-bench.ts [races-per-circuit=3] [constructor=apex] [upgrade-level=0] [smart|naive]
import { computeAiInput, DIFFICULTIES } from '../src/game/ai'
import { RaceSimulation } from '../src/game/race'
import { TRACK_ORDER } from '../src/game/tracks'
import type { ConstructorId, Difficulty, TrackId } from '../src/game/types'

export const PILOT_SKILL = 0.9

export interface BenchResult {
  trackId: TrackId
  difficulty: Difficulty
  position: number
  finished: boolean
  playerBestMs: number | null
  bestAiMs: number | null
  winnerMs: number | null
}

/** One race with the bot player; deterministic for a seed. */
export function runPilotRace(params: {
  trackId: TrackId
  difficulty: Difficulty
  seed: number
  constructorId?: ConstructorId
  upgradeLevel?: number
  laps?: number
  pilotSkill?: number
  boostPolicy?: 'smart' | 'always'
}): BenchResult {
  const lvl = params.upgradeLevel ?? 0
  const upgrades = { power: lvl, aero: lvl, ers: lvl, brakes: lvl, chassis: lvl }
  const sim = new RaceSimulation({
    trackId: params.trackId,
    mode: 'quick',
    laps: params.laps ?? 3,
    playerId: 'pilot',
    playerName: 'pilot',
    playerTag: 'PLT',
    playerConstructor: params.constructorId ?? 'apex',
    playerUpgrades: upgrades,
    arcadeDrs: true,
    difficulty: params.difficulty,
    seed: params.seed,
  })
  const pilot = sim.playerCar
  pilot.skill = params.pilotSkill ?? PILOT_SKILL
  pilot.personality = 'metronome'
  const dt = 1 / 60
  const idle = { throttle: 1, brake: 0, steer: 0, ers: false, drift: false, drs: false, pitRequest: false, pitQteTrigger: false, reset: false }
  for (let t = 0; t < 60 * 420 && !pilot.finished; t++) {
    const input =
      sim.phase === 'racing'
        ? computeAiInput(pilot, {
            track: sim.track,
            allCars: sim.cars,
            mode: 'quick',
            rainIntensity: sim.rainIntensity,
            raceTimeMs: sim.raceTimeMs,
            totalLaps: sim.totalLaps,
            enableRubberBand: false,
            dt,
            difficulty: params.difficulty,
            boostPolicy: params.boostPolicy ?? 'smart',
          })
        : idle
    sim.step(input, dt)
  }
  const position = pilot.position
  // Let the field finish so every AI has its laps in.
  for (let t = 0; t < 60 * 90 && sim.cars.some((c) => !c.finished); t++) sim.step(idle, dt)
  const aiLaps = sim.cars.filter((c) => !c.isPlayer && c.bestLapMs !== null).map((c) => c.bestLapMs!)
  const winner = sim.getOrderedCars()[0]
  return {
    trackId: params.trackId,
    difficulty: params.difficulty,
    position,
    finished: pilot.finished,
    playerBestMs: pilot.bestLapMs,
    bestAiMs: aiLaps.length ? Math.min(...aiLaps) : null,
    winnerMs: winner?.finishTimeMs ?? null,
  }
}

export interface BenchSummary {
  difficulty: Difficulty
  races: number
  wins: number
  podiums: number
  avgPosition: number
  /** Mean of (bot best lap − fastest AI lap), ms: positive means the AI was quicker. */
  avgLapGapMs: number
}

export function summarize(results: BenchResult[]): BenchSummary[] {
  return DIFFICULTIES.map((difficulty) => {
    const rows = results.filter((r) => r.difficulty === difficulty)
    const gaps = rows.filter((r) => r.playerBestMs && r.bestAiMs).map((r) => r.playerBestMs! - r.bestAiMs!)
    return {
      difficulty,
      races: rows.length,
      wins: rows.filter((r) => r.position === 1).length,
      podiums: rows.filter((r) => r.position <= 3).length,
      avgPosition: rows.reduce((a, r) => a + r.position, 0) / Math.max(1, rows.length),
      avgLapGapMs: gaps.reduce((a, g) => a + g, 0) / Math.max(1, gaps.length),
    }
  })
}

if (import.meta.main) {
  const racesPerCircuit = Number(process.argv[2] ?? 3)
  const constructorId = (process.argv[3] ?? 'apex') as ConstructorId
  const upgradeLevel = Number(process.argv[4] ?? 0)
  const boostPolicy = process.argv[5] === 'naive' ? 'always' : 'smart'
  const results: BenchResult[] = []
  for (const difficulty of DIFFICULTIES) {
    for (const trackId of TRACK_ORDER) {
      const row: string[] = []
      for (let seed = 1; seed <= racesPerCircuit; seed++) {
        const r = runPilotRace({ trackId, difficulty, seed, constructorId, upgradeLevel, boostPolicy })
        results.push(r)
        row.push(`P${r.position}`)
      }
      const last = results[results.length - 1]!
      const gap = last.playerBestMs && last.bestAiMs ? ((last.playerBestMs - last.bestAiMs) / 1000).toFixed(2) : '-'
      console.log(`${difficulty.padEnd(6)} ${trackId.padEnd(12)} ${row.join(' ')}  bot lap ${((last.playerBestMs ?? 0) / 1000).toFixed(2)}s, best AI ${((last.bestAiMs ?? 0) / 1000).toFixed(2)}s (gap ${gap}s)`)
    }
  }
  console.log(`\n${constructorId} at upgrade level ${upgradeLevel}, ${racesPerCircuit} races per circuit, bot skill ${PILOT_SKILL}, ${boostPolicy === 'smart' ? 'smart' : 'naive'} Turbo:`)
  for (const s of summarize(results)) {
    console.log(
      `${s.difficulty.padEnd(6)} wins ${s.wins}/${s.races} (${Math.round((100 * s.wins) / s.races)}%), podiums ${s.podiums}/${s.races}, avg finish P${s.avgPosition.toFixed(1)}, bot lap vs fastest AI ${s.avgLapGapMs >= 0 ? '+' : ''}${(s.avgLapGapMs / 1000).toFixed(2)}s`,
    )
  }
}
