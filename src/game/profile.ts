import { AI_RIVALS, normalizeDifficulty } from './ai'
import {
  CONSTRUCTOR_MAP,
  DEFAULT_UPGRADES,
  getUpgradeCost,
  MAX_UPGRADE_LEVEL,
} from './constructors'
import { encodeGhostLap } from './ghost'
import { TRACK_DEF_MAP, TRACK_ORDER } from './tracks'
import { RACE_BOARD_LAPS } from './boards'
import { CIRCUIT_LAYOUT, migrateCircuitLayout } from './profile-merge'
import type {
  CampaignStanding,
  ChampionshipState,
  ConstructorId,
  DailyContract,
  GhostLap,
  PlayerProfile,
  RaceSummary,
  TrackId,
  UpgradeStat,
} from './types'

const STORAGE_KEY = 'apex-gp:profile:v1'

export function todayDateKey(now = new Date()): string {
  return now.toISOString().slice(0, 10)
}

export function buildDailyContract(dateKey: string): DailyContract {
  let hash = 0
  for (let i = 0; i < dateKey.length; i++) {
    hash = (hash * 31 + dateKey.charCodeAt(i)) >>> 0
  }
  const trackId = TRACK_ORDER[hash % TRACK_ORDER.length]
  const def = TRACK_DEF_MAP[trackId]
  return {
    dateKey,
    trackId,
    targetLapMs: Math.round(def.targetLapMs * 1.07),
    rewardCredits: 320,
    completed: false,
  }
}

export function createFreshChampionship(
  playerId: string,
  playerName: string,
  playerConstructor: ConstructorId,
): ChampionshipState {
  const standings: CampaignStanding[] = [
    {
      id: playerId,
      name: playerName,
      tag: playerName.slice(0, 3).toUpperCase() || 'YOU',
      constructorId: playerConstructor,
      points: 0,
      wins: 0,
      isPlayer: true,
    },
    ...AI_RIVALS.slice(0, 9).map((r) => ({
      id: r.id,
      name: r.displayName,
      tag: r.tag,
      constructorId: r.constructorId,
      points: 0,
      wins: 0,
      isPlayer: false,
    })),
  ]
  return {
    active: true,
    roundIndex: 0,
    completedTracks: [],
    standings,
    championAwarded: false,
  }
}

export function createDefaultProfile(playerId = 'local', playerName = 'Driver'): PlayerProfile {
  const today = todayDateKey()
  return {
    credits: 300, // Starter prize purse so players can try an immediate garage upgrade!
    xp: 0,
    selectedConstructor: 'apex',
    unlockedConstructors: ['apex'],
    upgrades: { ...DEFAULT_UPGRADES },
    bestLaps: {},
    personalGhosts: {},
    bestRaces: {},
    bestSeasonPoints: 0,
    championship: createFreshChampionship(playerId, playerName, 'apex'),
    racesCompleted: 0,
    wins: 0,
    podiums: 0,
    streakDays: 1,
    lastPlayDate: today,
    dailyContract: buildDailyContract(today),
    circuitLayout: CIRCUIT_LAYOUT,
    settings: {
      camera: 'chase',
      muted: false,
      musicEnabled: false,
      autoAccelMobile: true,
      arcadeDrs: true,
      mouseSteering: false,
      showSteeringWheel: false,
      difficulty: 'normal',
    },
  }
}

const RIVALS_BY_ID = new Map(AI_RIVALS.map((r) => [r.id, r]))

/** Saved Seasons from before the rivals were renamed keep their points under the new names. */
function refreshRivalNames(championship: ChampionshipState): ChampionshipState {
  return {
    ...championship,
    standings: championship.standings.map((s) => {
      const rival = s.isPlayer ? undefined : RIVALS_BY_ID.get(s.id)
      return rival ? { ...s, name: rival.displayName, tag: rival.tag } : s
    }),
  }
}

/**
 * Fills a saved (or merged) profile out to a full, current PlayerProfile: defaults for
 * missing fields, today's daily contract and the day streak.
 */
export function normalizeProfile(
  raw: Partial<PlayerProfile> | Record<string, unknown> | null | undefined,
  playerId = 'local',
  playerName = 'Driver',
): PlayerProfile {
  const fallback = createDefaultProfile(playerId, playerName)
  if (!raw || typeof raw !== 'object') return fallback
  const parsed = migrateCircuitLayout(raw as Record<string, unknown>) as Partial<PlayerProfile>
  const today = todayDateKey()
  let streakDays = typeof parsed.streakDays === 'number' ? parsed.streakDays : 1
  if (parsed.lastPlayDate && parsed.lastPlayDate !== today) {
    const prevMs = Date.parse(parsed.lastPlayDate)
    const nowMs = Date.parse(today)
    const diffDays = Math.round((nowMs - prevMs) / 86_400_000)
    streakDays = diffDays === 1 ? streakDays + 1 : 1
  }
  const dailyContract =
    parsed.dailyContract?.dateKey === today ? parsed.dailyContract : buildDailyContract(today)
  const unlocked = (
    Array.isArray(parsed.unlockedConstructors) ? parsed.unlockedConstructors : []
  ).filter((id): id is ConstructorId => typeof id === 'string' && id in CONSTRUCTOR_MAP)
  const unlockedConstructors = Array.from(new Set<ConstructorId>(['apex', ...unlocked]))
  const selectedConstructor =
    parsed.selectedConstructor && unlockedConstructors.includes(parsed.selectedConstructor)
      ? parsed.selectedConstructor
      : 'apex'

  return {
    ...fallback,
    ...parsed,
    credits: Math.max(0, Math.floor(Number(parsed.credits ?? fallback.credits)) || 0),
    upgrades: { ...DEFAULT_UPGRADES, ...(parsed.upgrades ?? {}) },
    settings: {
      ...fallback.settings,
      ...(parsed.settings ?? {}),
      difficulty: normalizeDifficulty(parsed.settings?.difficulty),
    },
    bestLaps: { ...(parsed.bestLaps ?? {}) },
    personalGhosts: { ...(parsed.personalGhosts ?? {}) },
    bestRaces: { ...(parsed.bestRaces ?? {}) },
    bestSeasonPoints: typeof parsed.bestSeasonPoints === 'number' ? parsed.bestSeasonPoints : 0,
    unlockedConstructors,
    selectedConstructor,
    championship: parsed.championship?.standings?.length
      ? refreshRivalNames(parsed.championship)
      : fallback.championship,
    streakDays,
    lastPlayDate: today,
    dailyContract,
  }
}

export function loadLocalProfile(playerId = 'local', playerName = 'Driver'): PlayerProfile {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    return normalizeProfile(raw ? (JSON.parse(raw) as Partial<PlayerProfile>) : null, playerId, playerName)
  } catch {
    return createDefaultProfile(playerId, playerName)
  }
}

export function saveLocalProfile(profile: PlayerProfile): void {
  profile.savedAt = Date.now()
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(profile))
  } catch {
    // Blocked in strict sandboxed iframes — profile stays in memory & Worker D1!
  }
}

export function unlockConstructor(
  profile: PlayerProfile,
  id: ConstructorId,
): { ok: boolean; error?: string } {
  if (profile.unlockedConstructors.includes(id)) {
    profile.selectedConstructor = id
    saveLocalProfile(profile)
    return { ok: true }
  }
  const def = CONSTRUCTOR_MAP[id]
  if (!def) return { ok: false, error: 'Unknown constructor.' }
  if (profile.credits < def.unlockCost) {
    return { ok: false, error: `Need ${def.unlockCost - profile.credits} more credits.` }
  }
  profile.credits -= def.unlockCost
  profile.unlockedConstructors.push(id)
  profile.selectedConstructor = id
  saveLocalProfile(profile)
  return { ok: true }
}

export function purchaseUpgrade(
  profile: PlayerProfile,
  stat: UpgradeStat,
): { ok: boolean; error?: string; level?: number } {
  const cur = profile.upgrades[stat] ?? 0
  if (cur >= MAX_UPGRADE_LEVEL) return { ok: false, error: 'Already maxed!' }
  const cost = getUpgradeCost(stat, cur)
  if (cost === null) return { ok: false, error: 'Max level reached.' }
  if (profile.credits < cost) {
    return { ok: false, error: `Need ${cost - profile.credits} more credits.` }
  }
  profile.credits -= cost
  profile.upgrades[stat] = cur + 1
  saveLocalProfile(profile)
  return { ok: true, level: cur + 1 }
}

/**
 * Applies race results to player profile: credits, XP, best laps, personal ghost,
 * daily hotlap contract, and World Championship Season points/Hyper Prototype unlock!
 */
export function applyRaceResultToProfile(
  profile: PlayerProfile,
  summary: RaceSummary,
  ghostLap: GhostLap | null,
): RaceSummary {
  const enriched: RaceSummary = { ...summary }

  profile.racesCompleted++
  if (summary.position === 1) profile.wins++
  if (summary.position <= 3) profile.podiums++

  // Personal Best Lap + Ghost storage
  if (summary.bestLapMs !== null) {
    const prevBest = profile.bestLaps[summary.trackId]
    if (prevBest === undefined || summary.bestLapMs < prevBest) {
      profile.bestLaps[summary.trackId] = summary.bestLapMs
      enriched.newPersonalBest = true
      if (ghostLap) {
        profile.personalGhosts[summary.trackId] = encodeGhostLap(ghostLap)
      }
    }
  }

  // Best full-length race time
  if (summary.laps === RACE_BOARD_LAPS && summary.totalTimeMs > 0) {
    const prevRace = profile.bestRaces[summary.trackId]
    if (prevRace === undefined || summary.totalTimeMs < prevRace) {
      profile.bestRaces[summary.trackId] = summary.totalTimeMs
      enriched.newRaceBest = true
    }
  }

  // Daily Hotlap Contract check
  if (
    !profile.dailyContract.completed &&
    profile.dailyContract.trackId === summary.trackId &&
    summary.bestLapMs !== null &&
    summary.bestLapMs <= profile.dailyContract.targetLapMs
  ) {
    profile.dailyContract.completed = true
    enriched.dailyContractCompleted = true
    enriched.creditsEarned += profile.dailyContract.rewardCredits
  }

  // World Championship Season points update
  if (summary.mode === 'campaign') {
    const ch = profile.championship
    const byId = new Map(ch.standings.map((s) => [s.id, s]))
    const byName = new Map(ch.standings.map((s) => [s.name, s]))
    for (const row of summary.standings) {
      let target = row.isPlayer
        ? ch.standings.find((s) => s.isPlayer)
        : (byId.get(row.id) ?? byName.get(row.name))
      if (!target) {
        target = {
          id: row.id,
          name: row.name,
          tag: row.tag,
          constructorId: row.constructorId,
          points: 0,
          wins: 0,
          isPlayer: row.isPlayer,
        }
        ch.standings.push(target)
      }
      target.constructorId = row.constructorId
      target.points += row.points
      if (row.position === 1) target.wins++
    }
    ch.standings.sort((a, b) => b.points - a.points || b.wins - a.wins)
    const seasonPoints = ch.standings.find((s) => s.isPlayer)?.points ?? 0
    profile.bestSeasonPoints = Math.max(profile.bestSeasonPoints ?? 0, seasonPoints)
    if (!ch.completedTracks.includes(summary.trackId)) {
      ch.completedTracks.push(summary.trackId)
    }
    ch.roundIndex = Math.min(TRACK_ORDER.length, ch.completedTracks.length)

    // Season Finale Complete!
    if (ch.completedTracks.length >= TRACK_ORDER.length && !ch.championAwarded) {
      ch.championAwarded = true
      const champion = ch.standings[0]
      if (champion?.isPlayer) {
        enriched.championshipWon = true
        enriched.creditsEarned += 1000
        if (!profile.unlockedConstructors.includes('hyper')) {
          profile.unlockedConstructors.push('hyper')
          enriched.unlockedHyper = true
        }
      }
    }
  }

  profile.credits += enriched.creditsEarned
  profile.xp += 120 + enriched.pointsEarned * 14 + (enriched.newPersonalBest ? 80 : 0)
  saveLocalProfile(profile)
  return enriched
}

export function formatLapTime(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms <= 0) return '--:--.---'
  // Whole milliseconds, as the leaderboards store them, so a time reads the same everywhere.
  ms = Math.round(ms)
  const totalSec = ms / 1000
  const mins = Math.floor(totalSec / 60)
  const secs = Math.floor(totalSec % 60)
  const millis = Math.floor(ms % 1000)
  return `${mins}:${String(secs).padStart(2, '0')}.${String(millis).padStart(3, '0')}`
}

export function formatGap(ms: number): string {
  if (ms <= 0) return 'LEADER'
  return `+${(ms / 1000).toFixed(2)}s`
}
