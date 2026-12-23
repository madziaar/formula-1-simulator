import { F1_POINTS_TABLE } from './constructors'
import { TRACK_DEF_MAP, TRACK_ORDER } from './tracks'
import type { TrackId } from './types'

/**
 * Every leaderboard the game keeps, shared by the worker (bounds) and the home screen (tabs).
 * lap-<track>-v2: best single lap. race-<track>-v2: best finish time of a RACE_BOARD_LAPS-lap
 * race. season: most points in one Season. wins: career race wins.
 *
 * The circuits were redrawn in layout 2, so lap and race boards carry a `-v2` suffix; the
 * original `lap-<track>` / `race-<track>` boards stay readable and writable (old clients) with
 * the bounds of the old layouts, but nothing in the game reads them any more.
 */
export type BoardMetric = 'lap' | 'race' | 'season' | 'wins'

export const RACE_BOARD_LAPS = 3
export const SEASON_BOARD = 'season'
export const WINS_BOARD = 'wins'
export const BOARD_METRICS: readonly BoardMetric[] = ['lap', 'race', 'season', 'wins']

export interface BoardSpec {
  key: string
  metric: BoardMetric
  trackId: TrackId | null
  sort: 'asc' | 'desc'
  min: number
  max: number
}

/** Board keys for the current circuit layouts (the layout number lives in profile-merge.ts). */
export const LAYOUT_BOARD_SUFFIX = '-v2'

export function lapBoardKey(trackId: TrackId): string {
  return `lap-${trackId}${LAYOUT_BOARD_SUFFIX}`
}

export function raceBoardKey(trackId: TrackId): string {
  return `race-${trackId}${LAYOUT_BOARD_SUFFIX}`
}

/** Target laps of the first-layout circuits, for the bounds of their (legacy) boards. */
const LEGACY_TARGET_LAP_MS: Record<TrackId, number> = {
  monaco: 28_000,
  venice: 28_500,
  milan: 31_000,
  vegas: 33_500,
  silverstone: 32_500,
  tokyo: 33_000,
  singapore: 32_000,
}

export function boardKeyFor(metric: BoardMetric, trackId: TrackId): string {
  if (metric === 'lap') return lapBoardKey(trackId)
  if (metric === 'race') return raceBoardKey(trackId)
  return metric === 'season' ? SEASON_BOARD : WINS_BOARD
}

/** No car covers a lap in under half its circuit's target time (cars top out near 87 m/s). */
export function minLapMs(trackId: TrackId): number {
  return Math.floor(TRACK_DEF_MAP[trackId].targetLapMs * 0.5)
}

const MAX_LAP_MS = 10 * 60_000
const MAX_RACE_MS = 30 * 60_000
const MAX_SEASON_POINTS = F1_POINTS_TABLE[0] * TRACK_ORDER.length
const MAX_WINS = 100_000

export function getBoardSpec(key: string): BoardSpec | null {
  if (key === SEASON_BOARD) {
    return { key, metric: 'season', trackId: null, sort: 'desc', min: 1, max: MAX_SEASON_POINTS }
  }
  if (key === WINS_BOARD) {
    return { key, metric: 'wins', trackId: null, sort: 'desc', min: 1, max: MAX_WINS }
  }
  const m = /^(lap|race)-([a-z]+)(-v2)?$/.exec(key)
  if (!m) return null
  const trackId = m[2] as TrackId
  if (!(trackId in TRACK_DEF_MAP)) return null
  const lapMin = m[3] ? minLapMs(trackId) : Math.floor(LEGACY_TARGET_LAP_MS[trackId] * 0.5)
  if (m[1] === 'lap') {
    return { key, metric: 'lap', trackId, sort: 'asc', min: lapMin, max: MAX_LAP_MS }
  }
  return {
    key,
    metric: 'race',
    trackId,
    sort: 'asc',
    min: lapMin * RACE_BOARD_LAPS,
    max: MAX_RACE_MS,
  }
}

/** Integer score within the board's bounds, or null. */
export function checkBoardScore(spec: BoardSpec, score: unknown): number | null {
  if (typeof score !== 'number' || !Number.isInteger(score)) return null
  if (score < spec.min || score > spec.max) return null
  return score
}

export function isBetterScore(spec: BoardSpec, next: number, prev: number | null | undefined): boolean {
  if (prev === null || prev === undefined) return true
  return spec.sort === 'asc' ? next < prev : next > prev
}
