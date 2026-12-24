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
import { iconSvg, type IconName } from './icons'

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
  onSetSetting: (patch: Partial<PlayerProfile['settings']>) => void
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

type TitlePage = 'home' | 'modes' | 'quick' | 'timetrial' | 'season' | 'friends' | 'records' | 'options'

interface TitleParams {
  profile: PlayerProfile
  playerHandle: string
  authenticated: boolean
  onlineCount: number
}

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
  private titlePage: TitlePage = 'home'
  private titleParams: TitleParams | null = null
  private dockMuteBtn: HTMLButtonElement | null = null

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

  /** Rebuilds the title screen from the last params and the current page. */
  private showTitle(): void {
    if (this.titleParams) this.renderTitleScreen(this.titleParams)
  }

  /** Jumps to a title sub-page (or back to the hub). */
  private goTitle(page: TitlePage): void {
    this.titlePage = page
    this.showTitle()
  }

  /** Puts the title screen back on the hub, e.g. after a race or the garage. */
  resetTitleNavigation(): void {
    this.titlePage = 'home'
  }

  /** Renders the title screen over the live animated 3D showcase: a hub plus sub-pages. */
  renderTitleScreen(params: TitleParams): void {
    this.titleParams = params
    this.clearScreen()
    const wrap = document.createElement('div')
    wrap.className = this.titlePage === 'home' ? 'menu-overlay' : 'menu-overlay menu-subpage'
    wrap.append(this.buildMenuTopBar(params))
    if (this.titlePage === 'home') this.renderMenuHome(wrap, params)
    else this.renderMenuSub(wrap, params)
    this.container.appendChild(wrap)
    if (this.titlePage === 'records') void this.loadBoard()
  }

  /** Shared top bar: cover-art logo left, profile island and utility dock right. */
  private buildMenuTopBar(params: TitleParams): HTMLDivElement {
    const { profile, playerHandle, authenticated, onlineCount } = params
    const curConstructor = CONSTRUCTOR_MAP[profile.selectedConstructor] ?? CONSTRUCTOR_MAP.apex
    this.dockMuteBtn = null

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
    this.dockMuteBtn = muteBtn
    this.syncDockMute(profile)
    muteBtn.onclick = () => {
      this.cb.onToggleMute()
      this.syncDockMute(profile)
    }

    const sep = document.createElement('span')
    sep.className = 'fb-dock-sep'
    utilityDock.append(fsBtn, sep, muteBtn)
    rightControls.append(profIsland, utilityDock)
    topBar.append(brand, rightControls)
    return topBar
  }

  private syncDockMute(profile: PlayerProfile): void {
    const btn = this.dockMuteBtn
    if (!btn) return
    const muted = profile.settings.muted
    btn.title = muted ? 'Unmute audio' : 'Mute audio'
    btn.setAttribute('aria-label', btn.title)
    btn.innerHTML = iconSvg(muted ? 'volumeX' : 'volume2', 15)
  }

  /** The hub: selected circuit and daily hotlap on the left, one Play action and main entries on the right. */
  private renderMenuHome(wrap: HTMLDivElement, params: TitleParams): void {
    const { profile } = params
    const daily = profile.dailyContract
    const dailyTrack = TRACK_DEF_MAP[daily.trackId]

    const stage = document.createElement('div')
    stage.className = 'menu-stage'

    const circuitCard = document.createElement('div')
    circuitCard.className = 'menu-card pointer-on'
    const preview = document.createElement('div')
    preview.className = 'circuit-preview'
    const mapCanvas = document.createElement('canvas')
    mapCanvas.className = 'circuit-map'
    mapCanvas.width = 360
    mapCanvas.height = 220
    const info = document.createElement('div')
    info.className = 'circuit-info'
    preview.append(mapCanvas, info)

    const picker = document.createElement('div')
    picker.className = 'track-picker'
    picker.setAttribute('role', 'tablist')
    picker.setAttribute('aria-label', 'Circuit')

    const panel = document.createElement('div')
    panel.className = 'menu-panel pointer-on'
    const kicker = document.createElement('div')
    kicker.className = 'menu-kicker'
    kicker.textContent = 'Main menu'

    const playNowBtn = document.createElement('button')
    playNowBtn.type = 'button'
    playNowBtn.className = 'btn primary menu-play'
    playNowBtn.id = 'btn-play-now'

    const setup = document.createElement('div')
    setup.className = 'menu-setup'

    const lapsRow = document.createElement('div')
    lapsRow.className = 'menu-setup-row'
    const lapsLabel = document.createElement('span')
    lapsLabel.className = 'menu-setup-label'
    lapsLabel.textContent = 'Laps'
    const lapSeg = document.createElement('div')
    lapSeg.className = 'segmented'
    lapSeg.setAttribute('role', 'tablist')
    lapSeg.setAttribute('aria-label', 'Laps')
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
        updatePlay()
      }
      lapSeg.appendChild(b)
    }
    lapsRow.append(lapsLabel, lapSeg)

    const diffRow = document.createElement('div')
    diffRow.className = 'menu-setup-row'
    const diffLabel = document.createElement('span')
    diffLabel.className = 'menu-setup-label'
    diffLabel.textContent = 'Rivals'
    const diffSeg = this.buildDifficultySeg(profile, () => updatePlay())
    diffRow.append(diffLabel, diffSeg)
    setup.append(lapsRow, diffRow)

    const nav = document.createElement('nav')
    nav.className = 'menu-nav'
    nav.setAttribute('aria-label', 'Menu')
    const entries: Array<{ page: TitlePage | 'garage'; icon: IconName; title: string; desc: string }> = [
      { page: 'modes', icon: 'flag', title: 'Race modes', desc: 'Quick race, time trial, Season, friends' },
      { page: 'garage', icon: 'wrench', title: 'Garage', desc: 'Constructors and upgrades' },
      { page: 'records', icon: 'barChart', title: 'Records', desc: 'Best laps and leaderboards' },
      { page: 'options', icon: 'settings', title: 'Options', desc: 'Driving, audio, display' },
    ]
    for (const entry of entries) {
      const item = document.createElement('button')
      item.type = 'button'
      item.className = 'menu-item'
      item.dataset.menu = entry.page
      item.innerHTML = `
        <span class="menu-item-icon">${iconSvg(entry.icon, 17)}</span>
        <span class="menu-item-text"><span class="menu-item-title">${entry.title}</span><span class="menu-item-desc">${entry.desc}</span></span>
        ${iconSvg('chevronRight', 16)}
      `
      item.onclick = () => {
        if (entry.page === 'garage') this.cb.onOpenGarage()
        else this.goTitle(entry.page)
      }
      nav.appendChild(item)
    }

    const updateTrackDetails = () => {
      const track = getCompiledTrack(this.selectedTrack)
      const def = track.def
      const facts = circuitFacts(track)
      const best = profile.bestLaps[this.selectedTrack]
      const ctx = mapCanvas.getContext('2d')!
      ctx.clearRect(0, 0, mapCanvas.width, mapCanvas.height)
      drawCircuit(ctx, track, fitCircuit(track, mapCanvas.width, mapCanvas.height, 26), {
        road: 7,
        corners: true,
        cornerFont: 15,
      })
      info.innerHTML = `
        <div class="circuit-name">${escapeHtml(def.name)}</div>
        <div class="circuit-facts mono">${facts.km} km · ${facts.corners} corners · ${def.defaultLaps} laps</div>
        <div class="circuit-tags">${def.character.map((t) => `<span class="fb-badge">${escapeHtml(t)}</span>`).join('')}</div>
        <div class="circuit-best mono">${best ? `Your best ${formatLapTime(best)}` : `Target ${formatLapTime(def.targetLapMs)}`}</div>
      `
    }

    const updatePlay = () => {
      const def = TRACK_DEF_MAP[this.selectedTrack]
      const diff = DIFFICULTY_LABELS[normalizeDifficulty(profile.settings.difficulty)]
      playNowBtn.innerHTML = `
        ${iconSvg('play', 20)}
        <span class="menu-play-text">
          <span class="menu-play-title">Play ${escapeHtml(def.city)}</span>
          <span class="menu-play-sub">Quick race · ${this.selectedLaps === 1 ? '1 lap' : `${this.selectedLaps} laps`} · ${diff}</span>
        </span>
      `
    }

    const selectTrack = (id: TrackId) => {
      this.selectedTrack = id
      this.cb.onSelectTrack(id)
      for (const el of picker.querySelectorAll<HTMLElement>('.track-chip')) {
        const on = el.dataset.trackId === id
        el.classList.toggle('selected', on)
        el.setAttribute('aria-selected', String(on))
      }
      updateTrackDetails()
      updatePlay()
    }

    for (const id of TRACK_ORDER) {
      const def = TRACK_DEF_MAP[id]
      const chip = document.createElement('button')
      chip.type = 'button'
      chip.className = `track-chip${id === this.selectedTrack ? ' selected' : ''}`
      chip.dataset.trackId = id
      chip.setAttribute('role', 'tab')
      chip.setAttribute('aria-selected', String(id === this.selectedTrack))
      chip.setAttribute('aria-label', SHORT_TRACK_NAMES[id])
      chip.title = `${SHORT_TRACK_NAMES[id]} · ${def.difficulty}`
      chip.innerHTML = `<span class="track-chip-code">S${def.stage}</span><span class="track-chip-name">${TRACK_CODES[id]}</span>`
      chip.onclick = () => selectTrack(id)
      picker.appendChild(chip)
    }
    updateTrackDetails()

    const dailyRow = document.createElement('div')
    dailyRow.className = 'daily-row pointer-on'
    dailyRow.innerHTML = `
      <div class="daily-row-left">
        <span class="fb-badge accent">Daily hotlap</span>
        <span style="font-weight:500">${escapeHtml(dailyTrack.name)}</span>
      </div>
      <div class="daily-row-right">
        <span class="fb-badge mono">Target ${formatLapTime(daily.targetLapMs)}</span>
        <span class="fb-badge mono" style="color:var(--warn)">+${daily.rewardCredits} CR</span>
        ${daily.completed ? `<span class="fb-badge accent">${iconSvg('check', 12)}Cleared</span>` : ''}
        <span class="fb-badge mono">${profile.streakDays}d streak</span>
      </div>
    `

    circuitCard.append(preview, picker)
    stage.append(circuitCard, dailyRow)

    playNowBtn.onclick = () => this.cb.onPlayQuick(this.selectedTrack, this.selectedLaps)
    updatePlay()
    panel.append(kicker, playNowBtn, setup, nav)
    wrap.append(stage, panel)
  }

  /** One segmented difficulty control; shared by the hub, race setup and options. */
  private buildDifficultySeg(profile: PlayerProfile, onChange?: () => void): HTMLDivElement {
    const seg = document.createElement('div')
    seg.className = 'segmented difficulty-seg'
    seg.setAttribute('role', 'tablist')
    seg.setAttribute('aria-label', 'Rival strength')
    const current = normalizeDifficulty(profile.settings.difficulty)
    for (const d of DIFFICULTIES) {
      const b = document.createElement('button')
      b.type = 'button'
      b.className = d === current ? 'seg-btn active' : 'seg-btn'
      b.dataset.difficulty = d
      b.setAttribute('role', 'tab')
      b.setAttribute('aria-selected', String(d === current))
      b.textContent = DIFFICULTY_LABELS[d]
      b.onclick = () => {
        for (const el of seg.querySelectorAll<HTMLElement>('.seg-btn')) {
          const on = el.dataset.difficulty === d
          el.classList.toggle('active', on)
          el.setAttribute('aria-selected', String(on))
        }
        this.cb.onSetDifficulty(d)
        onChange?.()
      }
      seg.appendChild(b)
    }
    return seg
  }

  /** Scripts a sub-page: modes, race setup, Season, friends, records or options. */
  private renderMenuSub(wrap: HTMLDivElement, params: TitleParams): void {
    const page = this.titlePage
    if (page === 'quick' || page === 'timetrial') {
      this.renderRaceSetup(wrap, params, page)
      return
    }
    const panel = document.createElement('div')
    panel.className = 'menu-panel menu-panel-page pointer-on'
    wrap.appendChild(panel)

    if (page === 'modes') {
      panel.append(this.buildSubHeader('Race', 'Race modes', 'home'))
      const body = document.createElement('div')
      body.className = 'menu-body'
      const modes: Array<{ page: TitlePage; icon: IconName; title: string; desc: string }> = [
        { page: 'quick', icon: 'play', title: 'Quick race', desc: 'Race 9 rivals on any circuit' },
        { page: 'timetrial', icon: 'timer', title: 'Time trial', desc: 'Chase your own ghost lap' },
        { page: 'season', icon: 'trophy', title: 'Season', desc: '7 rounds, F1 points, one champion' },
        { page: 'friends', icon: 'users', title: 'Friends room', desc: 'Private room with invite link' },
      ]
      for (const mode of modes) {
        const item = document.createElement('button')
        item.type = 'button'
        item.className = 'menu-item menu-mode'
        item.dataset.mode = mode.page
        item.innerHTML = `
          <span class="menu-item-icon">${iconSvg(mode.icon, 17)}</span>
          <span class="menu-item-text"><span class="menu-item-title">${mode.title}</span><span class="menu-item-desc">${mode.desc}</span></span>
          ${iconSvg('chevronRight', 16)}
        `
        item.onclick = () => this.goTitle(mode.page)
        body.appendChild(item)
      }
      panel.appendChild(body)
    } else if (page === 'season') {
      this.renderSeasonPage(wrap, params, panel)
    } else if (page === 'friends') {
      this.renderFriendsPage(panel)
    } else if (page === 'records') {
      panel.append(this.buildSubHeader('Records', 'Leaderboards', 'home'))
      const body = document.createElement('div')
      body.className = 'menu-body'
      const board = this.buildHomeBoard(params.profile)
      body.appendChild(board)
      panel.appendChild(body)
    } else if (page === 'options') {
      this.renderOptionsPage(wrap, params, panel)
    }
  }

  private buildSubHeader(kicker: string, title: string, backTo: TitlePage): HTMLDivElement {
    const head = document.createElement('div')
    head.className = 'menu-sub-head'
    const back = document.createElement('button')
    back.type = 'button'
    back.className = 'btn menu-back'
    back.innerHTML = `${iconSvg('arrowLeft', 14)}<span>Back</span>`
    back.onclick = () => this.goTitle(backTo)
    const titles = document.createElement('div')
    titles.className = 'menu-sub-titles'
    titles.innerHTML = `<div class="menu-kicker">${kicker}</div><h2>${title}</h2>`
    head.append(back, titles)
    return head
  }

  /** Shared circuit preview for setup and Season pages. */
  private buildCircuitPreview(trackId: TrackId, extraLine = ''): { el: HTMLDivElement; setInfo: (html: string) => void; track: ReturnType<typeof getCompiledTrack> } {
    const track = getCompiledTrack(trackId)
    const el = document.createElement('div')
    el.className = 'circuit-preview'
    const canvas = document.createElement('canvas')
    canvas.className = 'circuit-map'
    canvas.width = 360
    canvas.height = 220
    drawCircuit(canvas.getContext('2d')!, track, fitCircuit(track, canvas.width, canvas.height, 26), {
      road: 7,
      corners: true,
      cornerFont: 15,
    })
    const info = document.createElement('div')
    info.className = 'circuit-info'
    el.append(canvas, info)
    const setInfo = (html: string) => {
      info.innerHTML = html
    }
    const facts = circuitFacts(track)
    setInfo(`
      <div class="circuit-name">${escapeHtml(track.def.name)}</div>
      <div class="circuit-facts mono">${facts.km} km · ${facts.corners} corners · ${track.def.defaultLaps} laps</div>
      <div class="circuit-tags">${track.def.character.map((t) => `<span class="fb-badge">${escapeHtml(t)}</span>`).join('')}</div>
      <div class="circuit-best mono">${extraLine || `Target ${formatLapTime(track.def.targetLapMs)}`}</div>
    `)
    return { el, setInfo, track }
  }

  /** Quick race and time trial setup: pick a circuit, set laps and rivals, start. */
  private renderRaceSetup(wrap: HTMLDivElement, params: TitleParams, mode: 'quick' | 'timetrial'): void {
    const { profile } = params
    const panel = document.createElement('div')
    panel.className = 'menu-panel menu-panel-page pointer-on'
    wrap.appendChild(panel)
    panel.append(this.buildSubHeader('Race', mode === 'quick' ? 'Quick race' : 'Time trial', 'modes'))
    const body = document.createElement('div')
    body.className = 'menu-body'

    const preview = this.buildCircuitPreview(this.selectedTrack)
    const info = preview.el.querySelector('.circuit-info') as HTMLDivElement
    const renderInfo = () => {
      const track = getCompiledTrack(this.selectedTrack)
      const def = track.def
      const facts = circuitFacts(track)
      const best = profile.bestLaps[this.selectedTrack]
      info.innerHTML = `
        <div class="circuit-name">${escapeHtml(def.name)}</div>
        <div class="circuit-facts mono">${facts.km} km · ${facts.corners} corners · ${def.defaultLaps} laps</div>
        <div class="circuit-tags">${def.character.map((t) => `<span class="fb-badge">${escapeHtml(t)}</span>`).join('')}</div>
        <div class="circuit-best mono">${best ? `Your best ${formatLapTime(best)}` : `Target ${formatLapTime(def.targetLapMs)}`}</div>
      `
    }
    renderInfo()

    const strip = document.createElement('div')
    strip.className = 'track-strip'
    strip.setAttribute('role', 'tablist')
    strip.setAttribute('aria-label', 'Circuit')
    const startBtn = document.createElement('button')
    startBtn.type = 'button'
    startBtn.className = 'btn primary menu-start'
    startBtn.id = 'btn-setup-start'
    const updateStart = () => {
      const city = TRACK_DEF_MAP[this.selectedTrack].city
      startBtn.innerHTML = `${iconSvg('play', 16)}<span>${mode === 'quick' ? `Start race · ${escapeHtml(city)}` : `Start time trial · ${escapeHtml(city)}`}</span>`
    }
    for (const id of TRACK_ORDER) {
      const def = TRACK_DEF_MAP[id]
      const best = profile.bestLaps[id]
      const card = document.createElement('button')
      card.type = 'button'
      card.className = `track-card${id === this.selectedTrack ? ' selected' : ''}`
      card.dataset.trackId = id
      card.setAttribute('role', 'tab')
      card.setAttribute('aria-selected', String(id === this.selectedTrack))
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
          const on = (el as HTMLElement).dataset.trackId === id
          el.classList.toggle('selected', on)
          el.setAttribute('aria-selected', String(on))
          el.querySelector('.fb-check')?.classList.toggle('checked', on)
        }
        renderInfo()
        updateStart()
      }
      strip.appendChild(card)
    }
    updateStart()

    body.append(preview.el, strip)
    if (mode === 'quick') {
      const setup = document.createElement('div')
      setup.className = 'menu-setup'
      const lapsRow = document.createElement('div')
      lapsRow.className = 'menu-setup-row'
      lapsRow.innerHTML = '<span class="menu-setup-label">Laps</span>'
      const lapSeg = document.createElement('div')
      lapSeg.className = 'segmented'
      lapSeg.setAttribute('role', 'tablist')
      lapSeg.setAttribute('aria-label', 'Laps')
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
      lapsRow.appendChild(lapSeg)
      const diffRow = document.createElement('div')
      diffRow.className = 'menu-setup-row'
      diffRow.innerHTML = '<span class="menu-setup-label">Rivals</span>'
      diffRow.appendChild(this.buildDifficultySeg(profile))
      setup.append(lapsRow, diffRow)
      body.append(setup)
      startBtn.onclick = () => this.cb.onPlayQuick(this.selectedTrack, this.selectedLaps)
    } else {
      const note = document.createElement('div')
      note.className = 'menu-note'
      note.textContent = 'No rivals on track. Your best lap and personal ghost are your target.'
      body.append(note)
      startBtn.onclick = () => this.cb.onPlayTimeTrial(this.selectedTrack)
    }
    body.appendChild(startBtn)
    panel.appendChild(body)
  }

  private renderSeasonPage(wrap: HTMLDivElement, params: TitleParams, panel: HTMLDivElement): void {
    const { profile } = params
    const ch = profile.championship
    const complete = ch.completedTracks.length >= TRACK_ORDER.length
    const nextIdx = Math.min(TRACK_ORDER.length - 1, ch.roundIndex)
    const nextTrack = TRACK_ORDER[nextIdx]
    panel.append(this.buildSubHeader('Season', complete ? 'Season complete' : `Round ${nextIdx + 1} of ${TRACK_ORDER.length}`, 'home'))
    const body = document.createElement('div')
    body.className = 'menu-body'

    const preview = this.buildCircuitPreview(nextTrack, `${TRACK_DEF_MAP[nextTrack].name} · ${SHORT_TRACK_NAMES[nextTrack]}`)
    body.appendChild(preview.el)

    const tableHead = document.createElement('div')
    tableHead.className = 'menu-section-title'
    tableHead.textContent = 'Drivers standings'
    const table = document.createElement('div')
    table.className = 'season-list'
    const standings = [...ch.standings].sort((a, b) => b.points - a.points)
    for (let i = 0; i < Math.min(standings.length, 7); i++) {
      const s = standings[i]
      const color = (CONSTRUCTOR_MAP[s.constructorId] ?? CONSTRUCTOR_MAP.apex).primaryColor
      const row = document.createElement('div')
      row.className = `season-row${s.isPlayer ? ' is-me' : ''}`
      row.innerHTML = `
        <span class="board-rank">${i + 1}</span>
        <span class="board-bar" style="background:${color}"></span>
        <span class="board-name">${escapeHtml(s.name)}</span>
        <span class="board-score">${s.points} pts</span>
      `
      table.appendChild(row)
    }
    const playerRow = standings.findIndex((s) => s.isPlayer)
    if (playerRow >= 7) {
      const s = standings[playerRow]
      const color = (CONSTRUCTOR_MAP[s.constructorId] ?? CONSTRUCTOR_MAP.apex).primaryColor
      const row = document.createElement('div')
      row.className = 'season-row is-me'
      row.innerHTML = `
        <span class="board-rank">${playerRow + 1}</span>
        <span class="board-bar" style="background:${color}"></span>
        <span class="board-name">${escapeHtml(s.name)}</span>
        <span class="board-score">${s.points} pts</span>
      `
      table.appendChild(row)
    }

    const startBtn = document.createElement('button')
    startBtn.type = 'button'
    startBtn.className = 'btn primary menu-start'
    startBtn.innerHTML = `${iconSvg('play', 16)}<span>${complete ? 'Start a new Season' : `Start round ${nextIdx + 1} · ${SHORT_TRACK_NAMES[nextTrack]}`}</span>`
    startBtn.onclick = () => this.cb.onPlayCampaign()

    body.append(tableHead, table, startBtn)
    panel.appendChild(body)
  }

  private renderFriendsPage(panel: HTMLDivElement): void {
    panel.append(this.buildSubHeader('Friends', 'Friends room', 'modes'))
    const body = document.createElement('div')
    body.className = 'menu-body'
    const note = document.createElement('div')
    note.className = 'menu-note'
    note.textContent = 'Create a private room, send the invite link, and race together. Friends can join with the room code.'
    body.appendChild(note)

    const codeInput = document.createElement('input')
    codeInput.className = 'fb-input mono'
    codeInput.id = 'input-join-code'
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
    createBtn.className = 'btn primary'
    createBtn.id = 'btn-create-room'
    createBtn.innerHTML = `${iconSvg('plus', 14)}<span>Race friends</span>`
    createBtn.onclick = () => this.cb.onCreateFriendRoom(this.friendsWithBots)

    const joinRow = document.createElement('div')
    joinRow.className = 'menu-join-row'
    joinRow.append(codeInput, joinBtn)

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

    body.append(joinRow, createBtn, botsBtn)
    panel.appendChild(body)
  }

  /** Game options: Driving, Audio, Display. Every change applies at once and is saved in the profile. */
  private renderOptionsPage(wrap: HTMLDivElement, params: TitleParams, panel: HTMLDivElement): void {
    const { profile } = params
    panel.append(this.buildSubHeader('Options', 'Game options', 'home'))
    const body = document.createElement('div')
    body.className = 'menu-body'

    const section = (title: string) => {
      const h = document.createElement('div')
      h.className = 'menu-section-title'
      h.textContent = title
      body.appendChild(h)
    }
    const row = (label: string, desc: string, control: HTMLElement) => {
      const r = document.createElement('div')
      r.className = 'option-row'
      const text = document.createElement('div')
      text.className = 'option-text'
      text.innerHTML = `<span class="option-label">${label}</span><span class="option-desc">${desc}</span>`
      r.append(text, control)
      body.appendChild(r)
    }
    const seg = (options: Array<[string, string]>, current: string, aria: string, onPick: (value: string) => void) => {
      const wrapSeg = document.createElement('div')
      wrapSeg.className = 'segmented option-seg'
      wrapSeg.setAttribute('role', 'tablist')
      wrapSeg.setAttribute('aria-label', aria)
      for (const [value, label] of options) {
        const b = document.createElement('button')
        b.type = 'button'
        b.className = value === current ? 'seg-btn active' : 'seg-btn'
        b.dataset.value = value
        b.setAttribute('role', 'tab')
        b.setAttribute('aria-selected', String(value === current))
        b.textContent = label
        b.onclick = () => {
          for (const el of wrapSeg.querySelectorAll<HTMLElement>('.seg-btn')) {
            const on = el.dataset.value === value
            el.classList.toggle('active', on)
            el.setAttribute('aria-selected', String(on))
          }
          onPick(value)
        }
        wrapSeg.appendChild(b)
      }
      return wrapSeg
    }
    const toggle = (key: 'muted' | 'musicEnabled' | 'showSteeringWheel' | 'arcadeDrs' | 'autoAccelMobile') => {
      let on = Boolean(profile.settings[key])
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'option-switch'
      btn.setAttribute('role', 'switch')
      const paint = () => {
        btn.setAttribute('aria-checked', String(on))
        btn.classList.toggle('on', on)
        btn.innerHTML = `<span class="option-switch-track"><span class="option-switch-knob"></span></span><span class="option-switch-label">${on ? 'On' : 'Off'}</span>`
      }
      paint()
      btn.onclick = () => {
        on = !on
        paint()
        this.cb.onSetSetting({ [key]: on } as Partial<PlayerProfile['settings']>)
        if (key === 'muted') this.syncDockMute(profile)
      }
      return btn
    }

    section('Driving')
    row('Rival strength', 'How fast the AI field drives', this.buildDifficultySeg(profile))
    row(
      'Camera',
      'View while racing; C switches it on track',
      seg(
        [
          ['chase', 'Chase'],
          ['tcam', 'T-Cam'],
          ['topdown', 'Top-down'],
        ],
        profile.settings.camera,
        'Camera',
        (value) => this.cb.onSetSetting({ camera: value as PlayerProfile['settings']['camera'] }),
      ),
    )
    row('On-screen wheel', 'Show the touch steering wheel', toggle('showSteeringWheel'))
    row('Arcade DRS', 'DRS opens on straights when holding Shift', toggle('arcadeDrs'))
    row('Auto throttle', 'Automatic gas on touch screens', toggle('autoAccelMobile'))

    section('Audio')
    row('Sound', 'Engine, tyres and effects', toggle('muted'))
    row('Music', 'Background music', toggle('musicEnabled'))

    section('Display')
    const fsBtn = document.createElement('button')
    fsBtn.type = 'button'
    fsBtn.className = 'btn'
    fsBtn.innerHTML = `${iconSvg('maximize', 14)}<span>Fullscreen</span>`
    fsBtn.onclick = () => this.cb.onToggleFullscreen()
    row('Fullscreen', 'Use the whole screen', fsBtn)

    const controlsNote = document.createElement('div')
    controlsNote.className = 'menu-note'
    controlsNote.textContent = 'Controls: W or Space gas · S brake · A/D steer · Shift Turbo/DRS · E drift · C camera · R reset · Esc leave results.'
    body.appendChild(controlsNote)
    panel.appendChild(body)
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
    board.className = 'menu-board pointer-on'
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
