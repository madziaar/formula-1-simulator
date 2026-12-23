import type { PlayerProfile } from '../game/types'

export const BRIDGE_PROTOCOL = 'fb-game-v1'
export const GAME_ID = 'apex-gp'
export const GAME_VERSION = '1.0.0'

export interface BridgePlayer {
  authenticated: boolean
  userId: string
  handle: string
  displayName: string
  avatarUrl: string | null
  league: 'bronze' | 'silver' | 'gold' | null
  token: string | null
  tokenExpiresAt: number | null
}

export interface SyncableParams {
  room?: string
  code?: string
  mode?: string
  level?: string
  world?: string
  team?: string
  seed?: string
}

export interface ScoreReport {
  board: string
  score: number
  sortOrder?: 'desc' | 'asc'
  metricLabel?: string
  meta?: Record<string, string | number | boolean>
  ghostData?: string | null
}

export interface ProgressReport {
  chapter?: string
  level?: string
  completed?: boolean
  xpDelta?: number
  prizeId?: string
  prizeLabel?: string
}

export interface FeedbackReport {
  context: string
  vote: 'up' | 'down'
  tags?: string[]
  note?: string
}

export interface TelemetryEvent {
  name:
    | 'session_start'
    | 'level_start'
    | 'level_complete'
    | 'level_fail'
    | 'match_end'
    | 'invite_copied'
    | 'invite_joined'
    | 'perf_sample'
    | 'human_style'
  at: number
  data: Record<string, string | number | boolean>
}

export interface LeaderboardEntry {
  rank: number
  handle: string
  constructorId: string
  score: number
  isMe: boolean
  ghostData: string | null
}

export interface LeaderboardPage {
  entries: LeaderboardEntry[]
  me: { rank: number; score: number } | null
  total: number
  /** False when the board could not be reached (offline), as opposed to an empty board. */
  ok: boolean
}

const GUEST_STORAGE_KEY = 'apex-gp:guest-session:v1'

interface StoredGuest {
  token: string
  userId?: string
  handle?: string
  displayName?: string
}

interface SessionResponse {
  playerId?: string
  handle?: string
  displayName?: string
  token?: string
  authenticated?: boolean
}
const PARAM_WHITELIST = ['room', 'code', 'mode', 'level', 'world', 'team', 'seed'] as const
const PARAM_VALUE_RE = /^[a-zA-Z0-9_-]{1,32}$/

function makeInitialGuestIdentity(): BridgePlayer {
  const num = Math.floor(1000 + Math.random() * 9000)
  return {
    authenticated: false,
    userId: `guest_${num}`,
    handle: `driver_${num}`,
    displayName: `Driver_${num}`,
    avatarUrl: null,
    league: null,
    token: null,
    tokenExpiresAt: null,
  }
}

function isTrustedCommunityOrigin(origin: string): boolean {
  try {
    const u = new URL(origin)
    if (u.protocol === 'https:' && (u.hostname === 'freebuff.com' || u.hostname.endsWith('.freebuff.com'))) {
      return true
    }
    if (
      (u.protocol === 'http:' || u.protocol === 'https:') &&
      (u.hostname === 'localhost' || u.hostname === '127.0.0.1')
    ) {
      return true
    }
    return false
  } catch {
    return false
  }
}

function sanitizeParams(input: SyncableParams | Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {}
  const rec = input as Record<string, string | undefined>
  for (const k of PARAM_WHITELIST) {
    const v = rec[k]
    if (typeof v === 'string' && PARAM_VALUE_RE.test(v)) {
      out[k] = v
    }
  }
  return out
}

export class FreebuffGameSDK {
  readonly sessionId = typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : `sess_${Math.random().toString(36).slice(2)}`

  player: BridgePlayer = makeInitialGuestIdentity()

  postId: string | null = null
  communityUrl: string | null = null
  subscribed = false
  fullscreen = false
  autoFullscreenPrompt = false
  initialParams: Record<string, string> = {}

  private inIframe = false
  private parentOrigin = '*'
  private initialized = false
  private initPromise: Promise<BridgePlayer> | null = null
  private telemetryQueue: TelemetryEvent[] = []
  private telemetryTimer: number | null = null
  private tokenRefreshTimer: number | null = null
  private pendingCopyResolve: ((res: { ok: boolean; url: string }) => void) | null = null
  private onSubscribedListeners: Array<(sub: boolean) => void> = []
  private onIdentityListeners: Array<() => void> = []
  /** Signed Freebuff identity (fb-game+jwt) from Community or the `#fb_auth` pop-out, if any. */
  private bridgeJwt: string | null = null
  /** The start-up wait for Community's handshake is over; a later fb:init signs in on its own. */
  private bridgeWaitDone = false
  private sessionQueue: Promise<void> = Promise.resolve()

  constructor() {
    if (typeof window !== 'undefined') {
      this.inIframe = window.parent !== window
      this.parseInitialUrl()
    }
  }

  private parseInitialUrl(): void {
    // 1. Extract & immediately strip #fb_auth=...&fs=1&post=...&room=... from URL hash!
    const rawHash = window.location.hash.startsWith('#') ? window.location.hash.slice(1) : ''
    let strippedHash = false
    if (rawHash) {
      const hashParams = new URLSearchParams(rawHash)
      const authJwt = hashParams.get('fb_auth')
      if (authJwt) {
        this.bridgeJwt = authJwt
        strippedHash = true
      }
      if (hashParams.get('fs') === '1') {
        this.autoFullscreenPrompt = true
        strippedHash = true
      }
      const post = hashParams.get('post')
      if (post && PARAM_VALUE_RE.test(post)) {
        this.postId = post
        this.communityUrl = `https://freebuff.com/community/p/${post}`
      }
      for (const k of PARAM_WHITELIST) {
        const v = hashParams.get(k)
        if (v && PARAM_VALUE_RE.test(v)) this.initialParams[k] = v
      }
      if (strippedHash) {
        const cleanUrl = `${window.location.pathname}${window.location.search}`
        try {
          window.history.replaceState(null, '', cleanUrl)
        } catch {
          // ignore
        }
      }
    }

    // 2. Parse search query params
    const search = new URLSearchParams(window.location.search)
    for (const k of PARAM_WHITELIST) {
      const v = search.get(k)
      if (v && PARAM_VALUE_RE.test(v) && !this.initialParams[k]) {
        this.initialParams[k] = v
      }
    }
    if (search.get('autofs') === '1') {
      this.autoFullscreenPrompt = true
    }
  }

  init(): Promise<BridgePlayer> {
    if (this.initPromise) return this.initPromise
    this.initPromise = this.runInit()
    return this.initPromise
  }

  ready(): Promise<BridgePlayer> {
    return this.init()
  }

  /** Re-runs the session exchange (after a refused realtime ticket); true when the token changed. */
  async refreshSession(): Promise<boolean> {
    const prevToken = this.player.token
    await this.ensureWorkerSession()
    return Boolean(this.player.token && this.player.token !== prevToken)
  }

  /** Called when the player signs in after the game started (a late Community handshake). */
  onIdentityChange(fn: () => void): void {
    this.onIdentityListeners.push(fn)
  }

  private async runInit(): Promise<BridgePlayer> {
    if (this.initialized) return this.player
    this.initialized = true

    if (typeof window !== 'undefined') {
      window.addEventListener('message', this.handleWindowMessage)
    }

    if (this.inIframe && typeof window !== 'undefined') {
      await new Promise<boolean>((resolve) => {
        // Community mints the signed identity over the network before it answers fb:ready.
        const timeout = window.setTimeout(() => {
          window.removeEventListener('message', onInit)
          resolve(false)
        }, 3000)
        const onInit = (ev: MessageEvent) => {
          if (!isTrustedCommunityOrigin(ev.origin)) return
          const msg = ev.data
          if (msg?.protocol === BRIDGE_PROTOCOL && msg?.type === 'fb:init') {
            window.clearTimeout(timeout)
            window.removeEventListener('message', onInit)
            this.parentOrigin = ev.origin
            this.applyBridgeInit(msg)
            resolve(true)
          }
        }
        window.addEventListener('message', onInit)
        this.postToParent({
          protocol: BRIDGE_PROTOCOL,
          type: 'fb:ready',
          gameId: GAME_ID,
          version: GAME_VERSION,
          capabilities: ['multiplayer', 'fullscreen', 'scores', 'feedback', 'notifications'],
        })
      })
    }

    this.bridgeWaitDone = true
    // Exchange the signed Freebuff identity, or renew/mint this browser's guest, via /api/session
    await this.ensureWorkerSession()
    this.scheduleTokenRefresh()
    this.startTelemetryFlush()
    this.trackTelemetry('session_start', {
      inIframe: this.inIframe,
      authenticated: this.player.authenticated,
      room: this.initialParams.room ?? '',
    })
    return this.player
  }

  private applyBridgeInit(msg: Record<string, unknown>): void {
    if (typeof msg.postId === 'string') this.postId = msg.postId
    if (typeof msg.communityUrl === 'string') this.communityUrl = msg.communityUrl
    if (typeof msg.subscribed === 'boolean') this.subscribed = msg.subscribed
    if (typeof msg.fullscreen === 'boolean') this.fullscreen = msg.fullscreen
    if (msg.params && typeof msg.params === 'object') {
      this.initialParams = {
        ...this.initialParams,
        ...sanitizeParams(msg.params as Record<string, string>),
      }
    }
    // Signed out, Community sends a placeholder 'guest'; this browser's own guest identity stays.
    const p = msg.player as Partial<BridgePlayer> | undefined
    if (p && typeof p === 'object' && p.authenticated && typeof p.token === 'string' && p.token) {
      this.bridgeJwt = p.token
      this.player = {
        ...this.player,
        handle: p.handle || this.player.handle,
        displayName: p.displayName || p.handle || this.player.displayName,
        avatarUrl: p.avatarUrl ?? null,
        league: p.league ?? null,
        tokenExpiresAt: p.tokenExpiresAt ?? null,
      }
    }
  }

  private handleWindowMessage = (ev: MessageEvent): void => {
    if (!isTrustedCommunityOrigin(ev.origin)) return
    const msg = ev.data
    if (!msg || msg.protocol !== BRIDGE_PROTOCOL) return

    if (msg.type === 'fb:token' && typeof msg.token === 'string') {
      // The worker session outlives this token; it is kept for re-exchanging (refreshSession).
      this.bridgeJwt = msg.token
      this.player.tokenExpiresAt = typeof msg.tokenExpiresAt === 'number' ? msg.tokenExpiresAt : null
      this.scheduleTokenRefresh()
    } else if (msg.type === 'fb:init' && this.bridgeWaitDone && !this.player.authenticated) {
      // A handshake that arrived after the start-up wait: sign in now and tell the game.
      this.parentOrigin = ev.origin
      this.applyBridgeInit(msg)
      if (this.bridgeJwt) {
        void this.ensureWorkerSession().then(() => {
          if (this.player.authenticated) for (const fn of this.onIdentityListeners) fn()
        })
      }
    } else if (msg.type === 'fb:copy-result' && this.pendingCopyResolve) {
      const resolve = this.pendingCopyResolve
      this.pendingCopyResolve = null
      resolve({ ok: Boolean(msg.ok), url: String(msg.url ?? '') })
    } else if (msg.type === 'fb:subscribed') {
      this.subscribed = Boolean(msg.subscribed)
      for (const fn of this.onSubscribedListeners) fn(this.subscribed)
    }
  }

  private readStoredGuest(): StoredGuest | null {
    try {
      const raw = localStorage.getItem(GUEST_STORAGE_KEY)
      const parsed = raw ? (JSON.parse(raw) as StoredGuest) : null
      return parsed && typeof parsed.token === 'string' ? parsed : null
    } catch {
      return null
    }
  }

  private storeGuest(guest: StoredGuest): void {
    try {
      localStorage.setItem(GUEST_STORAGE_KEY, JSON.stringify(guest))
    } catch {
      // Storage blocked: the guest lasts for this visit only.
    }
  }

  /**
   * Signed in (a Freebuff token from Community or the pop-out): the worker verifies it and this
   * player becomes `fb:<sub>` under their Freebuff handle; the browser's stored guest token rides
   * along once so that guest's progress and bests join the account. Signed out, the stored guest
   * session is renewed (same player id, so the same saves) or a new guest is minted and stored.
   */
  private ensureWorkerSession(): Promise<void> {
    // One exchange at a time, so a late sign-in is never overwritten by an earlier guest reply.
    this.sessionQueue = this.sessionQueue.then(() => this.exchangeSession())
    return this.sessionQueue
  }

  private async exchangeSession(): Promise<void> {
    const stored = this.readStoredGuest()
    if (this.bridgeJwt) {
      const signedIn = await this.postSession({
        bridgeToken: this.bridgeJwt,
        guestToken: stored?.token,
      })
      if (signedIn?.authenticated && signedIn.token) {
        this.player = {
          ...this.player,
          authenticated: true,
          userId: signedIn.playerId ?? this.player.userId,
          handle: signedIn.handle ?? this.player.handle,
          displayName: signedIn.displayName ?? this.player.displayName,
          token: signedIn.token,
        }
        return
      }
      // Expired or refused: play on as this browser's guest.
      this.bridgeJwt = null
    }

    if (stored?.handle) {
      this.player.handle = stored.handle
      this.player.displayName = stored.displayName || stored.handle
    }
    const guest = await this.postSession(
      { handle: this.player.handle, displayName: this.player.displayName },
      stored?.token,
    )
    if (!guest?.token) return
    this.player = {
      ...this.player,
      authenticated: false,
      userId: guest.playerId ?? this.player.userId,
      handle: guest.handle ?? this.player.handle,
      displayName: guest.displayName ?? this.player.displayName,
      token: guest.token,
    }
    this.storeGuest({
      token: guest.token,
      userId: this.player.userId,
      handle: this.player.handle,
      displayName: this.player.displayName,
    })
  }

  private async postSession(
    body: Record<string, string | undefined>,
    bearer?: string,
  ): Promise<SessionResponse | null> {
    try {
      const res = await fetch('/api/session', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
        },
        body: JSON.stringify(body),
      })
      return res.ok ? ((await res.json()) as SessionResponse) : null
    } catch {
      // Zero-block fallback: play immediately even if the worker is unreachable.
      return null
    }
  }

  private scheduleTokenRefresh(): void {
    if (this.tokenRefreshTimer !== null) {
      clearTimeout(this.tokenRefreshTimer)
      this.tokenRefreshTimer = null
    }
    if (!this.inIframe || !this.player.tokenExpiresAt) return
    const msLeft = this.player.tokenExpiresAt - Date.now()
    const delay = Math.max(30_000, Math.min(12 * 60_000, msLeft - 180_000))
    this.tokenRefreshTimer = window.setTimeout(() => {
      this.postToParent({ protocol: BRIDGE_PROTOCOL, type: 'fb:refresh-token' })
    }, delay)
  }

  private postToParent(payload: Record<string, unknown>): void {
    if (!this.inIframe || typeof window === 'undefined') return
    try {
      window.parent.postMessage(payload, this.parentOrigin)
    } catch {
      // ignore
    }
  }

  getAuthHeaders(): Record<string, string> {
    return this.player.token ? { Authorization: `Bearer ${this.player.token}` } : {}
  }

  async authFetch(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers)
    if (this.player.token && !headers.has('Authorization')) {
      headers.set('Authorization', `Bearer ${this.player.token}`)
    }
    if (init.body && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json')
    }
    return fetch(path, { ...init, headers })
  }

  /** Renames a guest; the session is renewed so new scores carry the new handle. */
  async setNickname(name: string): Promise<void> {
    if (this.player.authenticated) return
    const clean = name.trim().replace(/[^a-zA-Z0-9_ -]/g, '').slice(0, 18)
    if (!clean) return
    this.player.displayName = clean
    this.player.handle = clean.toLowerCase().replace(/\s+/g, '_')
    const stored = this.readStoredGuest()
    if (stored) {
      this.storeGuest({ ...stored, handle: this.player.handle, displayName: this.player.displayName })
    }
    await this.ensureWorkerSession()
  }

  syncParams(params: SyncableParams): void {
    const clean = sanitizeParams(params)
    if (this.inIframe) {
      this.postToParent({
        protocol: BRIDGE_PROTOCOL,
        type: 'fb:sync-params',
        params: clean,
      })
    } else if (typeof window !== 'undefined') {
      const url = new URL(window.location.href)
      for (const k of PARAM_WHITELIST) url.searchParams.delete(k)
      for (const [k, v] of Object.entries(clean)) url.searchParams.set(k, v)
      try {
        window.history.replaceState(null, '', url.toString())
      } catch {
        // ignore
      }
    }
  }

  buildInviteUrl(params: SyncableParams): string {
    const clean = sanitizeParams(params)
    const qs = new URLSearchParams(clean).toString()
    const base =
      this.communityUrl ??
      (this.postId ? `https://freebuff.com/community/p/${this.postId}` : window.location.origin + '/')
    return qs ? `${base}${base.includes('?') ? '&' : '?'}${qs}` : base
  }

  async copyInviteLink(params: SyncableParams): Promise<{ ok: boolean; url: string }> {
    const clean = sanitizeParams(params)
    const fallbackUrl = this.buildInviteUrl(clean)
    this.trackTelemetry('invite_copied', { room: clean.room ?? '', level: clean.level ?? '' })

    if (this.inIframe) {
      const res = await new Promise<{ ok: boolean; url: string }>((resolve) => {
        const timer = window.setTimeout(() => {
          this.pendingCopyResolve = null
          resolve({ ok: false, url: fallbackUrl })
        }, 800)
        this.pendingCopyResolve = (r) => {
          window.clearTimeout(timer)
          resolve(r)
        }
        this.postToParent({
          protocol: BRIDGE_PROTOCOL,
          type: 'fb:copy-invite',
          params: clean,
        })
      })
      if (res.ok) return res
    }

    const copied = await copyToClipboard(fallbackUrl)
    return { ok: copied, url: fallbackUrl }
  }

  requestFullscreen(mode: 'inline' | 'new-tab' = 'inline'): void {
    if (this.inIframe) {
      this.postToParent({
        protocol: BRIDGE_PROTOCOL,
        type: 'fb:request-fullscreen',
        mode,
      })
      return
    }
    if (typeof document !== 'undefined') {
      if (!document.fullscreenElement) {
        void document.documentElement.requestFullscreen?.().catch(() => {})
      } else {
        void document.exitFullscreen?.().catch(() => {})
      }
    }
  }

  /** Posts a run's scores in one request; the worker keeps each player's best per board. */
  async reportScores(reports: ScoreReport[], opts: { bridge?: boolean } = {}): Promise<boolean> {
    if (reports.length === 0) return true
    // Re-syncing old bests at startup is not news for the Community page.
    for (const report of opts.bridge === false ? [] : reports) {
      this.postToParent({
        protocol: BRIDGE_PROTOCOL,
        type: 'fb:report-score',
        board: report.board,
        score: report.score,
        sortOrder: report.sortOrder ?? 'desc',
        metricLabel: report.metricLabel,
        meta: report.meta,
      })
    }
    try {
      const res = await this.authFetch('/api/leaderboard', {
        method: 'POST',
        body: JSON.stringify({
          scores: reports.slice(0, 20).map((report) => ({
            board: report.board,
            score: report.score,
            constructorId: report.meta?.constructorId ?? 'apex',
            meta: report.meta ?? {},
            ghostData: report.ghostData ?? null,
          })),
        }),
      })
      return res.ok
    } catch {
      return false
    }
  }

  reportProgress(report: ProgressReport): void {
    this.postToParent({
      protocol: BRIDGE_PROTOCOL,
      type: 'fb:report-progress',
      ...report,
    })
  }

  async submitFeedback(report: FeedbackReport): Promise<boolean> {
    this.postToParent({
      protocol: BRIDGE_PROTOCOL,
      type: 'fb:feedback',
      ...report,
    })
    try {
      const res = await this.authFetch('/api/feedback', {
        method: 'POST',
        body: JSON.stringify(report),
      })
      return res.ok
    } catch {
      return false
    }
  }

  promptSubscribe(reason: string): void {
    this.postToParent({
      protocol: BRIDGE_PROTOCOL,
      type: 'fb:subscribe-prompt',
      reason,
    })
    if (!this.inIframe) {
      this.subscribed = true
      for (const fn of this.onSubscribedListeners) fn(true)
    }
  }

  onSubscribedChange(fn: (subscribed: boolean) => void): void {
    this.onSubscribedListeners.push(fn)
  }

  trackTelemetry(
    name: TelemetryEvent['name'],
    data: Record<string, string | number | boolean>,
  ): void {
    this.telemetryQueue.push({ name, at: Date.now(), data })
    if (this.telemetryQueue.length >= 12) {
      void this.flushTelemetry()
    }
  }

  async flushTelemetry(botKpis?: unknown[]): Promise<void> {
    if (this.telemetryQueue.length === 0 && (!botKpis || botKpis.length === 0)) return
    const events = this.telemetryQueue.splice(0, 30)
    if (events.length > 0) {
      this.postToParent({
        protocol: BRIDGE_PROTOCOL,
        type: 'fb:telemetry',
        sessionId: this.sessionId,
        events,
      })
    }
    try {
      await this.authFetch('/api/telemetry', {
        method: 'POST',
        body: JSON.stringify({
          sessionId: this.sessionId,
          events,
          botKpis: botKpis ?? [],
        }),
      })
    } catch {
      // ignore offline
    }
  }

  private startTelemetryFlush(): void {
    if (this.telemetryTimer !== null || typeof window === 'undefined') return
    this.telemetryTimer = window.setInterval(() => {
      void this.flushTelemetry()
    }, 30_000)
  }

  async fetchLeaderboard(board: string, limit = 10): Promise<LeaderboardPage> {
    try {
      const res = await this.authFetch(
        `/api/leaderboard?board=${encodeURIComponent(board)}&limit=${limit}`,
      )
      if (!res.ok) return { entries: [], me: null, total: 0, ok: false }
      const data = (await res.json()) as Partial<LeaderboardPage>
      return {
        entries: Array.isArray(data.entries) ? data.entries : [],
        me: data.me ?? null,
        total: typeof data.total === 'number' ? data.total : 0,
        ok: true,
      }
    } catch {
      return { entries: [], me: null, total: 0, ok: false }
    }
  }

  /**
   * Saves the profile for this player on the worker (merged there with what is stored).
   * `keepalive` lets a save started while the page closes finish; browsers cap those bodies at
   * 64 KiB, so ghost laps (kept on the server from earlier saves) are left out when needed.
   */
  async saveRemoteProfile(profile: PlayerProfile, opts: { keepalive?: boolean } = {}): Promise<boolean> {
    if (!this.player.token) return false
    let body = JSON.stringify({ profile })
    if (opts.keepalive && body.length > 60_000) {
      body = JSON.stringify({ profile: { ...profile, personalGhosts: {} } })
    }
    try {
      const res = await this.authFetch('/api/profile', {
        method: 'POST',
        body,
        keepalive: Boolean(opts.keepalive),
      })
      return res.ok
    } catch {
      return false
    }
  }

  async loadRemoteProfile(): Promise<Partial<PlayerProfile> | null> {
    try {
      const res = await this.authFetch('/api/profile')
      if (!res.ok) return null
      const data = (await res.json()) as { profile?: Partial<PlayerProfile> | null }
      return data.profile ?? null
    } catch {
      return null
    }
  }

  dispose(): void {
    if (this.telemetryTimer !== null) clearInterval(this.telemetryTimer)
    if (this.tokenRefreshTimer !== null) clearTimeout(this.tokenRefreshTimer)
    if (typeof window !== 'undefined') {
      window.removeEventListener('message', this.handleWindowMessage)
    }
  }
}

async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // fallback below
  }
  try {
    const ta = document.createElement('textarea')
    ta.value = text
    ta.style.position = 'fixed'
    ta.style.opacity = '0'
    document.body.appendChild(ta)
    ta.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(ta)
    return ok
  } catch {
    return false
  }
}
