/**
 * Merges two saved profiles (this device's and the server's, or the server's and an
 * incoming save) without losing progress either way. Runs in the browser and the worker,
 * so it touches no DOM and trusts nothing about its inputs.
 *
 * The more progressed profile (higher XP; on a tie, the later save) is the base: its credits,
 * Season, settings and daily contract win. On top of it, everything that only ever grows is
 * kept from both: unlocked constructors, upgrade levels, race counts, best laps (with the
 * ghost of whichever lap is kept), best race times and the best Season score.
 */
type Rec = Record<string, unknown>

function isRec(v: unknown): v is Rec {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function num(v: unknown, fallback = 0): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback
}

function maxPerKey(a: unknown, b: unknown): Rec {
  const out: Rec = {}
  for (const src of [a, b]) {
    if (!isRec(src)) continue
    for (const [k, v] of Object.entries(src)) {
      if (typeof v !== 'number' || !Number.isFinite(v)) continue
      out[k] = Math.max(num(out[k], -Infinity), v)
    }
  }
  return out
}

function minPositivePerKey(a: unknown, b: unknown): Rec {
  const out: Rec = {}
  for (const src of [a, b]) {
    if (!isRec(src)) continue
    for (const [k, v] of Object.entries(src)) {
      if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) continue
      out[k] = Math.min(num(out[k], Infinity), v)
    }
  }
  return out
}

const COUNTERS = ['xp', 'racesCompleted', 'wins', 'podiums', 'bestSeasonPoints'] as const

/** The circuits were redrawn in layout 2: bests set before then are for different tracks. */
export const CIRCUIT_LAYOUT = 2

/**
 * A save from before the current circuit layouts keeps its old best laps and race times aside
 * (`legacyBestLaps`, `legacyBestRaces`) instead of on the new boards; its ghosts, recorded on
 * roads that no longer exist, are dropped. Everything else is untouched.
 */
export function migrateCircuitLayout(rec: Rec): Rec {
  if (num(rec.circuitLayout) >= CIRCUIT_LAYOUT) return rec
  return {
    ...rec,
    circuitLayout: CIRCUIT_LAYOUT,
    legacyBestLaps: minPositivePerKey(rec.legacyBestLaps, rec.bestLaps),
    legacyBestRaces: minPositivePerKey(rec.legacyBestRaces, rec.bestRaces),
    bestLaps: {},
    bestRaces: {},
    personalGhosts: {},
  }
}

export function mergeProfiles(a: unknown, b: unknown): Rec | null {
  const A = isRec(a) ? migrateCircuitLayout(a) : null
  const B = isRec(b) ? migrateCircuitLayout(b) : null
  if (!A) return B ? { ...B } : null
  if (!B) return { ...A }

  const aFirst =
    num(A.xp) > num(B.xp) || (num(A.xp) === num(B.xp) && num(A.savedAt) >= num(B.savedAt))
  const base = aFirst ? A : B
  const other = aFirst ? B : A
  const out: Rec = { ...base }

  for (const key of COUNTERS) {
    out[key] = Math.max(num(base[key]), num(other[key]))
  }
  out.savedAt = Math.max(num(base.savedAt), num(other.savedAt))

  const unlocked = new Set<string>()
  for (const src of [base.unlockedConstructors, other.unlockedConstructors]) {
    if (!Array.isArray(src)) continue
    for (const id of src) if (typeof id === 'string') unlocked.add(id)
  }
  out.unlockedConstructors = [...unlocked]
  if (typeof out.selectedConstructor !== 'string' || !unlocked.has(out.selectedConstructor)) {
    const fallback = typeof other.selectedConstructor === 'string' ? other.selectedConstructor : null
    out.selectedConstructor = fallback && unlocked.has(fallback) ? fallback : [...unlocked][0]
  }

  out.upgrades = maxPerKey(base.upgrades, other.upgrades)
  out.bestRaces = minPositivePerKey(base.bestRaces, other.bestRaces)

  // Best laps keep the ghost recorded on the lap that is kept.
  const bestLaps = minPositivePerKey(base.bestLaps, other.bestLaps)
  const baseLaps = isRec(base.bestLaps) ? base.bestLaps : {}
  const baseGhosts = isRec(base.personalGhosts) ? base.personalGhosts : {}
  const otherGhosts = isRec(other.personalGhosts) ? other.personalGhosts : {}
  const ghosts: Rec = {}
  for (const trackId of new Set([...Object.keys(baseGhosts), ...Object.keys(otherGhosts), ...Object.keys(bestLaps)])) {
    const fromBase = num(baseLaps[trackId], Infinity) <= num(bestLaps[trackId], Infinity)
    const pick = fromBase ? (baseGhosts[trackId] ?? otherGhosts[trackId]) : (otherGhosts[trackId] ?? baseGhosts[trackId])
    if (typeof pick === 'string') ghosts[trackId] = pick
  }
  out.bestLaps = bestLaps
  out.personalGhosts = ghosts
  out.legacyBestLaps = minPositivePerKey(base.legacyBestLaps, other.legacyBestLaps)
  out.legacyBestRaces = minPositivePerKey(base.legacyBestRaces, other.legacyBestRaces)
  out.circuitLayout = CIRCUIT_LAYOUT

  // Same day's contract: cleared on either side means cleared.
  const baseDaily = isRec(base.dailyContract) ? base.dailyContract : null
  const otherDaily = isRec(other.dailyContract) ? other.dailyContract : null
  if (baseDaily && otherDaily && baseDaily.dateKey === otherDaily.dateKey && otherDaily.completed === true) {
    out.dailyContract = { ...baseDaily, completed: true }
  }

  return out
}
