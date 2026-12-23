import {
  CONSTRUCTOR_MAP,
  CONSTRUCTORS,
  getUpgradeCost,
  MAX_UPGRADE_LEVEL,
  UPGRADE_DEFS,
} from '../game/constructors'
import {
  boardKeyFor,
  RACE_BOARD_LAPS,
  type BoardMetric,
} from '../game/boards'
import { DIFFICULTIES, DIFFICULTY_LABELS, normalizeDifficulty } from '../game/ai'
import { formatGap, formatLapTime } from '../game/profile'
import { getCompiledTrack, TRACK_DEF_MAP, TRACK_ORDER } from '../game/tracks'
import type {
  ConstructorId,
  Difficulty,
  GameMode,
  PlayerProfile,
  RaceSummary,
  TrackId,
  UpgradeStat,
} from '../game/types'
import type { LeaderboardPage } from '../sdk/freebuff-game-sdk'
import { circuitFacts, drawCircuit, fitCircuit } from './circuit-map'
import { iconSvg } from './icons'

export interface OverlayCallbacks {
  onPlayQuick: (trackId: TrackId, laps: number) => void
  onPlayCampaign: () => void
  onPlayTimeTrial: (trackId: TrackId, ghostRaw?: string | null) => void
  onOpenGarage: () => void
  onCloseGarage: () => void
  onSelectTrack: (trackId: TrackId) => void
  onSetDifficulty: (difficulty: Difficulty) => void
  onCreateFriendRoom: (withBots: boolean) => void
  onJoinFriendRoom: (code: string, withBots: boolean) => void
  onToggleFullscreen: () => void
  onToggleMute: () => void
  onEditNickname: (name: string) => void
  onSelectConstructor: (id: ConstructorId) => void
  onUnlockConstructor: (id: ConstructorId) => void
  onBuyUpgrade: (stat: UpgradeStat) => void
  onSubmitFeedback: (payload: {
    context: string
    vote: 'up' | 'down'
    tags: string[]
    note: string
  }) => Promise<boolean>
  onPromptSubscribe: (reason: string) => void
  onFetchLeaderboard: (board: string) => Promise<LeaderboardPage>
  onNextRace: (mode: GameMode, trackId: TrackId) => void
  onReturnMenu: () => void
  onLobbyCopyInvite: () => void
  onLobbyReady: (ready: boolean) => void
  onLobbyStart: () => void
  onLobbyLeave: () => void
  onLobbySettings: (patch: Partial<LobbySettings>) => void
  onLobbyJoinRace: () => void
  onBackToLobby: () => void
}

export interface LobbySettings {
  trackId: TrackId
  laps: number
  withBots: boolean
  difficulty: Difficulty
}

export interface LobbyPlayer {
  id: string
  handle: string
  constructorId: ConstructorId
  isHost: boolean
  isYou: boolean
  ready: boolean
  stage: 'lobby' | 'race' | 'results'
}

/** Everything the friends-room lobby shows. */
export interface LobbyView {
  code: string
  status: 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'offline'
  isHost: boolean
  players: LobbyPlayer[]
  settings: LobbySettings
  ready: boolean
  /** The host is mid-race: a newcomer can drop straight in. */
  raceInProgress: boolean
}

const TRACK_CODES: Record<TrackId, string> = {
  monaco: 'MC',
  venice: 'IT',
  milan: 'IT',
  tokyo: 'JP',
  vegas: 'US',
  silverstone: 'GB',
  singapore: 'SG',
}

const SHORT_TRACK_NAMES: Record<TrackId, string> = {
  monaco: 'Monte Carlo',
  venice: 'Venice Canal',
  milan: 'Milan Piazza',
  tokyo: 'Tokyo Neon',
  vegas: 'Vegas Strip',
  silverstone: 'Silverstone',
  singapore: 'Marina Bay',
}

const METRIC_TABS: ReadonlyArray<[BoardMetric, string]> = [
  ['lap', 'Best lap'],
  ['race', 'Race'],
  ['season', 'Season'],
  ['wins', 'Wins'],
]

/** Boards are re-read at most this often while the player flips tabs and circuits. */
const BOARD_CACHE_MS = 30_000

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
}

export class GameOverlays {
  readonly container = document.createElement('div')
  private toastEl = document.createElement('div')
  private toastTimer: number | null = null
  private selectedTrack: TrackId = 'monaco'
  private selectedLaps = 3
  private friendsWithBots = true
  private currentRoomCode = ''
  private boardMetric: BoardMetric = 'lap'
  private boardCache = new Map<string, { at: number; page: LeaderboardPage }>()
  private boardEl: HTMLDivElement | null = null
  private boardProfile: PlayerProfile | null = null
  private boardRequest = 0

  constructor(private cb: OverlayCallbacks) {
    this.toastEl.className = 'toast hidden'
    this.container.appendChild(this.toastEl)
  }

  setState(state: { selectedTrack?: TrackId; roomCode?: string }): void {
    if (state.selectedTrack) this.selectedTrack = state.selectedTrack
    if (state.roomCode !== undefined) this.currentRoomCode = state.roomCode
  }

  showToast(text: string): void {
    this.toastEl.textContent = text
    this.toastEl.classList.remove('hidden')
    if (this.toastTimer !== null) clearTimeout(this.toastTimer)
    this.toastTimer = window.setTimeout(() => {
      this.toastEl.classList.add('hidden')
    }, 2800)
  }

  clearScreen(): void {
    for (const child of [...this.container.children]) {
      if (child !== this.toastEl) child.remove()
    }
  }

  showAutoFullscreenPrompt(onActivate: () => void): void {
    const ov = document.createElement('div')
    ov.className = 'autofs-overlay pointer-on'
    ov.innerHTML = `
      <div class="dialog-panel" style="padding:24px 28px;text-align:center;max-width:360px">
        <div class="title-logo sm" style="margin:0 auto 14px"><span>Formula 1</span><span>Simulator</span></div>
        <h2 style="margin:0 0 14px;font-size:var(--font-size-heading);font-weight:600">Enter fullscreen</h2>
        <button class="btn primary" type="button" style="width:100%">Continue</button>
      </div>
    `
    const trigger = () => {
      ov.remove()
      window.removeEventListener('keydown', trigger)
      onActivate()
    }
    ov.addEventListener('pointerdown', trigger, { once: true })
    window.addEventListener('keydown', trigger, { once: true })
    this.container.appendChild(ov)
  }

  /** Renders the Title Screen over the live animated 3D street showcase using Freebuff matte islands. */
  renderTitleScreen(params: {
    profile: PlayerProfile
    playerHandle: string
    authenticated: boolean
    onlineCount: number
  }): void {
    this.clearScreen()
    const { profile, playerHandle, authenticated, onlineCount } = params
    const curConstructor = CONSTRUCTOR_MAP[profile.selectedConstructor] ?? CONSTRUCTOR_MAP.apex
    const daily = profile.dailyContract
    const dailyTrack = TRACK_DEF_MAP[daily.trackId]

    const wrap = document.createElement('div')
    wrap.className = 'title-overlay'

    // Grid: title lockup and profile on top, the leaderboard down the right, the launch card below
    const topBar = document.createElement('div')
    topBar.className = 'title-top-bar'

    const brand = document.createElement('div')
    brand.className = 'title-lockup'
    brand.innerHTML = `
      <h1 class="title-logo"><span>Formula 1</span><span>Simulator</span></h1>
      <div class="title-tag">Street racing · ${TRACK_ORDER.length} world cities</div>
    `

    const rightControls = document.createElement('div')
    rightControls.className = 'title-right-group pointer-on'

    const profIsland = document.createElement('div')
    profIsland.className = 'panel profile-island'
    const nameInput = document.createElement('input')
    nameInput.className = 'fb-input sm'
    nameInput.value = authenticated ? `@${playerHandle}` : playerHandle
    nameInput.readOnly = authenticated
    nameInput.placeholder = 'Driver name'
    nameInput.title = authenticated ? 'Signed in with Freebuff' : 'Edit driver name'
    if (!authenticated) {
      nameInput.onchange = () => this.cb.onEditNickname(nameInput.value)
    }

    const teamBadge = document.createElement('span')
    teamBadge.className = 'fb-badge'
    teamBadge.style.color = curConstructor.accentColor
    teamBadge.textContent = curConstructor.shortName

    const cr = document.createElement('span')
    cr.className = 'credit-badge'
    cr.textContent = `${profile.credits} CR`

    const online = document.createElement('span')
    online.className = 'online-pill'
    online.innerHTML = `<span class="status-dot" style="background:var(--go)"></span><span>Online ${onlineCount}</span>`

    profIsland.append(nameInput, teamBadge, cr, online)

    // Raised dock with flat icon controls (no ledge inside a ledge)
    const utilityDock = document.createElement('div')
    utilityDock.className = 'fb-dock'

    const fsBtn = document.createElement('button')
    fsBtn.type = 'button'
    fsBtn.className = 'fb-dock-btn icon-only'
    fsBtn.title = 'Fullscreen'
    fsBtn.setAttribute('aria-label', 'Fullscreen')
    fsBtn.innerHTML = iconSvg('maximize', 15)
    fsBtn.onclick = () => this.cb.onToggleFullscreen()

    const muteBtn = document.createElement('button')
    muteBtn.type = 'button'
    muteBtn.className = 'fb-dock-btn icon-only'
    muteBtn.title = profile.settings.muted ? 'Unmute audio' : 'Mute audio'
    muteBtn.setAttribute('aria-label', muteBtn.title)
    muteBtn.innerHTML = iconSvg(profile.settings.muted ? 'volumeX' : 'volume2', 15)
    muteBtn.onclick = () => {
      this.cb.onToggleMute()
      muteBtn.innerHTML = iconSvg(profile.settings.muted ? 'volumeX' : 'volume2', 15)
      muteBtn.title = profile.settings.muted ? 'Unmute audio' : 'Mute audio'
    }

    const sep = document.createElement('span')
    sep.className = 'fb-dock-sep'
    utilityDock.append(fsBtn, sep, muteBtn)

    rightControls.append(profIsland, utilityDock)
    topBar.append(brand, rightControls)

    // Bottom Launch Dialog Island
    const bottomDock = document.createElement('div')
    bottomDock.className = 'title-bottom-dock pointer-on'

    const launch = document.createElement('div')
    launch.className = 'dialog-panel launch-card'

    // Daily Hotlap Contract Row (quiet matte sub-surface, badges instead of dot separators)
    const dailyRow = document.createElement('div')
    dailyRow.className = 'daily-row'
    dailyRow.innerHTML = `
      <div class="daily-row-left">
        <span class="fb-badge accent">Daily hotlap</span>
        <span style="font-weight:500">${dailyTrack.name}</span>
        <span class="fb-badge mono">Target ${formatLapTime(daily.targetLapMs)}</span>
        <span class="fb-badge mono" style="color:var(--warn)">+${daily.rewardCredits} CR</span>
        ${daily.completed ? `<span class="fb-badge accent">${iconSvg('check', 12)}Cleared</span>` : ''}
      </div>
      <div class="daily-row-right">
        <span class="fb-badge mono">${profile.streakDays}d streak</span>
      </div>
    `

    // Circuit preview: the selected layout, its numbers and character, and the rival strength
    const preview = document.createElement('div')
    preview.className = 'circuit-preview'
    const mapCanvas = document.createElement('canvas')
    mapCanvas.className = 'circuit-map'
    mapCanvas.width = 360
    mapCanvas.height = 220
    const info = document.createElement('div')
    info.className = 'circuit-info'
    const diffSeg = document.createElement('div')
    diffSeg.className = 'segmented difficulty-seg'
    diffSeg.setAttribute('role', 'tablist')
    diffSeg.setAttribute('aria-label', 'Rival strength')
    const currentDiff = normalizeDifficulty(profile.settings.difficulty)
    for (const d of DIFFICULTIES) {
      const b = document.createElement('button')
      b.type = 'button'
      b.className = d === currentDiff ? 'seg-btn active' : 'seg-btn'
      b.dataset.difficulty = d
      b.setAttribute('role', 'tab')
      b.setAttribute('aria-selected', String(d === currentDiff))
      b.textContent = DIFFICULTY_LABELS[d]
      b.onclick = () => {
        for (const el of diffSeg.querySelectorAll<HTMLElement>('.seg-btn')) {
          const on = el.dataset.difficulty === d
          el.classList.toggle('active', on)
          el.setAttribute('aria-selected', String(on))
        }
        this.cb.onSetDifficulty(d)
      }
      diffSeg.appendChild(b)
    }
    const renderPreview = (id: TrackId) => {
      const track = getCompiledTrack(id)
      const def = track.def
      const facts = circuitFacts(track)
      const ctx = mapCanvas.getContext('2d')!
      ctx.clearRect(0, 0, mapCanvas.width, mapCanvas.height)
      drawCircuit(ctx, track, fitCircuit(track, mapCanvas.width, mapCanvas.height, 26), {
        road: 7,
        corners: true,
        cornerFont: 15,
      })
      const best = profile.bestLaps[id]
      info.innerHTML = `
        <div class="circuit-name">${escapeHtml(def.name)}</div>
        <div class="circuit-facts mono">${facts.km} km · ${facts.corners} corners · ${def.defaultLaps} laps</div>
        <div class="circuit-tags">${def.character.map((t) => `<span class="fb-badge">${escapeHtml(t)}</span>`).join('')}</div>
        <div class="circuit-best mono">${best ? `Your best ${formatLapTime(best)}` : `Target ${formatLapTime(def.targetLapMs)}`}</div>
      `
    }
    renderPreview(this.selectedTrack)
    preview.append(mapCanvas, info, diffSeg)

    // 7-Circuit Selector Strip
    const strip = document.createElement('div')
    strip.className = 'track-strip'
    for (const id of TRACK_ORDER) {
      const def = TRACK_DEF_MAP[id]
      const best = profile.bestLaps[id]
      const card = document.createElement('button')
      card.type = 'button'
      card.className = `track-card${id === this.selectedTrack ? ' selected' : ''}`
      card.dataset.trackId = id
      card.innerHTML = `
        <div class="track-card-top">
          <span class="track-code">S${def.stage} · ${TRACK_CODES[id]}</span>
          <span class="fb-check${id === this.selectedTrack ? ' checked' : ''}">${iconSvg('check', 11)}</span>
        </div>
        <div class="track-card-name">${SHORT_TRACK_NAMES[id]}</div>
        <div class="track-card-meta">
          <span>${def.difficulty}</span>
          <span>${best ? formatLapTime(best) : `${def.defaultLaps}L`}</span>
        </div>
      `
      card.onclick = () => {
        this.selectedTrack = id
        this.cb.onSelectTrack(id)
        for (const el of strip.querySelectorAll('.track-card')) {
          const isMatch = (el as HTMLElement).dataset.trackId === id
          el.classList.toggle('selected', isMatch)
          el.querySelector('.fb-check')?.classList.toggle('checked', isMatch)
        }
        playNowBtn.innerHTML = `${iconSvg('play', 14)}<span>Play ${def.city}</span>`
        renderPreview(id)
        if (this.boardMetric === 'lap' || this.boardMetric === 'race') void this.loadBoard()
      }
      strip.appendChild(card)
    }

    // Main Action Row: secondary controls left, ONE primary action last (§7)
    const actions = document.createElement('div')
    actions.className = 'launch-actions'

    const leftActions = document.createElement('div')
    leftActions.className = 'launch-actions-left'

    const nextRoundIdx = Math.min(TRACK_ORDER.length - 1, profile.championship.roundIndex)
    const champBtn = document.createElement('button')
    champBtn.type = 'button'
    champBtn.className = 'btn'
    champBtn.id = 'btn-campaign'
    champBtn.innerHTML = `${iconSvg('trophy', 14)}<span>Season ${nextRoundIdx + 1}/${TRACK_ORDER.length}</span>`
    champBtn.onclick = () => this.cb.onPlayCampaign()

    const ttBtn = document.createElement('button')
    ttBtn.type = 'button'
    ttBtn.className = 'btn'
    ttBtn.id = 'btn-timetrial'
    ttBtn.innerHTML = `${iconSvg('timer', 14)}<span>Time trial</span>`
    ttBtn.onclick = () => this.cb.onPlayTimeTrial(this.selectedTrack)

    const garageBtn = document.createElement('button')
    garageBtn.type = 'button'
    garageBtn.className = 'btn'
    garageBtn.id = 'btn-garage'
    garageBtn.innerHTML = `${iconSvg('wrench', 14)}<span>Garage</span>`
    garageBtn.onclick = () => this.cb.onOpenGarage()

    leftActions.append(champBtn, ttBtn, garageBtn)

    const rightActions = document.createElement('div')
    rightActions.className = 'launch-actions-right'

    // Segmented Lap Selector (§9)
    const lapSeg = document.createElement('div')
    lapSeg.className = 'segmented'
    lapSeg.setAttribute('role', 'tablist')
    for (const lapOpt of [1, 3, 5]) {
      const b = document.createElement('button')
      b.type = 'button'
      b.className = lapOpt === this.selectedLaps ? 'seg-btn active' : 'seg-btn'
      b.dataset.laps = String(lapOpt)
      b.textContent = lapOpt === 1 ? '1 lap' : `${lapOpt} laps`
      b.onclick = () => {
        this.selectedLaps = lapOpt
        for (const el of lapSeg.querySelectorAll('.seg-btn')) {
          el.classList.toggle('active', Number((el as HTMLElement).dataset.laps) === lapOpt)
        }
      }
      lapSeg.appendChild(b)
    }

    const playNowBtn = document.createElement('button')
    playNowBtn.type = 'button'
    playNowBtn.className = 'btn primary'
    playNowBtn.id = 'btn-play-now'
    playNowBtn.innerHTML = `${iconSvg('play', 14)}<span>Play ${TRACK_DEF_MAP[this.selectedTrack].city}</span>`
    playNowBtn.onclick = () => this.cb.onPlayQuick(this.selectedTrack, this.selectedLaps)

    rightActions.append(lapSeg, playNowBtn)
    actions.append(leftActions, rightActions)

    // Private Room Bar (matching 32px height & 14px radius across field & buttons, custom squircle checkbox)
    const friendsBar = document.createElement('div')
    friendsBar.className = 'friends-bar'

    const joinGroup = document.createElement('div')
    joinGroup.className = 'friends-group'

    const fLabel = document.createElement('span')
    fLabel.className = 'friends-label'
    fLabel.textContent = 'Private room'

    const codeInput = document.createElement('input')
    codeInput.className = 'fb-input mono'
    codeInput.id = 'input-join-code'
    codeInput.style.width = '106px'
    codeInput.placeholder = 'Room code'
    codeInput.maxLength = 8
    codeInput.value = this.currentRoomCode.replace(/^room-/, '')

    const joinBtn = document.createElement('button')
    joinBtn.type = 'button'
    joinBtn.className = 'btn'
    joinBtn.textContent = 'Join'
    joinBtn.onclick = () => {
      const clean = codeInput.value.trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8)
      if (clean.length < 4) {
        this.showToast('Enter a 4–8 character room code')
        return
      }
      this.cb.onJoinFriendRoom(clean, this.friendsWithBots)
    }

    const createBtn = document.createElement('button')
    createBtn.type = 'button'
    createBtn.className = 'btn'
    createBtn.id = 'btn-create-room'
    createBtn.innerHTML = `${iconSvg('plus', 14)}<span>Race friends</span>`
    createBtn.onclick = () => this.cb.onCreateFriendRoom(this.friendsWithBots)

    joinGroup.append(fLabel, codeInput, joinBtn, createBtn)

    // Custom Squircle Checkbox (§8 & §12 — never a native browser checkbox)
    const botsBtn = document.createElement('button')
    botsBtn.type = 'button'
    botsBtn.className = 'fb-check-row'
    botsBtn.setAttribute('role', 'checkbox')
    botsBtn.setAttribute('aria-checked', String(this.friendsWithBots))
    const checkBox = document.createElement('span')
    checkBox.className = `fb-check${this.friendsWithBots ? ' checked' : ''}`
    checkBox.innerHTML = iconSvg('check', 11)
    const botsTxt = document.createElement('span')
    botsTxt.textContent = 'Fill with AI'
    botsBtn.append(checkBox, botsTxt)
    botsBtn.onclick = () => {
      this.friendsWithBots = !this.friendsWithBots
      checkBox.classList.toggle('checked', this.friendsWithBots)
      botsBtn.setAttribute('aria-checked', String(this.friendsWithBots))
    }

    friendsBar.append(joinGroup, botsBtn)

    launch.append(preview, strip, actions, dailyRow, friendsBar)
    bottomDock.appendChild(launch)

    wrap.append(topBar, this.buildHomeBoard(profile), bottomDock)
    this.container.appendChild(wrap)
    void this.loadBoard()
  }

  /**
   * The friends-room lobby: the room code and invite link, who is in and ready, the race the
   * host has set up (circuit, laps, rivals) and one action: Ready, or Start for the host.
   */
  renderLobby(view: LobbyView): void {
    this.clearScreen()
    const wrap = document.createElement('div')
    wrap.className = 'lobby-overlay pointer-on'
    const card = document.createElement('div')
    card.className = 'dialog-panel lobby-card'
    card.id = 'lobby'
    card.dataset.code = view.code
    card.dataset.players = String(view.players.length)

    const others = view.players.filter((p) => !p.isYou)
    const waitingOn = others.filter((p) => !p.ready && p.stage === 'lobby').length
    const statusText =
      view.status === 'connected'
        ? `${view.players.length} ${view.players.length === 1 ? 'racer' : 'racers'}`
        : view.status === 'offline'
          ? 'Offline'
          : 'Connecting'

    const head = document.createElement('div')
    head.className = 'lobby-head'
    head.innerHTML = `
      <div class="lobby-title">
        <span class="lobby-label">Room</span>
        <span class="lobby-code mono">${escapeHtml(view.code)}</span>
        <span class="online-pill"><span class="status-dot" style="background:${view.status === 'connected' ? 'var(--go)' : view.status === 'offline' ? 'var(--danger)' : 'var(--warn)'}"></span><span>${statusText}</span></span>
      </div>
    `
    const headActions = document.createElement('div')
    headActions.className = 'lobby-head-actions'
    const invite = document.createElement('button')
    invite.type = 'button'
    invite.className = 'btn'
    invite.id = 'btn-lobby-invite'
    invite.innerHTML = `${iconSvg('link', 14)}<span>Copy invite link</span>`
    invite.onclick = () => this.cb.onLobbyCopyInvite()
    const leave = document.createElement('button')
    leave.type = 'button'
    leave.className = 'btn'
    leave.id = 'btn-lobby-leave'
    leave.textContent = 'Leave'
    leave.onclick = () => this.cb.onLobbyLeave()
    headActions.append(invite, leave)
    head.appendChild(headActions)

    // Who is here
    const list = document.createElement('div')
    list.className = 'lobby-players'
    for (const p of view.players) {
      const def = CONSTRUCTOR_MAP[p.constructorId] ?? CONSTRUCTOR_MAP.apex
      const row = document.createElement('div')
      row.className = `lobby-player${p.isYou ? ' is-you' : ''}`
      row.dataset.ready = String(p.ready)
      const state =
        p.stage === 'race'
          ? '<span class="fb-badge">Racing</span>'
          : p.stage === 'results'
            ? '<span class="fb-badge">On results</span>'
            : p.isHost
              ? '<span class="fb-badge warn">Host</span>'
              : p.ready
                ? `<span class="fb-badge accent">${iconSvg('check', 12)}Ready</span>`
                : '<span class="fb-badge">Not ready</span>'
      row.innerHTML = `
        <span class="lobby-swatch" style="background:${def.primaryColor};box-shadow:inset 0 0 0 3px ${def.accentColor}"></span>
        <span class="lobby-name">${escapeHtml(p.handle)}${p.isYou ? ' <span class="lobby-you">you</span>' : ''}</span>
        ${state}
      `
      list.appendChild(row)
    }
    if (view.players.length <= 1) {
      const hint = document.createElement('div')
      hint.className = 'lobby-empty'
      hint.textContent = 'Send the invite link to a friend. They join this room straight from it.'
      list.appendChild(hint)
    }

    // The race: the host sets it, everyone sees it
    const race = document.createElement('div')
    race.className = 'lobby-race'
    const track = getCompiledTrack(view.settings.trackId)
    const map = document.createElement('canvas')
    map.className = 'circuit-map'
    map.width = 360
    map.height = 220
    drawCircuit(map.getContext('2d')!, track, fitCircuit(track, map.width, map.height, 26), {
      road: 7,
      corners: true,
      cornerFont: 15,
    })
    const facts = circuitFacts(track)
    const info = document.createElement('div')
    info.className = 'circuit-info'
    info.innerHTML = `
      <div class="circuit-name">${escapeHtml(track.def.name)}</div>
      <div class="circuit-facts mono">${facts.km} km · ${facts.corners} corners</div>
      <div class="circuit-facts">${view.settings.laps} ${view.settings.laps === 1 ? 'lap' : 'laps'} · ${
        view.settings.withBots ? `AI rivals on ${DIFFICULTY_LABELS[view.settings.difficulty]}` : 'No AI rivals'
      }</div>
    `
    race.append(map, info)

    const settings = document.createElement('div')
    settings.className = 'lobby-settings'
    if (view.isHost) {
      const trackSeg = document.createElement('div')
      trackSeg.className = 'segmented lobby-tracks'
      for (const id of TRACK_ORDER) {
        const b = document.createElement('button')
        b.type = 'button'
        b.className = id === view.settings.trackId ? 'seg-btn active' : 'seg-btn'
        b.dataset.trackId = id
        b.textContent = SHORT_TRACK_NAMES[id]
        b.onclick = () => this.cb.onLobbySettings({ trackId: id })
        trackSeg.appendChild(b)
      }
      const row = document.createElement('div')
      row.className = 'lobby-settings-row'
      const lapSeg = document.createElement('div')
      lapSeg.className = 'segmented'
      for (const lapOpt of [1, 3, 5]) {
        const b = document.createElement('button')
        b.type = 'button'
        b.className = lapOpt === view.settings.laps ? 'seg-btn active' : 'seg-btn'
        b.textContent = lapOpt === 1 ? '1 lap' : `${lapOpt} laps`
        b.onclick = () => this.cb.onLobbySettings({ laps: lapOpt })
        lapSeg.appendChild(b)
      }
      const diffSeg = document.createElement('div')
      diffSeg.className = 'segmented'
      for (const d of DIFFICULTIES) {
        const b = document.createElement('button')
        b.type = 'button'
        b.className = d === view.settings.difficulty ? 'seg-btn active' : 'seg-btn'
        b.textContent = DIFFICULTY_LABELS[d]
        b.disabled = !view.settings.withBots
        b.onclick = () => this.cb.onLobbySettings({ difficulty: d })
        diffSeg.appendChild(b)
      }
      const bots = document.createElement('button')
      bots.type = 'button'
      bots.className = 'fb-check-row'
      bots.setAttribute('role', 'checkbox')
      bots.setAttribute('aria-checked', String(view.settings.withBots))
      bots.innerHTML = `<span class="fb-check${view.settings.withBots ? ' checked' : ''}">${iconSvg('check', 11)}</span><span>Fill with AI</span>`
      bots.onclick = () => this.cb.onLobbySettings({ withBots: !view.settings.withBots })
      row.append(lapSeg, diffSeg, bots)
      settings.append(trackSeg, row)
    }

    // One action
    const foot = document.createElement('div')
    foot.className = 'lobby-foot'
    const note = document.createElement('span')
    note.className = 'lobby-note'
    const action = document.createElement('button')
    action.type = 'button'
    action.className = 'btn primary'
    action.id = 'btn-lobby-action'
    if (view.raceInProgress && !view.isHost) {
      note.textContent = 'A race is on'
      action.innerHTML = `${iconSvg('play', 14)}<span>Join the race</span>`
      action.onclick = () => this.cb.onLobbyJoinRace()
    } else if (view.isHost) {
      note.textContent =
        others.length === 0
          ? 'Racing on your own until someone joins'
          : waitingOn > 0
            ? `Waiting for ${waitingOn} ${waitingOn === 1 ? 'racer' : 'racers'} to be ready`
            : 'Everyone is ready'
      action.innerHTML = `${iconSvg('play', 14)}<span>Start race</span>`
      action.disabled = waitingOn > 0
      action.onclick = () => this.cb.onLobbyStart()
    } else {
      note.textContent = view.ready ? 'The host starts the race' : ''
      action.innerHTML = view.ready ? '<span>Not ready</span>' : `${iconSvg('check', 14)}<span>Ready</span>`
      if (view.ready) action.className = 'btn'
      action.onclick = () => this.cb.onLobbyReady(!view.ready)
    }
    foot.append(note, action)

    card.append(head, list, race, settings, foot)
    wrap.appendChild(card)
    this.container.appendChild(wrap)
  }

  /** Drops cached boards so the next look shows a score that was just posted. */
  invalidateBoards(): void {
    this.boardCache.clear()
    if (this.boardEl?.isConnected) void this.loadBoard()
  }

  /** The home screen's leaderboard: a tab per metric; lap and race follow the selected circuit. */
  private buildHomeBoard(profile: PlayerProfile): HTMLDivElement {
    this.boardProfile = profile
    const board = document.createElement('div')
    board.className = 'panel home-board pointer-on'
    board.id = 'home-board'

    const tabs = document.createElement('div')
    tabs.className = 'segmented board-tabs'
    tabs.setAttribute('role', 'tablist')
    for (const [metric, label] of METRIC_TABS) {
      const b = document.createElement('button')
      b.type = 'button'
      b.className = `seg-btn${metric === this.boardMetric ? ' active' : ''}`
      b.dataset.metric = metric
      b.setAttribute('role', 'tab')
      b.setAttribute('aria-selected', String(metric === this.boardMetric))
      b.textContent = label
      b.onclick = () => {
        this.boardMetric = metric
        for (const el of tabs.querySelectorAll<HTMLElement>('.seg-btn')) {
          const on = el.dataset.metric === metric
          el.classList.toggle('active', on)
          el.setAttribute('aria-selected', String(on))
        }
        void this.loadBoard()
      }
      tabs.appendChild(b)
    }

    const caption = document.createElement('div')
    caption.className = 'board-caption'
    const list = document.createElement('div')
    list.className = 'board-list'
    const me = document.createElement('div')
    me.className = 'board-me'

    board.append(tabs, caption, list, me)
    this.boardEl = board
    return board
  }

  private boardCaption(metric: BoardMetric): string {
    const city = SHORT_TRACK_NAMES[this.selectedTrack]
    if (metric === 'lap') return `Fastest lap · ${city}`
    if (metric === 'race') return `${RACE_BOARD_LAPS}-lap race · ${city}`
    if (metric === 'season') return `Most points in one Season`
    return 'Race wins'
  }

  private formatBoardScore(metric: BoardMetric, score: number): string {
    if (metric === 'lap' || metric === 'race') return formatLapTime(score)
    if (metric === 'season') return `${score} pts`
    return `${score}`
  }

  private async loadBoard(): Promise<void> {
    const board = this.boardEl
    if (!board) return
    const metric = this.boardMetric
    const trackId = this.selectedTrack
    const key = boardKeyFor(metric, trackId)
    const caption = board.querySelector('.board-caption') as HTMLDivElement
    const list = board.querySelector('.board-list') as HTMLDivElement
    const me = board.querySelector('.board-me') as HTMLDivElement
    caption.textContent = this.boardCaption(metric)

    const cached = this.boardCache.get(key)
    let page: LeaderboardPage
    if (cached && Date.now() - cached.at < BOARD_CACHE_MS) {
      page = cached.page
    } else {
      const request = ++this.boardRequest
      list.innerHTML = `<div class="board-empty">Loading</div>`
      me.textContent = ''
      page = await this.cb.onFetchLeaderboard(key)
      if (request !== this.boardRequest || !board.isConnected) return
      if (page.ok) this.boardCache.set(key, { at: Date.now(), page })
    }

    list.innerHTML = ''
    if (!page.ok) {
      list.innerHTML = `<div class="board-empty">Leaderboard offline</div>`
    } else if (page.entries.length === 0) {
      const hint =
        metric === 'lap'
          ? 'Set the first lap'
          : metric === 'race'
            ? `Finish a ${RACE_BOARD_LAPS}-lap race to place`
            : metric === 'season'
              ? 'Race a Season round to place'
              : 'Win a race to place'
      list.innerHTML = `<div class="board-empty"><strong>No entries yet</strong><span>${hint}</span></div>`
    }
    for (const e of page.entries) {
      const row = document.createElement('div')
      row.className = `board-row${e.rank <= 3 ? ` p${e.rank}` : ''}${e.isMe ? ' is-me' : ''}`
      const color = (CONSTRUCTOR_MAP[e.constructorId as ConstructorId] ?? CONSTRUCTOR_MAP.apex).primaryColor
      row.innerHTML = `
        <span class="board-rank">${e.rank}</span>
        <span class="board-bar" style="background:${color}"></span>
        <span class="board-name">${escapeHtml(e.handle)}</span>
        <span class="board-score">${this.formatBoardScore(metric, e.score)}</span>
      `
      if (metric === 'lap' && e.rank === 1 && e.ghostData) {
        const ghostBtn = document.createElement('button')
        ghostBtn.type = 'button'
        ghostBtn.className = 'board-ghost'
        ghostBtn.title = `Race ${e.handle}'s ghost lap`
        ghostBtn.setAttribute('aria-label', ghostBtn.title)
        ghostBtn.innerHTML = iconSvg('play', 12)
        ghostBtn.onclick = () => this.cb.onPlayTimeTrial(trackId, e.ghostData)
        row.appendChild(ghostBtn)
      }
      list.appendChild(row)
    }

    const shownMe = page.entries.some((e) => e.isMe)
    me.innerHTML = ''
    if (page.me && !shownMe) {
      me.innerHTML = `<span class="board-rank">${page.me.rank}</span><span class="board-name">You</span><span class="board-score">${this.formatBoardScore(metric, page.me.score)}</span>`
    } else if (!page.me && page.ok) {
      const line = this.personalBoardLine(metric, trackId)
      if (line) me.innerHTML = `<span class="board-name muted">${line}</span>`
    }
    if (metric === 'season') {
      const line = this.seasonLine()
      if (line) me.insertAdjacentHTML('beforeend', `<span class="board-note">${line}</span>`)
    }
    me.classList.toggle('hidden', me.childElementCount === 0)
  }

  /** A best this device holds that the board does not show yet (it syncs on the next start). */
  private personalBoardLine(metric: BoardMetric, trackId: TrackId): string | null {
    const p = this.boardProfile
    if (metric === 'lap' && p?.bestLaps[trackId]) return `Your best ${formatLapTime(p.bestLaps[trackId])}`
    if (metric === 'race' && p?.bestRaces[trackId]) return `Your best ${formatLapTime(p.bestRaces[trackId])}`
    return null
  }

  /** The player's place in the Season they are racing now, against the AI field. */
  private seasonLine(): string | null {
    const ch = this.boardProfile?.championship
    if (!ch || ch.completedTracks.length === 0) return null
    const pos = ch.standings.findIndex((s) => s.isPlayer) + 1
    const pts = ch.standings.find((s) => s.isPlayer)?.points ?? 0
    return `This Season P${pos} · ${pts} pts · round ${ch.completedTracks.length}/${TRACK_ORDER.length}`
  }

  /** Renders Constructor Showcase & 5-Stat Garage Upgrade Tree beside live 3D Turntable. */
  renderGarage(profile: PlayerProfile, previewId: ConstructorId): void {
    this.clearScreen()
    const def = CONSTRUCTOR_MAP[previewId] ?? CONSTRUCTOR_MAP.apex
    const unlocked = profile.unlockedConstructors.includes(previewId)
    const equipped = profile.selectedConstructor === previewId

    const layout = document.createElement('div')
    layout.className = 'garage-layout'

    // Left Column: 7 Constructors
    const left = document.createElement('div')
    left.className = 'panel garage-col pointer-on'
    left.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center">
        <div>
          <h2 class="section-heading">Constructors</h2>
          <div class="section-sub">${profile.unlockedConstructors.length} of 7 unlocked</div>
        </div>
        <span class="credit-badge">${profile.credits} CR</span>
      </div>
    `

    const leftList = document.createElement('div')
    leftList.className = 'garage-scroll'
    for (const c of CONSTRUCTORS) {
      const isOwned = profile.unlockedConstructors.includes(c.id)
      const isSelected = previewId === c.id
      const isCurrent = profile.selectedConstructor === c.id
      const item = document.createElement('button')
      item.type = 'button'
      item.className = `constructor-item${isSelected ? ' selected' : ''}`
      item.dataset.constructorId = c.id
      item.innerHTML = `
        <div style="display:flex;align-items:center;gap:10px;min-width:0">
          <div class="swatch">
            <span style="background:${c.primaryColor}"></span>
            <span style="background:${c.accentColor}"></span>
          </div>
          <div style="min-width:0">
            <div style="font-weight:600;font-size:var(--font-size-body);white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${c.name}</div>
            <div style="font-size:var(--font-size-label);color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${c.tagline}</div>
          </div>
        </div>
        ${
          isCurrent
            ? `<span class="fb-badge accent">Equipped</span>`
            : isOwned
              ? `<span class="fb-badge">Owned</span>`
              : `<span class="fb-badge mono" style="color:var(--warn)">${c.unlockCost} CR</span>`
        }
      `
      item.onclick = () => this.cb.onSelectConstructor(c.id)
      leftList.appendChild(item)
    }

    const backBtn = document.createElement('button')
    backBtn.type = 'button'
    backBtn.className = 'btn'
    backBtn.innerHTML = `${iconSvg('arrowLeft', 14)}<span>Back</span>`
    backBtn.onclick = () => this.cb.onCloseGarage()
    left.append(leftList, backBtn)

    // Center Column: Selected Car Specs over 3D Turntable
    const center = document.createElement('div')
    center.style.display = 'flex'
    center.style.flexDirection = 'column'
    center.style.justifyContent = 'space-between'
    center.style.alignItems = 'center'
    center.style.padding = '4px'

    const centerTop = document.createElement('div')
    centerTop.className = 'panel pointer-on'
    centerTop.style.padding = '12px 18px'
    centerTop.style.textAlign = 'center'
    centerTop.innerHTML = `
      <div style="font-size:var(--font-size-heading);font-weight:600;color:var(--text)">${def.name}</div>
      <div style="font-size:var(--font-size-ui);color:var(--muted);margin-top:2px">${def.specialty}</div>
    `

    const centerBottom = document.createElement('div')
    centerBottom.className = 'panel pointer-on'
    centerBottom.style.padding = '14px 16px'
    centerBottom.style.width = 'min(360px, 100%)'

    const statRows: Array<[string, number]> = [
      ['Top speed', def.ratings.topSpeed],
      ['Acceleration', def.ratings.acceleration],
      ['Downforce', def.ratings.downforce],
      ['Boost efficiency', def.ratings.ersEfficiency],
      ['Wet grip', def.ratings.tireEndurance],
      ['Drift boost', def.ratings.driftBoost],
    ]
    let barsHtml = ''
    for (const [label, val] of statRows) {
      barsHtml += `
        <div class="meter-row" style="margin-bottom:6px">
          <div class="meter-label"><span>${label}</span><span class="meter-val">${val}</span></div>
          <div class="meter-track"><div class="meter-fill" style="width:${val}%;background:var(--brand)"></div></div>
        </div>
      `
    }
    centerBottom.innerHTML = barsHtml

    // Rule §7: "Only something you can press looks like a button. A state where the button would be is muted text."
    if (unlocked && equipped) {
      const stateRow = document.createElement('div')
      stateRow.style.marginTop = '10px'
      stateRow.style.textAlign = 'center'
      stateRow.style.fontSize = 'var(--font-size-ui)'
      stateRow.style.color = 'var(--muted)'
      stateRow.style.fontWeight = '500'
      stateRow.textContent = 'Currently equipped'
      centerBottom.appendChild(stateRow)
    } else {
      const actionBtn = document.createElement('button')
      actionBtn.type = 'button'
      actionBtn.className = 'btn primary'
      actionBtn.style.width = '100%'
      actionBtn.style.marginTop = '10px'
      if (unlocked) {
        actionBtn.textContent = `Equip ${def.shortName}`
        actionBtn.onclick = () => this.cb.onUnlockConstructor(previewId)
      } else {
        actionBtn.textContent = `Unlock for ${def.unlockCost} CR`
        actionBtn.disabled = profile.credits < def.unlockCost
        actionBtn.onclick = () => this.cb.onUnlockConstructor(previewId)
      }
      centerBottom.appendChild(actionBtn)
    }
    center.append(centerTop, centerBottom)

    // Right Column: 5 Garage Upgrades
    const right = document.createElement('div')
    right.className = 'panel garage-col pointer-on'
    right.innerHTML = `
      <div>
        <h2 class="section-heading">Upgrades</h2>
        <div class="section-sub">Shared across all constructors</div>
      </div>
    `

    const rightList = document.createElement('div')
    rightList.className = 'garage-scroll'
    for (const up of UPGRADE_DEFS) {
      const lvl = profile.upgrades[up.stat] ?? 0
      const cost = getUpgradeCost(up.stat, lvl)
      const card = document.createElement('div')
      card.className = 'upgrade-card'
      let pips = ''
      for (let i = 0; i < MAX_UPGRADE_LEVEL; i++) {
        pips += `<div class="pip${i < lvl ? ' filled' : ''}"></div>`
      }
      card.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center">
          <span style="font-size:var(--font-size-body);font-weight:600">${up.name}</span>
          <span class="mono" style="font-size:var(--font-size-label);color:var(--muted)">Lv ${lvl}/${MAX_UPGRADE_LEVEL}</span>
        </div>
        <div style="font-size:var(--font-size-label);color:var(--muted)">${up.description}</div>
        <div class="pips">${pips}</div>
      `
      if (cost === null) {
        const maxed = document.createElement('div')
        maxed.style.fontSize = 'var(--font-size-label)'
        maxed.style.color = 'var(--brand-ink)'
        maxed.style.fontWeight = '500'
        maxed.textContent = 'Max level'
        card.appendChild(maxed)
      } else {
        const buyBtn = document.createElement('button')
        buyBtn.type = 'button'
        buyBtn.className = 'btn btn-sm'
        buyBtn.dataset.upgradeStat = up.stat
        buyBtn.textContent = `Upgrade (${cost} CR)`
        buyBtn.disabled = profile.credits < cost
        buyBtn.onclick = () => this.cb.onBuyUpgrade(up.stat)
        card.appendChild(buyBtn)
      }
      rightList.appendChild(card)
    }
    right.appendChild(rightList)

    layout.append(left, center, right)
    this.container.appendChild(layout)
  }

  private buildClassification(summary: RaceSummary): HTMLDivElement {
    const table = document.createElement('div')
    table.className = 'classification'
    table.id = 'race-classification'
    for (const r of summary.standings) {
      const cDef = CONSTRUCTOR_MAP[r.constructorId] ?? CONSTRUCTOR_MAP.apex
      const row = document.createElement('div')
      row.className = `class-row${r.isPlayer ? ' is-player' : r.isHuman ? ' is-human' : ''}`
      const fastest = summary.fastestLapId === r.id
      const result = r.position === 1 ? formatLapTime(r.totalTimeMs) : formatGap(r.gapMs)
      row.innerHTML = `
        <span class="class-pos">P${r.position}</span>
        <span class="class-bar" style="background:${cDef.accentColor}"></span>
        <span class="class-name">${escapeHtml(r.isPlayer ? `${r.name} (you)` : r.name)}</span>
        <span class="class-lap${fastest ? ' fastest' : ''}" title="${fastest ? 'Fastest lap' : 'Best lap'}">${formatLapTime(r.bestLapMs)}</span>
        <span class="class-gap">${result}</span>
        <span class="class-pts">${r.points ? `+${r.points}` : ''}</span>
      `
      table.appendChild(row)
    }
    return table
  }

  /** Refreshes the open results table (friends still finishing in a live room). */
  updateClassification(summary: RaceSummary): void {
    const current = this.container.querySelector('#race-classification')
    if (current) current.replaceWith(this.buildClassification(summary))
  }

  /** Renders Post-Race Podium Summary + Track Feedback + Subscribe inside a Freebuff dialog. */
  renderPodiumSummary(params: {
    summary: RaceSummary
    profile: PlayerProfile
    subscribed: boolean
  }): void {
    this.clearScreen()
    const { summary, profile, subscribed } = params
    const def = TRACK_DEF_MAP[summary.trackId]

    const backdrop = document.createElement('div')
    backdrop.className = 'modal-backdrop pointer-on'

    const card = document.createElement('div')
    card.className = 'dialog-panel podium-card'

    const headline =
      summary.position === 1
        ? 'Grand Prix victory'
        : summary.position <= 3
          ? `Podium finish P${summary.position}`
          : `Finished P${summary.position} of ${summary.totalCars}`

    const nextUnlock = CONSTRUCTORS.find((c) => !profile.unlockedConstructors.includes(c.id))
    const unlockPct = nextUnlock
      ? Math.min(100, Math.round((profile.credits / nextUnlock.unlockCost) * 100))
      : 100

    const header = document.createElement('div')
    header.style.display = 'flex'
    header.style.justifyContent = 'space-between'
    header.style.alignItems = 'flex-start'
    header.style.gap = '12px'
    header.innerHTML = `
      <div>
        <h2 style="margin:0;font-size:var(--font-size-display);font-weight:600;color:var(--text)">${headline}</h2>
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:6px">
          <span class="fb-badge">${def.name}</span>
          ${summary.newPersonalBest ? '<span class="fb-badge accent">New personal best</span>' : ''}
          ${summary.dailyContractCompleted ? '<span class="fb-badge accent">Daily contract cleared</span>' : ''}
          ${summary.unlockedHyper ? '<span class="fb-badge warn">Hyper Prototype unlocked</span>' : ''}
        </div>
      </div>
      <span class="credit-badge" style="height:28px;font-size:var(--font-size-body)">+${summary.creditsEarned} CR</span>
    `

    const body = document.createElement('div')
    body.className = 'podium-body'

    const statsGrid = document.createElement('div')
    statsGrid.className = 'podium-grid'
    statsGrid.innerHTML = `
      <div class="stat-tile"><div class="stat-val">${formatLapTime(summary.bestLapMs)}</div><div class="stat-lbl">Best lap</div></div>
      <div class="stat-tile"><div class="stat-val">${summary.topSpeedKmh}</div><div class="stat-lbl">Top km/h</div></div>
      <div class="stat-tile"><div class="stat-val">${summary.overtakes}</div><div class="stat-lbl">Overtakes</div></div>
      <div class="stat-tile"><div class="stat-val">+${summary.pointsEarned}</div><div class="stat-lbl">Points</div></div>
    `
    body.appendChild(statsGrid)

    if (nextUnlock) {
      const prog = document.createElement('div')
      prog.className = 'meter-row'
      prog.innerHTML = `
        <div class="meter-label">
          <span>Next constructor ${nextUnlock.name}</span>
          <span class="meter-val">${profile.credits} / ${nextUnlock.unlockCost} CR</span>
        </div>
        <div class="meter-track"><div class="meter-fill" style="width:${unlockPct}%;background:var(--brand)"></div></div>
      `
      body.appendChild(prog)
    }

    // Your laps, the quickest marked
    const laps = summary.playerLaps ?? []
    if (laps.length > 1) {
      const quickest = Math.min(...laps)
      const lapRow = document.createElement('div')
      lapRow.className = 'lap-list mono'
      lapRow.innerHTML = laps
        .map((ms, i) => `<span class="lap-chip${ms === quickest ? ' best' : ''}">L${i + 1} ${formatLapTime(ms)}</span>`)
        .join('')
      body.appendChild(lapRow)
    }

    // Classification: position, driver, best lap (the race's fastest in purple), gap and points
    body.appendChild(this.buildClassification(summary))

    // Feedback Card
    const fbCard = document.createElement('div')
    fbCard.className = 'feedback-card'
    let vote: 'up' | 'down' | null = null
    const selectedTags = new Set<string>()

    const fbTop = document.createElement('div')
    fbTop.style.display = 'flex'
    fbTop.style.justifyContent = 'space-between'
    fbTop.style.alignItems = 'center'
    fbTop.style.flexWrap = 'wrap'
    fbTop.style.gap = '8px'
    fbTop.innerHTML = `<span style="font-size:var(--font-size-body);font-weight:600">Rate ${def.name}</span>`

    const voteBtns = document.createElement('div')
    voteBtns.style.display = 'flex'
    voteBtns.style.gap = '8px'
    const upBtn = document.createElement('button')
    upBtn.type = 'button'
    upBtn.className = 'btn btn-sm'
    upBtn.id = 'btn-fb-up'
    upBtn.innerHTML = `${iconSvg('thumbsUp', 14)}<span>Loved it</span>`
    const downBtn = document.createElement('button')
    downBtn.type = 'button'
    downBtn.className = 'btn btn-sm'
    downBtn.id = 'btn-fb-down'
    downBtn.innerHTML = `${iconSvg('thumbsDown', 14)}<span>Needs tuning</span>`
    voteBtns.append(upBtn, downBtn)
    fbTop.appendChild(voteBtns)

    const fbDetails = document.createElement('div')
    fbDetails.className = 'hidden'
    fbDetails.style.display = 'flex'
    fbDetails.style.flexDirection = 'column'
    fbDetails.style.gap = '8px'

    const chipRow = document.createElement('div')
    chipRow.className = 'chip-row'
    const chips = [
      'Great track',
      'Too slippery',
      'Too stiff',
      'AI too fast',
      'AI too slow',
      'Lag',
    ]
    for (const label of chips) {
      const ch = document.createElement('button')
      ch.type = 'button'
      ch.className = 'chip'
      ch.textContent = label
      ch.onclick = () => {
        if (selectedTags.has(label)) selectedTags.delete(label)
        else selectedTags.add(label)
        ch.classList.toggle('active', selectedTags.has(label))
      }
      chipRow.appendChild(ch)
    }

    const fbRow = document.createElement('div')
    fbRow.style.display = 'flex'
    fbRow.style.gap = '8px'
    const noteInput = document.createElement('input')
    noteInput.className = 'fb-input sm'
    noteInput.style.flex = '1'
    noteInput.maxLength = 240
    noteInput.placeholder = 'Optional note for tuning'
    const sendFbBtn = document.createElement('button')
    sendFbBtn.type = 'button'
    sendFbBtn.className = 'btn btn-sm primary'
    sendFbBtn.textContent = 'Send'

    const setVote = (v: 'up' | 'down') => {
      vote = v
      upBtn.className = v === 'up' ? 'btn btn-sm primary' : 'btn btn-sm'
      downBtn.className = v === 'down' ? 'btn btn-sm danger' : 'btn btn-sm'
      fbDetails.classList.remove('hidden')
    }
    upBtn.onclick = () => setVote('up')
    downBtn.onclick = () => setVote('down')
    sendFbBtn.onclick = async () => {
      if (!vote) return
      sendFbBtn.disabled = true
      await this.cb.onSubmitFeedback({
        context: `track:${summary.trackId}`,
        vote,
        tags: [...selectedTags],
        note: noteInput.value.trim(),
      })
      fbCard.innerHTML = `<div style="display:flex;align-items:center;gap:8px;color:var(--brand-ink);font-weight:500;font-size:var(--font-size-ui)">${iconSvg('check', 15)}<span>Feedback saved for ${def.name}</span></div>`
    }
    fbRow.append(noteInput, sendFbBtn)
    fbDetails.append(chipRow, fbRow)
    fbCard.append(fbTop, fbDetails)
    body.appendChild(fbCard)

    // Footer: Secondary actions left, single primary Next race last (§7)
    const nextIdx = (TRACK_ORDER.indexOf(summary.trackId) + 1) % TRACK_ORDER.length
    const nextTrack = TRACK_ORDER[nextIdx]

    const footer = document.createElement('div')
    footer.style.display = 'flex'
    footer.style.justifyContent = 'space-between'
    footer.style.alignItems = 'center'
    footer.style.flexWrap = 'wrap'
    footer.style.gap = '8px'

    const leftFooter = document.createElement('div')
    leftFooter.style.display = 'flex'
    leftFooter.style.alignItems = 'center'
    leftFooter.style.gap = '8px'
    leftFooter.style.flexWrap = 'wrap'

    if (subscribed) {
      const subState = document.createElement('span')
      subState.style.fontSize = 'var(--font-size-ui)'
      subState.style.color = 'var(--muted)'
      subState.textContent = 'Subscribed to updates'
      leftFooter.appendChild(subState)
    } else {
      const subBtn = document.createElement('button')
      subBtn.type = 'button'
      subBtn.className = 'btn btn-sm'
      subBtn.innerHTML = `${iconSvg('bell', 14)}<span>Notify on updates</span>`
      subBtn.onclick = () => {
        this.cb.onPromptSubscribe('Get notified when new street circuits and constructors drop')
        const done = document.createElement('span')
        done.style.fontSize = 'var(--font-size-ui)'
        done.style.color = 'var(--muted)'
        done.textContent = 'Subscribed to updates'
        subBtn.replaceWith(done)
      }
      leftFooter.appendChild(subBtn)
    }

    const rightFooter = document.createElement('div')
    rightFooter.style.display = 'flex'
    rightFooter.style.gap = '8px'
    rightFooter.style.flexWrap = 'wrap'

    const menuBtn = document.createElement('button')
    menuBtn.type = 'button'
    menuBtn.className = 'btn'
    menuBtn.textContent = 'Menu'
    menuBtn.onclick = () => this.cb.onReturnMenu()

    const garBtn = document.createElement('button')
    garBtn.type = 'button'
    garBtn.className = 'btn'
    garBtn.innerHTML = `${iconSvg('wrench', 14)}<span>Garage</span>`
    garBtn.onclick = () => this.cb.onOpenGarage()

    const rematchBtn = document.createElement('button')
    rematchBtn.type = 'button'
    rematchBtn.className = 'btn'
    rematchBtn.innerHTML = `${iconSvg('rotateCcw', 14)}<span>Rematch</span>`
    rematchBtn.onclick = () => this.cb.onNextRace(summary.mode, summary.trackId)

    const nextBtn = document.createElement('button')
    nextBtn.type = 'button'
    nextBtn.className = 'btn primary'
    nextBtn.innerHTML = `<span>Next ${TRACK_DEF_MAP[nextTrack].city}</span>${iconSvg('arrowRight', 14)}`
    nextBtn.onclick = () => this.cb.onNextRace(summary.mode, nextTrack)

    if (summary.mode === 'friends') {
      // In a room the next race is set up together: back to the lobby.
      const lobbyBtn = document.createElement('button')
      lobbyBtn.type = 'button'
      lobbyBtn.className = 'btn primary'
      lobbyBtn.id = 'btn-back-to-lobby'
      lobbyBtn.innerHTML = `<span>Back to lobby</span>${iconSvg('arrowRight', 14)}`
      lobbyBtn.onclick = () => this.cb.onBackToLobby()
      menuBtn.textContent = 'Leave room'
      rightFooter.append(menuBtn, lobbyBtn)
    } else {
      rightFooter.append(menuBtn, garBtn, rematchBtn, nextBtn)
    }
    footer.append(leftFooter, rightFooter)

    card.append(header, body, footer)
    backdrop.appendChild(card)
    this.container.appendChild(backdrop)
  }
}
