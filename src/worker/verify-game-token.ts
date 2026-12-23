/**
 * Freebuff Community Game Token Verifier & Session Guard (zero-dependency WebCrypto).
 *
 * Copy this file verbatim into any standalone game template (`src/worker/verify-game-token.ts`).
 * Runs identically in Cloudflare Workers, Wrangler dev, and Bun tests with zero external
 * packages and zero hardcoded secrets.
 *
 * Security guarantees:
 * 1. Cryptographically verifies RS256 `fb-game+jwt` tokens against
 *    `https://freebuff.com/oidc/jwks` via WebCrypto (`RSASSA-PKCS1-v1_5` / SHA-256).
 * 2. Locks every token strictly to THIS site's exact origin (`aud === expectedOrigin`)
 *    and exact issuer (`iss === 'https://freebuff.com/community-games'`) + `typ === 'fb-game+jwt'`.
 *    A token minted for one Freebuff game is always rejected by every other site.
 * 3. Never falls back to unverified base64 JWT decoding and never uses a hardcoded HMAC secret.
 * 4. Exchanges verified tokens (or standalone guest visits) for 256-bit CSPRNG opaque Bearer
 *    tokens stored by SHA-256 hash in D1 (`fb_game_sessions`) and bound to `expectedOrigin`.
 * 5. Namespaces authenticated Freebuff players (`fb:<sub>`) separately from standalone guests
 *    (`guest:<uuid>`) so guests can never collide with or overwrite an authenticated player's data.
 */

export const FREEBUFF_GAME_TOKEN_ISSUER = 'https://freebuff.com/community-games' as const
export const FREEBUFF_GAME_TOKEN_TYP = 'fb-game+jwt' as const
export const FREEBUFF_JWKS_URL = 'https://freebuff.com/oidc/jwks' as const
export const FREEBUFF_FRAME_ANCESTORS_CSP =
  "frame-ancestors 'self' https://freebuff.com https://*.freebuff.com http://localhost:* http://127.0.0.1:*"

const OFFICIAL_FREEBUFF_HOST_PATTERN = /^[a-z0-9-]+\.freebuff\.(site|page|app)$/i
const BASE64URL_SEGMENT = /^[A-Za-z0-9_-]+$/
const SUB_PATTERN = /^[A-Za-z0-9_-]{8,128}$/
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const MAX_TOKEN_BYTES = 4096
const MAX_TOKEN_TTL_SECONDS = 3600
const CLOCK_SKEW_SECONDS = 30
const JWKS_CACHE_TTL_MS = 15 * 60_000
const JWKS_REFRESH_COOLDOWN_MS = 30_000
const DEFAULT_SESSION_TTL_MS = 7 * 86_400_000

export interface PublicRsaJwk {
  kty?: string
  kid?: string
  use?: string
  alg?: string
  n?: string
  e?: string
}

export interface JwkSet {
  keys: readonly PublicRsaJwk[]
}

export interface VerifiedFreebuffGamePlayer {
  sub: string
  postId: string
  handle: string
  displayName: string
  avatarUrl: string | null
  league: 'bronze' | 'silver' | 'gold' | null
  exp: number
  iat: number
  aud: string
}

export interface VerifyFreebuffGameTokenOptions {
  /** Exact origin of THIS site (e.g. `https://knightfall.freebuff.site`). `aud` must match strictly. */
  expectedOrigin: string
  /** Public JWKS endpoint (defaults to `https://freebuff.com/oidc/jwks`). */
  jwksUrl?: string
  /** Static JWK set for deterministic offline unit tests. */
  jwks?: JwkSet
  /** Injectable fetch for tests. */
  fetchImpl?: typeof fetch
  /** Injectable clock in epoch milliseconds for tests. */
  nowMs?: number
}

export interface GameSessionUser {
  playerId: string
  handle: string
  displayName: string
  authenticated: boolean
  origin: string
  avatarUrl?: string | null
  league?: 'bronze' | 'silver' | 'gold' | null
}

/** Minimal D1 interface compatible with `@cloudflare/workers-types` D1Database. */
export interface MinimalD1PreparedStatement {
  bind(...values: unknown[]): MinimalD1PreparedStatement
  first<T = Record<string, unknown>>(): Promise<T | null>
  run(): Promise<unknown>
}

export interface MinimalD1Database {
  prepare(query: string): MinimalD1PreparedStatement
}

interface CachedJwks {
  fetchedAt: number
  keysByKid: Map<string, CryptoKey>
}

const jwksCache = new Map<string, CachedJwks>()

export function clearJwksCache(): void {
  jwksCache.clear()
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!)
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function fromBase64Url(input: string): Uint8Array<ArrayBuffer> | null {
  if (!input || !BASE64URL_SEGMENT.test(input)) return null
  const padLen = (4 - (input.length % 4)) % 4
  const base64 = input.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat(padLen)
  try {
    const binary = atob(base64)
    const out = new Uint8Array(new ArrayBuffer(binary.length))
    for (let i = 0; i < binary.length; i++) {
      out[i] = binary.charCodeAt(i)
    }
    return out
  } catch {
    return null
  }
}

function decodeJsonSegment(segment: string): Record<string, unknown> | null {
  const bytes = fromBase64Url(segment)
  if (!bytes) return null
  try {
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    return parsed as Record<string, unknown>
  } catch {
    return null
  }
}

export function isLoopbackHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase()
  return lower === 'localhost' || lower === '127.0.0.1' || lower === '[::1]' || lower === '::1'
}

export function isLoopbackRequest(request: Request): boolean {
  try {
    return isLoopbackHostname(new URL(request.url).hostname)
  } catch {
    return false
  }
}

export function isOfficialFreebuffSiteOrigin(origin: string): boolean {
  try {
    const parsed = new URL(origin)
    if (parsed.protocol !== 'https:' || parsed.port || parsed.username || parsed.password) {
      return false
    }
    return OFFICIAL_FREEBUFF_HOST_PATTERN.test(parsed.hostname)
  } catch {
    return false
  }
}

/**
 * Resolves the single authoritative origin for THIS game site.
 *
 * - Production: prefers `env.APP_ORIGIN` (injected automatically by Freebuff Sites on deploy
 *   and subdomain claim). When `APP_ORIGIN` is absent, accepts the request's origin ONLY if it
 *   is an official `https://<slug>.freebuff.{site,page,app}` host.
 * - Local dev: accepts loopback HTTP origins (`localhost`, `127.0.0.1`, `[::1]`).
 * - Any other host fails closed (`null`).
 */
export function resolveExpectedOrigin(
  request: Request,
  env?: { APP_ORIGIN?: string },
): string | null {
  let reqUrl: URL
  try {
    reqUrl = new URL(request.url)
  } catch {
    return null
  }

  const configured = env?.APP_ORIGIN?.trim()
  if (configured) {
    try {
      const parsed = new URL(configured)
      if (parsed.username || parsed.password) return null
      if (parsed.protocol === 'https:') return parsed.origin
      if (parsed.protocol === 'http:' && isLoopbackHostname(parsed.hostname)) {
        return parsed.origin
      }
      return null
    } catch {
      return null
    }
  }

  if (reqUrl.protocol === 'http:' && isLoopbackHostname(reqUrl.hostname)) {
    return reqUrl.origin
  }
  if (isOfficialFreebuffSiteOrigin(reqUrl.origin)) {
    return reqUrl.origin
  }
  return null
}

/**
 * Strict same-origin check for mutating `/api/*` requests.
 * Fails closed when `expectedOrigin` is null, rejects cross-site `Sec-Fetch-Site`,
 * and requires any `Origin` or `Referer` header to match `expectedOrigin` exactly.
 */
export function isSameOriginWrite(
  request: Request,
  expectedOrigin: string | null,
): boolean {
  if (!expectedOrigin) return false

  const fetchSite = request.headers.get('sec-fetch-site')?.toLowerCase()
  if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') {
    return false
  }

  const originHeader = request.headers.get('origin')
  if (originHeader !== null) {
    return originHeader === expectedOrigin
  }

  const referer = request.headers.get('referer')
  if (referer) {
    try {
      return new URL(referer).origin === expectedOrigin
    } catch {
      return false
    }
  }

  // Non-browser callers (unit tests / server fetches) omit Origin and Referer.
  return true
}

export function extractBearerToken(request: Request): string | null {
  const auth = request.headers.get('authorization')
  if (!auth || !auth.toLowerCase().startsWith('bearer ')) return null
  const token = auth.slice(7).trim()
  if (!token || token.length > MAX_TOKEN_BYTES) return null
  return token
}

export function isBridgeJwtFormat(token: string): boolean {
  if (!token || token.length > MAX_TOKEN_BYTES || !token.startsWith('eyJ')) return false
  const parts = token.split('.')
  return (
    parts.length === 3 &&
    BASE64URL_SEGMENT.test(parts[0]!) &&
    BASE64URL_SEGMENT.test(parts[1]!) &&
    BASE64URL_SEGMENT.test(parts[2]!)
  )
}

export function sanitizePlayerHandle(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback
  const cleaned = raw.replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 24)
  return cleaned.length >= 2 ? cleaned : fallback
}

export function sanitizeDisplayName(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
    .slice(0, 32)
  return cleaned.length >= 1 ? cleaned : fallback
}

export async function sha256Hex(value: string): Promise<string> {
  const encoded = new TextEncoder().encode(value)
  const buf = new Uint8Array(new ArrayBuffer(encoded.byteLength))
  buf.set(encoded)
  const digest = await crypto.subtle.digest('SHA-256', buf)
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
}

export async function createOpaqueSessionToken(): Promise<{
  token: string
  tokenHash: string
}> {
  const bytes = new Uint8Array(new ArrayBuffer(32))
  crypto.getRandomValues(bytes)
  const token = `fbs_${toBase64Url(bytes)}`
  const tokenHash = await sha256Hex(token)
  return { token, tokenHash }
}

async function importRsaVerifyKey(jwk: PublicRsaJwk): Promise<CryptoKey | null> {
  if (jwk.kty !== 'RSA') return null
  if (jwk.use && jwk.use !== 'sig') return null
  if (jwk.alg && jwk.alg !== 'RS256') return null
  if (typeof jwk.n !== 'string' || typeof jwk.e !== 'string') return null
  try {
    return await crypto.subtle.importKey(
      'jwk',
      {
        kty: 'RSA',
        n: jwk.n,
        e: jwk.e,
        alg: 'RS256',
        ext: false,
      },
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['verify'],
    )
  } catch {
    return null
  }
}

async function importJwkSet(set: JwkSet): Promise<Map<string, CryptoKey>> {
  const map = new Map<string, CryptoKey>()
  if (!set || !Array.isArray(set.keys)) return map
  for (const jwk of set.keys) {
    if (!jwk || typeof jwk.kid !== 'string' || !jwk.kid) continue
    const key = await importRsaVerifyKey(jwk)
    if (key) map.set(jwk.kid, key)
  }
  return map
}

async function loadVerificationKey(
  kid: string,
  options: VerifyFreebuffGameTokenOptions,
  nowMs: number,
): Promise<CryptoKey | null> {
  if (options.jwks) {
    const keys = await importJwkSet(options.jwks)
    return keys.get(kid) ?? null
  }

  const url = options.jwksUrl ?? FREEBUFF_JWKS_URL
  const cached = jwksCache.get(url)
  const cacheFresh = cached && nowMs - cached.fetchedAt < JWKS_CACHE_TTL_MS
  if (cacheFresh) {
    const hit = cached.keysByKid.get(kid)
    if (hit) return hit
    // Cooldown prevents an attacker from forcing repeated JWKS fetches with random kids.
    if (nowMs - cached.fetchedAt < JWKS_REFRESH_COOLDOWN_MS) {
      return null
    }
  }

  const doFetch = options.fetchImpl ?? fetch
  try {
    const response = await doFetch(url, {
      method: 'GET',
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(5_000),
    })
    if (!response.ok) return cached?.keysByKid.get(kid) ?? null
    const parsed = (await response.json()) as JwkSet
    const keysByKid = await importJwkSet(parsed)
    jwksCache.set(url, { fetchedAt: nowMs, keysByKid })
    return keysByKid.get(kid) ?? null
  } catch {
    return cached?.keysByKid.get(kid) ?? null
  }
}

/**
 * Cryptographically verifies a Freebuff Community Game Session JWT (`fb-game+jwt`).
 * Returns `null` on ANY signature, algorithm, issuer, audience, expiry, or format mismatch.
 */
export async function verifyFreebuffGameToken(
  token: string,
  options: VerifyFreebuffGameTokenOptions,
): Promise<VerifiedFreebuffGamePlayer | null> {
  if (!options.expectedOrigin || !isBridgeJwtFormat(token)) return null

  const parts = token.split('.')
  const [headerB64, payloadB64, sigB64] = parts as [string, string, string]

  const header = decodeJsonSegment(headerB64)
  if (!header) return null
  if (header.alg !== 'RS256') return null
  if (header.typ !== FREEBUFF_GAME_TOKEN_TYP) return null
  if (typeof header.kid !== 'string' || !header.kid || header.kid.length > 128) return null

  const payload = decodeJsonSegment(payloadB64)
  if (!payload) return null
  if (payload.iss !== FREEBUFF_GAME_TOKEN_ISSUER) return null
  // Strict single-origin audience lock: a token minted for Site A is rejected on Site B.
  if (typeof payload.aud !== 'string' || payload.aud !== options.expectedOrigin) return null
  if (typeof payload.sub !== 'string' || !SUB_PATTERN.test(payload.sub)) return null
  if (typeof payload.postId !== 'string' || !UUID_PATTERN.test(payload.postId)) return null

  const nowMs = options.nowMs ?? Date.now()
  const nowSec = Math.floor(nowMs / 1000)

  if (typeof payload.exp !== 'number' || !Number.isFinite(payload.exp)) return null
  if (typeof payload.iat !== 'number' || !Number.isFinite(payload.iat)) return null
  if (payload.exp <= nowSec - CLOCK_SKEW_SECONDS) return null
  if (payload.iat > nowSec + 60) return null
  const lifetime = payload.exp - payload.iat
  if (lifetime <= 0 || lifetime > MAX_TOKEN_TTL_SECONDS) return null
  if (payload.nbf !== undefined) {
    if (typeof payload.nbf !== 'number' || !Number.isFinite(payload.nbf)) return null
    if (payload.nbf > nowSec + CLOCK_SKEW_SECONDS) return null
  }

  const signatureBytes = fromBase64Url(sigB64)
  if (!signatureBytes) return null

  const key = await loadVerificationKey(header.kid, options, nowMs)
  if (!key) return null

  const signingInput = new TextEncoder().encode(`${headerB64}.${payloadB64}`)
  const signingBuf = new Uint8Array(new ArrayBuffer(signingInput.byteLength))
  signingBuf.set(signingInput)

  let valid = false
  try {
    valid = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, signatureBytes, signingBuf)
  } catch {
    return null
  }
  if (!valid) return null

  const fallbackHandle = `player_${payload.sub.slice(0, 8).toLowerCase()}`
  const handle = sanitizePlayerHandle(payload.handle, fallbackHandle)
  const displayName = sanitizeDisplayName(payload.name ?? payload.displayName, handle)
  const avatarUrl =
    typeof payload.avatar === 'string' && payload.avatar.startsWith('https://')
      ? payload.avatar.slice(0, 512)
      : null
  const league =
    payload.league === 'bronze' || payload.league === 'silver' || payload.league === 'gold'
      ? payload.league
      : null

  return {
    sub: payload.sub,
    postId: payload.postId,
    handle,
    displayName,
    avatarUrl,
    league,
    exp: payload.exp,
    iat: payload.iat,
    aud: payload.aud,
  }
}

export type IssueSessionResult =
  | { ok: true; token: string; user: GameSessionUser }
  | { ok: false; status: 401 | 403; error: string }

interface StoredSessionRow {
  token_hash: string
  player_id: string
  handle: string
  display_name: string
  authenticated: number
  origin: string
  expires_at: number
}

/**
 * Per-site opaque session store backed by D1 (`fb_game_sessions`) with a per-isolate
 * in-memory fallback for unit tests that run without D1. Zero hardcoded secrets.
 */
export function createGameSessionStore(config?: {
  ttlMs?: number
  guestPrefix?: string
  jwksUrl?: string
  jwks?: JwkSet
  fetchImpl?: typeof fetch
  nowMs?: () => number
}) {
  const ttlMs = config?.ttlMs ?? DEFAULT_SESSION_TTL_MS
  const guestPrefix = config?.guestPrefix ?? 'player'
  const readyDbs = new WeakMap<MinimalD1Database, Promise<void>>()
  const memorySessions = new Map<string, StoredSessionRow>()

  async function ensureSessionsTable(db: MinimalD1Database): Promise<void> {
    let pending = readyDbs.get(db)
    if (!pending) {
      pending = db
        .prepare(
          'CREATE TABLE IF NOT EXISTS fb_game_sessions (token_hash TEXT PRIMARY KEY, player_id TEXT NOT NULL, handle TEXT NOT NULL, display_name TEXT NOT NULL, authenticated INTEGER NOT NULL DEFAULT 0, origin TEXT NOT NULL, expires_at INTEGER NOT NULL)',
        )
        .run()
        .then(() => undefined)
        .catch((err) => {
          readyDbs.delete(db)
          throw err
        })
      readyDbs.set(db, pending)
    }
    await pending
  }

  async function saveSession(
    row: StoredSessionRow,
    db?: MinimalD1Database | null,
  ): Promise<void> {
    if (db) {
      await ensureSessionsTable(db)
      await db
        .prepare(
          'INSERT OR REPLACE INTO fb_game_sessions (token_hash, player_id, handle, display_name, authenticated, origin, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        )
        .bind(
          row.token_hash,
          row.player_id,
          row.handle,
          row.display_name,
          row.authenticated,
          row.origin,
          row.expires_at,
        )
        .run()
      return
    }
    if (memorySessions.size > 4096) memorySessions.clear()
    memorySessions.set(row.token_hash, row)
  }

  async function lookupSession(
    tokenHash: string,
    expectedOrigin: string,
    nowMs: number,
    db?: MinimalD1Database | null,
  ): Promise<GameSessionUser | null> {
    let row: StoredSessionRow | null = null
    if (db) {
      await ensureSessionsTable(db)
      row = await db
        .prepare(
          'SELECT token_hash, player_id, handle, display_name, authenticated, origin, expires_at FROM fb_game_sessions WHERE token_hash = ? AND origin = ? AND expires_at > ?',
        )
        .bind(tokenHash, expectedOrigin, nowMs)
        .first<StoredSessionRow>()
    } else {
      const mem = memorySessions.get(tokenHash)
      if (mem && mem.origin === expectedOrigin && mem.expires_at > nowMs) {
        row = mem
      }
    }
    if (!row) return null
    return {
      playerId: row.player_id,
      handle: row.handle,
      displayName: row.display_name,
      authenticated: row.authenticated === 1,
      origin: row.origin,
    }
  }

  function verifyOpts(
    expectedOrigin: string,
    override?: Partial<VerifyFreebuffGameTokenOptions>,
  ): VerifyFreebuffGameTokenOptions {
    return {
      expectedOrigin,
      jwksUrl: override?.jwksUrl ?? config?.jwksUrl,
      jwks: override?.jwks ?? config?.jwks,
      fetchImpl: override?.fetchImpl ?? config?.fetchImpl,
      nowMs: override?.nowMs ?? config?.nowMs?.(),
    }
  }

  return {
    async authenticateRequest(
      request: Request,
      expectedOrigin: string | null,
      db?: MinimalD1Database | null,
      override?: Partial<VerifyFreebuffGameTokenOptions>,
    ): Promise<GameSessionUser | null> {
      if (!expectedOrigin) return null
      const bearer = extractBearerToken(request)
      if (!bearer) return null

      if (isBridgeJwtFormat(bearer)) {
        const verified = await verifyFreebuffGameToken(
          bearer,
          verifyOpts(expectedOrigin, override),
        )
        if (!verified) return null
        return {
          playerId: `fb:${verified.sub}`,
          handle: verified.handle,
          displayName: verified.displayName,
          authenticated: true,
          origin: expectedOrigin,
          avatarUrl: verified.avatarUrl,
          league: verified.league,
        }
      }

      const nowMs = override?.nowMs ?? config?.nowMs?.() ?? Date.now()
      const tokenHash = await sha256Hex(bearer)
      return lookupSession(tokenHash, expectedOrigin, nowMs, db)
    },

    async issueSession(
      input: {
        bridgeToken?: string | null
        handle?: string | null
        displayName?: string | null
        /** A guest id the caller already holds a live session for (renewal keeps the player). */
        guestPlayerId?: string | null
      },
      expectedOrigin: string | null,
      db?: MinimalD1Database | null,
      override?: Partial<VerifyFreebuffGameTokenOptions>,
    ): Promise<IssueSessionResult> {
      if (!expectedOrigin) {
        return { ok: false, status: 403, error: 'Untrusted site origin.' }
      }

      const nowMs = override?.nowMs ?? config?.nowMs?.() ?? Date.now()
      const rawBridge =
        typeof input.bridgeToken === 'string' ? input.bridgeToken.trim() : ''

      let user: GameSessionUser
      if (rawBridge) {
        const verified = await verifyFreebuffGameToken(
          rawBridge,
          verifyOpts(expectedOrigin, override),
        )
        if (!verified) {
          return {
            ok: false,
            status: 401,
            error: 'Invalid, expired, or wrong-site Freebuff game token.',
          }
        }
        user = {
          playerId: `fb:${verified.sub}`,
          handle: verified.handle,
          displayName: verified.displayName,
          authenticated: true,
          origin: expectedOrigin,
          avatarUrl: verified.avatarUrl,
          league: verified.league,
        }
      } else {
        const idBytes = new Uint8Array(new ArrayBuffer(12))
        crypto.getRandomValues(idBytes)
        const suffix = toBase64Url(idBytes)
        const shortTag = suffix.slice(0, 4).toLowerCase()
        const fallbackHandle = `${guestPrefix}_${shortTag}`
        const handle = sanitizePlayerHandle(input.handle, fallbackHandle)
        const displayName = sanitizeDisplayName(input.displayName, handle)
        const renewing =
          typeof input.guestPlayerId === 'string' && /^guest:[A-Za-z0-9_-]{8,40}$/.test(input.guestPlayerId)
        user = {
          playerId: renewing ? (input.guestPlayerId as string) : `guest:${suffix}`,
          handle,
          displayName,
          authenticated: false,
          origin: expectedOrigin,
        }
      }

      const { token, tokenHash } = await createOpaqueSessionToken()
      await saveSession(
        {
          token_hash: tokenHash,
          player_id: user.playerId,
          handle: user.handle,
          display_name: user.displayName,
          authenticated: user.authenticated ? 1 : 0,
          origin: expectedOrigin,
          expires_at: nowMs + ttlMs,
        },
        db,
      )
      return { ok: true, token, user }
    },
  }
}
