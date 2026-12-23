import { describe, expect, test } from 'bun:test'
import { getBoardSpec, minLapMs, RACE_BOARD_LAPS } from '../src/game/boards'
import { buildReferenceGhost, encodeGhostLap } from '../src/game/ghost'
import { normalizeProfile } from '../src/game/profile'
import { mergeProfiles } from '../src/game/profile-merge'
import { getCompiledTrack, TRACK_ORDER } from '../src/game/tracks'
import { handleWorkerFetch, type HandleWorkerFetchOptions, type WorkerEnv } from '../src/worker/index'
import { createBridgeSigner, createTestEnv } from './test-env'

const BASE = 'http://127.0.0.1:5191'

async function api(
  env: WorkerEnv,
  path: string,
  init: RequestInit & { token?: string } = {},
  opts?: HandleWorkerFetchOptions,
) {
  const headers = new Headers(init.headers)
  headers.set('Origin', BASE)
  if (init.body) headers.set('Content-Type', 'application/json')
  if (init.token) headers.set('Authorization', `Bearer ${init.token}`)
  const res = await handleWorkerFetch(new Request(`${BASE}${path}`, { ...init, headers }), env, opts)
  return { status: res.status, body: (await res.json()) as any }
}

async function guest(env: WorkerEnv, handle: string, displayName = handle) {
  const res = await api(env, '/api/session', {
    method: 'POST',
    body: JSON.stringify({ handle, displayName }),
  })
  expect(res.status).toBe(200)
  return res.body as { token: string; playerId: string; handle: string }
}

function post(env: WorkerEnv, token: string, body: unknown) {
  return api(env, '/api/leaderboard', { method: 'POST', token, body: JSON.stringify(body) })
}

function board(env: WorkerEnv, key: string, token?: string, limit = 10) {
  return api(env, `/api/leaderboard?board=${key}&limit=${limit}`, { token })
}

describe('leaderboards', () => {
  test('a fresh game has empty boards and no listed rooms: nothing is invented', async () => {
    const env = createTestEnv()
    const keys = ['season', 'wins', ...TRACK_ORDER.flatMap((t) => [`lap-${t}-v2`, `race-${t}-v2`])]
    for (const key of keys) {
      const res = await board(env, key)
      expect(res.status).toBe(200)
      expect(res.body.entries).toEqual([])
      expect(res.body.total).toBe(0)
      expect(res.body.me).toBeNull()
    }
    const rooms = await api(env, '/api/rooms')
    expect(rooms.body.rooms).toEqual([])
  })

  test('unknown boards are refused', async () => {
    const env = createTestEnv()
    const me = await guest(env, 'racer_one')
    expect((await board(env, 'championship')).status).toBe(400)
    expect((await board(env, 'lap-atlantis')).status).toBe(400)
    expect((await post(env, me.token, { board: 'championship', score: 100 })).status).toBe(400)
  })

  test('each metric has its own bounds', async () => {
    const env = createTestEnv()
    const me = await guest(env, 'bounds_check')
    const lapMin = minLapMs('monaco')
    const cases: Array<[string, number, boolean]> = [
      ['lap-monaco-v2', lapMin - 1, false],
      ['lap-monaco-v2', lapMin, true],
      ['lap-monaco-v2', 30_500.5, false], // whole milliseconds only
      ['lap-monaco-v2', 10 * 60_000 + 1, false],
      ['race-monaco-v2', lapMin * RACE_BOARD_LAPS - 1, false],
      ['race-monaco-v2', 95_000, true],
      ['season', 0, false],
      ['season', 25 * TRACK_ORDER.length + 1, false],
      ['season', 25 * TRACK_ORDER.length, true],
      ['wins', -3, false],
      ['wins', 12, true],
    ]
    const res = await post(env, me.token, {
      scores: cases.map(([b, score]) => ({ board: b, score, constructorId: 'apex' })),
    })
    expect(res.status).toBe(200)
    expect(res.body.results.map((r: { ok: boolean }) => r.ok)).toEqual(cases.map((c) => c[2]))

    const single = await post(env, me.token, { board: 'lap-tokyo-v2', score: 1000 })
    expect(single.status).toBe(400)
  })

  test('keeps one row per player at their best, in the right direction per board', async () => {
    const env = createTestEnv()
    const me = await guest(env, 'steady_eddie')
    for (const score of [31_000, 32_000, 29_500, 30_000]) {
      await post(env, me.token, { board: 'lap-milan-v2', score })
    }
    for (const score of [40, 25, 52, 10]) {
      await post(env, me.token, { board: 'season', score })
    }
    const laps = await board(env, 'lap-milan-v2', me.token)
    expect(laps.body.entries).toHaveLength(1)
    expect(laps.body.entries[0].score).toBe(29_500)
    expect(laps.body.me).toEqual({ rank: 1, score: 29_500 })
    const season = await board(env, 'season', me.token)
    expect(season.body.entries).toHaveLength(1)
    expect(season.body.entries[0].score).toBe(52)
  })

  test('ranks players, marks the caller, and finds the caller outside the top rows', async () => {
    const env = createTestEnv()
    const players = []
    for (let i = 0; i < 12; i++) {
      const p = await guest(env, `driver_${i}`)
      await post(env, p.token, { board: 'race-vegas-v2', score: 100_000 + i * 1000 })
      players.push(p)
    }
    // A tie with the leader shares rank 1.
    const tied = await guest(env, 'tie_breaker')
    await post(env, tied.token, { board: 'race-vegas-v2', score: 100_000 })

    const last = players[11]!
    const res = await board(env, 'race-vegas-v2', last.token)
    expect(res.body.total).toBe(13)
    expect(res.body.entries).toHaveLength(10)
    expect(res.body.entries.slice(0, 3).map((e: { rank: number }) => e.rank)).toEqual([1, 1, 3])
    expect(res.body.entries.some((e: { isMe: boolean }) => e.isMe)).toBe(false)
    expect(res.body.me).toEqual({ rank: 13, score: 111_000 })

    const first = await board(env, 'race-vegas-v2', players[0]!.token)
    expect(first.body.entries[0].isMe || first.body.entries[1].isMe).toBe(true)
  })

  test('shows handles only, never display names or player ids', async () => {
    const env = createTestEnv()
    const me = await guest(env, 'quiet.racer', 'Jane Doe jane@example.com')
    await post(env, me.token, { board: 'wins', score: 3 })
    const res = await board(env, 'wins')
    const entry = res.body.entries[0]
    expect(entry.handle).toBe('quiet.racer')
    expect(JSON.stringify(res.body)).not.toContain('jane@example.com')
    expect(entry.playerId).toBeUndefined()
    expect(entry.displayName).toBeUndefined()
  })

  test('keeps a ghost only when it was driven on that circuit, and only on the leader', async () => {
    const env = createTestEnv()
    const me = await guest(env, 'ghost_maker')
    const monacoGhost = encodeGhostLap(buildReferenceGhost(getCompiledTrack('monaco'), 'ghost_maker'))
    await post(env, me.token, { board: 'lap-tokyo-v2', score: 31_000, ghostData: monacoGhost })
    await post(env, me.token, { board: 'lap-monaco-v2', score: 27_000, ghostData: monacoGhost })
    expect((await board(env, 'lap-tokyo-v2')).body.entries[0].ghostData).toBeNull()
    expect((await board(env, 'lap-monaco-v2')).body.entries[0].ghostData).toBe(monacoGhost)
  })

  test('limits score posts to 12 a minute per player', async () => {
    const env = createTestEnv()
    const me = await guest(env, 'spammer')
    for (let i = 0; i < 12; i++) {
      expect((await post(env, me.token, { board: 'wins', score: i + 1 })).status).toBe(200)
    }
    expect((await post(env, me.token, { board: 'wins', score: 99 })).status).toBe(429)
    const other = await guest(env, 'patient')
    expect((await post(env, other.token, { board: 'wins', score: 1 })).status).toBe(200)
  })

  test('board specs cover every circuit for lap and race', () => {
    for (const t of TRACK_ORDER) {
      expect(getBoardSpec(`lap-${t}-v2`)?.sort).toBe('asc')
      expect(getBoardSpec(`race-${t}-v2`)?.min).toBe(minLapMs(t) * RACE_BOARD_LAPS)
      // The first-layout boards stay valid for old clients, with their own bounds.
      expect(getBoardSpec(`lap-${t}`)?.metric).toBe('lap')
    }
    expect(getBoardSpec('season')?.sort).toBe('desc')
    expect(getBoardSpec('wins')?.sort).toBe('desc')
  })
})

describe('sessions and saved progress', () => {
  test('a returning guest keeps the same player id, so saves and scores follow them', async () => {
    const env = createTestEnv()
    const first = await guest(env, 'loyal_driver')
    await api(env, '/api/profile', {
      method: 'POST',
      token: first.token,
      body: JSON.stringify({ profile: { xp: 300, credits: 777 } }),
    })
    // Page reload: the client sends its stored token (and a renamed handle).
    const renewed = await api(env, '/api/session', {
      method: 'POST',
      token: first.token,
      body: JSON.stringify({ handle: 'loyal_renamed', displayName: 'loyal_renamed' }),
    })
    expect(renewed.status).toBe(200)
    expect(renewed.body.playerId).toBe(first.playerId)
    expect(renewed.body.handle).toBe('loyal_renamed')
    const prof = await api(env, '/api/profile', { token: renewed.body.token })
    expect(prof.body.profile.credits).toBe(777)

    // No token (new browser) is a new guest.
    const stranger = await guest(env, 'loyal_driver')
    expect(stranger.playerId).not.toBe(first.playerId)
  })

  test('profile saves round-trip, merge with what is stored, and fit personal ghosts', async () => {
    const env = createTestEnv()
    const me = await guest(env, 'saver')
    // A slow 90 s lap per circuit: the ghost sizes a new player really saves.
    const ghosts = Object.fromEntries(
      TRACK_ORDER.map((t) => {
        const ref = buildReferenceGhost(getCompiledTrack(t), 'saver')
        const samples = Array.from({ length: 720 }, (_, i) => ({
          ...ref.samples[i % ref.samples.length]!,
          tMs: i * 125,
        }))
        return [t, encodeGhostLap({ ...ref, lapMs: 90_000, samples })]
      }),
    )
    const current = {
      circuitLayout: 2,
      xp: 900,
      savedAt: 2_000,
      credits: 140,
      wins: 4,
      unlockedConstructors: ['apex', 'silver'],
      selectedConstructor: 'silver',
      upgrades: { power: 3, aero: 1 },
      bestLaps: { monaco: 30_100, tokyo: 33_000 },
      bestRaces: { monaco: 95_000 },
      personalGhosts: ghosts,
      bestSeasonPoints: 60,
    }
    expect(JSON.stringify(current).length).toBeGreaterThan(32_000)
    const saved = await api(env, '/api/profile', {
      method: 'POST',
      token: me.token,
      body: JSON.stringify({ profile: current }),
    })
    expect(saved.status).toBe(200)

    // A stale tab (less XP, older) saves later: nothing it lacks is lost, its better lap is kept.
    const stale = {
      circuitLayout: 2,
      xp: 400,
      savedAt: 1_000,
      credits: 900,
      wins: 2,
      unlockedConstructors: ['apex', 'rosso'],
      selectedConstructor: 'rosso',
      upgrades: { power: 1, brakes: 2 },
      bestLaps: { monaco: 29_000 },
      bestRaces: { monaco: 99_000, venice: 101_000 },
      bestSeasonPoints: 30,
    }
    await api(env, '/api/profile', { method: 'POST', token: me.token, body: JSON.stringify({ profile: stale }) })
    const got = (await api(env, '/api/profile', { token: me.token })).body.profile
    expect(got.xp).toBe(900)
    expect(got.credits).toBe(140)
    expect(got.wins).toBe(4)
    expect(got.selectedConstructor).toBe('silver')
    expect([...got.unlockedConstructors].sort()).toEqual(['apex', 'rosso', 'silver'])
    expect(got.upgrades).toEqual({ power: 3, aero: 1, brakes: 2 })
    expect(got.bestLaps).toEqual({ monaco: 29_000, tokyo: 33_000 })
    expect(got.bestRaces).toEqual({ monaco: 95_000, venice: 101_000 })
    expect(got.bestSeasonPoints).toBe(60)
    expect(got.personalGhosts.tokyo).toBe(ghosts.tokyo)

    // Spending credits (same XP, newer save) is kept.
    await api(env, '/api/profile', {
      method: 'POST',
      token: me.token,
      body: JSON.stringify({ profile: { ...got, credits: 15, savedAt: 3_000 } }),
    })
    expect((await api(env, '/api/profile', { token: me.token })).body.profile.credits).toBe(15)
  })

  test('mergeProfiles treats missing or junk input safely', () => {
    expect(mergeProfiles(null, null)).toBeNull()
    expect(mergeProfiles({ xp: 5, circuitLayout: 2 }, 'nope')).toEqual({ xp: 5, circuitLayout: 2 })
    const merged = mergeProfiles(
      { circuitLayout: 2, xp: 10, bestLaps: { monaco: 'fast' }, unlockedConstructors: 'apex' },
      { circuitLayout: 2, xp: 3, bestLaps: { monaco: 31_000 }, unlockedConstructors: ['apex'] },
    )!
    expect(merged.bestLaps).toEqual({ monaco: 31_000 })
    expect(merged.unlockedConstructors).toEqual(['apex'])
  })

  test('a save from the first circuit layouts keeps its bests aside, off the new boards', async () => {
    const env = createTestEnv()
    const me = await guest(env, 'old_timer')
    const ghost = encodeGhostLap(buildReferenceGhost(getCompiledTrack('monaco'), 'old_timer'))
    const old = {
      xp: 2_000,
      savedAt: 5,
      credits: 700,
      wins: 9,
      unlockedConstructors: ['apex', 'bull'],
      bestLaps: { monaco: 29_000, tokyo: 31_500 },
      bestRaces: { monaco: 90_000 },
      personalGhosts: { monaco: ghost },
    }
    await api(env, '/api/profile', { method: 'POST', token: me.token, body: JSON.stringify({ profile: old }) })
    const got = (await api(env, '/api/profile', { token: me.token })).body.profile
    // Progress is untouched; the old circuit bests move aside and their ghosts go.
    expect(got.xp).toBe(2_000)
    expect(got.wins).toBe(9)
    expect(got.credits).toBe(700)
    expect(got.circuitLayout).toBe(2)
    expect(got.bestLaps).toEqual({})
    expect(got.bestRaces).toEqual({})
    expect(got.personalGhosts).toEqual({})
    expect(got.legacyBestLaps).toEqual({ monaco: 29_000, tokyo: 31_500 })
    expect(got.legacyBestRaces).toEqual({ monaco: 90_000 })

    // A new-layout best saved afterwards sits beside the old one, and an old tab saving again
    // cannot put old-layout laps back.
    await api(env, '/api/profile', {
      method: 'POST',
      token: me.token,
      body: JSON.stringify({ profile: { ...got, bestLaps: { monaco: 37_500 }, savedAt: 10 } }),
    })
    await api(env, '/api/profile', { method: 'POST', token: me.token, body: JSON.stringify({ profile: old }) })
    const after = (await api(env, '/api/profile', { token: me.token })).body.profile
    expect(after.bestLaps).toEqual({ monaco: 37_500 })
    expect(after.legacyBestLaps).toEqual({ monaco: 29_000, tokyo: 31_500 })

    // Loading it in the game normalises the same way.
    const local = normalizeProfile(old)
    expect(local.bestLaps).toEqual({})
    expect(local.legacyBestLaps).toEqual({ monaco: 29_000, tokyo: 31_500 })
  })
})

describe('Freebuff accounts', () => {
  async function signIn(
    env: WorkerEnv,
    signer: Awaited<ReturnType<typeof createBridgeSigner>>,
    who: { sub: string; handle: string; name: string },
    guestToken?: string,
  ) {
    const bridgeToken = await signer.sign({ aud: BASE, ...who })
    const res = await api(
      env,
      '/api/session',
      { method: 'POST', body: JSON.stringify({ bridgeToken, guestToken }) },
      { jwks: signer.jwks },
    )
    expect(res.status).toBe(200)
    return res.body as { token: string; playerId: string; handle: string; authenticated: boolean; mergedGuest: boolean }
  }

  test('a bridged Freebuff player gets their own profile and boards under their Freebuff name', async () => {
    const env = createTestEnv()
    const signer = await createBridgeSigner()
    const me = await signIn(env, signer, { sub: 'pairwise_abc', handle: 'vic', name: 'Victor C' })
    expect(me.authenticated).toBe(true)
    expect(me.playerId).toBe('fb:pairwise_abc')
    expect(me.handle).toBe('vic')
    await api(env, '/api/profile', { method: 'POST', token: me.token, body: JSON.stringify({ profile: { xp: 50, credits: 410 } }) })
    await post(env, me.token, { board: 'lap-singapore-v2', score: 33_100 })
    const prof = await api(env, '/api/profile', { token: me.token })
    expect(prof.body.profile.credits).toBe(410)
    const lb = await board(env, 'lap-singapore-v2', me.token)
    expect(lb.body.entries).toHaveLength(1)
    expect(lb.body.entries[0]).toMatchObject({ handle: 'vic', isMe: true, score: 33_100 })

    // Signing in again (a new page load) is the same player.
    const again = await signIn(env, signer, { sub: 'pairwise_abc', handle: 'vic', name: 'Victor C' })
    expect(again.playerId).toBe(me.playerId)
    expect((await api(env, '/api/profile', { token: again.token })).body.profile.credits).toBe(410)
  })

  test("a guest's progress and bests carry over to the account on sign-in, once, without loss", async () => {
    const env = createTestEnv()
    const signer = await createBridgeSigner()
    const account = { sub: 'pairwise_merge', handle: 'speedy', name: 'Speedy' }

    // The account already has some progress of its own.
    const first = await signIn(env, signer, account)
    await api(env, '/api/profile', {
      method: 'POST',
      token: first.token,
      body: JSON.stringify({
        profile: { circuitLayout: 2, xp: 500, credits: 60, savedAt: 5, unlockedConstructors: ['apex', 'silver'], bestLaps: { monaco: 31_000 }, wins: 2 },
      }),
    })
    await post(env, first.token, { scores: [{ board: 'lap-monaco-v2', score: 31_000 }, { board: 'wins', score: 2 }] })

    // On another visit they play signed out as a guest.
    const g = await guest(env, 'driver_7777')
    await api(env, '/api/profile', {
      method: 'POST',
      token: g.token,
      body: JSON.stringify({
        profile: { circuitLayout: 2, xp: 300, credits: 900, savedAt: 9, unlockedConstructors: ['apex', 'rosso'], bestLaps: { monaco: 29_500, tokyo: 33_000 }, wins: 5 },
      }),
    })
    await post(env, g.token, { scores: [{ board: 'lap-monaco-v2', score: 29_500 }, { board: 'lap-tokyo-v2', score: 33_000 }, { board: 'wins', score: 5 }] })

    // Then sign in on that browser: the stored guest token rides along.
    const signed = await signIn(env, signer, account, g.token)
    expect(signed.mergedGuest).toBe(true)
    const prof = (await api(env, '/api/profile', { token: signed.token })).body.profile
    expect(prof.xp).toBe(500)
    expect(prof.credits).toBe(60)
    expect([...prof.unlockedConstructors].sort()).toEqual(['apex', 'rosso', 'silver'])
    expect(prof.bestLaps).toEqual({ monaco: 29_500, tokyo: 33_000 })
    expect(prof.wins).toBe(5)

    // Boards: one row per person, under the Freebuff handle, at the better score.
    for (const [key, score] of [['lap-monaco-v2', 29_500], ['lap-tokyo-v2', 33_000], ['wins', 5]] as const) {
      const lb = await board(env, key, signed.token)
      expect(lb.body.entries).toHaveLength(1)
      expect(lb.body.entries[0]).toMatchObject({ handle: 'speedy', score, isMe: true })
    }
    // The guest's own copy of its progress is untouched.
    expect((await api(env, '/api/profile', { token: g.token })).body.profile.credits).toBe(900)

    // Once: signing in again with nothing new changes nothing; another account can't take that guest.
    expect((await signIn(env, signer, account, g.token)).mergedGuest).toBe(false)
    const other = await signIn(env, signer, { sub: 'pairwise_other', handle: 'other', name: 'Other' }, g.token)
    expect(other.mergedGuest).toBe(false)
    expect((await api(env, '/api/profile', { token: other.token })).body.profile).toBeNull()
  })
})
