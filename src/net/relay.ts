import { CONSTRUCTOR_MAP } from '../game/constructors'
import type { RaceKeyframe, RaceSimulation } from '../game/race'
import type { ChatMessage, ConstructorId, Difficulty, GameMode, RacePhase, TrackId } from '../game/types'
import {
  fitsFrameBudget,
  FLUSH_INTERVAL_MS,
  KEYFRAME_INTERVAL_MS,
  quantizeCar,
  sanitizeChatText,
  type PresenceIdentity,
  type QuantizedCarPose,
  type RaceNetPacket,
  type RoomStage,
} from './wire'

export interface RelayMember {
  connectionId: string
  userId: string
  data: unknown
}

export type RelayInbound =
  | { type: 'ready'; connectionId: string; userId: string }
  | { type: 'presence'; members: RelayMember[] }
  | {
      type: 'broadcast'
      connectionId: string | null
      userId: string | null
      event: string
      data: unknown
    }

export interface RealtimeTransport {
  broadcast(event: string, data: unknown): boolean
  presence(data: unknown): boolean
  close(): void
}

export interface PeerInfo {
  connectionId: string
  userId: string
  identity: PresenceIdentity
}

export interface RelayCallbacks {
  onPeersChange?: (peers: PeerInfo[], isHost: boolean, hostId: string | null) => void
  onChat?: (msg: ChatMessage) => void
  onStartRace?: (payload: RaceStartPayload) => void
  /** Another human finished: their race time and best lap. */
  onRemoteFinish?: (finish: { id: string; finishTimeMs: number; bestLapMs: number | null }) => void
  onKeyframe?: (kf: RaceKeyframe) => void
  onHostMigrated?: (newHostId: string, becameHost: boolean, latestKeyframe: RaceKeyframe | null) => void
}

export interface RaceStartPayload {
  trackId: TrackId
  mode: GameMode
  laps: number
  seed: number
  withBots: boolean
  difficulty: Difficulty
  /** Sessions in grid order (empty when the host's client did not send one). */
  grid: string[]
}

const DIFFICULTY_SET: ReadonlySet<string> = new Set(['easy', 'normal', 'hard'])

function parseIdentity(data: unknown): PresenceIdentity | null {
  if (!data || typeof data !== 'object') return null
  const d = data as Partial<PresenceIdentity>
  if (
    typeof d.session !== 'string' ||
    typeof d.generation !== 'string' ||
    typeof d.revision !== 'number' ||
    typeof d.joinedAt !== 'number' ||
    typeof d.handle !== 'string' ||
    typeof d.tag !== 'string' ||
    typeof d.constructorId !== 'string'
  ) {
    return null
  }
  return d as PresenceIdentity
}

/**
 * Low-latency Racing Relay with Deterministic Host Election & Seamless Host Migration.
 *
 * - Humans drive with buttery local 60 FPS physics and broadcast quantized pose at 15 Hz.
 * - Deterministic host (smallest joinedAt, tiebreak connectionId) runs authoritative AI cars,
 *   race clock, start lights, and broadcasts AI deltas + 2-second full keyframes (all <=12 KiB).
 * - Survives Freebuff Realtime's 5-minute ticket renewal overlap without dropping room state.
 * - When host leaves, next elected peer takes over within <500 ms from its cached keyframe!
 */
export class RacingRelay {
  readonly session: string
  readonly joinedAt: number

  private generation = ''
  private revision = 0
  private selfConnId = ''
  private connected = false
  private announced = false
  private peers: PeerInfo[] = []
  private hostConnId: string | null = null
  private lastFlushMs = 0
  private lastKeyframeMs = 0
  private lastChatSentMs = 0
  private latestKeyframe: RaceKeyframe | null = null
  private remotePoses = new Map<string, QuantizedCarPose>()

  constructor(
    private identity: {
      session?: string
      handle: string
      tag: string
      constructorId: ConstructorId
      trackId: TrackId
      mode: GameMode
      laps?: number
      withBots?: boolean
      stage?: RoomStage
      ready?: boolean
      diff?: Difficulty
    },
    private transport: RealtimeTransport,
    private callbacks: RelayCallbacks = {},
    private now: () => number = Date.now,
  ) {
    this.session =
      identity.session ??
      (typeof crypto !== 'undefined' && crypto.randomUUID
        ? crypto.randomUUID()
        : `s_${Math.random().toString(36).slice(2)}`)
    this.joinedAt = now()
  }

  get isHost(): boolean {
    return this.connected && this.hostConnId !== null && this.hostConnId === this.selfConnId
  }

  get currentHostId(): string | null {
    return this.hostConnId
  }

  get activePeers(): PeerInfo[] {
    return this.peers
  }

  get cachedKeyframe(): RaceKeyframe | null {
    return this.latestKeyframe
  }

  getRemotePoses(): ReadonlyMap<string, QuantizedCarPose> {
    return this.remotePoses
  }

  requestImmediateSync(): void {
    this.lastKeyframeMs = 0
    this.lastFlushMs = 0
  }

  updateIdentity(patch: Partial<typeof this.identity>): void {
    this.identity = { ...this.identity, ...patch }
    this.announced = false
    if (this.connected) this.announcePresence()
  }

  receive(msg: RelayInbound, sim?: RaceSimulation | null): void {
    if (msg.type === 'ready') {
      this.selfConnId = msg.connectionId
      this.generation = `${this.revision + 1}_${Math.random().toString(36).slice(2, 10)}`
      this.revision++
      this.connected = true
      this.announced = false
      this.announcePresence()
      return
    }

    if (!this.connected) return

    if (msg.type === 'presence') {
      // Deduplicate renewed sockets across 5-minute ticket renewal by (userId, session),
      // keeping the newest revision so a player is never double-counted!
      const dedup = new Map<string, PeerInfo>()
      for (const m of msg.members) {
        const id = parseIdentity(m.data)
        if (!id) continue
        const key = `${m.userId}::${id.session}`
        const existing = dedup.get(key)
        if (!existing || id.revision > existing.identity.revision) {
          dedup.set(key, { connectionId: m.connectionId, userId: m.userId, identity: id })
        }
      }
      const nextPeers = [...dedup.values()].sort(
        (a, b) =>
          a.identity.joinedAt - b.identity.joinedAt ||
          a.connectionId.localeCompare(b.connectionId),
      )

      const prevHost = this.hostConnId
      const prevPeerCount = this.peers.length
      const nextHost = nextPeers[0]?.connectionId ?? null
      this.peers = nextPeers
      this.hostConnId = nextHost

      if (prevHost && nextHost && prevHost !== nextHost) {
        const becameHost = nextHost === this.selfConnId
        if (becameHost && this.latestKeyframe && sim) {
          // Restore latest keyframe cleanly on newly elected host so race continues seamlessly!
          sim.applyKeyframe(this.latestKeyframe, true)
        }
        this.callbacks.onHostMigrated?.(nextHost, becameHost, this.latestKeyframe)
      }
      // Whenever a new peer joins the room, push an immediate keyframe on the next tick so late joiners sync in <80ms!
      if (this.isHost && nextPeers.length > prevPeerCount && nextPeers.length > 1) {
        this.requestImmediateSync()
      }
      this.callbacks.onPeersChange?.(this.peers, this.isHost, this.hostConnId)
      return
    }

    if (msg.type === 'broadcast' && msg.event === 'race') {
      if (msg.connectionId === this.selfConnId) return
      const packet = msg.data as RaceNetPacket | null
      if (!packet || typeof packet !== 'object') return
      this.handlePacket(packet, msg.connectionId, sim ?? null)
    }
  }

  private handlePacket(
    packet: RaceNetPacket,
    senderConnId: string | null,
    sim: RaceSimulation | null,
  ): void {
    if (packet.t === 'chat') {
      const clean = sanitizeChatText(packet.text)
      if (!clean) return
      this.callbacks.onChat?.({
        id: packet.id,
        sender: packet.sender.slice(0, 24),
        tag: packet.tag.slice(0, 4),
        color: packet.color,
        text: clean,
        at: this.now(),
        isBot: packet.isBot,
      })
      return
    }

    if (packet.t === 'start') {
      // Only the host starts races.
      if (senderConnId && this.hostConnId && senderConnId !== this.hostConnId) return
      this.callbacks.onStartRace?.({
        trackId: packet.trackId,
        mode: packet.mode,
        laps: packet.laps,
        seed: packet.seed,
        withBots: packet.withBots ?? true,
        difficulty: typeof packet.diff === 'string' && DIFFICULTY_SET.has(packet.diff) ? packet.diff : 'normal',
        grid: Array.isArray(packet.grid) ? packet.grid.filter((g) => typeof g === 'string').slice(0, 16) : [],
      })
      return
    }

    if (packet.t === 'fin') {
      if (typeof packet.id !== 'string' || typeof packet.ft !== 'number' || !Number.isFinite(packet.ft)) return
      // A player reports only their own finish.
      const sender = this.peers.find((p) => p.connectionId === senderConnId)
      if (sender && sender.identity.session !== packet.id) return
      this.callbacks.onRemoteFinish?.({
        id: packet.id,
        finishTimeMs: Math.max(0, packet.ft),
        bestLapMs: typeof packet.bl === 'number' && Number.isFinite(packet.bl) ? packet.bl : null,
      })
      return
    }

    if (packet.t === 'pose') {
      const pose = packet.p
      if (!Array.isArray(pose) || pose.length < 13) return
      this.remotePoses.set(pose[0], pose)
      if (sim) {
        sim.ingestNetworkPose(pose)
      }
      return
    }

    // Only accept authoritative AI/keyframe packets from elected host
    if (senderConnId && this.hostConnId && senderConnId !== this.hostConnId) return

    if (packet.t === 'ai' && sim && !this.isHost) {
      if (packet.ph === 'countdown' || packet.ph === 'racing' || packet.ph === 'finished') {
        sim.syncNetworkClock(packet.ph as RacePhase, packet.ms, packet.lt)
      }
      for (const pose of packet.cars) {
        if (!Array.isArray(pose) || pose.length < 13) continue
        this.remotePoses.set(pose[0], pose)
        sim.ingestNetworkPose(pose)
      }
      sim.updateStandings()
      return
    }

    if (packet.t === 'kf') {
      this.latestKeyframe = packet.kf
      this.callbacks.onKeyframe?.(packet.kf)
      if (sim && !this.isHost && packet.kf.trackId === sim.track.def.id) {
        sim.applyKeyframe(packet.kf, true)
      }
    }
  }

  /**
   * Flushes quantized car state at <= 15 Hz (never sends empty keepalive heartbeats!).
   * Returns true if a packet was transmitted.
   */
  flush(sim: RaceSimulation | null): boolean {
    if (!this.connected) return false
    if (!this.announced) {
      this.announcePresence()
    }
    if (!sim || this.peers.length <= 1) return false

    const t = this.now()
    if (t - this.lastFlushMs < FLUSH_INTERVAL_MS) return false
    this.lastFlushMs = t

    if (this.isHost) {
      // Periodic 2-second keyframe for seamless Host Migration
      if (t - this.lastKeyframeMs >= KEYFRAME_INTERVAL_MS) {
        this.lastKeyframeMs = t
        const kf = sim.exportKeyframe()
        this.latestKeyframe = kf
        const packet: RaceNetPacket = { t: 'kf', kf }
        if (fitsFrameBudget(packet)) {
          return this.transport.broadcast('race', packet)
        }
      }
      // Compact AI + host player delta snapshot
      const cars = sim.cars.filter((c) => !c.isRemote).map(quantizeCar)
      const packet: RaceNetPacket = {
        t: 'ai',
        ms: Math.round(sim.raceTimeMs),
        ph: sim.phase,
        lt: sim.lightsLit,
        cars,
      }
      if (fitsFrameBudget(packet)) {
        return this.transport.broadcast('race', packet)
      }
      return false
    } else {
      // Non-host human peer broadcasts only its own compact quantized pose (~70 bytes)
      const packet: RaceNetPacket = {
        t: 'pose',
        p: quantizeCar(sim.playerCar),
      }
      if (fitsFrameBudget(packet)) {
        return this.transport.broadcast('race', packet)
      }
      return false
    }
  }

  /** Host only: starts a race for the whole room; returns the seed everyone will use. */
  broadcastRaceStart(
    trackId: TrackId,
    mode: GameMode,
    laps: number,
    withBots = true,
    difficulty: Difficulty = 'normal',
    seed = Math.floor(this.now() % 100_000),
  ): number | null {
    if (!this.connected) return null
    this.lastKeyframeMs = 0
    const packet: RaceNetPacket = {
      t: 'start',
      trackId,
      mode,
      laps,
      seed,
      withBots,
      diff: difficulty,
      grid: this.peers.map((p) => p.identity.session),
    }
    return this.transport.broadcast('race', packet) ? seed : null
  }

  /** Tells the room this player crossed the line. */
  sendFinish(finishTimeMs: number, bestLapMs: number | null): boolean {
    if (!this.connected) return false
    const packet: RaceNetPacket = {
      t: 'fin',
      id: this.session,
      ft: Math.round(finishTimeMs),
      bl: bestLapMs === null ? null : Math.round(bestLapMs),
    }
    return this.transport.broadcast('race', packet)
  }

  /** Where this player is in a friends room, and whether they are ready for the next race. */
  setStage(stage: RoomStage, ready = false): void {
    if (this.identity.stage === stage && this.identity.ready === ready) return
    this.updateIdentity({ stage, ready })
  }

  sendChat(text: string, isBot = false, botOverride?: { sender: string; tag: string; color: string }): ChatMessage | null {
    const clean = sanitizeChatText(text)
    if (!clean) return null
    const t = this.now()
    if (!isBot && t - this.lastChatSentMs < 1500) return null
    if (!isBot) this.lastChatSentMs = t

    const def = CONSTRUCTOR_MAP[this.identity.constructorId]
    const msg: ChatMessage = {
      id: `${t}_${Math.random().toString(36).slice(2, 7)}`,
      sender: botOverride?.sender ?? this.identity.handle,
      tag: botOverride?.tag ?? this.identity.tag,
      color: botOverride?.color ?? def.accentColor,
      text: clean,
      at: t,
      isBot,
    }
    if (this.connected) {
      const packet: RaceNetPacket = {
        t: 'chat',
        id: msg.id,
        sender: msg.sender,
        tag: msg.tag ?? 'DRV',
        color: msg.color ?? '#38bdf8',
        text: msg.text,
        isBot,
      }
      if (fitsFrameBudget(packet)) {
        this.transport.broadcast('race', packet)
      }
    }
    return msg
  }

  private announcePresence(): void {
    const payload: PresenceIdentity = {
      session: this.session,
      generation: this.generation,
      revision: this.revision,
      joinedAt: this.joinedAt,
      handle: this.identity.handle.slice(0, 20),
      tag: this.identity.tag.slice(0, 4),
      constructorId: this.identity.constructorId,
      trackId: this.identity.trackId,
      mode: this.identity.mode,
      laps: this.identity.laps ?? 3,
      withBots: this.identity.withBots ?? true,
      stage: this.identity.stage,
      ready: this.identity.ready ?? false,
      diff: this.identity.diff,
    }
    this.announced = this.transport.presence(payload)
  }

  close(): void {
    this.connected = false
    this.transport.close()
  }
}
