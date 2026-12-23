import { AI_RIVALS, computeAiInput, normalizeDifficulty, rivalCarSpecs, rivalSkill } from './ai'
import { computeCarSpecs, pointsForPosition } from './constructors'
import { buildReferenceGhost, GhostRecorder } from './ghost'
import {
  createCarState,
  EMPTY_INPUT,
  hashSeed,
  resolveCarCollisions,
  stepCarPhysics,
} from './physics'
import { getCompiledTrack, sampleTrackAtS, trackToWorld, wrapS } from './tracks'
import {
  decodeQuantizedPose,
  type NetPoseTarget,
  type QuantizedCarPose,
} from '../net/wire'
import type {
  BotKpi,
  CarInput,
  CarState,
  CompiledTrack,
  ConstructorId,
  CrashEvent,
  Difficulty,
  GameMode,
  GhostLap,
  HumanTelemetry,
  RacePhase,
  RaceSummary,
  TireCompound,
  TrackId,
  UpgradeLevels,
} from './types'


/**
 * The rivals' grid order for a race: quicker drivers tend to start higher, but a seeded shake-up
 * (like a qualifying session) means an ace sometimes starts behind you and has to come through.
 */
export function rivalGridOrder(seed: number): number[] {
  let x = hashSeed('grid', seed)
  const rand = () => {
    x ^= x << 13
    x ^= x >>> 17
    x ^= x << 5
    x >>>= 0
    return x / 4294967296
  }
  return AI_RIVALS.map((r, i) => ({ i, score: r.baseSkill + rand() * 0.2 }))
    .sort((a, b) => b.score - a.score)
    .map((r) => r.i)
}

/** Where the player lines up in a full field: further back the harder the race (P3, P4, P6). */
export const PLAYER_GRID_SLOT: Record<Difficulty, number> = { easy: 2, normal: 3, hard: 5 }

/** The grid scramble after lights out bumps cars together; contact costs no chassis until then. */
export const START_CONTACT_GRACE_MS = 8_000

export interface RaceConfig {
  trackId: TrackId
  mode: GameMode
  laps?: number
  playerId: string
  playerName: string
  playerTag: string
  playerConstructor: ConstructorId
  playerUpgrades: UpgradeLevels
  playerTire?: TireCompound
  arcadeDrs: boolean
  enableRubberBand?: boolean
  aiOnlyShowcase?: boolean // true on title screen live background race
  gridSize?: number // default 10 (1 in timetrial)
  fillWithBots?: boolean
  playerGridSlot?: number
  remoteHumans?: Array<{
    id: string
    name: string
    tag: string
    constructorId: ConstructorId
    gridSlot?: number
  }>
  targetGhost?: GhostLap | null
  /** Rival strength (default Normal). */
  difficulty?: Difficulty
  /** Seeds the rivals' driving errors; the same seed replays the same race. */
  seed?: number
}

export interface RaceEventCallbacks {
  onLightsChange?: (lightsLit: number, go: boolean) => void
  onOvertake?: (car: CarState, passed: CarState) => void
  onLapComplete?: (car: CarState, lapMs: number) => void
  onPitEvent?: (car: CarState, phase: 'enter' | 'complete') => void
  onFinish?: (summary: RaceSummary) => void
}

export interface RaceKeyframeCar {
  id: string
  s: number
  d: number
  x: number
  z: number
  yaw: number
  vx: number
  vz: number
  speed: number
  lap: number
  cm: number
  td: number
  ers: number
  drs: boolean
  ersOn: boolean
  drift: boolean
  tire: TireCompound
  tg: number
  fin: boolean
  ft: number | null
  bl: number | null
}

export interface RaceKeyframe {
  trackId: TrackId
  mode: GameMode
  phase: RacePhase
  raceTimeMs: number
  countdownSec: number
  lightsLit: number
  totalLaps: number
  cars: RaceKeyframeCar[]
}

export class RaceSimulation {
  readonly track: CompiledTrack
  readonly mode: GameMode
  readonly totalLaps: number
  readonly arcadeDrs: boolean
  readonly enableRubberBand: boolean
  readonly aiOnlyShowcase: boolean
  readonly fillWithBots: boolean
  readonly targetGridSize: number
  readonly difficulty: Difficulty
  readonly cars: CarState[]
  readonly playerCar: CarState
  readonly ghostRecorder = new GhostRecorder()

  phase: RacePhase = 'countdown'
  countdownSec = 0
  countdownGoDelay = 3.55
  lightsLit = 0
  raceTimeMs = 0
  rainIntensity = 0
  latestGhost: GhostLap | null = null
  /** The player's lap times this race, in order. */
  readonly playerLaps: number[] = []
  targetGhost: GhostLap | null = null
  pendingCrashes: CrashEvent[] = []
  private prevPositions = new Map<string, number>()
  private netTargets = new Map<string, NetPoseTarget & { ageSec: number }>()
  private hostClockFreshSec = 0
  private finishReported = false
  private callbacks: RaceEventCallbacks

  constructor(config: RaceConfig, callbacks: RaceEventCallbacks = {}) {
    this.track = getCompiledTrack(config.trackId)
    this.mode = config.mode
    this.totalLaps = config.laps ?? this.track.def.defaultLaps
    this.arcadeDrs = config.arcadeDrs
    this.enableRubberBand = config.enableRubberBand ?? (config.mode === 'quick' || config.mode === 'campaign')
    this.aiOnlyShowcase = config.aiOnlyShowcase ?? false
    this.difficulty = normalizeDifficulty(config.difficulty)
    const seed = config.seed ?? 0
    const playerSpecs = computeCarSpecs(config.playerConstructor, config.playerUpgrades)
    this.rainIntensity = this.track.def.theme.rainIntensity
    this.callbacks = callbacks
    this.targetGhost =
      config.targetGhost ??
      (config.mode === 'timetrial' ? buildReferenceGhost(this.track) : null)

    const remotes = config.remoteHumans ?? []
    this.fillWithBots =
      config.fillWithBots ??
      (config.mode !== 'timetrial' && !(config.mode === 'friends' && (config.gridSize ?? 10) <= remotes.length + 1 && (config.gridSize ?? 10) < 10))
    const gridSize =
      config.mode === 'timetrial'
        ? 1
        : this.fillWithBots
          ? (config.gridSize ?? 10)
          : Math.max(1, remotes.length + 1)
    this.targetGridSize = gridSize
    const cars: CarState[] = []

    if (config.mode === 'timetrial') {
      const p = createCarState({
        id: config.playerId,
        name: config.playerName,
        tag: config.playerTag,
        isPlayer: true,
        isHuman: true,
        constructorId: config.playerConstructor,
        upgrades: config.playerUpgrades,
        tireCompound: 'soft',
        track: this.track,
        gridSlot: 0,
      })
      cars.push(p)
    } else if (this.aiOnlyShowcase) {
      for (let i = 0; i < gridSize; i++) {
        const rival = AI_RIVALS[i % AI_RIVALS.length]
        cars.push(
          createCarState({
            id: rival.id,
            name: rival.displayName,
            tag: rival.tag,
            isPlayer: i === 0,
            isHuman: false,
            constructorId: rival.constructorId,
            personality: rival.personality,
            skill: rivalSkill(rival.baseSkill, this.difficulty),
            tireCompound: i % 3 === 0 ? 'soft' : 'medium',
            track: this.track,
            gridSlot: i,
          }),
        )
      }
      this.phase = 'racing'
      this.lightsLit = 0
    } else {
      const remotes = config.remoteHumans ?? []
      // Deterministic grid slots: Host & Guests line up side-by-side without ever overlapping!
      const playerSlot = Math.min(
        gridSize - 1,
        Math.max(0, config.playerGridSlot ?? (gridSize >= 8 ? PLAYER_GRID_SLOT[this.difficulty] : 0)),
      )
      const remoteBySlot = new Map<number, (typeof remotes)[number]>()
      const unslottedRemotes: Array<(typeof remotes)[number]> = []
      for (const r of remotes) {
        if (
          typeof r.gridSlot === 'number' &&
          r.gridSlot >= 0 &&
          r.gridSlot < gridSize &&
          r.gridSlot !== playerSlot &&
          !remoteBySlot.has(r.gridSlot)
        ) {
          remoteBySlot.set(r.gridSlot, r)
        } else {
          unslottedRemotes.push(r)
        }
      }
      let aiIdx = 0
      let remoteIdx = 0
      const rivalGrid = rivalGridOrder(seed)

      for (let slot = 0; slot < gridSize; slot++) {
        if (slot === playerSlot) {
          cars.push(
            createCarState({
              id: config.playerId,
              name: config.playerName,
              tag: config.playerTag,
              isPlayer: true,
              isHuman: true,
              constructorId: config.playerConstructor,
              upgrades: config.playerUpgrades,
              tireCompound: config.playerTire ?? 'soft',
              track: this.track,
              gridSlot: slot,
            }),
          )
        } else if (remoteBySlot.has(slot)) {
          const r = remoteBySlot.get(slot)!
          cars.push(
            createCarState({
              id: r.id,
              name: r.name,
              tag: r.tag,
              isPlayer: false,
              isHuman: true,
              isRemote: true,
              constructorId: r.constructorId,
              tireCompound: 'soft',
              track: this.track,
              gridSlot: slot,
            }),
          )
        } else if (remoteIdx < unslottedRemotes.length) {
          const r = unslottedRemotes[remoteIdx++]
          cars.push(
            createCarState({
              id: r.id,
              name: r.name,
              tag: r.tag,
              isPlayer: false,
              isHuman: true,
              isRemote: true,
              constructorId: r.constructorId,
              tireCompound: 'soft',
              track: this.track,
              gridSlot: slot,
            }),
          )
        } else {
          const rivalIdx = aiIdx < rivalGrid.length ? rivalGrid[aiIdx]! : aiIdx
          aiIdx++
          const rival = AI_RIVALS[rivalIdx % AI_RIVALS.length]
          // Difficulty sets the field's strength; later Season rounds field slightly sharper drivers.
          const stageScaledSkill = rivalSkill(
            rival.baseSkill,
            this.difficulty,
            this.track.def.botDifficultyMult,
          )
          // Deterministic slot-independent AI IDs so Host & Guests always match 1:1 regardless of human count!
          const aiId = rivalIdx < AI_RIVALS.length ? rival.id : `${rival.id}_${rivalIdx}`
          cars.push(
            createCarState({
              id: aiId,
              name: rival.displayName,
              tag: rival.tag,
              isPlayer: false,
              isHuman: false,
              constructorId: rival.constructorId,
              personality: rival.personality,
              skill: stageScaledSkill,
              tireCompound: slot % 3 === 0 ? 'soft' : slot % 3 === 1 ? 'medium' : 'hard',
              track: this.track,
              gridSlot: slot,
            }),
          )
        }
      }
    }

    for (const c of cars) {
      c.aiRng = hashSeed(c.id, seed)
      if (!c.isHuman && !this.aiOnlyShowcase) {
        c.specs = rivalCarSpecs(playerSpecs, this.difficulty)
      }
    }
    this.cars = cars
    this.playerCar = cars.find((c) => c.isPlayer) ?? cars[0]
    for (const c of cars) {
      this.prevPositions.set(c.id, c.position)
    }
    // Slight deterministic lights-out hold between 3.35s and 3.85s
    this.countdownGoDelay = 3.45 + ((config.trackId.charCodeAt(0) % 5) * 0.08)
  }

  /** Repositions the local player car cleanly to its assigned grid box during pre-start countdown if it overlapped a peer. */
  /** Moves the whole title-backdrop field forward along the circuit (showcase only). */
  shiftShowcaseField(byS: number): void {
    if (!this.aiOnlyShowcase) return
    for (const car of this.cars) {
      car.s = wrapS(car.s + byS, this.track.length)
      const pose = trackToWorld(this.track, car.s, car.d)
      car.x = pose.x
      car.y = pose.y
      car.z = pose.z
      car.yaw = pose.yaw
      car.sampleIndex = pose.sample.index
    }
  }

  relocatePlayerToGridSlot(gridSlot: number): void {
    if (this.phase !== 'countdown' || this.playerCar.speed > 1) return
    const fresh = createCarState({
      id: this.playerCar.id,
      name: this.playerCar.name,
      tag: this.playerCar.tag,
      isPlayer: true,
      isHuman: true,
      constructorId: this.playerCar.constructorId,
      tireCompound: this.playerCar.tireCompound,
      track: this.track,
      gridSlot,
    })
    this.playerCar.x = fresh.x
    this.playerCar.y = fresh.y
    this.playerCar.z = fresh.z
    this.playerCar.yaw = fresh.yaw
    this.playerCar.s = fresh.s
    this.playerCar.d = fresh.d
    this.playerCar.sampleIndex = fresh.sampleIndex
    this.playerCar.totalDistance = fresh.totalDistance
  }

  /** Dynamically spawns, updates, and removes remote human racers when peers join/leave mid-race! */
  syncRemoteHumans(
    remotes: ReadonlyArray<{
      id: string
      name: string
      tag: string
      constructorId: ConstructorId
      gridSlot?: number
    }>,
    cachedPoses?: ReadonlyMap<string, QuantizedCarPose>,
  ): { changed: boolean; added: string[]; removed: string[] } {
    if (this.mode === 'timetrial' || this.aiOnlyShowcase) {
      return { changed: false, added: [], removed: [] }
    }

    const activeById = new Map<
      string,
      { id: string; name: string; tag: string; constructorId: ConstructorId; gridSlot?: number }
    >()
    for (const r of remotes) {
      if (r.id === this.playerCar.id) continue
      activeById.set(r.id, r)
    }

    let changed = false
    const added: string[] = []
    const removed: string[] = []

    // 1. Remove departed remote humans
    for (let i = this.cars.length - 1; i >= 0; i--) {
      const c = this.cars[i]
      if (c.isRemote && c.isHuman && !activeById.has(c.id)) {
        this.cars.splice(i, 1)
        this.netTargets.delete(c.id)
        this.prevPositions.delete(c.id)
        removed.push(c.id)
        changed = true
      }
    }

    // 2. Add new remote humans or update changed metadata
    for (const r of activeById.values()) {
      const existing = this.cars.find((c) => c.id === r.id)
      if (existing) {
        if (
          existing.name !== r.name ||
          existing.tag !== r.tag ||
          existing.constructorId !== r.constructorId
        ) {
          existing.name = r.name
          existing.tag = r.tag
          existing.constructorId = r.constructorId
          changed = true
        }
        continue
      }

      // If grid is full with bots, replace the lowest-priority trailing AI car with this real human!
      if (this.fillWithBots && this.cars.length >= this.targetGridSize) {
        let dropIdx = -1
        for (let i = this.cars.length - 1; i >= 0; i--) {
          if (!this.cars[i].isHuman && !this.cars[i].isPlayer) {
            dropIdx = i
            break
          }
        }
        if (dropIdx >= 0) {
          const [dropped] = this.cars.splice(dropIdx, 1)
          this.netTargets.delete(dropped.id)
          this.prevPositions.delete(dropped.id)
        }
      }

      const gridSlot = Math.min(9, Math.max(0, r.gridSlot ?? this.cars.length))
      const car = createCarState({
        id: r.id,
        name: r.name,
        tag: r.tag,
        isPlayer: false,
        isHuman: true,
        isRemote: true,
        constructorId: r.constructorId,
        tireCompound: 'soft',
        track: this.track,
        gridSlot,
      })
      this.cars.push(car)
      this.prevPositions.set(car.id, this.cars.length)

      // Immediately snap to any already-received pose so the peer appears at its true track position!
      const pose = cachedPoses?.get(r.id)
      if (pose) {
        this.ingestNetworkPose(pose)
      }
      added.push(r.id)
      changed = true
    }

    if (changed) {
      this.updateStandings()
    }
    return { changed, added, removed }
  }

  /** Ingests a compact quantized network pose for smooth 60 FPS dead-reckoning interpolation. */
  ingestNetworkPose(pose: QuantizedCarPose): boolean {
    const car = this.cars.find((c) => c.id === pose[0] && !c.isPlayer)
    if (!car) return false
    const decoded = decodeQuantizedPose(pose)
    const isFirst = !this.netTargets.has(car.id)
    const dist = Math.hypot(decoded.x - car.x, decoded.z - car.z)

    // Snap immediately on first pose or teleport/reset; otherwise blend smoothly every frame in step()
    if (isFirst || dist > 22) {
      car.x = decoded.x
      car.z = decoded.z
      car.yaw = decoded.yaw
      car.steerAngle = decoded.steerAngle
    }

    car.s = decoded.s
    car.d = decoded.d
    car.speed = decoded.speed
    car.vx = decoded.vx
    car.vz = decoded.vz
    car.drsOpen = decoded.drsOpen
    car.ersActive = decoded.ersActive
    car.drifting = decoded.drifting
    car.finished = decoded.finished
    car.lap = decoded.lap
    car.checkpointMask = decoded.checkpointMask
    car.totalDistance = decoded.totalDistance
    car.tireCompound = decoded.tireCompound
    car.tireGrip = decoded.tireGrip

    const sample = sampleTrackAtS(this.track, car.s)
    car.y = sample.y
    car.sampleIndex = sample.index

    this.netTargets.set(car.id, { ...decoded, ageSec: 0 })
    return true
  }

  /** Synchronizes race phase, clock, and start lights from the elected room host. */
  syncNetworkClock(phase: RacePhase, raceTimeMs: number, lightsLit: number): void {
    this.hostClockFreshSec = 4.5
    const prevPhase = this.phase
    const prevLights = this.lightsLit

    if (phase === 'countdown' || phase === 'racing' || phase === 'finished') {
      // Never pull a locally-finished player back out of finished state
      if (!(this.finishReported && phase !== 'finished')) {
        this.phase = phase
      }
    }
    this.raceTimeMs = raceTimeMs
    this.lightsLit = lightsLit

    if (this.phase === 'countdown' && lightsLit !== prevLights && lightsLit > 0) {
      this.callbacks.onLightsChange?.(lightsLit, false)
    } else if (prevPhase === 'countdown' && this.phase === 'racing') {
      this.callbacks.onLightsChange?.(0, true)
    }
  }

  private stepNetworkInterpolatedCar(car: CarState, dt: number): void {
    const target = this.netTargets.get(car.id)
    if (!target) return
    target.ageSec = Math.min(0.25, target.ageSec + dt)
    // Gentle bounded dead-reckoning lead (<= 110ms) keeps high-speed cars buttery smooth between 14 Hz ticks
    const leadSec = Math.min(0.11, target.ageSec)
    const predX = target.x + target.vx * leadSec
    const predZ = target.z + target.vz * leadSec

    const err = Math.hypot(predX - car.x, predZ - car.z)
    const posBlend = err > 22 ? 1 : 1 - Math.exp(-15 * dt)
    car.x += (predX - car.x) * posBlend
    car.z += (predZ - car.z) * posBlend

    let dyaw = (target.yaw - car.yaw) % (Math.PI * 2)
    if (dyaw > Math.PI) dyaw -= Math.PI * 2
    if (dyaw < -Math.PI) dyaw += Math.PI * 2
    car.yaw += dyaw * (err > 22 ? 1 : 1 - Math.exp(-16 * dt))
    car.steerAngle += (target.steerAngle - car.steerAngle) * (1 - Math.exp(-14 * dt))

    car.vx = target.vx
    car.vz = target.vz
    car.speed = target.speed

    const sample = sampleTrackAtS(this.track, car.s)
    car.y = sample.y
    car.sampleIndex = sample.index
  }

  /** Fixed-timestep simulation step (recommended dt = 1/60 s). */
  step(
    playerInput: CarInput,
    dt: number,
    options?: {
      skipRemotePhysics?: boolean
      isNetworkHost?: boolean
      remoteInputs?: Map<string, CarInput>
    },
  ): void {
    const isRemoteClient = Boolean(options?.skipRemotePhysics && options?.isNetworkHost === false)
    if (this.hostClockFreshSec > 0) {
      this.hostClockFreshSec = Math.max(0, this.hostClockFreshSec - dt)
    }

    // Dynamic rain envelope on Silverstone (passing storm on lap 2!)
    if (this.track.def.theme.dynamicRain) {
      const tSec = this.raceTimeMs / 1000
      const wave = 0.5 - 0.5 * Math.cos((tSec / 45) * Math.PI * 2)
      this.rainIntensity = Math.min(0.85, 0.12 + wave * 0.68)
    }

    // Start lights countdown sequence (5 lights: 0.55s apart -> random hold -> LIGHTS OUT!)
    if (this.phase === 'countdown') {
      const hostDrivingCountdown = isRemoteClient && this.hostClockFreshSec > 0
      if (!hostDrivingCountdown) {
        this.countdownSec += dt
        const nextLit = Math.min(5, Math.floor(this.countdownSec / 0.55))
        if (nextLit !== this.lightsLit) {
          this.lightsLit = nextLit
          this.callbacks.onLightsChange?.(this.lightsLit, false)
        }
      }
      // Allow engine revving on grid & keep remote peer positions synced
      for (const car of this.cars) {
        const networkControlled =
          (car.isRemote && options?.skipRemotePhysics) || (isRemoteClient && !car.isPlayer)
        if (networkControlled) {
          this.stepNetworkInterpolatedCar(car, dt)
          continue
        }
        const inp = car.isPlayer && !this.aiOnlyShowcase ? playerInput : { ...EMPTY_INPUT, throttle: 0.72 }
        stepCarPhysics(car, inp, this.track, this.cars, {
          mode: this.mode,
          arcadeDrs: this.arcadeDrs,
          rainIntensity: this.rainIntensity,
          raceTimeMs: 0,
          totalLaps: this.totalLaps,
          allowMotion: false,
        }, dt)
      }
      if (!hostDrivingCountdown && this.countdownSec >= this.countdownGoDelay) {
        this.phase = 'racing'
        this.lightsLit = 0
        // Jump-start launch timing bonus: holding sweet-spot throttle at lights out!
        if (!this.aiOnlyShowcase && playerInput.throttle > 0.5) {
          this.playerCar.launchBonus = 1.0
        }
        this.callbacks.onLightsChange?.(0, true)
      }
      return
    }

    this.raceTimeMs += dt * 1000
    const physOpts = {
      mode: this.mode,
      arcadeDrs: this.arcadeDrs,
      rainIntensity: this.rainIntensity,
      raceTimeMs: this.raceTimeMs,
      totalLaps: this.totalLaps,
      allowMotion: true,
      crashEvents: this.pendingCrashes,
    }

    for (const car of this.cars) {
      const networkControlled =
        (car.isRemote && options?.skipRemotePhysics) || (isRemoteClient && !car.isPlayer)
      if (networkControlled) {
        this.stepNetworkInterpolatedCar(car, dt)
        continue
      }

      let input: CarInput
      if (car.isPlayer && !this.aiOnlyShowcase && !car.finished) {
        input = playerInput
      } else if (car.isRemote && options?.remoteInputs?.has(car.id)) {
        input = options.remoteInputs.get(car.id)!
      } else {
        input = computeAiInput(car, {
          track: this.track,
          allCars: this.cars,
          mode: this.mode,
          rainIntensity: this.rainIntensity,
          raceTimeMs: this.raceTimeMs,
          totalLaps: this.totalLaps,
          enableRubberBand: this.enableRubberBand,
          dt,
          difficulty: this.difficulty,
        })
      }

      const res = stepCarPhysics(car, input, this.track, this.cars, physOpts, dt)
      if (res.enteredPit) this.callbacks.onPitEvent?.(car, 'enter')
      if (res.completedPit) this.callbacks.onPitEvent?.(car, 'complete')

      // Record ghost lap for local player
      if (car.isPlayer && !this.aiOnlyShowcase) {
        const lapElapsed = this.raceTimeMs - car.lapStartTimeMs
        this.ghostRecorder.record(car, lapElapsed)
      }

      if (res.lapCompleted && res.lapTimeMs !== null) {
        const racing = this.mode === 'timetrial' || this.playerLaps.length < this.totalLaps
        if (car.isPlayer && !this.aiOnlyShowcase && racing) this.playerLaps.push(res.lapTimeMs)
        if (car.isPlayer && !this.aiOnlyShowcase) {
          const recorded = this.ghostRecorder.finish(
            this.track.def.id,
            car.constructorId,
            car.name,
            res.lapTimeMs,
          )
          if (recorded && (!this.latestGhost || recorded.lapMs < this.latestGhost.lapMs)) {
            this.latestGhost = recorded
          }
          this.ghostRecorder.reset()
        }
        this.callbacks.onLapComplete?.(car, res.lapTimeMs)
      }
    }

    resolveCarCollisions(
      this.cars,
      this.track,
      this.pendingCrashes,
      isRemoteClient,
      this.raceTimeMs >= START_CONTACT_GRACE_MS,
    )
    if (this.pendingCrashes.length > 24) {
      this.pendingCrashes.splice(0, this.pendingCrashes.length - 24)
    }
    this.updateStandings()

    // Check finish condition for human player
    if (
      !this.aiOnlyShowcase &&
      this.mode !== 'timetrial' &&
      this.playerCar.finished &&
      !this.finishReported
    ) {
      this.finishReported = true
      this.phase = 'finished'
      this.callbacks.onFinish?.(this.buildSummary())
    }
  }

  updateStandings(): void {
    const sorted = [...this.cars].sort((a, b) => {
      if (a.finished && b.finished) {
        return (a.finishTimeMs ?? Infinity) - (b.finishTimeMs ?? Infinity)
      }
      if (a.finished) return -1
      if (b.finished) return 1
      return b.totalDistance - a.totalDistance
    })

    const leader = sorted[0]
    for (let i = 0; i < sorted.length; i++) {
      const car = sorted[i]
      const prevPos = this.prevPositions.get(car.id) ?? i + 1
      const newPos = i + 1
      car.position = newPos
      if (i === 0) {
        car.gapToLeaderMs = 0
      } else if (car.finished && leader.finishTimeMs !== null && car.finishTimeMs !== null) {
        car.gapToLeaderMs = Math.max(0, car.finishTimeMs - leader.finishTimeMs)
      } else {
        const distGap = Math.max(0, leader.totalDistance - car.totalDistance)
        const refSpeed = Math.max(32, (leader.speed + car.speed) * 0.5)
        car.gapToLeaderMs = Math.round((distGap / refSpeed) * 1000)
      }

      if (this.raceTimeMs > 2500 && newPos < prevPos && !car.finished) {
        car.overtakes += prevPos - newPos
        const passed = sorted[newPos] // car right behind now
        if (passed && car.isPlayer) {
          this.callbacks.onOvertake?.(car, passed)
        }
      }
      this.prevPositions.set(car.id, newPos)
    }
  }

  getOrderedCars(): CarState[] {
    return [...this.cars].sort((a, b) => a.position - b.position)
  }

  buildSummary(): RaceSummary {
    const ordered = this.getOrderedCars()
    const leader = ordered[0]
    const p = this.playerCar
    const pointsEarned = pointsForPosition(p.position)
    // Generous, rewarding F1 prize credit economy!
    const posBonus = Math.max(80, 380 - (p.position - 1) * 32)
    const overtakeBonus = Math.min(200, p.overtakes * 22)
    const cleanBonus = p.cleanLaps * 35
    const creditsEarned = posBonus + overtakeBonus + cleanBonus

    const botKpis: BotKpi[] = ordered
      .filter((c) => !c.isHuman)
      .map((c) => {
        const completedLaps = Math.max(1, c.lap - 1)
        const totalMs = c.finishTimeMs ?? this.raceTimeMs
        return {
          id: c.id,
          name: c.name,
          personality: c.personality ?? 'metronome',
          constructorId: c.constructorId,
          finishPos: c.position,
          avgLapMs: Math.round(totalMs / completedLaps),
          bestLapMs: c.bestLapMs,
          overtakes: c.overtakes,
          cleanLaps: c.cleanLaps,
          podium: c.position <= 3,
          dnf: false,
        }
      })

    let fastestLapId: string | null = null
    let fastest = Infinity
    for (const c of ordered) {
      if (c.bestLapMs !== null && c.bestLapMs < fastest) {
        fastest = c.bestLapMs
        fastestLapId = c.id
      }
    }

    return {
      trackId: this.track.def.id,
      mode: this.mode,
      position: p.position,
      totalCars: ordered.length,
      laps: this.totalLaps,
      bestLapMs: p.bestLapMs,
      totalTimeMs: Math.round(p.finishTimeMs ?? this.raceTimeMs),
      topSpeedKmh: Math.round(p.topSpeedKmh),
      overtakes: p.overtakes,
      cleanLaps: p.cleanLaps,
      creditsEarned,
      pointsEarned,
      newPersonalBest: false,
      newRaceBest: false,
      dailyContractCompleted: false,
      championshipWon: false,
      unlockedHyper: false,
      standings: ordered.map((c) => ({
        position: c.position,
        id: c.id,
        name: c.name,
        tag: c.tag,
        constructorId: c.constructorId,
        isPlayer: c.isPlayer,
        isHuman: c.isHuman,
        bestLapMs: c.bestLapMs,
        totalTimeMs: Math.round(c.finishTimeMs ?? this.raceTimeMs),
        gapMs: c.id === leader.id ? 0 : c.gapToLeaderMs,
        tireCompound: c.tireCompound,
        points: pointsForPosition(c.position),
      })),
      botKpis,
      playerLaps: [...this.playerLaps],
      fastestLapId,
    }
  }

  buildHumanTelemetry(fpsP50: number): HumanTelemetry {
    const p = this.playerCar
    const laps = Math.max(1, p.lap - 1)
    return {
      trackId: this.track.def.id,
      mode: this.mode,
      avgLapMs: Math.round((p.finishTimeMs ?? this.raceTimeMs) / laps),
      bestLapMs: p.bestLapMs,
      wallHitsPerLap: Math.round((p.wallHits / laps) * 100) / 100,
      driftUsageSec: Math.round(p.driftSec * 10) / 10,
      ersUsageSec: Math.round(p.ersUsedSec * 10) / 10,
      overtakes: p.overtakes,
      finishPos: p.position,
      completed: p.finished,
      fpsP50: Math.round(fpsP50),
    }
  }

  /** Compact keyframe snapshot for multiplayer Host Migration (well under 12 KiB). */
  exportKeyframe(): RaceKeyframe {
    return {
      trackId: this.track.def.id,
      mode: this.mode,
      phase: this.phase,
      raceTimeMs: Math.round(this.raceTimeMs),
      countdownSec: Math.round(this.countdownSec * 100) / 100,
      lightsLit: this.lightsLit,
      totalLaps: this.totalLaps,
      cars: this.cars.map((c) => ({
        id: c.id,
        s: Math.round(c.s * 10) / 10,
        d: Math.round(c.d * 100) / 100,
        x: Math.round(c.x * 100) / 100,
        z: Math.round(c.z * 100) / 100,
        yaw: Math.round(c.yaw * 1000) / 1000,
        vx: Math.round(c.vx * 10) / 10,
        vz: Math.round(c.vz * 10) / 10,
        speed: Math.round(c.speed * 10) / 10,
        lap: c.lap,
        cm: c.checkpointMask,
        td: Math.round(c.totalDistance * 10) / 10,
        ers: Math.round(c.ers),
        drs: c.drsOpen,
        ersOn: c.ersActive,
        drift: c.drifting,
        tire: c.tireCompound,
        tg: Math.round(c.tireGrip),
        fin: c.finished,
        ft: c.finishTimeMs !== null ? Math.round(c.finishTimeMs) : null,
        bl: c.bestLapMs !== null ? Math.round(c.bestLapMs) : null,
      })),
    }
  }

  /** Applies a host keyframe smoothly (preserving local player's buttery physics when requested). */
  applyKeyframe(kf: RaceKeyframe, preserveLocalPlayer = true): void {
    this.countdownSec = kf.countdownSec
    this.syncNetworkClock(kf.phase, kf.raceTimeMs, kf.lightsLit)

    const byId = new Map(this.cars.map((c) => [c.id, c]))
    for (const rc of kf.cars) {
      const car = byId.get(rc.id)
      if (!car) continue
      if (preserveLocalPlayer && car.isPlayer) continue
      car.s = rc.s
      car.d = rc.d
      car.x = rc.x
      car.z = rc.z
      car.yaw = rc.yaw
      car.vx = rc.vx
      car.vz = rc.vz
      car.speed = rc.speed
      car.lap = rc.lap
      car.checkpointMask = rc.cm
      car.totalDistance = rc.td
      car.ers = rc.ers
      car.drsOpen = rc.drs
      car.ersActive = rc.ersOn
      car.drifting = rc.drift
      car.tireCompound = rc.tire
      car.tireGrip = rc.tg
      car.finished = rc.fin
      car.finishTimeMs = rc.ft
      car.bestLapMs = rc.bl

      const sample = sampleTrackAtS(this.track, car.s)
      car.y = sample.y
      car.sampleIndex = sample.index
      this.netTargets.set(car.id, {
        id: car.id,
        s: car.s,
        d: car.d,
        x: car.x,
        z: car.z,
        yaw: car.yaw,
        speed: car.speed,
        vx: car.vx,
        vz: car.vz,
        steerAngle: car.steerAngle,
        drsOpen: car.drsOpen,
        ersActive: car.ersActive,
        drifting: car.drifting,
        finished: car.finished,
        lap: car.lap,
        checkpointMask: car.checkpointMask,
        totalDistance: car.totalDistance,
        tireCompound: car.tireCompound,
        tireGrip: car.tireGrip,
        receivedAtMs: 0,
        ageSec: 0,
      })
    }
    this.updateStandings()
  }
}
