// Headless physics + AI spline benchmark for Apex GP (`bun run bench`).
// Budget: 10-car physics + AI spline step MUST stay < 2.0 ms/tick!
import { DEFAULT_UPGRADES } from '../src/game/constructors'
import { EMPTY_INPUT } from '../src/game/physics'
import { RaceSimulation } from '../src/game/race'
import { TRACK_ORDER } from '../src/game/tracks'

function stats(samples: number[]): { median: number; p95: number; p99: number; max: number } {
  const s = [...samples].sort((a, b) => a - b)
  return {
    median: s[s.length >> 1],
    p95: s[Math.floor(s.length * 0.95)],
    p99: s[Math.floor(s.length * 0.99)],
    max: s[s.length - 1],
  }
}

let overallMaxMedian = 0

for (const trackId of TRACK_ORDER) {
  const sim = new RaceSimulation({
    trackId,
    mode: 'quick',
    laps: 3,
    playerId: 'bench',
    playerName: 'bench',
    playerTag: 'BNC',
    playerConstructor: 'bull',
    playerUpgrades: DEFAULT_UPGRADES,
    arcadeDrs: true,
    aiOnlyShowcase: true,
    enableRubberBand: false,
  })

  // Warm up JIT
  for (let i = 0; i < 60; i++) sim.step(EMPTY_INPUT, 1 / 60)

  const ticks: number[] = []
  const totalTicks = 60 * 30 // 30 seconds @ 60 Hz per circuit
  for (let i = 0; i < totalTicks; i++) {
    const t0 = performance.now()
    sim.step(EMPTY_INPUT, 1 / 60)
    ticks.push(performance.now() - t0)
  }

  const st = stats(ticks)
  overallMaxMedian = Math.max(overallMaxMedian, st.median)
  console.log(
    `${trackId.padEnd(12)} (10 cars, ${totalTicks} ticks): median ${st.median.toFixed(3)} ms, p95 ${st.p95.toFixed(3)} ms, p99 ${st.p99.toFixed(3)} ms, max ${st.max.toFixed(3)} ms`,
  )
}

if (overallMaxMedian >= 2.0) {
  console.error(`FAIL: median tick ${overallMaxMedian.toFixed(3)} ms exceeded 2.0 ms budget!`)
  process.exit(1)
}
console.log(`PASS: all ${TRACK_ORDER.length} circuits stayed well under 2.0 ms/tick (worst median ${overallMaxMedian.toFixed(3)} ms)`)
