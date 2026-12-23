import { describe, expect, test } from 'bun:test'
import { buildReferenceGhost, encodeGhostLap } from '../src/game/ghost'
import { getCompiledTrack } from '../src/game/tracks'
import { handleWorkerFetch, type WorkerEnv } from '../src/worker/index'
import { createTestEnv } from './test-env'
import {
  FREEBUFF_GAME_TOKEN_ISSUER,
  FREEBUFF_GAME_TOKEN_TYP,
  type PublicRsaJwk,
} from '../src/worker/verify-game-token'

describe('Formula 1 Simulator Cloudflare Worker API & Platform Security Invariants', () => {
  test('never sends X-Frame-Options and always emits Community frame-ancestors CSP', async () => {
    const env = createTestEnv()
    const htmlRes = await handleWorkerFetch(new Request('http://127.0.0.1:5191/'), env)
    expect(htmlRes.status).toBe(200)
    expect(htmlRes.headers.get('X-Frame-Options')).toBeNull()
    const csp = htmlRes.headers.get('Content-Security-Policy') ?? ''
    expect(csp).toContain('frame-ancestors')
    expect(csp).toContain('https://freebuff.com')
    expect(csp).toContain('https://*.freebuff.com')

    const healthRes = await handleWorkerFetch(new Request('http://127.0.0.1:5191/healthz'), env)
    expect(healthRes.status).toBe(200)
    expect(healthRes.headers.get('X-Frame-Options')).toBeNull()
    const health = (await healthRes.json()) as { ok: boolean; gameId: string; realtime: boolean; db: boolean }
    expect(health.ok).toBe(true)
    expect(health.gameId).toBe('apex-gp')
    expect(health.realtime).toBe(true)
    expect(health.db).toBe(true)
  })

  test('enforces Bearer token auth (no cookies) across protected endpoints, ghosts, feedback & metrics', async () => {
    const env = createTestEnv()
    const base = 'http://127.0.0.1:5191'

    // Unauthenticated call to protected route fails 401
    const unauth = await handleWorkerFetch(
      new Request(`${base}/api/realtime/ticket`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: base },
        body: JSON.stringify({ room: 'public-1' }),
      }),
      env,
    )
    expect(unauth.status).toBe(401)

    // Obtain guest Bearer token from POST /api/session
    const sessRes = await handleWorkerFetch(
      new Request(`${base}/api/session`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: base },
        body: JSON.stringify({ handle: 'victor_gp', displayName: 'Victor GP' }),
      }),
      env,
    )
    expect(sessRes.status).toBe(200)
    expect(sessRes.headers.get('Set-Cookie')).toBeNull()
    const sess = (await sessRes.json()) as {
      token: string
      playerId: string
      handle: string
      authenticated: boolean
    }
    expect(sess.token.startsWith('fbs_')).toBe(true)
    expect(sess.playerId.startsWith('guest:')).toBe(true)
    expect(sess.authenticated).toBe(false)
    const authHeaders = {
      'Content-Type': 'application/json',
      Origin: base,
      Authorization: `Bearer ${sess.token}`,
    }

    // Reject invalid room name, accept valid friend room & rewrite loopback WS URL!
    const badRoom = await handleWorkerFetch(
      new Request(`${base}/api/realtime/ticket`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ room: '../evil' }),
      }),
      env,
    )
    expect(badRoom.status).toBe(400)

    const okTicket = await handleWorkerFetch(
      new Request(`${base}/api/realtime/ticket`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ room: 'room-K7M2', trackId: 'monaco' }),
      }),
      env,
    )
    expect(okTicket.status).toBe(200)
    const ticketData = (await okTicket.json()) as { websocketUrl: string }
    expect(ticketData.websocketUrl.startsWith('ws://127.0.0.1:5191/')).toBe(true)

    // Submit hotlap with compact Ghost Lap to D1 leaderboard & retrieve as #1!
    const ghostRaw = encodeGhostLap(buildReferenceGhost(getCompiledTrack('monaco'), 'Victor GP'))
    const lbPost = await handleWorkerFetch(
      new Request(`${base}/api/leaderboard`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          board: 'lap-monaco-v2',
          score: 24_800,
          sortOrder: 'asc',
          constructorId: 'bull',
          ghostData: ghostRaw,
        }),
      }),
      env,
    )
    expect(lbPost.status).toBe(200)

    // Anti-tamper rejects implausibly fast 5s lap
    const tamperPost = await handleWorkerFetch(
      new Request(`${base}/api/leaderboard`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ board: 'lap-monaco-v2', score: 5000, sortOrder: 'asc' }),
      }),
      env,
    )
    expect(tamperPost.status).toBe(400)

    const lbGet = await handleWorkerFetch(
      new Request(`${base}/api/leaderboard?board=lap-monaco-v2`, {
        headers: { Authorization: `Bearer ${sess.token}` },
      }),
      env,
    )
    expect(lbGet.status).toBe(200)
    const lb = (await lbGet.json()) as {
      entries: Array<{ rank: number; handle: string; ghostData: string | null }>
      me: { rank: number; score: number } | null
    }
    expect(lb.me).toEqual({ rank: 1, score: 24_800 })
    expect(lb.entries.length).toBe(1)
    expect(lb.entries[0].handle).toBe('victor_gp')
    expect(lb.entries[0].ghostData).toBe(ghostRaw)

    // Profile save & load
    const profPost = await handleWorkerFetch(
      new Request(`${base}/api/profile`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ profile: { credits: 950, selectedConstructor: 'rosso' } }),
      }),
      env,
    )
    expect(profPost.status).toBe(200)
    const profGet = await handleWorkerFetch(
      new Request(`${base}/api/profile`, { headers: { Authorization: `Bearer ${sess.token}` } }),
      env,
    )
    const prof = (await profGet.json()) as { profile: { credits: number; selectedConstructor: string } }
    expect(prof.profile.credits).toBe(950)
    expect(prof.profile.selectedConstructor).toBe('rosso')

    // Feedback + Telemetry + Admin Metrics
    const fbRes = await handleWorkerFetch(
      new Request(`${base}/api/feedback`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ context: 'track:monaco', vote: 'up', tags: ['Awesome track!'], note: 'Super smooth!' }),
      }),
      env,
    )
    expect(fbRes.status).toBe(200)

    const telRes = await handleWorkerFetch(
      new Request(`${base}/api/telemetry`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          sessionId: 's1',
          events: [{ name: 'level_start', at: Date.now(), data: { trackId: 'monaco' } }],
          botKpis: [{ trackId: 'monaco', personality: 'late_braker', finishPos: 2, avgLapMs: 28000, overtakes: 4, cleanLaps: 3, podium: true, dnf: false }],
        }),
      }),
      env,
    )
    expect(telRes.status).toBe(200)

    env.ADMIN_METRICS_SECRET = 'metrics-secret'
    const metricsRes = await handleWorkerFetch(
      new Request(`${base}/api/admin/metrics`, { headers: { 'x-admin-secret': 'metrics-secret' } }),
      env,
    )
    expect(metricsRes.status).toBe(200)
    const metrics = (await metricsRes.json()) as { plays24h: number; feedbackSummary: unknown[]; botSummary: unknown[] }
    expect(metrics.plays24h).toBe(1)
    expect(metrics.feedbackSummary.length).toBe(1)
    expect(metrics.botSummary.length).toBe(1)
  })

  test('GET /api/admin/metrics answers only when ADMIN_METRICS_SECRET is set and x-admin-secret matches it', async () => {
    const url = 'http://127.0.0.1:5191/api/admin/metrics'
    const read = (env: WorkerEnv, secret?: string) =>
      handleWorkerFetch(new Request(url, { headers: secret ? { 'x-admin-secret': secret } : {} }), env)

    const unset = createTestEnv()
    expect((await read(unset)).status).toBe(401)
    expect((await read(unset, 'anything')).status).toBe(401)

    const env: WorkerEnv = { ...createTestEnv(), ADMIN_METRICS_SECRET: 'metrics-secret' }
    expect((await read(env)).status).toBe(401)
    expect((await read(env, 'wrong-secret')).status).toBe(401)
    expect((await read(env, 'metrics-secre')).status).toBe(401)
    const ok = await read(env, 'metrics-secret')
    expect(ok.status).toBe(200)
    expect(((await ok.json()) as { ok: boolean }).ok).toBe(true)
  })

  test('verifies RS256 bridge JWTs locked strictly to apex-gp origin and rejects forged/other-site tokens', async () => {
    const SITE_ORIGIN = 'https://apex-gp.freebuff.site'
    const OTHER_ORIGIN = 'https://knightfall.freebuff.site'
    const toB64Url = (bytes: Uint8Array) => {
      let s = ''
      for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]!)
      return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
    }
    const pair = await crypto.subtle.generateKey(
      {
        name: 'RSASSA-PKCS1-v1_5',
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: 'SHA-256',
      },
      true,
      ['sign', 'verify'],
    )
    const pub = (await crypto.subtle.exportKey('jwk', pair.publicKey)) as PublicRsaJwk
    const publicJwk: PublicRsaJwk = { kty: 'RSA', kid: 'apx-k1', use: 'sig', alg: 'RS256', n: pub.n, e: pub.e }

    const signForAud = async (aud: string) => {
      const nowSec = Math.floor(Date.now() / 1000)
      const head = toB64Url(
        new TextEncoder().encode(JSON.stringify({ alg: 'RS256', typ: FREEBUFF_GAME_TOKEN_TYP, kid: 'apx-k1' })),
      )
      const body = toB64Url(
        new TextEncoder().encode(
          JSON.stringify({
            iss: FREEBUFF_GAME_TOKEN_ISSUER,
            aud,
            sub: 'pairwiseSub_ApexGP01',
            postId: '88888888-8888-4888-8888-888888888888',
            handle: 'apex_victor',
            name: 'Apex Victor',
            iat: nowSec - 10,
            exp: nowSec + 890,
          }),
        ),
      )
      const input = new TextEncoder().encode(`${head}.${body}`)
      const buf = new Uint8Array(new ArrayBuffer(input.byteLength))
      buf.set(input)
      const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', pair.privateKey, buf)
      return `${head}.${body}.${toB64Url(new Uint8Array(sig))}`
    }

    const env: WorkerEnv = { ...createTestEnv(), APP_ORIGIN: SITE_ORIGIN }
    const opts = { jwks: { keys: [publicJwk] } }

    const okRes = await handleWorkerFetch(
      new Request(`${SITE_ORIGIN}/api/session`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: SITE_ORIGIN },
        body: JSON.stringify({ bridgeToken: await signForAud(SITE_ORIGIN) }),
      }),
      env,
      opts,
    )
    expect(okRes.status).toBe(200)
    const ok = (await okRes.json()) as { playerId: string; authenticated: boolean; token: string }
    expect(ok.playerId).toBe('fb:pairwiseSub_ApexGP01')
    expect(ok.authenticated).toBe(true)
    expect(ok.token.startsWith('fbs_')).toBe(true)

    const wrongSite = await handleWorkerFetch(
      new Request(`${SITE_ORIGIN}/api/session`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: SITE_ORIGIN },
        body: JSON.stringify({ bridgeToken: await signForAud(OTHER_ORIGIN) }),
      }),
      env,
      opts,
    )
    expect(wrongSite.status).toBe(401)

    const forged = await handleWorkerFetch(
      new Request(`${SITE_ORIGIN}/api/session`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: SITE_ORIGIN },
        body: JSON.stringify({ bridgeToken: 'eyJhbGciOiJub25lIn0.eyJzdWIiOiJmYWtlIn0.sig' }),
      }),
      env,
      opts,
    )
    expect(forged.status).toBe(401)

    const crossOrigin = await handleWorkerFetch(
      new Request(`${SITE_ORIGIN}/api/session`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: OTHER_ORIGIN },
        body: JSON.stringify({ handle: 'attacker' }),
      }),
      env,
      opts,
    )
    expect(crossOrigin.status).toBe(403)
  })
})
