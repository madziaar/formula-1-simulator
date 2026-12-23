import type {
  D1Database,
  D1PreparedStatement,
  DurableObjectId,
} from '@cloudflare/workers-types'
import { checkBoardScore, getBoardSpec, isBetterScore, type BoardSpec } from '../game/boards'
import { decodeGhostLap } from '../game/ghost'
import { mergeProfiles } from '../game/profile-merge'
import { TRACK_DEF_MAP } from '../game/tracks'
import {
  FREEBUFF_FRAME_ANCESTORS_CSP,
  createGameSessionStore,
  isLoopbackRequest,
  isSameOriginWrite,
  resolveExpectedOrigin,
  type JwkSet,
} from './verify-game-token'

export interface WorkerEnv {
  ASSETS?: { fetch(request: Request): Promise<Response> }
  DB?: D1Database
  REALTIME?: {
    idFromName(name: string): DurableObjectId
    get(id: DurableObjectId): { fetch(request: Request): Promise<Response> }
  }
  APP_ORIGIN?: string
  ADMIN_METRICS_SECRET?: string
}

export interface HandleWorkerFetchOptions {
  jwks?: JwkSet
  fetchImpl?: typeof fetch
  nowMs?: () => number
}

const REALTIME_PATH = '/.well-known/freebuff/realtime'
const ROOM_RE = /^(public-[1-8]|room-[A-Z0-9]{4,8}|world-[a-z0-9-]{2,24})$/
const FRAME_ANCESTORS_CSP = FREEBUFF_FRAME_ANCESTORS_CSP

const decoder = new TextDecoder()
const defaultSessionStore = createGameSessionStore({
  ttlMs: 30 * 86_400_000,
  guestPrefix: 'driver',
})

function withPlatformHeaders(response: Response, extra?: Record<string, string>): Response {
  const headers = new Headers(response.headers)
  // CRITICAL: Never send X-Frame-Options! Always send frame-ancestors CSP for Community embedding.
  headers.delete('X-Frame-Options')
  if (!headers.has('Content-Security-Policy')) {
    headers.set('Content-Security-Policy', FRAME_ANCESTORS_CSP)
  }
  if (extra) {
    for (const [k, v] of Object.entries(extra)) headers.set(k, v)
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  })
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'private, no-store',
      'Content-Security-Policy': FRAME_ANCESTORS_CSP,
    },
  })
}

/** False unless the secret is set and matches; compared as SHA-256 digests, in constant time. */
async function metricsSecretMatches(
  provided: string | null | undefined,
  secret: string | undefined,
): Promise<boolean> {
  if (!secret || !provided) return false
  const encoder = new TextEncoder()
  const [a, b] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(provided)),
    crypto.subtle.digest('SHA-256', encoder.encode(secret)),
  ])
  const x = new Uint8Array(a)
  const y = new Uint8Array(b)
  let diff = 0
  for (let i = 0; i < x.length; i++) diff |= x[i]! ^ y[i]!
  return diff === 0
}

export interface TokenClaims {
  sub: string
  handle: string
  displayName: string
  authenticated: boolean
  exp: number
}

async function readBoundedJson<T>(request: Request, maxBytes: number): Promise<T | null> {
  if (!request.body) return null
  const reader = request.body.getReader()
  let size = 0
  const chunks: Uint8Array[] = []
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > maxBytes) {
        await reader.cancel()
        return null
      }
      chunks.push(value)
    }
    const merged = new Uint8Array(size)
    let offset = 0
    for (const c of chunks) {
      merged.set(c, offset)
      offset += c.byteLength
    }
    return JSON.parse(decoder.decode(merged)) as T
  } catch {
    return null
  } finally {
    reader.releaseLock()
  }
}

const dbInitCache = new WeakMap<D1Database, Promise<void>>()

function initDb(db: D1Database): Promise<void> {
  let pending = dbInitCache.get(db)
  if (!pending) {
    pending = db
      .batch([
        db.prepare(
          'CREATE TABLE IF NOT EXISTS rooms (room_id TEXT PRIMARY KEY, track_id TEXT NOT NULL, mode TEXT NOT NULL, human_count INTEGER NOT NULL, bot_count INTEGER NOT NULL, host_name TEXT NOT NULL, updated_at INTEGER NOT NULL)',
        ),
        db.prepare(
          'CREATE TABLE IF NOT EXISTS leaderboard (id TEXT PRIMARY KEY, board TEXT NOT NULL, player_id TEXT NOT NULL, handle TEXT NOT NULL, display_name TEXT NOT NULL, constructor_id TEXT NOT NULL, score REAL NOT NULL, sort_order TEXT NOT NULL, meta_json TEXT NOT NULL, ghost_data TEXT, updated_at INTEGER NOT NULL)',
        ),
        db.prepare(
          'CREATE UNIQUE INDEX IF NOT EXISTS leaderboard_board_player ON leaderboard(board, player_id)',
        ),
        db.prepare(
          'CREATE INDEX IF NOT EXISTS leaderboard_board_score ON leaderboard(board, score)',
        ),
        db.prepare(
          'CREATE TABLE IF NOT EXISTS profiles (player_id TEXT PRIMARY KEY, data_json TEXT NOT NULL, updated_at INTEGER NOT NULL)',
        ),
        db.prepare(
          'CREATE TABLE IF NOT EXISTS score_rate (player_id TEXT PRIMARY KEY, window_start INTEGER NOT NULL, count INTEGER NOT NULL)',
        ),
        db.prepare(
          'CREATE TABLE IF NOT EXISTS guest_merges (guest_id TEXT PRIMARY KEY, account_id TEXT NOT NULL, merged_at INTEGER NOT NULL)',
        ),
        db.prepare(
          'CREATE TABLE IF NOT EXISTS feedback (id TEXT PRIMARY KEY, player_id TEXT NOT NULL, context TEXT NOT NULL, vote TEXT NOT NULL, tags_json TEXT NOT NULL, note TEXT NOT NULL, created_at INTEGER NOT NULL)',
        ),
        db.prepare(
          'CREATE TABLE IF NOT EXISTS telemetry_events (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, player_id TEXT NOT NULL, name TEXT NOT NULL, data_json TEXT NOT NULL, created_at INTEGER NOT NULL)',
        ),
        db.prepare(
          'CREATE TABLE IF NOT EXISTS bot_stats (id TEXT PRIMARY KEY, track_id TEXT NOT NULL, personality TEXT NOT NULL, finish_pos INTEGER NOT NULL, avg_lap_ms INTEGER NOT NULL, overtakes INTEGER NOT NULL, clean_laps INTEGER NOT NULL, podium INTEGER NOT NULL, dnf INTEGER NOT NULL, created_at INTEGER NOT NULL)',
        ),
      ])
      .then(() => undefined)
      .catch((err) => {
        dbInitCache.delete(db)
        throw err
      })
    dbInitCache.set(db, pending)
  }
  return pending
}

async function authenticateBearer(
  request: Request,
  env: WorkerEnv,
  expectedOrigin: string | null,
  options?: HandleWorkerFetchOptions,
): Promise<TokenClaims | null> {
  const user = await defaultSessionStore.authenticateRequest(
    request,
    expectedOrigin,
    env.DB,
    options
      ? {
          jwks: options.jwks,
          fetchImpl: options.fetchImpl,
          nowMs: options.nowMs?.(),
        }
      : undefined,
  )
  if (!user) return null
  return {
    sub: user.playerId,
    handle: user.handle,
    displayName: user.displayName,
    authenticated: user.authenticated,
    exp: (options?.nowMs?.() ?? Date.now()) + 30 * 86_400_000,
  }
}

interface ScoreSubmission {
  board?: unknown
  score?: unknown
  constructorId?: unknown
  meta?: unknown
  ghostData?: unknown
}

const SCORE_RATE_WINDOW_MS = 60_000
const SCORE_RATE_LIMIT = 12

/** Counts one score post against the player's per-minute budget; false when it is spent. */
async function takeScoreRateSlot(db: D1Database, playerId: string): Promise<boolean> {
  const now = Date.now()
  const row = await db
    .prepare('SELECT window_start, count FROM score_rate WHERE player_id = ?')
    .bind(playerId)
    .first<{ window_start: number; count: number }>()
  if (row && now - row.window_start < SCORE_RATE_WINDOW_MS) {
    if (row.count >= SCORE_RATE_LIMIT) return false
    await db.prepare('UPDATE score_rate SET count = count + 1 WHERE player_id = ?').bind(playerId).run()
    return true
  }
  await db
    .prepare(
      'INSERT INTO score_rate (player_id, window_start, count) VALUES (?, ?, 1) ON CONFLICT(player_id) DO UPDATE SET window_start = excluded.window_start, count = 1',
    )
    .bind(playerId, now)
    .run()
  return true
}

/** A ghost is kept only when it decodes and was driven on the board's circuit. */
function acceptGhost(spec: BoardSpec, raw: unknown): string | null {
  if (spec.metric !== 'lap' || typeof raw !== 'string' || raw.length > 12_000) return null
  const ghost = decodeGhostLap(raw)
  return ghost && ghost.trackId === spec.trackId ? raw : null
}

/** Writes a player's score when it beats their stored best on that board; true when it did. */
async function upsertBest(
  db: D1Database,
  spec: BoardSpec,
  row: {
    playerId: string
    handle: string
    score: number
    constructorId: string
    metaJson: string
    ghostData: string | null
    updatedAt: number
  },
): Promise<{ improved: boolean; best: number }> {
  const existing = await db
    .prepare('SELECT score FROM leaderboard WHERE board = ? AND player_id = ?')
    .bind(spec.key, row.playerId)
    .first<{ score: number }>()
  if (!isBetterScore(spec, row.score, existing?.score)) {
    return { improved: false, best: existing?.score ?? row.score }
  }
  await db
    .prepare(
      `INSERT INTO leaderboard (id, board, player_id, handle, display_name, constructor_id, score, sort_order, meta_json, ghost_data, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(board, player_id) DO UPDATE SET
         handle = excluded.handle,
         display_name = excluded.display_name,
         constructor_id = excluded.constructor_id,
         score = excluded.score,
         meta_json = excluded.meta_json,
         ghost_data = excluded.ghost_data,
         updated_at = excluded.updated_at`,
    )
    .bind(
      crypto.randomUUID(),
      spec.key,
      row.playerId,
      row.handle,
      row.handle,
      row.constructorId || 'apex',
      row.score,
      spec.sort,
      row.metaJson,
      row.ghostData,
      row.updatedAt,
    )
    .run()
  return { improved: true, best: row.score }
}

async function submitScore(
  db: D1Database | undefined,
  claims: TokenClaims,
  sub: ScoreSubmission,
): Promise<{ board: string; ok: boolean; improved?: boolean; best?: number; error?: string }> {
  const boardKey = typeof sub.board === 'string' ? sub.board.slice(0, 40) : ''
  const spec = getBoardSpec(boardKey)
  if (!spec) return { board: boardKey, ok: false, error: 'Unknown leaderboard.' }
  const score = checkBoardScore(spec, sub.score)
  if (score === null) return { board: spec.key, ok: false, error: 'Score outside plausible bounds.' }
  if (!db) return { board: spec.key, ok: true, improved: false, best: score }
  const meta = typeof sub.meta === 'object' && sub.meta !== null ? sub.meta : {}
  const res = await upsertBest(db, spec, {
    playerId: claims.sub,
    handle: claims.handle,
    score,
    constructorId:
      typeof sub.constructorId === 'string' ? sub.constructorId.replace(/[^a-z]/g, '').slice(0, 16) : '',
    metaJson: JSON.stringify(meta).slice(0, 1024),
    ghostData: acceptGhost(spec, sub.ghostData),
    updatedAt: Date.now(),
  })
  return { board: spec.key, ok: true, ...res }
}

/**
 * Carries a guest's saved progress and board bests over to the Freebuff account it signs in
 * with. Both profiles merge without loss (the guest copy is kept too); the guest's board rows
 * move to the account so one person shows once. A guest only ever merges into one account,
 * and only when it has something new since its last merge.
 */
export async function mergeGuestIntoAccount(
  db: D1Database,
  guestId: string,
  account: { playerId: string; handle: string },
): Promise<boolean> {
  if (!guestId.startsWith('guest:') || !account.playerId.startsWith('fb:')) return false
  const prior = await db
    .prepare('SELECT account_id, merged_at FROM guest_merges WHERE guest_id = ?')
    .bind(guestId)
    .first<{ account_id: string; merged_at: number }>()
  if (prior && prior.account_id !== account.playerId) return false

  const guestProfile = await db
    .prepare('SELECT data_json, updated_at FROM profiles WHERE player_id = ?')
    .bind(guestId)
    .first<{ data_json: string; updated_at: number }>()
  const guestRows = await db
    .prepare(
      'SELECT board, score, constructor_id, meta_json, ghost_data, updated_at FROM leaderboard WHERE player_id = ?',
    )
    .bind(guestId)
    .all<{ board: string; score: number; constructor_id: string; meta_json: string; ghost_data: string | null; updated_at: number }>()
  const rows = guestRows.results ?? []
  const profileIsNew = guestProfile && (!prior || guestProfile.updated_at > prior.merged_at)
  if (!profileIsNew && rows.length === 0) return false

  const now = Date.now()
  if (guestProfile && profileIsNew) {
    const accountProfile = await db
      .prepare('SELECT data_json FROM profiles WHERE player_id = ?')
      .bind(account.playerId)
      .first<{ data_json: string }>()
    const merged = mergeProfiles(
      accountProfile ? safeJsonParse(accountProfile.data_json) : null,
      safeJsonParse(guestProfile.data_json),
    )
    await db
      .prepare(
        'INSERT INTO profiles (player_id, data_json, updated_at) VALUES (?, ?, ?) ON CONFLICT(player_id) DO UPDATE SET data_json = excluded.data_json, updated_at = excluded.updated_at',
      )
      .bind(account.playerId, JSON.stringify(merged), now)
      .run()
  }
  for (const r of rows) {
    const spec = getBoardSpec(r.board)
    if (spec && checkBoardScore(spec, r.score) !== null) {
      await upsertBest(db, spec, {
        playerId: account.playerId,
        handle: account.handle,
        score: r.score,
        constructorId: r.constructor_id,
        metaJson: r.meta_json,
        ghostData: r.ghost_data,
        updatedAt: r.updated_at,
      })
    }
  }
  await db.prepare('DELETE FROM leaderboard WHERE player_id = ?').bind(guestId).run()
  await db
    .prepare(
      'INSERT INTO guest_merges (guest_id, account_id, merged_at) VALUES (?, ?, ?) ON CONFLICT(guest_id) DO UPDATE SET merged_at = excluded.merged_at',
    )
    .bind(guestId, account.playerId, now)
    .run()
  return true
}

interface BoardRow {
  player_id: string
  handle: string
  constructor_id: string
  score: number
  ghost_data: string | null
}

async function readBoard(
  db: D1Database,
  spec: BoardSpec,
  range: 'all' | 'week',
  limit: number,
  callerId: string | null,
) {
  const since = range === 'week' ? Date.now() - 7 * 86_400_000 : 0
  const dir = spec.sort === 'asc' ? 'ASC' : 'DESC'
  const better = spec.sort === 'asc' ? '<' : '>'
  const rows = await db
    .prepare(
      `SELECT player_id, handle, constructor_id, score, ghost_data FROM leaderboard WHERE board = ? AND updated_at >= ? ORDER BY score ${dir}, updated_at ASC LIMIT ?`,
    )
    .bind(spec.key, since, limit)
    .all<BoardRow>()
  const total = await db
    .prepare('SELECT COUNT(*) AS n FROM leaderboard WHERE board = ? AND updated_at >= ?')
    .bind(spec.key, since)
    .first<{ n: number }>()

  let prevScore: number | null = null
  let prevRank = 0
  const entries = (rows.results ?? []).map((r, i) => {
    // Competition ranking: equal scores share a rank.
    const rank = prevScore === r.score ? prevRank : i + 1
    prevScore = r.score
    prevRank = rank
    return {
      rank,
      handle: r.handle,
      constructorId: r.constructor_id,
      score: r.score,
      isMe: callerId !== null && r.player_id === callerId,
      // Only the leader's lap is raced as a ghost from the home screen.
      ghostData: spec.metric === 'lap' && rank === 1 ? r.ghost_data : null,
    }
  })

  let me: { rank: number; score: number } | null = null
  if (callerId) {
    const mine = await db
      .prepare('SELECT score FROM leaderboard WHERE board = ? AND player_id = ? AND updated_at >= ?')
      .bind(spec.key, callerId, since)
      .first<{ score: number }>()
    if (mine) {
      const ahead = await db
        .prepare(
          `SELECT COUNT(*) AS n FROM leaderboard WHERE board = ? AND updated_at >= ? AND score ${better} ?`,
        )
        .bind(spec.key, since, mine.score)
        .first<{ n: number }>()
      me = { rank: (ahead?.n ?? 0) + 1, score: mine.score }
    }
  }
  return { board: spec.key, range, entries, me, total: total?.n ?? 0 }
}

export async function handleWorkerFetch(
  request: Request,
  env: WorkerEnv,
  options?: HandleWorkerFetchOptions,
): Promise<Response> {
  const url = new URL(request.url)
  const path = url.pathname
  const origin = resolveExpectedOrigin(request, env)
  const verifyOverride = options
    ? {
        jwks: options.jwks,
        fetchImpl: options.fetchImpl,
        nowMs: options.nowMs?.(),
      }
    : undefined

  // 1. Health endpoint
  if (path === '/healthz') {
    return jsonResponse({
      ok: true,
      gameId: 'apex-gp',
      version: '1.0.0',
      realtime: !!env.REALTIME,
      db: !!env.DB,
    })
  }

  // 2. Loopback Realtime WebSocket proxy for seamless single-port local dev
  if (
    path === REALTIME_PATH &&
    isLoopbackRequest(request) &&
    env.REALTIME &&
    request.method === 'GET' &&
    request.headers.get('upgrade')?.toLowerCase() === 'websocket'
  ) {
    return env.REALTIME.get(env.REALTIME.idFromName('hub')).fetch(request)
  }

  // 3. API Routes (Bearer Token Auth — zero cookie reliance in cross-origin iframes!)
  if (path.startsWith('/api/')) {
    if (request.method !== 'GET' && !isSameOriginWrite(request, origin)) {
      return jsonResponse({ error: 'Cross-origin request refused.' }, 403)
    }
    if (env.DB) {
      await initDb(env.DB)
    }

    // POST /api/session — cryptographically verifies Bridge JWT or mints instant guest Bearer token
    if (path === '/api/session' && request.method === 'POST') {
      const body =
        (await readBoundedJson<{
          bridgeToken?: string
          guestToken?: string
          handle?: string
          displayName?: string
        }>(request, 4096)) ?? {}

      const bridgeToken = typeof body.bridgeToken === 'string' ? body.bridgeToken : undefined
      // A returning guest proves its old session, so it keeps the same player (and its saves and scores).
      const current = bridgeToken ? null : await authenticateBearer(request, env, origin, options)
      const issued = await defaultSessionStore.issueSession(
        {
          bridgeToken,
          handle: typeof body.handle === 'string' ? body.handle : undefined,
          displayName: typeof body.displayName === 'string' ? body.displayName : undefined,
          guestPlayerId: current && !current.authenticated ? current.sub : undefined,
        },
        origin,
        env.DB,
        verifyOverride,
      )
      if (!issued.ok) {
        return jsonResponse({ error: issued.error }, issued.status)
      }
      // Signing in on a browser that has played as a guest: that guest's progress joins the account.
      let mergedGuest = false
      if (issued.user.authenticated && env.DB && typeof body.guestToken === 'string') {
        const guest = await authenticateBearer(
          new Request(request.url, { headers: { Authorization: `Bearer ${body.guestToken.slice(0, 200)}` } }),
          env,
          origin,
          options,
        )
        if (guest && !guest.authenticated) {
          mergedGuest = await mergeGuestIntoAccount(env.DB, guest.sub, {
            playerId: issued.user.playerId,
            handle: issued.user.handle,
          })
        }
      }
      return jsonResponse({
        mergedGuest,
        playerId: issued.user.playerId,
        handle: issued.user.handle,
        displayName: issued.user.displayName,
        authenticated: issued.user.authenticated,
        token: issued.token,
      })
    }

    // GET /api/admin/metrics — non-PII summary for hourly optimization loop
    if (path === '/api/admin/metrics' && request.method === 'GET') {
      if (!(await metricsSecretMatches(request.headers.get('x-admin-secret'), env.ADMIN_METRICS_SECRET))) {
        return jsonResponse({ error: 'Unauthorized.' }, 401)
      }
      if (!env.DB) {
        return jsonResponse({
          ok: true,
          plays24h: 0,
          uniquePlayers24h: 0,
          feedbackSummary: [],
          botSummary: [],
        })
      }
      const since = Date.now() - 86_400_000
      const plays = await env.DB.prepare(
        "SELECT COUNT(*) AS cnt, COUNT(DISTINCT player_id) AS uniq FROM telemetry_events WHERE name = 'level_start' AND created_at > ?",
      )
        .bind(since)
        .first<{ cnt: number; uniq: number }>()
      const fb = await env.DB.prepare(
        'SELECT context, SUM(CASE WHEN vote = "up" THEN 1 ELSE 0 END) AS ups, SUM(CASE WHEN vote = "down" THEN 1 ELSE 0 END) AS downs FROM feedback WHERE created_at > ? GROUP BY context',
      )
        .bind(since)
        .all()
      const bots = await env.DB.prepare(
        'SELECT personality, COUNT(*) AS races, AVG(finish_pos) AS avg_pos, AVG(avg_lap_ms) AS avg_lap_ms, SUM(podium) AS podiums, SUM(dnf) AS dnfs FROM bot_stats WHERE created_at > ? GROUP BY personality',
      )
        .bind(since)
        .all()
      return jsonResponse({
        ok: true,
        plays24h: plays?.cnt ?? 0,
        uniquePlayers24h: plays?.uniq ?? 0,
        feedbackSummary: fb.results ?? [],
        botSummary: bots.results ?? [],
      })
    }

    // GET /api/rooms — active public lobbies
    if (path === '/api/rooms' && request.method === 'GET') {
      const active: Array<{
        roomId: string
        trackId: string
        mode: string
        humanCount: number
        botCount: number
        hostName: string
        updatedAt: number
      }> = []
      if (env.DB) {
        const rows = await env.DB.prepare(
          'SELECT room_id, track_id, mode, human_count, bot_count, host_name, updated_at FROM rooms WHERE updated_at > ? ORDER BY human_count DESC, updated_at DESC LIMIT 12',
        )
          .bind(Date.now() - 300_000)
          .all<{
            room_id: string
            track_id: string
            mode: string
            human_count: number
            bot_count: number
            host_name: string
            updated_at: number
          }>()
        for (const r of rows.results ?? []) {
          active.push({
            roomId: r.room_id,
            trackId: r.track_id,
            mode: r.mode,
            humanCount: r.human_count,
            botCount: r.bot_count,
            hostName: r.host_name,
            updatedAt: r.updated_at,
          })
        }
      }
      return jsonResponse({ rooms: active })
    }

    // GET /api/leaderboard — real player bests only (one row per player), plus the caller's own rank
    if (path === '/api/leaderboard' && request.method === 'GET') {
      const spec = getBoardSpec((url.searchParams.get('board') ?? '').slice(0, 40))
      if (!spec) return jsonResponse({ error: 'Unknown leaderboard.' }, 400)
      const range = url.searchParams.get('range') === 'week' ? 'week' : 'all'
      const limit = Math.max(1, Math.min(50, Number(url.searchParams.get('limit')) || 10))
      const caller = await authenticateBearer(request, env, origin, options)
      if (!env.DB) {
        return jsonResponse({ board: spec.key, range, entries: [], me: null, total: 0 })
      }
      return jsonResponse(await readBoard(env.DB, spec, range, limit, caller?.sub ?? null))
    }

    // All remaining /api/* routes require valid Authorization: Bearer <token>!
    const claims = await authenticateBearer(request, env, origin, options)
    if (!claims) {
      return jsonResponse({ error: 'Valid Authorization Bearer token required.' }, 401)
    }

    // POST /api/realtime/ticket
    if (path === '/api/realtime/ticket' && request.method === 'POST') {
      if (!env.REALTIME) {
        return jsonResponse({ error: 'Realtime is not enabled on this deployment.' }, 503)
      }
      const body = await readBoundedJson<{
        room?: string
        trackId?: string
        mode?: string
      }>(request, 1024)
      if (!body || typeof body.room !== 'string' || !ROOM_RE.test(body.room)) {
        return jsonResponse({ error: 'Invalid room name.' }, 400)
      }
      const rtRes = await env.REALTIME.get(env.REALTIME.idFromName('hub')).fetch(
        new Request('https://realtime/ticket', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            room: body.room,
            userId: claims.sub,
            origin,
            publish: true,
            presence: true,
          }),
        }),
      )
      if (!rtRes.ok) {
        return jsonResponse(
          { error: 'Realtime is unavailable. Try again shortly.' },
          rtRes.status === 429 ? 429 : 503,
        )
      }
      const result = (await rtRes.json()) as { websocketUrl: string }
      if (isLoopbackRequest(request) && origin) {
        const sock = new URL(result.websocketUrl)
        const appUrl = new URL(origin)
        sock.protocol = appUrl.protocol === 'https:' ? 'wss:' : 'ws:'
        sock.host = appUrl.host
        result.websocketUrl = sock.href
      }
      // Record heartbeat for public rooms
      if (env.DB && body.room.startsWith('public-')) {
        const trackId =
          typeof body.trackId === 'string' && body.trackId in TRACK_DEF_MAP
            ? body.trackId
            : 'monaco'
        await env.DB.prepare(
          'INSERT INTO rooms (room_id, track_id, mode, human_count, bot_count, host_name, updated_at) VALUES (?, ?, ?, 1, 9, ?, ?) ON CONFLICT(room_id) DO UPDATE SET track_id = excluded.track_id, updated_at = excluded.updated_at',
        )
          .bind(body.room, trackId, body.mode === 'campaign' ? 'campaign' : 'quick', claims.handle, Date.now())
          .run()
      }
      return jsonResponse(result)
    }

    // POST /api/leaderboard — one score or a batch ({ scores: [...] }) from the end of a run.
    // Each must fit its board's bounds; a player's row only ever improves; 12 posts a minute.
    if (path === '/api/leaderboard' && request.method === 'POST') {
      const body = await readBoundedJson<ScoreSubmission & { scores?: ScoreSubmission[] }>(
        request,
        64_000,
      )
      const submissions = Array.isArray(body?.scores) ? body.scores.slice(0, 20) : body ? [body] : []
      if (submissions.length === 0) {
        return jsonResponse({ error: 'Invalid score payload.' }, 400)
      }
      if (env.DB && !(await takeScoreRateSlot(env.DB, claims.sub))) {
        return jsonResponse({ error: 'Too many scores. Try again in a minute.' }, 429)
      }
      const results: Array<{ board: string; ok: boolean; improved?: boolean; best?: number; error?: string }> = []
      for (const sub of submissions) {
        results.push(await submitScore(env.DB, claims, sub))
      }
      if (submissions.length === 1 && !results[0]!.ok) {
        return jsonResponse({ error: results[0]!.error, results }, 400)
      }
      return jsonResponse({ ok: true, results })
    }

    // GET / POST /api/profile
    if (path === '/api/profile') {
      if (request.method === 'GET') {
        if (!env.DB) return jsonResponse({ profile: null })
        const row = await env.DB.prepare('SELECT data_json FROM profiles WHERE player_id = ?')
          .bind(claims.sub)
          .first<{ data_json: string }>()
        return jsonResponse({ profile: row ? safeJsonParse(row.data_json) : null })
      }
      if (request.method === 'POST') {
        // Personal ghost laps ride along (a few KiB per circuit), hence the larger cap.
        const body = await readBoundedJson<{ profile?: Record<string, unknown> }>(request, 200_000)
        if (!body?.profile || typeof body.profile !== 'object' || Array.isArray(body.profile)) {
          return jsonResponse({ error: 'Invalid profile payload.' }, 400)
        }
        if (env.DB) {
          // Merge with what is stored so a stale tab or second device never erases progress.
          const row = await env.DB.prepare('SELECT data_json FROM profiles WHERE player_id = ?')
            .bind(claims.sub)
            .first<{ data_json: string }>()
          const merged = mergeProfiles(row ? safeJsonParse(row.data_json) : null, body.profile)
          await env.DB.prepare(
            'INSERT INTO profiles (player_id, data_json, updated_at) VALUES (?, ?, ?) ON CONFLICT(player_id) DO UPDATE SET data_json = excluded.data_json, updated_at = excluded.updated_at',
          )
            .bind(claims.sub, JSON.stringify(merged), Date.now())
            .run()
        }
        return jsonResponse({ ok: true })
      }
    }

    // POST /api/feedback
    if (path === '/api/feedback' && request.method === 'POST') {
      const body = await readBoundedJson<{
        context?: string
        vote?: string
        tags?: string[]
        note?: string
      }>(request, 2048)
      if (!body || typeof body.context !== 'string' || (body.vote !== 'up' && body.vote !== 'down')) {
        return jsonResponse({ error: 'Invalid feedback.' }, 400)
      }
      const tags = Array.isArray(body.tags)
        ? body.tags.filter((t): t is string => typeof t === 'string').slice(0, 8)
        : []
      const note = typeof body.note === 'string' ? body.note.trim().slice(0, 240) : ''
      if (env.DB) {
        await env.DB.prepare(
          'INSERT INTO feedback (id, player_id, context, vote, tags_json, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        )
          .bind(
            crypto.randomUUID(),
            claims.sub,
            body.context.slice(0, 64),
            body.vote,
            JSON.stringify(tags),
            note,
            Date.now(),
          )
          .run()
      }
      return jsonResponse({ ok: true })
    }

    // POST /api/telemetry
    if (path === '/api/telemetry' && request.method === 'POST') {
      const body = await readBoundedJson<{
        sessionId?: string
        events?: Array<{ name: string; at: number; data: Record<string, unknown> }>
        botKpis?: Array<{
          trackId?: string
          personality: string
          finishPos: number
          avgLapMs: number
          overtakes: number
          cleanLaps: number
          podium: boolean
          dnf: boolean
        }>
      }>(request, 16_384)
      if (!body) return jsonResponse({ error: 'Invalid telemetry payload.' }, 400)
      if (env.DB) {
        const stmts: D1PreparedStatement[] = []
        const now = Date.now()
        const sessionId = String(body.sessionId ?? 's').slice(0, 64)
        for (const ev of (body.events ?? []).slice(0, 25)) {
          if (typeof ev.name !== 'string') continue
          stmts.push(
            env.DB.prepare(
              'INSERT INTO telemetry_events (id, session_id, player_id, name, data_json, created_at) VALUES (?, ?, ?, ?, ?, ?)',
            ).bind(
              crypto.randomUUID(),
              sessionId,
              claims.sub,
              ev.name.slice(0, 32),
              JSON.stringify(ev.data ?? {}).slice(0, 1024),
              now,
            ),
          )
        }
        for (const b of (body.botKpis ?? []).slice(0, 12)) {
          stmts.push(
            env.DB.prepare(
              'INSERT INTO bot_stats (id, track_id, personality, finish_pos, avg_lap_ms, overtakes, clean_laps, podium, dnf, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
            ).bind(
              crypto.randomUUID(),
              String(b.trackId ?? 'monaco').slice(0, 24),
              String(b.personality ?? 'metronome').slice(0, 24),
              Number(b.finishPos) || 10,
              Number(b.avgLapMs) || 30000,
              Number(b.overtakes) || 0,
              Number(b.cleanLaps) || 0,
              b.podium ? 1 : 0,
              b.dnf ? 1 : 0,
              now,
            ),
          )
        }
        if (stmts.length > 0) await env.DB.batch(stmts)
      }
      return jsonResponse({ ok: true })
    }

    return jsonResponse({ error: 'Not found.' }, 404)
  }

  // 4. Static SPA assets with mandatory iframe embedding CSP (and NO X-Frame-Options!)
  if (env.ASSETS) {
    const res = await env.ASSETS.fetch(request)
    return withPlatformHeaders(res)
  }

  return jsonResponse({ error: 'Assets binding unavailable.' }, 404)
}

function safeJsonParse(raw: string): Record<string, unknown> {
  try {
    return JSON.parse(raw) as Record<string, unknown>
  } catch {
    return {}
  }
}

export default {
  fetch(request: Request, env: WorkerEnv): Promise<Response> {
    return handleWorkerFetch(request, env)
  },
}
