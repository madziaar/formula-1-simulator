import type { CircuitPlan } from './circuit-plan'

export type TrackId =
  | 'monaco'
  | 'venice'
  | 'milan'
  | 'tokyo'
  | 'vegas'
  | 'silverstone'
  | 'singapore'

export type ConstructorId =
  | 'apex'
  | 'silver'
  | 'rosso'
  | 'bull'
  | 'papaya'
  | 'emerald'
  | 'hyper'

export type GameMode = 'quick' | 'campaign' | 'friends' | 'timetrial'

export type TireCompound = 'soft' | 'medium' | 'hard'

export type CameraMode = 'chase' | 'tcam' | 'topdown'

export type UpgradeStat = 'power' | 'aero' | 'ers' | 'brakes' | 'chassis'

/** Rival strength, chosen on the home screen and saved in the profile. */
export type Difficulty = 'easy' | 'normal' | 'hard'

export type AiPersonality =
  | 'late_braker'
  | 'metronome'
  | 'slipstream_hunter'
  | 'street_drifter'
  | 'defensive_blocker'
  | 'rookie_wildcard'

export interface UpgradeLevels {
  power: number
  aero: number
  ers: number
  brakes: number
  chassis: number
}

export interface ConstructorDef {
  id: ConstructorId
  name: string
  shortName: string
  tagline: string
  specialty: string
  unlockCost: number
  championshipUnlock?: boolean
  primaryColor: string
  secondaryColor: string
  accentColor: string
  helmetColor: string
  ratings: {
    topSpeed: number
    acceleration: number
    downforce: number
    ersEfficiency: number
    tireEndurance: number
    driftBoost: number
  }
}

export interface CarSpecs {
  topSpeedMps: number
  accelMps2: number
  brakeMps2: number
  gripFactor: number
  downforceFactor: number
  ersCapacity: number
  ersRegenRate: number
  ersDrainRate: number
  ersBoostMps: number
  drsBonusMps: number
  driftControl: number
  driftChargeMult: number
  tireWearMult: number
  rainGripMult: number
}

export interface CarInput {
  throttle: number // 0..1 progressive gas pedal
  brake: number // 0..1 progressive brake pedal
  steer: number // -1 (left) .. 1 (right) analog steering wheel
  ers: boolean
  drift: boolean
  drs: boolean
  pitRequest: boolean
  pitQteTrigger: boolean
  reset: boolean
}

export interface PitStopState {
  phase: 'none' | 'entering' | 'box' | 'exiting'
  timer: number
  duration: number
  qtePos: number
  qteTargetStart: number
  qteTargetEnd: number
  qteResolved: boolean
  qteHit: boolean
  targetCompound: TireCompound
}

export interface CrashEvent {
  x: number
  y: number
  z: number
  severity: number // 0..1
  isCarHit: boolean
  color: string
  involvesPlayer: boolean
}

export interface CarState {
  id: string
  name: string
  tag: string
  isPlayer: boolean
  isHuman: boolean
  isRemote: boolean
  constructorId: ConstructorId
  personality?: AiPersonality
  skill: number
  // World-space kinematics
  x: number
  y: number
  z: number
  yaw: number // radians; forward = (sin(yaw), cos(yaw))
  vx: number
  vz: number
  angularVel: number // rad/s real oversteer/crash spin rate
  speed: number // m/s signed along heading
  lateralSpeed: number // m/s along right axis
  steerAngle: number // current steering wheel angle -1..1
  slipAngle: number // radians
  // Track spline state
  s: number
  d: number
  sampleIndex: number
  totalDistance: number
  // Race lap & checkpoint anti-cheat
  lap: number
  checkpointMask: number
  lapStartTimeMs: number
  lastLapMs: number | null
  bestLapMs: number | null
  finished: boolean
  finishTimeMs: number | null
  position: number
  gapToLeaderMs: number
  // F1 systems & damage
  gear: number
  rpm: number
  throttlePedal: number // 0..1 current smooth gas pedal display
  brakePedal: number // 0..1 current smooth brake pedal display
  ers: number
  ersActive: boolean
  drsAvailable: boolean
  drsOpen: boolean
  drifting: boolean
  spinning: boolean // true when exceeding tire grip into oversteer spin-out!
  gripOverload: number // 0..2 ratio of cornering load vs max tire grip
  driftCharge: number
  slipstreamStrength: number
  slipstreamTargetId: string | null
  tireCompound: TireCompound
  tireGrip: number
  damage: number // 0 (pristine) .. 100 (heavy aero/wing damage, repaired in pits)
  impactFlash: number // 0..1 decays rapidly after crash for shake/HUD
  onKerb: boolean
  onDirt: boolean
  wallScrape: number
  pit: PitStopState
  // Telemetry & stats
  topSpeedKmh: number
  overtakes: number
  wallHits: number
  crashes: number
  cleanLapFlag: boolean
  cleanLaps: number
  ersUsedSec: number
  driftSec: number
  launchBonus: number
  // AI internals
  aiTargetD: number
  aiLaneTimer: number
  aiDefendCooldown: number
  aiErrorTimer: number
  aiErrorBias: number
  aiReactionBuffer: number
  aiTargetSpeed: number
  /** Side (+1 right, -1 left, 0 none) this AI has committed to for a pass. */
  aiCommitSide: number
  /** Side it is covering against a car behind (0 when not defending). */
  aiDefendSide: number
  /** Current driving error, if any, and how long it lasts. */
  aiMistake: 'none' | 'late_brake' | 'wide' | 'lift'
  aiMistakeTimer: number
  /** Seconds without progress along the track while racing (triggers a reset to the road). */
  aiStuckTimer: number
  aiLastDistance: number
  /** Seconds spent stuck behind the same car; the longer, the bolder the pass attempt. */
  aiFollowTime: number
  /** Whether this AI is deploying Turbo (held until the reason to deploy ends). */
  aiBoosting: boolean
  /** Per-car random stream (mistake timing, pace wobble), seeded from the race seed. */
  aiRng: number
  // Specs snapshot
  specs: CarSpecs
}

export interface TrackControlPoint {
  x: number
  z: number
  y: number
  halfWidth: number
}

export interface TrackZone {
  startFrac: number
  endFrac: number
}

export interface TrackTheme {
  skyTop: string
  skyBottom: string
  fogColor: string
  fogNear: number
  fogFar: number
  ambientColor: string
  ambientIntensity: number
  sunColor: string
  sunIntensity: number
  sunPosition: [number, number, number]
  asphaltColor: string
  kerbA: string
  kerbB: string
  barrierA: string
  barrierB: string
  groundColor: string
  accentNeon?: string
  isNight: boolean
  rainIntensity: number
  dynamicRain: boolean
  hasFireworks: boolean
  roadStyle: 'street' | 'cobble' | 'highway'
  sceneryKind:
    | 'monaco'
    | 'venice'
    | 'milan'
    | 'tokyo'
    | 'vegas'
    | 'silverstone'
    | 'singapore'
}

/** A named corner, for corner markers, the minimap and the HUD's next-corner cue. */
export interface TrackCorner {
  number: number
  name: string
  /** Arc distance where the corner's arc begins, its apex, and where it ends (m). */
  startS: number
  apexS: number
  endS: number
  direction: 'left' | 'right'
  /** Total turn (degrees) and tightest radius (m). */
  angle: number
  radius: number
}

export interface TrackDefinition {
  id: TrackId
  name: string
  city: string
  country: string
  flag: string
  description: string
  /** A few words on what makes the layout itself, for the pre-race preview. */
  character: string[]
  difficulty: 'Tutorial' | 'Rookie' | 'Club' | 'Pro' | 'Pro+' | 'Expert' | 'Master'
  stage: number // 1..7 escalating campaign progression
  botDifficultyMult: number // rival skill scale per Season round (later rounds field sharper drivers)
  defaultLaps: number
  /** A quick lap for a works car, used for board bounds and the daily hotlap target. */
  targetLapMs: number
  /** The layout: straights and corners from the start line (src/game/circuits.ts). */
  plan: CircuitPlan
  theme: TrackTheme
}

export interface TrackSample {
  index: number
  s: number
  x: number
  y: number
  z: number
  tx: number
  tz: number
  nx: number
  nz: number
  slope: number
  curvature: number
  halfWidth: number
  drsZone: boolean
  inTunnel: boolean
  onBridge: boolean
  onDirt: boolean
  pitZone: boolean
  brakingLevel: 0 | 1 | 2
  safeSpeedMps: number
  sector: 0 | 1 | 2 | 3
}

export interface CompiledTrack {
  def: TrackDefinition
  samples: TrackSample[]
  /** Named corners with distances on this compiled loop. */
  corners: TrackCorner[]
  length: number
  stepLen: number
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number }
}

export interface GhostSample {
  tMs: number
  s: number
  d: number
  yaw: number
  drs: boolean
  ers: boolean
}

export interface GhostLap {
  trackId: TrackId
  constructorId: ConstructorId
  driverName: string
  lapMs: number
  samples: GhostSample[]
}

export type RacePhase = 'menu' | 'countdown' | 'racing' | 'finished'

export interface ChatMessage {
  id: string
  sender: string
  tag?: string
  color?: string
  text: string
  at: number
  isBot?: boolean
}

export interface PaddockMember {
  id: string
  handle: string
  displayName: string
  constructorId: ConstructorId
  elo: number
  isHuman: boolean
  status: 'in_race' | 'paddock' | 'hotlap'
}

export interface BotKpi {
  id: string
  name: string
  personality: AiPersonality
  constructorId: ConstructorId
  finishPos: number
  avgLapMs: number
  bestLapMs: number | null
  overtakes: number
  cleanLaps: number
  podium: boolean
  dnf: boolean
}

export interface HumanTelemetry {
  trackId: TrackId
  mode: GameMode
  avgLapMs: number
  bestLapMs: number | null
  wallHitsPerLap: number
  driftUsageSec: number
  ersUsageSec: number
  overtakes: number
  finishPos: number
  completed: boolean
  fpsP50: number
}

export interface CampaignStanding {
  id: string
  name: string
  tag: string
  constructorId: ConstructorId
  points: number
  wins: number
  isPlayer: boolean
}

export interface ChampionshipState {
  active: boolean
  roundIndex: number
  completedTracks: TrackId[]
  standings: CampaignStanding[]
  championAwarded: boolean
}

export interface DailyContract {
  dateKey: string
  trackId: TrackId
  targetLapMs: number
  rewardCredits: number
  completed: boolean
}

export interface PlayerProfile {
  credits: number
  xp: number
  selectedConstructor: ConstructorId
  unlockedConstructors: ConstructorId[]
  upgrades: UpgradeLevels
  bestLaps: Partial<Record<TrackId, number>>
  personalGhosts: Partial<Record<TrackId, string>>
  /** Best finish time of a full-length (RACE_BOARD_LAPS) race per circuit. */
  bestRaces: Partial<Record<TrackId, number>>
  /** Most points scored in one Season. */
  bestSeasonPoints: number
  championship: ChampionshipState
  racesCompleted: number
  wins: number
  podiums: number
  streakDays: number
  lastPlayDate: string
  dailyContract: DailyContract
  settings: {
    camera: CameraMode
    muted: boolean
    musicEnabled: boolean
    autoAccelMobile: boolean
    arcadeDrs: boolean
    mouseSteering: boolean
    showSteeringWheel: boolean
    /** Rival strength; older saves without it race on Normal. */
    difficulty?: Difficulty
  }
  /** Circuit layout the bests above were set on (2 since the circuits were redrawn). */
  circuitLayout?: number
  /** Bests from the first circuit layouts, kept aside (they are for different roads). */
  legacyBestLaps?: Partial<Record<TrackId, number>>
  legacyBestRaces?: Partial<Record<TrackId, number>>
  /** Wall-clock time of the last save; breaks ties when merging two copies. */
  savedAt?: number
  /** Player id this copy was last synced for. */
  ownerId?: string
}

export interface RaceSummary {
  trackId: TrackId
  mode: GameMode
  position: number
  totalCars: number
  laps: number
  bestLapMs: number | null
  totalTimeMs: number
  topSpeedKmh: number
  overtakes: number
  cleanLaps: number
  creditsEarned: number
  pointsEarned: number
  newPersonalBest: boolean
  newRaceBest: boolean
  dailyContractCompleted: boolean
  championshipWon: boolean
  unlockedHyper: boolean
  standings: Array<{
    position: number
    id: string
    name: string
    tag: string
    constructorId: ConstructorId
    isPlayer: boolean
    isHuman: boolean
    bestLapMs: number | null
    totalTimeMs: number
    gapMs: number
    tireCompound: TireCompound
    points: number
  }>
  botKpis: BotKpi[]
  /** The player's lap times, in order. */
  playerLaps?: number[]
  /** Id of the car that set the fastest lap of the race. */
  fastestLapId?: string | null
}
