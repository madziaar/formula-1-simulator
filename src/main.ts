import './style.css'
import { connectRealtime, type RealtimeConnection } from '../freebuff-realtime/browser.js'
import { RaceAudio } from './audio/sound'
import { buildPaddockRoster, computeAiInput, normalizeDifficulty } from './game/ai'
import {
  lapBoardKey,
  RACE_BOARD_LAPS,
  raceBoardKey,
  SEASON_BOARD,
  WINS_BOARD,
} from './game/boards'
import { CONSTRUCTOR_MAP } from './game/constructors'
import { decodeGhostLap, encodeGhostLap } from './game/ghost'
import { computeDriveByWireSensitivity, stepKeyboardSteering } from './game/physics'
import {
  applyRaceResultToProfile,
  createFreshChampionship,
  formatLapTime,
  loadLocalProfile,
  normalizeProfile,
  purchaseUpgrade,
  saveLocalProfile,
  unlockConstructor,
} from './game/profile'
import { mergeProfiles } from './game/profile-merge'
import { RaceSimulation } from './game/race'
import { sampleTrackAtS, showcaseStartS, TRACK_DEF_MAP, TRACK_ORDER } from './game/tracks'
import type {
  CameraMode,
  CarInput,
  ChatMessage,
  ConstructorId,
  Difficulty,
  GameMode,
  GhostLap,
  PlayerProfile,
  TrackId,
} from './game/types'
import { RacingRelay, type PeerInfo, type RelayInbound } from './net/relay'
import { RaceScene } from './render/scene'
import { FreebuffGameSDK, type ScoreReport } from './sdk/freebuff-game-sdk'
import { RaceHud, type RealtimeHudStatus, type TouchInputState } from './ui/hud'
import { GameOverlays, type LobbyPlayer, type LobbySettings } from './ui/overlays'

type AppScreen = 'title' | 'race' | 'garage' | 'podium' | 'lobby'

/** Remote saves wait this long after the last change, so a burst of changes is one request. */
const REMOTE_SAVE_DEBOUNCE_MS = 1500

class ApexGpApp {
  private sdk = new FreebuffGameSDK()
  private audio = new RaceAudio()
  private scene: RaceScene
  private hud: RaceHud
  private overlays: GameOverlays
  private profile: PlayerProfile
  private sim: RaceSimulation

  private screen: AppScreen = 'title'
  private selectedTrack: TrackId = 'monaco'
  private selectedLaps = 3
  private garagePreview: ConstructorId = 'apex'
  private currentRoom = 'public-1'
  private currentMode: GameMode = 'quick'
  private friendsWithBots = true
  /** Set by a room's start signal so every player races the same field; null in single player. */
  private roomDifficulty: Difficulty | null = null
  private roomSeed: number | null = null
  /** Session ids in the grid order the host sent with the start signal. */
  private roomGrid: string[] = []
  /** This player's ready-up in a friends lobby. */
  private lobbyReady = false
  /** The race a friends room is set up for (the host's choice; others mirror it). */
  private lobbySettings: LobbySettings = { trackId: 'monaco', laps: 3, withBots: true, difficulty: 'normal' }
  /** While on the results card in a room: refresh the table as friends finish. */
  private resultsRefreshAt = 0
  private lastSummary: ReturnType<RaceSimulation['buildSummary']> | null = null

  // Pure WASD / Arrow Drive-by-Wire Controls + Optional On-Screen Steering Wheel (ZERO auto-steering!)
  private keys = new Set<string>()
  private keySteerValue = 0
  private wheelSteerInput: number | null = null
  private gasPedalRaw = 0 // 0..1 linear pedal travel for W / Space
  private brakePedal = 0 // 0..1 progressive S / Down brake pedal

  private touch: TouchInputState = {
    left: false,
    right: false,
    brake: false,
    gas: false,
    ers: false,
    drift: false,
    drs: false,
    autoAccel: true,
  }
  private pendingReset = false

  private readonly localSessionId =
    typeof crypto !== 'undefined' && crypto.randomUUID
      ? crypto.randomUUID()
      : `sess_${Math.random().toString(36).slice(2)}_${Date.now()}`

  private chatMessages: ChatMessage[] = []
  private relay: RacingRelay | null = null
  private rtConn: RealtimeConnection | null = null
  private connectedRoom: string | null = null
  private rtStatus: RealtimeHudStatus = 'idle'
  private authRetriedRoom: string | null = null
  private connectedPeers: PeerInfo[] = []
  private lastRafMs = performance.now()
  private remoteSaveTimer: number | null = null

  constructor() {
    const canvas = document.getElementById('race-canvas') as HTMLCanvasElement
    const uiRoot = document.getElementById('ui-root') as HTMLDivElement

    this.scene = new RaceScene(canvas)
    this.profile = loadLocalProfile(this.sdk.player.userId, this.sdk.player.displayName)
    this.touch.autoAccel = Boolean(this.profile.settings.autoAccelMobile)
    this.garagePreview = this.profile.selectedConstructor
    this.audio.setMuted(this.profile.settings.muted)
    this.audio.setMusicEnabled(this.profile.settings.musicEnabled)
    this.scene.setCameraMode(this.profile.settings.camera)

    this.hud = new RaceHud({
      onToggleCamera: () => this.cycleCamera(),
      onToggleWheel: () => this.toggleSteeringWheel(),
      onToggleMute: () => this.toggleMute(),
      onToggleMusic: () => this.toggleMusic(),
      onToggleFullscreen: () => this.sdk.requestFullscreen('inline'),
      onCopyInvite: () => void this.copyInvite(),
      onHostRestartRace: () => this.hostRestartRace(),
      onExitToMenu: () => this.openTitleScreen(),
      onSendChat: (text) => this.sendChatMessage(text),
      onTouchState: (patch) => Object.assign(this.touch, patch),
      onToggleAutoAccel: (enabled) => {
        this.profile.settings.autoAccelMobile = enabled
        this.saveProgress()
      },
      onWheelSteer: (steer) => {
        this.wheelSteerInput = steer
      },
    })

    this.overlays = new GameOverlays({
      onPlayQuick: (trackId, laps) => {
        this.selectedLaps = laps
        this.startRace('quick', trackId, null, laps)
      },
      onPlayCampaign: () => {
        const idx = Math.min(TRACK_ORDER.length - 1, this.profile.championship.roundIndex)
        if (this.profile.championship.completedTracks.length >= TRACK_ORDER.length) {
          this.profile.championship = createFreshChampionship(
            this.sdk.player.userId,
            this.sdk.player.displayName,
            this.profile.selectedConstructor,
          )
          this.saveProgress()
        }
        this.startRace('campaign', TRACK_ORDER[idx])
      },
      onPlayTimeTrial: (trackId, ghostRaw) => {
        const ghost = ghostRaw ? decodeGhostLap(ghostRaw) : this.getPersonalGhost(trackId)
        this.startRace('timetrial', trackId, ghost)
      },
      onOpenGarage: () => this.openGarage(),
      onCloseGarage: () => this.openTitleScreen(),
      onSelectTrack: (trackId) => {
        this.selectedTrack = trackId
        this.audio.playUiClick()
        if (this.screen === 'title') {
          this.startTitleShowcase(trackId)
        }
      },
      onSetDifficulty: (difficulty) => {
        this.audio.playUiClick()
        this.profile.settings.difficulty = difficulty
        this.saveProgress()
      },
      onCreateFriendRoom: (withBots) => {
        this.friendsWithBots = withBots
        const code = generateJoinCode()
        this.currentRoom = `room-${code}`
        this.overlays.setState({ roomCode: code })
        this.lobbySettings = {
          trackId: this.selectedTrack,
          laps: this.selectedLaps,
          withBots,
          difficulty: normalizeDifficulty(this.profile.settings.difficulty),
        }
        this.openLobby()
        void this.copyInvite()
      },
      onJoinFriendRoom: (code, withBots) => {
        const cleanCode = code.trim().toUpperCase().replace(/^ROOM-/, '').replace(/[^A-Z0-9]/g, '').slice(0, 8)
        if (cleanCode.length < 4) return
        this.friendsWithBots = withBots
        this.currentRoom = `room-${cleanCode}`
        this.overlays.setState({ roomCode: cleanCode })
        this.sdk.trackTelemetry('invite_joined', { room: cleanCode, level: this.selectedTrack })
        this.openLobby()
      },
      onToggleFullscreen: () => this.sdk.requestFullscreen('inline'),
      onToggleMute: () => this.toggleMute(),
      onSetSetting: (patch) => {
        this.audio.unlock()
        this.audio.playUiClick()
        this.profile.settings = { ...this.profile.settings, ...patch }
        if (patch.muted !== undefined) {
          this.audio.setMuted(this.profile.settings.muted)
        }
        if (patch.musicEnabled !== undefined) {
          this.audio.setMusicEnabled(this.profile.settings.musicEnabled)
        }
        this.hud.setAudioLabels(this.profile.settings.muted, this.profile.settings.musicEnabled)
        if (patch.camera !== undefined) {
          this.scene.setCameraMode(this.profile.settings.camera)
          this.hud.setCameraLabel(this.profile.settings.camera)
        }
        if (patch.showSteeringWheel !== undefined) {
          this.hud.setWheelVisible(this.profile.settings.showSteeringWheel)
        }
        if (patch.autoAccelMobile !== undefined) {
          this.touch.autoAccel = this.profile.settings.autoAccelMobile
          this.hud.setAutoAccel(this.profile.settings.autoAccelMobile)
        }
        this.saveProgress()
      },
      onEditNickname: (name) => {
        void this.sdk.setNickname(name).then(() => {
          this.relay?.updateIdentity({
            handle: this.sdk.player.handle,
            tag: makeDriverTag(this.sdk.player.displayName),
          })
          if (this.screen === 'title') this.renderCurrentTitle()
        })
      },
      onSelectConstructor: (id) => {
        this.audio.unlock()
        this.audio.playUiClick()
        this.garagePreview = id
        this.scene.setGarageCar(id)
        this.overlays.renderGarage(this.profile, id)
      },
      onUnlockConstructor: (id) => {
        this.audio.unlock()
        const res = unlockConstructor(this.profile, id)
        if (!res.ok) {
          this.overlays.showToast(res.error ?? 'Insufficient credits.')
          return
        }
        this.audio.playRadioChime()
        this.overlays.showToast(`${CONSTRUCTOR_MAP[id].name} ready to race`)
        this.saveProgress()
        this.overlays.renderGarage(this.profile, id)
      },
      onBuyUpgrade: (stat) => {
        this.audio.unlock()
        const res = purchaseUpgrade(this.profile, stat)
        if (!res.ok) {
          this.overlays.showToast(res.error ?? 'Unable to upgrade.')
          return
        }
        this.audio.playRadioChime()
        this.overlays.showToast(`Upgraded ${stat} to level ${res.level}`)
        this.saveProgress()
        this.overlays.renderGarage(this.profile, this.garagePreview)
      },
      onSubmitFeedback: (payload) => this.sdk.submitFeedback(payload),
      onPromptSubscribe: (reason) => this.sdk.promptSubscribe(reason),
      onFetchLeaderboard: (board) => this.sdk.fetchLeaderboard(board, 10),
      onNextRace: (mode, trackId) => {
        this.selectedTrack = trackId
        this.startRace(mode, trackId, null, mode === 'quick' ? this.selectedLaps : undefined, true)
      },
      onReturnMenu: () => this.openTitleScreen(),
      onLobbyCopyInvite: () => void this.copyInvite(),
      onLobbyReady: (ready) => {
        this.audio.playUiClick()
        this.lobbyReady = ready
        this.relay?.setStage('lobby', ready)
        this.renderLobby()
      },
      onLobbyStart: () => this.hostStartRoomRace(),
      onLobbyLeave: () => this.openTitleScreen(),
      onLobbySettings: (patch) => {
        if (!(this.relay?.isHost ?? true)) return
        this.audio.playUiClick()
        this.lobbySettings = { ...this.lobbySettings, ...patch }
        this.relay?.updateIdentity({
          trackId: this.lobbySettings.trackId,
          laps: this.lobbySettings.laps,
          withBots: this.lobbySettings.withBots,
          diff: this.lobbySettings.difficulty,
        })
        if (patch.trackId) {
          this.selectedTrack = patch.trackId
          this.startTitleShowcase(patch.trackId)
        }
        this.renderLobby()
      },
      onLobbyJoinRace: () => {
        const host = this.hostPeer()
        if (!host) return
        this.friendsWithBots = host.identity.withBots ?? true
        this.roomDifficulty = host.identity.diff ?? 'normal'
        this.startRace('friends', host.identity.trackId, null, host.identity.laps ?? 3, false)
      },
      onBackToLobby: () => this.openLobby(),
    })

    uiRoot.append(this.hud.root, this.overlays.container)

    this.sim = this.createShowcaseSim('monaco')
    this.scene.loadSimulation(this.sim)
    this.scene.setViewMode('showcase')

    this.bindInputs()
    this.bindPersistence()
    this.seedInitialChat()
    this.refreshSocialHud()
    this.renderCurrentTitle()

    void this.bootAsync()
    requestAnimationFrame(this.loop)
  }

  private async bootAsync(): Promise<void> {
    this.sdk.onIdentityChange(() => {
      void this.restoreProgress().then(() => {
        if (this.screen === 'title') this.renderCurrentTitle()
      })
    })
    await this.sdk.ready()

    await this.restoreProgress()

    // Keep live player identity & relay synced if user entered a race before init finished
    if (this.screen === 'race' && this.sim?.playerCar) {
      this.sim.playerCar.name = this.sdk.player.displayName
      this.sim.playerCar.tag = makeDriverTag(this.sdk.player.displayName)
      this.relay?.updateIdentity({
        handle: this.sdk.player.handle,
        tag: makeDriverTag(this.sdk.player.displayName),
      })
      this.refreshSocialHud()
    }

    const p = this.sdk.initialParams
    if (p.level && p.level in TRACK_DEF_MAP) {
      this.selectedTrack = p.level as TrackId
      this.overlays.setState({ selectedTrack: this.selectedTrack })
    }
    if (p.room || p.code) {
      const code = (p.room || p.code)
        .replace(/^room-/i, '')
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, '')
        .slice(0, 8)
      if (code.length >= 4) {
        this.currentRoom = `room-${code}`
        this.overlays.setState({ roomCode: code })
        this.sdk.trackTelemetry('invite_joined', { room: code, level: this.selectedTrack })
        this.lobbySettings = { ...this.lobbySettings, trackId: this.selectedTrack }
        this.openLobby()
      }
    } else if (this.screen === 'title') {
      this.renderCurrentTitle()
    }

    if (this.sdk.autoFullscreenPrompt) {
      this.overlays.showAutoFullscreenPrompt(() => {
        this.audio.unlock()
        this.sdk.requestFullscreen('inline')
      })
    }
  }

  private createShowcaseSim(trackId: TrackId): RaceSimulation {
    const sim = new RaceSimulation({
      trackId,
      mode: 'quick',
      laps: 99,
      playerId: 'showcase',
      playerName: 'Showcase',
      playerTag: 'SHW',
      playerConstructor: 'bull',
      playerUpgrades: this.profile.upgrades,
      arcadeDrs: true,
      aiOnlyShowcase: true,
      enableRubberBand: false,
    })
    // Grid slots sit 16 m+ behind the line; start the field just past any dirt run instead.
    const startS = showcaseStartS(sim.track)
    if (startS !== null) sim.shiftShowcaseField(startS + 16)
    for (let i = 0; i < 240; i++) {
      sim.step(
        {
          throttle: 0,
          brake: 0,
          steer: 0,
          ers: false,
          drift: false,
          drs: false,
          pitRequest: false,
          pitQteTrigger: false,
          reset: false,
        },
        1 / 60,
      )
    }
    return sim
  }

  private startTitleShowcase(trackId: TrackId): void {
    this.sim = this.createShowcaseSim(trackId)
    this.scene.loadSimulation(this.sim)
    this.scene.setViewMode('showcase')
  }

  /** Opens (or returns to) the friends-room lobby, connecting to the room if needed. */
  private openLobby(): void {
    this.audio.unlock()
    this.screen = 'lobby'
    this.currentMode = 'friends'
    this.lobbyReady = false
    this.hud.setVisible(false)
    this.audio.updateCar(this.sim.playerCar, false, 0.016)
    if (!this.sim.aiOnlyShowcase || this.sim.track.def.id !== this.lobbySettings.trackId) {
      this.startTitleShowcase(this.lobbySettings.trackId)
    }
    const code = this.currentRoom.replace(/^room-/, '')
    this.sdk.syncParams({ room: code, mode: 'friends', level: this.lobbySettings.trackId })
    this.connectRoom(this.currentRoom, {
      trackId: this.lobbySettings.trackId,
      mode: 'friends',
      laps: this.lobbySettings.laps,
      withBots: this.lobbySettings.withBots,
    })
    this.relay?.updateIdentity({ diff: this.lobbySettings.difficulty })
    this.relay?.setStage('lobby', false)
    this.renderLobby()
  }

  private hostPeer(): PeerInfo | null {
    const hostId = this.relay?.currentHostId
    return this.connectedPeers.find((p) => p.connectionId === hostId) ?? null
  }

  private renderLobby(): void {
    if (this.screen !== 'lobby') return
    const isHost = this.relay?.isHost ?? true
    const host = this.hostPeer()
    if (!isHost && host) {
      // Guests see the race the host has set up.
      this.lobbySettings = {
        trackId: host.identity.trackId in TRACK_DEF_MAP ? host.identity.trackId : this.lobbySettings.trackId,
        laps: host.identity.laps ?? 3,
        withBots: host.identity.withBots ?? true,
        difficulty: host.identity.diff ?? 'normal',
      }
      if (this.sim.track.def.id !== this.lobbySettings.trackId) this.startTitleShowcase(this.lobbySettings.trackId)
    }
    const hostId = this.relay?.currentHostId ?? null
    const players: LobbyPlayer[] =
      this.connectedPeers.length > 0
        ? this.connectedPeers.map((p) => ({
            id: p.identity.session,
            handle: p.identity.handle,
            constructorId: p.identity.constructorId,
            isHost: p.connectionId === hostId,
            isYou: p.identity.session === this.localSessionId,
            ready: p.identity.ready === true,
            stage: p.identity.stage ?? 'lobby',
          }))
        : [
            {
              id: this.localSessionId,
              handle: this.sdk.player.handle,
              constructorId: this.profile.selectedConstructor,
              isHost: true,
              isYou: true,
              ready: false,
              stage: 'lobby',
            },
          ]
    this.overlays.renderLobby({
      code: this.currentRoom.replace(/^room-/, ''),
      status: this.rtStatus,
      isHost,
      players,
      settings: this.lobbySettings,
      ready: this.lobbyReady,
      raceInProgress: !isHost && host?.identity.stage === 'race',
    })
  }

  /** Host: start the race for everyone in the room, all on the same seed, rivals and grid. */
  private hostStartRoomRace(): void {
    const { trackId, laps, withBots, difficulty } = this.lobbySettings
    this.friendsWithBots = withBots
    this.selectedTrack = trackId
    this.selectedLaps = laps
    this.roomDifficulty = difficulty
    this.roomSeed = Math.floor(Math.random() * 100_000)
    this.roomGrid = this.connectedPeers.map((p) => p.identity.session)
    if (this.relay && this.connectedPeers.length > 1) {
      this.relay.broadcastRaceStart(trackId, 'friends', laps, withBots, difficulty, this.roomSeed)
    }
    this.startRace('friends', trackId, null, laps, false)
  }

  private openTitleScreen(): void {
    this.roomDifficulty = null
    this.roomSeed = null
    this.roomGrid = []
    this.lastSummary = null
    this.disconnectRoom()
    this.screen = 'title'
    this.hud.setVisible(false)
    this.audio.updateCar(this.sim.playerCar, false, 0.016)
    this.startTitleShowcase(this.selectedTrack)
    this.overlays.resetTitleNavigation()
    this.renderCurrentTitle()
  }

  private renderCurrentTitle(): void {
    const roster = this.buildRoster()
    this.overlays.setState({
      selectedTrack: this.selectedTrack,
      roomCode: this.currentRoom.startsWith('room-') ? this.currentRoom.slice(5) : '',
    })
    this.overlays.renderTitleScreen({
      profile: this.profile,
      playerHandle: this.sdk.player.handle,
      authenticated: this.sdk.player.authenticated,
      onlineCount: roster.filter((member) => member.isHuman).length,
    })
  }

  private openGarage(): void {
    this.audio.unlock()
    this.audio.playUiClick()
    this.screen = 'garage'
    this.hud.setVisible(false)
    this.audio.updateCar(this.sim.playerCar, false, 0.016)
    this.garagePreview = this.profile.selectedConstructor
    this.scene.setGarageCar(this.garagePreview)
    this.scene.setViewMode('garage')
    this.overlays.renderGarage(this.profile, this.garagePreview)
  }

  private getPersonalGhost(trackId: TrackId): GhostLap | null {
    const raw = this.profile.personalGhosts[trackId]
    return raw ? decodeGhostLap(raw) : null
  }

  private startRace(
    mode: GameMode,
    trackId: TrackId,
    explicitGhost?: GhostLap | null,
    lapsOverride?: number,
    broadcastStart = true,
  ): void {
    this.audio.unlock()
    this.audio.playUiClick()
    this.screen = 'race'
    this.currentMode = mode
    this.selectedTrack = trackId
    this.keySteerValue = 0
    this.wheelSteerInput = null
    this.gasPedalRaw = 0
    this.brakePedal = 0
    this.resetTouchState()

    const laps =
      lapsOverride ??
      (mode === 'quick' || mode === 'friends'
        ? this.selectedLaps
        : TRACK_DEF_MAP[trackId].defaultLaps)

    if (mode !== 'friends') {
      this.currentRoom = `public-${(TRACK_ORDER.indexOf(trackId) % 7) + 1}`
      this.sdk.syncParams({ mode, level: trackId })
    } else {
      const shortCode = this.currentRoom.replace(/^room-/, '')
      this.sdk.syncParams({ room: shortCode, mode: 'friends', level: trackId })
    }

    if (mode === 'quick' || mode === 'friends') {
      this.connectRoom(this.currentRoom, {
        trackId,
        mode,
        laps,
        withBots: mode === 'friends' ? this.friendsWithBots : true,
      })
    } else {
      this.disconnectRoom()
    }

    const fillWithBots = mode === 'friends' ? this.friendsWithBots : mode !== 'timetrial'
    const humanCount = Math.max(1, this.connectedPeers.length)
    const gridSize =
      mode === 'timetrial'
        ? 1
        : fillWithBots
          ? 10
          : Math.max(1, humanCount)
    const { playerGridSlot, remoteHumans } = this.buildGridAssignment(gridSize, fillWithBots)
    // Alone on the grid, the difficulty decides where the player starts; with friends, the room does.
    const soloGrid = remoteHumans.length === 0 && mode !== 'friends'
    const difficulty = this.roomDifficulty ?? normalizeDifficulty(this.profile.settings.difficulty)
    // A room race uses the seed the host sent; a host restart picks a new one for everybody.
    const seed =
      broadcastStart && this.relay?.isHost && mode === 'friends'
        ? (this.roomSeed = Math.floor(Math.random() * 100_000))
        : mode === 'friends'
          ? (this.roomSeed ?? Math.floor(Math.random() * 100_000))
          : Math.floor(Math.random() * 1_000_000)

    this.sim = new RaceSimulation(
      {
        trackId,
        mode,
        laps,
        playerId: this.localSessionId,
        playerName: this.sdk.player.displayName,
        playerTag: makeDriverTag(this.sdk.player.displayName),
        playerConstructor: this.profile.selectedConstructor,
        playerUpgrades: this.profile.upgrades,
        arcadeDrs: this.profile.settings.arcadeDrs,
        gridSize,
        fillWithBots,
        playerGridSlot: soloGrid ? undefined : playerGridSlot,
        remoteHumans,
        targetGhost: explicitGhost ?? this.getPersonalGhost(trackId),
        difficulty,
        seed,
      },
      {
        onLightsChange: (_lit, go) => {
          this.audio.playStartLight(go)
          if (go) {
            const msg =
              this.sim.playerCar.launchBonus > 0.5
                ? 'Perfect launch — lights out'
                : 'Lights out'
            this.hud.showBanner(msg, 2.0)
          }
        },
        onOvertake: (car, passed) => {
          this.audio.playRadioChime()
          this.hud.showBanner(`Passed ${passed.tag} — P${car.position}`, 1.7)
        },
        onLapComplete: (car, lapMs) => {
          if (!car.isPlayer) return
          this.audio.playRadioChime()
          if (this.currentMode === 'timetrial') {
            this.hud.showBanner(`Lap ${formatLapTime(lapMs)}`, 2.0)
            this.submitHotlapIfBest(trackId, lapMs)
          } else if (car.lap === this.sim.totalLaps) {
            this.hud.showBanner('Final lap', 2.2)
          } else if (!car.finished) {
            this.hud.showBanner(`Lap ${car.lap}/${this.sim.totalLaps}  ${formatLapTime(lapMs)}`, 1.8)
          }
        },
        onFinish: (rawSummary) => {
          this.handleRaceFinish(rawSummary)
        },
      },
    )

    // Seed any already-known peer poses immediately so peers appear in place on frame 1!
    const cachedPoses = this.relay?.getRemotePoses()
    if (cachedPoses && cachedPoses.size > 0) {
      for (const pose of cachedPoses.values()) {
        this.sim.ingestNetworkPose(pose)
      }
      this.sim.updateStandings()
    }

    // If Host starts/restarts a race while friends are connected, sync everyone together!
    if (
      broadcastStart &&
      this.relay?.isHost &&
      this.connectedPeers.length > 1 &&
      (mode === 'friends' || mode === 'quick')
    ) {
      this.relay.broadcastRaceStart(trackId, mode, laps, fillWithBots, difficulty, seed)
    }
    if (mode === 'friends') this.relay?.setStage('race')
    this.lastSummary = null

    this.overlays.clearScreen()
    this.scene.loadSimulation(this.sim)
    this.scene.setViewMode('race')
    this.hud.setVisible(true)
    this.hud.setCameraLabel(this.profile.settings.camera)
    this.hud.setWheelVisible(Boolean(this.profile.settings.showSteeringWheel))
    this.hud.setAudioLabels(this.profile.settings.muted, this.profile.settings.musicEnabled)
    this.refreshSocialHud()
    this.refreshMultiplayerHud()

    this.sdk.trackTelemetry('level_start', {
      trackId,
      mode,
      constructorId: this.profile.selectedConstructor,
    })
  }

  private submitHotlapIfBest(trackId: TrackId, lapMs: number): void {
    const prev = this.profile.bestLaps[trackId]
    if (prev === undefined || lapMs < prev) {
      this.profile.bestLaps[trackId] = lapMs
      const encoded = this.sim.latestGhost ? encodeGhostLap(this.sim.latestGhost) : null
      if (encoded) this.profile.personalGhosts[trackId] = encoded
      this.saveProgress()
      void this.sdk
        .reportScores([this.lapReport(trackId, lapMs, encoded)])
        .then(() => this.overlays.invalidateBoards())
    }
  }

  private lapReport(trackId: TrackId, lapMs: number, ghostData: string | null): ScoreReport {
    return {
      board: lapBoardKey(trackId),
      score: Math.round(lapMs),
      sortOrder: 'asc',
      metricLabel: 'Best lap (ms)',
      meta: { constructorId: this.profile.selectedConstructor, trackId },
      ghostData,
    }
  }

  /** Every personal best this profile holds, as board scores (the worker keeps the better one). */
  private personalBestReports(): ScoreReport[] {
    const meta = { constructorId: this.profile.selectedConstructor }
    const reports: ScoreReport[] = []
    for (const trackId of TRACK_ORDER) {
      const lap = this.profile.bestLaps[trackId]
      if (lap) reports.push(this.lapReport(trackId, lap, this.profile.personalGhosts[trackId] ?? null))
      const race = this.profile.bestRaces[trackId]
      if (race) {
        reports.push({
          board: raceBoardKey(trackId),
          score: Math.round(race),
          sortOrder: 'asc',
          metricLabel: `${RACE_BOARD_LAPS}-lap race (ms)`,
          meta: { ...meta, trackId },
        })
      }
    }
    if (this.profile.bestSeasonPoints > 0) {
      reports.push({
        board: SEASON_BOARD,
        score: this.profile.bestSeasonPoints,
        sortOrder: 'desc',
        metricLabel: 'Season points',
        meta,
      })
    }
    if (this.profile.wins > 0) {
      reports.push({ board: WINS_BOARD, score: this.profile.wins, sortOrder: 'desc', metricLabel: 'Wins', meta })
    }
    return reports
  }

  /**
   * Loads the server copy of this player's progress and merges it with this device's, so
   * neither side ever loses progress, then stores the result on both and posts any personal
   * best the boards are missing (bests set offline or before this player's first sync).
   */
  private async restoreProgress(): Promise<void> {
    const playerId = this.sdk.player.userId
    const remote = await this.sdk.loadRemoteProfile()
    const local = this.profile
    // Never pour one signed-in account's progress into another on a shared browser.
    const foreignLocal =
      typeof local.ownerId === 'string' &&
      local.ownerId.startsWith('fb:') &&
      playerId.startsWith('fb:') &&
      local.ownerId !== playerId
    const merged = foreignLocal ? remote : mergeProfiles(local, remote)
    this.profile = normalizeProfile(merged, playerId, this.sdk.player.displayName)
    this.profile.ownerId = playerId
    this.garagePreview = this.profile.selectedConstructor
    this.audio.setMuted(this.profile.settings.muted)
    this.audio.setMusicEnabled(this.profile.settings.musicEnabled)
    this.scene.setCameraMode(this.profile.settings.camera)
    this.saveProgress(true)
    void this.sdk
      .reportScores(this.personalBestReports(), { bridge: false })
      .then(() => this.overlays.invalidateBoards())
  }

  /** Saves locally now and on the server shortly after (debounced), or at once when asked. */
  private saveProgress(remoteNow = false): void {
    saveLocalProfile(this.profile)
    if (this.remoteSaveTimer !== null) window.clearTimeout(this.remoteSaveTimer)
    this.remoteSaveTimer = null
    if (remoteNow) {
      void this.sdk.saveRemoteProfile(this.profile)
      return
    }
    this.remoteSaveTimer = window.setTimeout(() => {
      this.remoteSaveTimer = null
      void this.sdk.saveRemoteProfile(this.profile)
    }, REMOTE_SAVE_DEBOUNCE_MS)
  }

  /** A save still waiting on its debounce is sent before the page goes away. */
  private bindPersistence(): void {
    const flush = () => {
      if (this.remoteSaveTimer === null) return
      window.clearTimeout(this.remoteSaveTimer)
      this.remoteSaveTimer = null
      void this.sdk.saveRemoteProfile(this.profile, { keepalive: true })
    }
    window.addEventListener('pagehide', flush)
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flush()
    })
  }

  private handleRaceFinish(rawSummary: ReturnType<RaceSimulation['buildSummary']>): void {
    const enriched = applyRaceResultToProfile(this.profile, rawSummary, this.sim.latestGhost)
    if (this.currentMode === 'friends' && this.relay) {
      // Everyone's results show your time, not just yours.
      this.relay.sendFinish(this.sim.playerCar.finishTimeMs ?? this.sim.raceTimeMs, this.sim.playerCar.bestLapMs)
      this.relay.setStage('results')
    }
    this.lastSummary = enriched
    this.resultsRefreshAt = performance.now() + 500
    this.screen = 'podium'
    this.hud.setVisible(false)
    this.scene.setViewMode('podium')
    this.audio.playRadioChime()

    const meta = { constructorId: this.profile.selectedConstructor, trackId: enriched.trackId }
    const reports: ScoreReport[] = []
    if (enriched.bestLapMs !== null) {
      const ghostRaw = this.sim.latestGhost ? encodeGhostLap(this.sim.latestGhost) : null
      reports.push(this.lapReport(enriched.trackId, enriched.bestLapMs, ghostRaw))
    }
    if (enriched.laps === RACE_BOARD_LAPS) {
      reports.push({
        board: raceBoardKey(enriched.trackId),
        score: Math.round(enriched.totalTimeMs),
        sortOrder: 'asc',
        metricLabel: `${RACE_BOARD_LAPS}-lap race (ms)`,
        meta,
      })
    }
    if (enriched.mode === 'campaign' && this.profile.bestSeasonPoints > 0) {
      reports.push({
        board: SEASON_BOARD,
        score: this.profile.bestSeasonPoints,
        sortOrder: 'desc',
        metricLabel: 'Season points',
        meta,
      })
    }
    if (enriched.position === 1 && this.profile.wins > 0) {
      reports.push({ board: WINS_BOARD, score: this.profile.wins, sortOrder: 'desc', metricLabel: 'Wins', meta })
    }
    void this.sdk.reportScores(reports).then(() => this.overlays.invalidateBoards())

    this.sdk.reportProgress({
      chapter: enriched.mode,
      level: enriched.trackId,
      completed: true,
      xpDelta: 120 + enriched.pointsEarned * 14,
      prizeId: enriched.unlockedHyper ? 'hyper-prototype-champion' : undefined,
      prizeLabel: enriched.unlockedHyper ? 'World Champion — Hyper Prototype' : undefined,
    })

    const humanTel = this.sim.buildHumanTelemetry(this.scene.getFpsP50())
    this.sdk.trackTelemetry('level_complete', {
      trackId: enriched.trackId,
      mode: enriched.mode,
      position: enriched.position,
      bestLapMs: enriched.bestLapMs ?? 0,
    })
    this.sdk.trackTelemetry('human_style', {
      trackId: humanTel.trackId,
      avgLapMs: humanTel.avgLapMs,
      wallHitsPerLap: humanTel.wallHitsPerLap,
      driftUsageSec: humanTel.driftUsageSec,
      ersUsageSec: humanTel.ersUsageSec,
      overtakes: humanTel.overtakes,
      fpsP50: humanTel.fpsP50,
    })
    void this.sdk.flushTelemetry(
      enriched.botKpis.map((b) => ({ ...b, trackId: enriched.trackId })),
    )
    this.saveProgress(true)

    this.overlays.renderPodiumSummary({
      summary: enriched,
      profile: this.profile,
      subscribed: this.sdk.subscribed,
    })
  }

  private buildGridAssignment(
    gridSize: number,
    fillWithBots: boolean,
  ): {
    playerGridSlot: number
    remoteHumans: Array<{
      id: string
      name: string
      tag: string
      constructorId: ConstructorId
      gridSlot: number
    }>
  } {
    const peerCount = Math.max(1, this.connectedPeers.length)
    const baseSlot = fillWithBots
      ? Math.min(5, Math.max(0, gridSize - peerCount))
      : 0

    let playerGridSlot = baseSlot
    const remoteHumans: Array<{
      id: string
      name: string
      tag: string
      constructorId: ConstructorId
      gridSlot: number
    }> = []

    // In a room, line up in the order the host sent with the start signal.
    const order = this.roomGrid
    const peers =
      order.length > 0
        ? [...this.connectedPeers].sort(
            (a, b) =>
              (order.indexOf(a.identity.session) + 1 || 99) - (order.indexOf(b.identity.session) + 1 || 99),
          )
        : this.connectedPeers
    peers.forEach((peer, idx) => {
      const slot = Math.min(Math.max(0, gridSize - 1), baseSlot + idx)
      if (peer.identity.session === this.localSessionId) {
        playerGridSlot = slot
      } else {
        remoteHumans.push({
          id: peer.identity.session,
          name: peer.identity.handle,
          tag: peer.identity.tag,
          constructorId: peer.identity.constructorId,
          gridSlot: slot,
        })
      }
    })

    return { playerGridSlot, remoteHumans }
  }

  private hostRestartRace(): void {
    if (this.screen !== 'race' || !this.relay?.isHost) return
    this.startRace(this.currentMode, this.selectedTrack, null, this.sim.totalLaps, true)
    this.hud.showBanner('Restarting race for all players', 2.0)
  }

  private disconnectRoom(): void {
    this.relay?.close()
    this.rtConn?.close()
    this.relay = null
    this.rtConn = null
    this.connectedRoom = null
    this.connectedPeers = []
    this.rtStatus = 'idle'
    this.refreshMultiplayerHud()
  }

  private connectRoom(
    room: string,
    identityMeta?: {
      trackId: TrackId
      mode: GameMode
      laps: number
      withBots: boolean
    },
  ): void {
    const nextMeta = identityMeta ?? {
      trackId: this.selectedTrack,
      mode: this.currentMode,
      laps: this.selectedLaps,
      withBots: this.currentMode === 'friends' ? this.friendsWithBots : true,
    }

    // Keep live socket intact when already connected/connecting to this same room!
    if (
      this.connectedRoom === room &&
      this.rtConn &&
      this.relay &&
      this.rtStatus !== 'offline'
    ) {
      this.relay.updateIdentity({
        handle: this.sdk.player.handle,
        tag: makeDriverTag(this.sdk.player.displayName),
        constructorId: this.profile.selectedConstructor,
        trackId: nextMeta.trackId,
        mode: nextMeta.mode,
        laps: nextMeta.laps,
        withBots: nextMeta.withBots,
      })
      this.refreshMultiplayerHud()
      return
    }

    this.relay?.close()
    this.rtConn?.close()
    this.connectedPeers = []
    this.connectedRoom = room
    this.rtStatus = 'connecting'
    this.refreshMultiplayerHud()

    const conn = connectRealtime({
      room,
      getHeaders: async () => {
        await this.sdk.ready()
        return this.sdk.getAuthHeaders()
      },
      onMessage: (raw) => {
        this.relay?.receive(raw as RelayInbound, this.screen === 'race' ? this.sim : null)
      },
      onStatus: (rawStatus) => {
        if (this.connectedRoom !== room) return
        if (rawStatus === 'connected') {
          this.rtStatus = 'connected'
          this.authRetriedRoom = null
        } else if (rawStatus === 'connecting') {
          this.rtStatus = this.rtStatus === 'connected' ? 'reconnecting' : 'connecting'
        } else if (rawStatus === 'disconnected') {
          this.rtStatus = 'reconnecting'
        } else if (rawStatus === 'unauthorized') {
          this.rtStatus = 'offline'
          if (this.authRetriedRoom !== room) {
            this.authRetriedRoom = room
            void this.sdk.refreshSession().then((ok) => {
              if (ok && this.connectedRoom === room && this.rtStatus === 'offline') {
                this.connectedRoom = null
                this.connectRoom(room, nextMeta)
              }
            })
          }
        } else if (rawStatus === 'closed') {
          this.rtStatus = 'idle'
        }
        this.refreshMultiplayerHud()
        if (this.screen === 'lobby') this.renderLobby()
      },
    })
    this.rtConn = conn

    this.relay = new RacingRelay(
      {
        session: this.localSessionId,
        handle: this.sdk.player.handle,
        tag: makeDriverTag(this.sdk.player.displayName),
        constructorId: this.profile.selectedConstructor,
        trackId: nextMeta.trackId,
        mode: nextMeta.mode,
        laps: nextMeta.laps,
        withBots: nextMeta.withBots,
      },
      conn,
      {
        onPeersChange: (peers, isHost, hostId) => {
          this.connectedPeers = peers

          if (
            this.screen === 'race' &&
            (this.currentMode === 'friends' || this.currentMode === 'quick')
          ) {
            // If joining a room whose Host is racing on a different track/bot setup, align seamlessly!
            if (!isHost && hostId) {
              const hostPeer = peers.find((p) => p.connectionId === hostId)
              if (hostPeer) {
                const hostTrack = hostPeer.identity.trackId
                const hostBots =
                  this.currentMode === 'friends'
                    ? (hostPeer.identity.withBots ?? true)
                    : true
                const hostLaps = hostPeer.identity.laps ?? this.sim.totalLaps
                if (
                  (hostTrack in TRACK_DEF_MAP && hostTrack !== this.sim.track.def.id) ||
                  (this.currentMode === 'friends' && hostBots !== this.sim.fillWithBots)
                ) {
                  this.selectedTrack = hostTrack
                  this.friendsWithBots = hostBots
                  this.startRace(this.currentMode, hostTrack, null, hostLaps, false)
                  this.hud.showBanner(`Synced to ${TRACK_DEF_MAP[hostTrack].city}`, 2.2)
                  return
                }
              }
            }

            // Spawn/update/remove remote human cars live on the active grid & 3D scene!
            const effectiveGrid = this.sim.fillWithBots
              ? this.sim.targetGridSize
              : Math.max(1, peers.length)
            const { playerGridSlot, remoteHumans } = this.buildGridAssignment(
              effectiveGrid,
              this.sim.fillWithBots,
            )
            if (!isHost && this.sim.phase === 'countdown') {
              this.sim.relocatePlayerToGridSlot(playerGridSlot)
            }
            const syncRes = this.sim.syncRemoteHumans(
              remoteHumans,
              this.relay?.getRemotePoses(),
            )
            if (syncRes.changed) {
              this.scene.syncCarVisuals(this.sim)
              if (syncRes.added.length > 0) {
                const joinedPeer = peers.find((p) => p.identity.session === syncRes.added[0])
                const joinedName = joinedPeer?.identity.handle ?? 'Racer'
                this.audio.playRadioChime()
                this.hud.showBanner(`${joinedName} joined the grid`, 2.2)
              }
            }
          }

          this.refreshSocialHud()
          this.refreshMultiplayerHud()
          if (this.screen === 'lobby') this.renderLobby()
        },
        onRemoteFinish: (finish) => {
          const car = this.sim.cars.find((c) => c.id === finish.id && c.isRemote)
          if (!car) return
          car.finished = true
          car.finishTimeMs = finish.finishTimeMs
          if (finish.bestLapMs !== null) car.bestLapMs = finish.bestLapMs
          this.sim.updateStandings()
        },
        onChat: (msg) => {
          this.pushChat(msg)
          if (!msg.isBot && this.screen === 'race') {
            this.hud.markChatUnread()
          }
        },
        onStartRace: (payload) => {
          if (this.screen !== 'garage') {
            if (payload.mode === 'friends') {
              this.friendsWithBots = payload.withBots
              this.roomDifficulty = payload.difficulty
              this.roomSeed = payload.seed
              this.roomGrid = payload.grid
            }
            this.selectedTrack = payload.trackId
            this.selectedLaps = payload.laps
            this.startRace(payload.mode, payload.trackId, null, payload.laps, false)
            this.hud.showBanner(`Race starting — ${TRACK_DEF_MAP[payload.trackId].city}`, 2.0)
          }
        },
        onKeyframe: (kf) => {
          if (
            this.screen === 'race' &&
            !this.relay?.isHost &&
            kf.trackId in TRACK_DEF_MAP &&
            kf.trackId !== this.sim.track.def.id
          ) {
            this.selectedTrack = kf.trackId
            this.startRace(this.currentMode, kf.trackId, null, kf.totalLaps, false)
            this.sim.applyKeyframe(kf, true)
            this.scene.syncCarVisuals(this.sim)
            this.hud.showBanner(`Synced to ${TRACK_DEF_MAP[kf.trackId].city}`, 2.2)
          }
        },
        onHostMigrated: (_newHost, becameHost) => {
          this.refreshMultiplayerHud()
          if (becameHost && this.screen === 'race') {
            this.hud.showBanner('Host migrated — you are host', 2.0)
          }
        },
      },
    )
  }

  private refreshMultiplayerHud(): void {
    const roomCode = this.currentRoom.startsWith('room-') ? this.currentRoom.slice(5) : null
    const humanCount = Math.max(1, this.connectedPeers.length)
    this.hud.setMultiplayerState({
      mode: this.currentMode,
      roomCode,
      status: this.rtStatus,
      humanCount,
      isHost: this.relay?.isHost ?? true,
    })
  }

  private async copyInvite(): Promise<void> {
    let code = this.currentRoom.startsWith('room-') ? this.currentRoom.slice(5) : ''
    if (!code) {
      code = generateJoinCode()
      this.currentRoom = `room-${code}`
      this.overlays.setState({ roomCode: code })
      this.connectRoom(this.currentRoom)
    }
    const params = { room: code, mode: 'friends', level: this.selectedTrack }
    this.sdk.syncParams(params)
    const res = await this.sdk.copyInviteLink(params)
    this.overlays.showToast(res.ok ? `Invite copied — code ${code}` : `Room code ${code}`)
  }

  private buildRoster() {
    const humans =
      this.connectedPeers.length > 0
        ? this.connectedPeers.map((p) => ({
            id: p.identity.session,
            handle: p.identity.handle,
            displayName: p.identity.handle,
            constructorId: p.identity.constructorId,
          }))
        : [
            {
              id: this.localSessionId,
              handle: this.sdk.player.handle,
              displayName: this.sdk.player.displayName,
              constructorId: this.profile.selectedConstructor,
            },
          ]
    return buildPaddockRoster(humans)
  }

  private refreshSocialHud(): void {
    this.hud.renderRoster(this.buildRoster())
    this.hud.renderChatMessages(this.chatMessages)
  }

  /** The chat opens empty: no made-up messages from other "players". */
  private seedInitialChat(): void {
    this.chatMessages = []
  }


  private pushChat(msg: ChatMessage): void {
    this.chatMessages.push(msg)
    if (this.chatMessages.length > 40) this.chatMessages.shift()
    this.hud.renderChatMessages(this.chatMessages)
  }

  private sendChatMessage(text: string): void {
    if (this.relay) {
      const sent = this.relay.sendChat(text)
      if (sent) this.pushChat(sent)
      return
    }
    const def = CONSTRUCTOR_MAP[this.profile.selectedConstructor]
    this.pushChat({
      id: `local_${Date.now()}`,
      sender: this.sdk.player.handle,
      tag: makeDriverTag(this.sdk.player.displayName),
      color: def.accentColor,
      text: text.slice(0, 140),
      at: Date.now(),
    })
  }

  private cycleCamera(): void {
    const order: CameraMode[] = ['chase', 'tcam', 'topdown']
    const next = order[(order.indexOf(this.profile.settings.camera) + 1) % order.length]
    this.profile.settings.camera = next
    this.scene.setCameraMode(next)
    this.hud.setCameraLabel(next)
    this.saveProgress()
  }

  private toggleSteeringWheel(): void {
    this.audio.unlock()
    this.audio.playUiClick()
    this.profile.settings.showSteeringWheel = !this.profile.settings.showSteeringWheel
    this.hud.setWheelVisible(this.profile.settings.showSteeringWheel)
    this.saveProgress()
  }

  private toggleMute(): void {
    this.audio.unlock()
    this.profile.settings.muted = !this.profile.settings.muted
    this.audio.setMuted(this.profile.settings.muted)
    this.hud.setAudioLabels(this.profile.settings.muted, this.profile.settings.musicEnabled)
    this.saveProgress()
  }

  private toggleMusic(): void {
    this.audio.unlock()
    this.profile.settings.musicEnabled = !this.profile.settings.musicEnabled
    this.audio.setMusicEnabled(this.profile.settings.musicEnabled)
    this.hud.setAudioLabels(this.profile.settings.muted, this.profile.settings.musicEnabled)
    this.saveProgress()
  }

  private bindInputs(): void {
    // Clicking the canvas only unlocks Web Audio (no mouse steering or mouse-click driving!)
    const canvas = document.getElementById('race-canvas')!
    canvas.addEventListener('pointerdown', () => {
      this.audio.unlock()
    })

    window.addEventListener('keydown', (e) => {
      if (this.hud.isChatFocused()) return
      if (document.activeElement instanceof HTMLInputElement) return

      const code = e.code
      this.keys.add(code)
      this.audio.unlock()

      // Esc leaves the garage and the results card, the screens over the paddock.
      if (code === 'Escape' && (this.screen === 'garage' || this.screen === 'podium')) {
        this.openTitleScreen()
        return
      }

      if (this.screen === 'race') {
        if (code === 'KeyC') this.cycleCamera()
        else if (code === 'KeyR') this.pendingReset = true
        else if (code === 'KeyT' || code === 'Enter') {
          e.preventDefault()
          this.hud.toggleChat(true)
        }
      }
      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(code)) {
        if (this.screen === 'race') e.preventDefault()
      }
    })

    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.code)
    })

    window.addEventListener('blur', () => {
      this.keys.clear()
      this.wheelSteerInput = null
      this.resetTouchState()
    })
  }

  /** Releases every touch control and restores the saved auto-throttle setting. */
  private resetTouchState(): void {
    const autoAccel = Boolean(this.profile.settings.autoAccelMobile)
    this.touch = {
      left: false,
      right: false,
      brake: false,
      gas: false,
      ers: false,
      drift: false,
      drs: false,
      autoAccel,
    }
    this.hud.releaseTouchControls()
    this.hud.setAutoAccel(autoAccel)
  }

  /** Dev server only: browser tests let the AI drive the player's car. */
  devAutopilot = false

  private readPlayerInput(dt: number): CarInput {
    if (import.meta.env.DEV && this.devAutopilot && this.sim.phase === 'racing') {
      return computeAiInput(this.sim.playerCar, {
        track: this.sim.track,
        allCars: this.sim.cars,
        mode: this.currentMode,
        rainIntensity: this.sim.rainIntensity,
        raceTimeMs: this.sim.raceTimeMs,
        totalLaps: this.sim.totalLaps,
        enableRubberBand: false,
        dt,
        boostPolicy: 'always',
      })
    }
    const isTouchDevice = 'ontouchstart' in window || navigator.maxTouchPoints > 0

    // Smooth Progressive Gas Pedal: W, ArrowUp, or Space all press gas smoothly; release to coast!
    const gasHeld =
      this.keys.has('Space') ||
      this.keys.has('KeyW') ||
      this.keys.has('ArrowUp') ||
      this.touch.gas ||
      (isTouchDevice && this.touch.autoAccel && !this.touch.brake)
    const brakeHeld =
      this.keys.has('KeyS') ||
      this.keys.has('ArrowDown') ||
      this.touch.brake

    if (brakeHeld) {
      // Braking immediately lifts the gas pedal cleanly
      this.gasPedalRaw = Math.max(0, this.gasPedalRaw - dt * 8.0)
      this.brakePedal = Math.min(1, this.brakePedal + dt * 3.8)
    } else {
      this.brakePedal = Math.max(0, this.brakePedal - dt * 5.5)
      if (gasHeld) {
        // Smoother progressive gas ramp-up (~0.69s to 100%) so tapping/feathering W or Space feels natural
        this.gasPedalRaw = Math.min(1, this.gasPedalRaw + dt * 1.45)
      } else {
        // Gentle release so lifting briefly modulates speed smoothly
        this.gasPedalRaw = Math.max(0, this.gasPedalRaw - dt * 2.1)
      }
    }
    // Smooth ease-in throttle curve for fine low-end modulation & full straight-line punch
    const throttle = Math.pow(this.gasPedalRaw, 1.35)

    // Progressive, Calm Drive-by-Wire Steering (Keyboard A/D OR On-Screen Steering Wheel):
    // Builds slowly while held (soft-capped so turns never feel sharp), glides slowly back to
    // straight-line driving on release, and straightens quickly when pressing the opposite arrow!
    const leftKey = this.keys.has('KeyA') || this.keys.has('ArrowLeft') || this.touch.left
    const rightKey = this.keys.has('KeyD') || this.keys.has('ArrowRight') || this.touch.right
    const keyDir = (rightKey ? 1 : 0) - (leftKey ? 1 : 0)
    const dbw = computeDriveByWireSensitivity(Math.max(0, this.sim.playerCar.speed))

    let steer = 0
    if (this.wheelSteerInput !== null) {
      // On-screen interactive steering wheel held: silky smooth direct steering!
      this.keySteerValue +=
        (this.wheelSteerInput - this.keySteerValue) * (1 - Math.exp(-16 * dt))
      steer = Math.max(-1, Math.min(1, this.keySteerValue))
    } else {
      const res = stepKeyboardSteering(this.keySteerValue, keyDir, dbw, dt)
      this.keySteerValue = res.nextRaw
      steer = res.steer
    }

    // Unified SHIFT for Straightaway Boost + DRS; separate skill Drift on E!
    const shiftHeld = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight')
    const drsPressed = shiftHeld || this.touch.drs || this.touch.ers
    const ersPressed = shiftHeld || this.touch.ers || this.touch.drs
    const driftPressed = this.keys.has('KeyE') || this.touch.drift

    const inp: CarInput = {
      throttle,
      brake: this.brakePedal,
      steer,
      ers: ersPressed,
      drift: driftPressed,
      drs: drsPressed,
      pitRequest: false,
      pitQteTrigger: false,
      reset: this.pendingReset,
    }
    this.pendingReset = false
    return inp
  }

  private loop = (nowMs: number): void => {
    const rawDt = Math.min(0.05, Math.max(0.001, (nowMs - this.lastRafMs) / 1000))
    this.lastRafMs = nowMs

    if (this.screen === 'race' || this.screen === 'title' || this.screen === 'podium' || this.screen === 'lobby') {
      const inp =
        this.screen === 'race'
          ? this.readPlayerInput(rawDt)
          : {
              throttle: 0,
              brake: 0,
              steer: 0,
              ers: false,
              drift: false,
              drs: false,
              pitRequest: false,
              pitQteTrigger: false,
              reset: false,
            }
      // Step smoothly every single render frame (substepped when dt > 20ms) so 60Hz/120Hz displays have ZERO frame-pacing jitter!
      const substeps = rawDt > 0.02 ? 2 : 1
      const stepDt = rawDt / substeps
      const isMultiplayerActive = this.screen === 'race' && this.connectedPeers.length > 1
      const isNetworkHost = this.relay?.isHost ?? true
      for (let s = 0; s < substeps; s++) {
        this.sim.step(inp, stepDt, {
          skipRemotePhysics: isMultiplayerActive,
          isNetworkHost,
        })
      }
    }

    // Drain physical crash events -> tumbling carbon debris + sparks + crash shake + crunch audio!
    if (this.sim.pendingCrashes.length > 0) {
      for (const crash of this.sim.pendingCrashes) {
        this.scene.emitCrashEffect(crash.x, crash.y, crash.z, crash.color, crash.severity)
        if (this.screen === 'race' && crash.involvesPlayer) {
          this.scene.triggerCrashShake(crash.severity)
          this.audio.playCrash(crash.severity, crash.isCarHit)
        }
      }
      this.sim.pendingCrashes.length = 0
    }

    // The title backdrop loops back before the leader reaches a dirt section.
    if (this.screen === 'title' && this.sim.aiOnlyShowcase) {
      const lead = this.sim.getOrderedCars()[0]
      if (lead && sampleTrackAtS(this.sim.track, lead.s + 45).onDirt) {
        this.startTitleShowcase(this.selectedTrack)
      }
    }

    if (this.screen === 'race') {
      this.hud.update(this.sim, rawDt)
      this.audio.updateCar(this.sim.playerCar, true, rawDt)
      this.relay?.flush(this.sim)
    } else {
      this.audio.updateCar(this.sim.playerCar, false, rawDt)
      // On the results card in a room: keep the race going for the others and refresh the table.
      if (this.screen === 'podium' && this.currentMode === 'friends' && this.relay) {
        this.relay.flush(this.sim)
        if (nowMs > this.resultsRefreshAt && this.lastSummary) {
          this.resultsRefreshAt = nowMs + 500
          const fresh = this.sim.buildSummary()
          this.overlays.updateClassification({
            ...this.lastSummary,
            standings: fresh.standings,
            fastestLapId: fresh.fastestLapId,
          })
        }
      }
    }

    this.scene.render(this.sim, rawDt)
    requestAnimationFrame(this.loop)
  }
}

function makeDriverTag(name: string): string {
  const clean = name.replace(/[^a-zA-Z0-9]/g, '').toUpperCase()
  return (clean.slice(0, 3) || 'YOU').padEnd(3, 'X')
}

function generateJoinCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  let out = ''
  for (let i = 0; i < 4; i++) {
    out += chars[Math.floor(Math.random() * chars.length)]
  }
  return out
}

const app = new ApexGpApp()
// Dev server only (stripped from builds): lets browser tests read the race and steer.
if (import.meta.env.DEV) Object.assign(window, { __f1sim: app })
