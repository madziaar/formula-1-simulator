import { DIFFICULTY_LABELS, upcomingCorner } from '../game/ai'
import { CONSTRUCTOR_MAP } from '../game/constructors'
import { deltaS } from '../game/tracks'
import { computeDriveByWireSensitivity } from '../game/physics'
import { formatGap, formatLapTime } from '../game/profile'
import type { RaceSimulation } from '../game/race'
import type {
  CameraMode,
  CarState,
  ChatMessage,
  CompiledTrack,
  GameMode,
  PaddockMember,
} from '../game/types'
import { circuitFacts, drawCircuit, fitCircuit, type MapFrame } from './circuit-map'
import { iconSvg } from './icons'

export type RealtimeHudStatus = 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'offline'

export interface MultiplayerHudState {
  mode: GameMode
  roomCode: string | null
  status: RealtimeHudStatus
  humanCount: number
  isHost: boolean
}

export interface HudCallbacks {
  onToggleCamera: () => void
  onToggleWheel: () => void
  onToggleMute: () => void
  onToggleMusic: () => void
  onToggleFullscreen: () => void
  onCopyInvite: () => void
  onHostRestartRace: () => void
  onExitToMenu: () => void
  onSendChat: (text: string) => void
  onTouchState: (patch: Partial<TouchInputState>) => void
  onToggleAutoAccel: (enabled: boolean) => void
  onWheelSteer: (steer: number | null) => void
}

export interface TouchInputState {
  left: boolean
  right: boolean
  brake: boolean
  gas: boolean
  ers: boolean
  drift: boolean
  drs: boolean
  autoAccel: boolean
}

export class RaceHud {
  readonly root: HTMLDivElement
  private minimapCanvas: HTMLCanvasElement
  private minimapCtx: CanvasRenderingContext2D
  private towerList: HTMLDivElement
  private posPill: HTMLSpanElement
  private lapPill: HTMLSpanElement
  private trackLabel: HTMLSpanElement
  private lapTimerEl: HTMLSpanElement
  private lastLapEl: HTMLSpanElement
  private bestLapEl: HTMLSpanElement
  private sectorEl: HTMLSpanElement
  private gapAheadEl: HTMLDivElement
  private gapBehindEl: HTMLDivElement
  private ctxCornerEl: HTMLDivElement
  private lastCornerKey = ''
  /** The circuit card shown on the grid while the lights come on. */
  private preRaceEl: HTMLDivElement
  private preRaceSim: RaceSimulation | null = null
  private mapBg: HTMLCanvasElement | null = null
  private mapFrame: MapFrame | null = null
  private mapTrackKey = ''
  /** Sector splits this race: where the current sector began and the best time per sector. */
  private sectorSim: RaceSimulation | null = null
  private sectorIdx = -1
  private sectorStartMs = 0
  private sectorBest: number[] = []
  private sectorFlashSec = 0
  private weatherEl: HTMLSpanElement
  private startLightsEl: HTMLDivElement
  private lightPods: HTMLDivElement[] = []
  private bannerEl: HTMLDivElement

  // Telemetry + Side Gas/Brake Pedals + Drive-by-Wire Indicator (gearless continuous speed!)
  private rpmLeds: HTMLDivElement[] = []
  private speedModeEl: HTMLSpanElement
  private speedEl: HTMLDivElement
  private gasFillEl: HTMLDivElement
  private brakeFillEl: HTMLDivElement
  private steerKnobEl: HTMLDivElement
  private steerSensBadge: HTMLSpanElement
  private boostRowEl: HTMLDivElement
  private boostValEl: HTMLSpanElement
  private boostFillEl: HTMLDivElement
  private damageRowEl: HTMLDivElement
  private damageValEl: HTMLSpanElement
  private damageFillEl: HTMLDivElement

  // Contextual Action Prompts (hidden unless usable/needed)
  private ctxBoostEl: HTMLDivElement
  private ctxWarnEl: HTMLDivElement

  private keycapEl: HTMLDivElement
  private chatBoxEl: HTMLDivElement
  private chatLogEl: HTMLDivElement
  private chatInputEl: HTMLInputElement
  private rosterDrawerEl: HTMLDivElement
  private chatToggleBtn: HTMLButtonElement
  private onlineBtn: HTMLButtonElement
  private inviteSep: HTMLSpanElement
  private inviteBtn: HTMLButtonElement
  private restartSep: HTMLSpanElement
  private restartBtn: HTMLButtonElement
  private camBtn: HTMLButtonElement
  private wheelToggleBtn: HTMLButtonElement
  private muteBtn: HTMLButtonElement
  private mpState: MultiplayerHudState = {
    mode: 'quick',
    roomCode: null,
    status: 'idle',
    humanCount: 1,
    isHost: true,
  }
  private lastRosterCount = 27
  private chatUnread = false
  private wheelIslandEl: HTMLDivElement
  private wheelSvgEl: SVGSVGElement
  private wheelReadoutEl: HTMLDivElement
  private wheelPointerId: number | null = null
  private wheelGrabMode: 'angle' | 'drag' = 'angle'
  private wheelStartX = 0
  private wheelLastAngle = 0
  private wheelAccumAngle = 0
  private wheelCurrentValue = 0
  private touchLayer: HTMLDivElement
  private autoAccel = true
  private autoBtnEl: HTMLButtonElement | null = null
  private touchReleaseFns: Array<() => void> = []

  private bannerTimer = 0
  private hintSeconds = 0
  private chatOpen = false
  private rosterOpen = false
  private lastTowerRenderMs = 0
  private boostReadyLatched = true
  private lastBoostPromptKey = ''
  private lastWarnPromptKey = ''
  private lastModeKey = ''

  constructor(private callbacks: HudCallbacks) {
    this.root = document.createElement('div')
    this.root.className = 'hud-layer hidden'

    // Top-Left: Live Track Minimap + Timing Tower (matte islands on wrapped ledges)
    const topLeft = document.createElement('div')
    topLeft.className = 'hud-top-left'

    const mapBox = document.createElement('div')
    mapBox.className = 'panel minimap-box'
    const mapClip = document.createElement('div')
    mapClip.className = 'minimap-clip'
    this.minimapCanvas = document.createElement('canvas')
    this.minimapCanvas.id = 'minimap-canvas'
    // Drawn at twice its CSS size so the map stays sharp on high-density screens.
    this.minimapCanvas.width = 396
    this.minimapCanvas.height = 236
    this.minimapCtx = this.minimapCanvas.getContext('2d')!
    mapClip.appendChild(this.minimapCanvas)
    mapBox.appendChild(mapClip)

    const tower = document.createElement('div')
    tower.className = 'panel timing-tower'
    tower.innerHTML = `<div class="tower-header"><span>Driver</span><span>Gap</span></div>`
    this.towerList = document.createElement('div')
    tower.appendChild(this.towerList)

    topLeft.append(mapBox, tower)

    // Top Strip: Status Island + Single Raised Tool Dock (flat tools inside, separated by dividers)
    const topStrip = document.createElement('div')
    topStrip.className = 'hud-top-strip'

    const statusBar = document.createElement('div')
    statusBar.className = 'panel race-status-bar'
    this.posPill = document.createElement('span')
    this.posPill.className = 'race-pos mono'
    this.posPill.textContent = 'P1'
    this.lapPill = document.createElement('span')
    this.lapPill.className = 'fb-badge accent mono'
    this.lapPill.textContent = 'Lap 1/3'
    this.trackLabel = document.createElement('span')
    this.trackLabel.className = 'race-status-track'
    this.lapTimerEl = document.createElement('span')
    this.lapTimerEl.className = 'race-status-time'
    this.lapTimerEl.textContent = '0:00.000'
    this.lastLapEl = document.createElement('span')
    this.lastLapEl.className = 'race-status-best race-status-last'
    this.lastLapEl.textContent = ''
    this.bestLapEl = document.createElement('span')
    this.bestLapEl.className = 'race-status-best'
    this.bestLapEl.textContent = 'Best --:--.---'
    this.sectorEl = document.createElement('span')
    this.sectorEl.className = 'sector-delta mono hidden'
    this.weatherEl = document.createElement('span')
    this.weatherEl.className = 'fb-badge hidden'
    statusBar.append(
      this.posPill,
      this.lapPill,
      this.trackLabel,
      this.lapTimerEl,
      this.sectorEl,
      this.lastLapEl,
      this.bestLapEl,
      this.weatherEl,
    )

    const topRightDock = document.createElement('div')
    topRightDock.className = 'fb-dock pointer-on'
    this.camBtn = makeDockBtn(`${iconSvg('camera', 14)}<span>Chase</span>`, 'Switch camera (C)', () =>
      callbacks.onToggleCamera(),
    )
    this.wheelToggleBtn = makeDockBtn(
      `${iconSvg('steeringWheel', 14)}<span>Wheel</span>`,
      'Toggle on-screen steering wheel',
      () => callbacks.onToggleWheel(),
    )
    this.wheelToggleBtn.id = 'btn-toggle-wheel'
    this.wheelToggleBtn.setAttribute('aria-pressed', 'false')
    this.muteBtn = makeDockBtn(iconSvg('volume2', 15), 'Mute audio', () => callbacks.onToggleMute(), true)
    const menuBtn = makeDockBtn(`${iconSvg('home', 14)}<span>Menu</span>`, 'Back to paddock', () =>
      callbacks.onExitToMenu(),
    )
    topRightDock.append(
      this.camBtn,
      makeDockSep(),
      this.wheelToggleBtn,
      makeDockSep(),
      this.muteBtn,
      makeDockSep(),
      menuBtn,
    )

    topStrip.append(statusBar, topRightDock)

    // 5-Light Start Gantry & Event Banner
    this.startLightsEl = document.createElement('div')
    this.startLightsEl.className = 'panel start-lights hidden'
    for (let i = 0; i < 5; i++) {
      const pod = document.createElement('div')
      pod.className = 'light-pod'
      this.lightPods.push(pod)
      this.startLightsEl.appendChild(pod)
    }

    this.bannerEl = document.createElement('div')
    this.bannerEl.className = 'race-banner hidden'

    this.preRaceEl = document.createElement('div')
    this.preRaceEl.className = 'panel pre-race hidden'

    // Contextual Prompts (hidden until usable or needed)
    const ctxPrompts = document.createElement('div')
    ctxPrompts.className = 'context-prompts pointer-on'

    this.ctxWarnEl = document.createElement('div')
    this.ctxWarnEl.className = 'context-badge warn hidden'

    this.ctxBoostEl = document.createElement('div')
    this.ctxBoostEl.className = 'context-badge ready hidden'

    this.ctxCornerEl = document.createElement('div')
    this.ctxCornerEl.className = 'context-badge corner hidden'

    ctxPrompts.append(this.ctxWarnEl, this.ctxBoostEl, this.ctxCornerEl)

    // Bottom-Right Cluster: Live Vertical Brake/Gas Pedals + Telemetry Island
    const cluster = document.createElement('div')
    cluster.className = 'telemetry-cluster'

    const pedalBox = document.createElement('div')
    pedalBox.className = 'panel pedal-stack'

    const brkCol = document.createElement('div')
    brkCol.className = 'pedal-col'
    const brkRail = document.createElement('div')
    brkRail.className = 'pedal-rail'
    this.brakeFillEl = document.createElement('div')
    this.brakeFillEl.className = 'pedal-fill brk'
    this.brakeFillEl.style.height = '0%'
    brkRail.appendChild(this.brakeFillEl)
    const brkLbl = document.createElement('span')
    brkLbl.className = 'pedal-lbl'
    brkLbl.textContent = 'Brake'
    brkCol.append(brkRail, brkLbl)

    const gasCol = document.createElement('div')
    gasCol.className = 'pedal-col'
    const gasRail = document.createElement('div')
    gasRail.className = 'pedal-rail'
    this.gasFillEl = document.createElement('div')
    this.gasFillEl.className = 'pedal-fill gas'
    this.gasFillEl.style.height = '0%'
    gasRail.appendChild(this.gasFillEl)
    const gasLbl = document.createElement('span')
    gasLbl.className = 'pedal-lbl'
    gasLbl.textContent = 'Gas'
    gasCol.append(gasRail, gasLbl)

    pedalBox.append(brkCol, gasCol)

    const wheel = document.createElement('div')
    wheel.className = 'panel telemetry-wheel'

    const ledRow = document.createElement('div')
    ledRow.className = 'rpm-leds'
    for (let i = 0; i < 15; i++) {
      const led = document.createElement('div')
      led.className = 'rpm-led'
      this.rpmLeds.push(led)
      ledRow.appendChild(led)
    }

    const sgRow = document.createElement('div')
    sgRow.className = 'speed-gear-row'
    const spBox = document.createElement('div')
    spBox.className = 'speed-readout'
    this.speedEl = document.createElement('div')
    this.speedEl.className = 'speed-val'
    this.speedEl.textContent = '0'
    const spUnit = document.createElement('div')
    spUnit.className = 'speed-unit'
    spUnit.textContent = 'km/h'
    spBox.append(this.speedEl, spUnit)
    this.speedModeEl = document.createElement('span')
    this.speedModeEl.className = 'speed-mode-pill'
    this.speedModeEl.textContent = 'Ready'
    sgRow.append(spBox, this.speedModeEl)

    // Drive-by-Wire Steering Wheel Bar & Live Sensitivity
    const steerWrap = document.createElement('div')
    steerWrap.className = 'steer-bar-wrap'
    const steerHeader = document.createElement('div')
    steerHeader.className = 'meter-label'
    const steerTxt = document.createElement('span')
    steerTxt.textContent = 'Steering'
    this.steerSensBadge = document.createElement('span')
    this.steerSensBadge.className = 'meter-val'
    this.steerSensBadge.textContent = 'Sharp 100%'
    steerHeader.append(steerTxt, this.steerSensBadge)
    const steerRail = document.createElement('div')
    steerRail.className = 'steer-rail'
    const centerMark = document.createElement('div')
    centerMark.className = 'steer-center-mark'
    this.steerKnobEl = document.createElement('div')
    this.steerKnobEl.className = 'steer-knob'
    this.steerKnobEl.style.left = '50%'
    steerRail.append(centerMark, this.steerKnobEl)
    steerWrap.append(steerHeader, steerRail)

    // Straightaway Turbo meter (recharges automatically off-Shift & via E drifts)
    const boostM = makeMeter('Turbo', 'var(--go)')
    this.boostRowEl = boostM.el
    this.boostValEl = boostM.val
    this.boostFillEl = boostM.fill

    // Chassis Integrity meter (hidden until damaged)
    const dmgM = makeMeter('Chassis', 'var(--danger)')
    this.damageRowEl = dmgM.el
    this.damageRowEl.classList.add('hidden')
    this.damageValEl = dmgM.val
    this.damageFillEl = dmgM.fill

    // Interval to the cars either side of you
    const gaps = document.createElement('div')
    gaps.className = 'race-gaps'
    this.gapAheadEl = document.createElement('div')
    this.gapAheadEl.className = 'race-gap ahead'
    this.gapBehindEl = document.createElement('div')
    this.gapBehindEl.className = 'race-gap behind'
    gaps.append(this.gapAheadEl, this.gapBehindEl)

    wheel.append(ledRow, gaps, sgRow, steerWrap, this.boostRowEl, this.damageRowEl)
    cluster.append(pedalBox, wheel)

    // Interactive On-Screen Steering Wheel (hold down & turn; toggled via Wheel button in top dock)
    const wheelBuilt = this.buildSteeringWheel()
    this.wheelIslandEl = wheelBuilt.island
    this.wheelSvgEl = wheelBuilt.svg
    this.wheelReadoutEl = wheelBuilt.readout

    // Minimal Basics Keycap Strip (fades out after 8 seconds of driving)
    this.keycapEl = document.createElement('div')
    this.keycapEl.className = 'panel keycap-hints'
    this.keycapEl.innerHTML = `
      <span class="keycap-pair"><span class="keycap">W / Space</span>Drive</span>
      <span class="keycap-pair"><span class="keycap">A / D</span>Steer</span>
      <span class="keycap-pair"><span class="keycap">Shift</span>Boost</span>
      <span class="keycap-pair"><span class="keycap">S</span>Brake</span>
    `

    // Bottom-Left: Collapsible Chat & Online Roster inside a single Freebuff dock
    const socialDock = document.createElement('div')
    socialDock.className = 'social-dock pointer-on'

    this.rosterDrawerEl = document.createElement('div')
    this.rosterDrawerEl.className = 'panel roster-drawer hidden'

    this.chatBoxEl = document.createElement('div')
    this.chatBoxEl.className = 'panel chat-box hidden'
    this.chatLogEl = document.createElement('div')
    this.chatLogEl.className = 'chat-log'

    const macros = document.createElement('div')
    macros.className = 'chat-macros'
    for (const txt of ['Nice overtake', 'Watch Turn 1', 'Clean race', 'GG']) {
      const b = document.createElement('button')
      b.type = 'button'
      b.className = 'macro-btn'
      b.textContent = txt
      b.onclick = () => callbacks.onSendChat(txt)
      macros.appendChild(b)
    }

    const chatForm = document.createElement('form')
    chatForm.style.display = 'flex'
    chatForm.style.gap = '6px'
    this.chatInputEl = document.createElement('input')
    this.chatInputEl.className = 'fb-input sm'
    this.chatInputEl.style.flex = '1'
    this.chatInputEl.maxLength = 140
    this.chatInputEl.placeholder = 'Message paddock'
    const sendBtn = document.createElement('button')
    sendBtn.type = 'submit'
    sendBtn.className = 'btn btn-sm primary'
    sendBtn.textContent = 'Send'
    chatForm.append(this.chatInputEl, sendBtn)
    chatForm.onsubmit = (e) => {
      e.preventDefault()
      const v = this.chatInputEl.value.trim()
      if (v) {
        callbacks.onSendChat(v)
        this.chatInputEl.value = ''
      }
      this.chatInputEl.blur()
    }
    this.chatBoxEl.append(this.chatLogEl, macros, chatForm)

    const socialBar = document.createElement('div')
    socialBar.className = 'fb-dock'
    this.chatToggleBtn = makeDockBtn(
      `${iconSvg('messageSquare', 14)}<span>Chat</span>`,
      'Toggle chat (T)',
      () => this.toggleChat(),
    )
    this.chatToggleBtn.id = 'btn-hud-chat'
    this.onlineBtn = makeDockBtn(
      `<span class="status-dot" style="background:var(--go)"></span><span>Online 1</span>`,
      'Show online drivers',
      () => this.toggleRoster(),
    )
    this.onlineBtn.id = 'btn-hud-online'

    this.inviteSep = makeDockSep()
    this.inviteSep.classList.add('hidden')
    this.inviteBtn = makeDockBtn(
      `${iconSvg('link', 14)}<span>Invite</span>`,
      'Copy room invite link',
      () => callbacks.onCopyInvite(),
    )
    this.inviteBtn.id = 'btn-hud-invite'
    this.inviteBtn.classList.add('hidden')

    this.restartSep = makeDockSep()
    this.restartSep.classList.add('hidden')
    this.restartBtn = makeDockBtn(
      `${iconSvg('rotateCcw', 14)}<span>Restart</span>`,
      'Synchronized race restart for all players',
      () => callbacks.onHostRestartRace(),
    )
    this.restartBtn.id = 'btn-hud-restart'
    this.restartBtn.classList.add('hidden')

    socialBar.append(
      this.chatToggleBtn,
      makeDockSep(),
      this.onlineBtn,
      this.inviteSep,
      this.inviteBtn,
      this.restartSep,
      this.restartBtn,
    )

    socialDock.append(this.rosterDrawerEl, this.chatBoxEl, socialBar)

    this.touchLayer = this.buildTouchControls()
    window.addEventListener('blur', () => this.releaseTouchControls())
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.releaseTouchControls()
    })

    this.root.append(
      topLeft,
      topStrip,
      this.startLightsEl,
      this.preRaceEl,
      this.bannerEl,
      ctxPrompts,
      cluster,
      this.wheelIslandEl,
      this.keycapEl,
      socialDock,
      this.touchLayer,
    )
  }

  private buildSteeringWheel(): {
    island: HTMLDivElement
    svg: SVGSVGElement
    readout: HTMLDivElement
  } {
    const island = document.createElement('div')
    island.id = 'steering-wheel-widget'
    island.className = 'panel steer-wheel-island pointer-on hidden'
    island.setAttribute('aria-label', 'On-screen steering wheel — hold and turn to steer')

    const dial = document.createElement('div')
    dial.className = 'steer-wheel-dial'
    dial.innerHTML = `
      <svg class="steer-wheel-svg" viewBox="0 0 120 120" fill="none" aria-hidden="true">
        <circle cx="60" cy="60" r="46" stroke="#262926" stroke-width="14"/>
        <circle cx="60" cy="60" r="46" stroke="#343834" stroke-width="11"/>
        <circle cx="60" cy="60" r="46" stroke="#ebecea" stroke-width="2" stroke-opacity="0.22"/>
        <path d="M54 14 A46 46 0 0 1 66 14" stroke="#6da34d" stroke-width="11" stroke-linecap="butt"/>
        <path d="M18 56 L45 60 L18 64" stroke="#2b2f2b" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"/>
        <path d="M102 56 L75 60 L102 64" stroke="#2b2f2b" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"/>
        <path d="M60 74 L60 102" stroke="#2b2f2b" stroke-width="10" stroke-linecap="round"/>
        <circle cx="60" cy="60" r="16" fill="#191b1a" stroke="#343834" stroke-width="2.5"/>
        <circle cx="60" cy="60" r="5" fill="#6da34d"/>
      </svg>
    `
    const svg = dial.querySelector('svg') as SVGSVGElement

    const readout = document.createElement('div')
    readout.className = 'steer-wheel-readout'
    readout.textContent = 'Hold & turn'

    const MAX_RAD = (68 * Math.PI) / 180

    const getCenter = () => {
      const rect = dial.getBoundingClientRect()
      return { cx: rect.left + rect.width * 0.5, cy: rect.top + rect.height * 0.5 }
    }

    const wrapAngleDelta = (delta: number) => {
      let d = delta
      while (d > Math.PI) d -= Math.PI * 2
      while (d < -Math.PI) d += Math.PI * 2
      return d
    }

    const applyValue = (val: number) => {
      const clamped = Math.max(-1, Math.min(1, val))
      this.wheelCurrentValue = clamped
      this.callbacks.onWheelSteer(clamped)
      const deg = Math.round(clamped * 105)
      svg.style.transform = `rotate(${deg}deg)`
      readout.textContent = deg === 0 ? 'Center' : deg < 0 ? `L ${Math.abs(deg)}°` : `R ${deg}°`
    }

    island.addEventListener('pointerdown', (e) => {
      e.preventDefault()
      island.setPointerCapture(e.pointerId)
      this.wheelPointerId = e.pointerId
      island.classList.add('active')
      const { cx, cy } = getCenter()
      const dx = e.clientX - cx
      const dy = e.clientY - cy
      const dist = Math.hypot(dx, dy)
      this.wheelStartX = e.clientX
      this.wheelLastAngle = Math.atan2(dy, dx)
      this.wheelAccumAngle = this.wheelCurrentValue * MAX_RAD
      this.wheelGrabMode = dist >= 16 ? 'angle' : 'drag'
      this.callbacks.onWheelSteer(this.wheelCurrentValue)
    })

    island.addEventListener('pointermove', (e) => {
      if (this.wheelPointerId !== e.pointerId) return
      e.preventDefault()
      if (this.wheelGrabMode === 'angle') {
        const { cx, cy } = getCenter()
        const curAngle = Math.atan2(e.clientY - cy, e.clientX - cx)
        const dTheta = wrapAngleDelta(curAngle - this.wheelLastAngle) * 1.35
        this.wheelLastAngle = curAngle
        this.wheelAccumAngle = Math.max(-MAX_RAD, Math.min(MAX_RAD, this.wheelAccumAngle + dTheta))
        applyValue(this.wheelAccumAngle / MAX_RAD)
      } else {
        const dx = e.clientX - this.wheelStartX
        applyValue(dx / 46)
      }
    })

    const release = (e: PointerEvent) => {
      if (this.wheelPointerId !== e.pointerId) return
      if (island.hasPointerCapture(e.pointerId)) {
        island.releasePointerCapture(e.pointerId)
      }
      this.wheelPointerId = null
      this.wheelCurrentValue = 0
      this.wheelAccumAngle = 0
      island.classList.remove('active')
      this.callbacks.onWheelSteer(null)
      readout.textContent = 'Hold & turn'
    }

    island.addEventListener('pointerup', release)
    island.addEventListener('pointercancel', release)

    island.append(dial, readout)
    return { island, svg, readout }
  }

  private buildTouchControls(): HTMLDivElement {
    const layer = document.createElement('div')
    const isTouch =
      typeof window !== 'undefined' &&
      ('ontouchstart' in window ||
        navigator.maxTouchPoints > 0 ||
        Boolean(window.matchMedia?.('(pointer: coarse)').matches))
    layer.className = isTouch ? 'touch-controls' : 'touch-controls hidden'
    if (isTouch) this.root.classList.add('touch-ui')

    const left = document.createElement('div')
    left.className = 'touch-left'
    const bindHold = (
      html: string,
      key: keyof TouchInputState,
      ariaLabel: string,
      extraClass = '',
    ) => {
      const b = document.createElement('button')
      b.type = 'button'
      b.className = `touch-btn ${extraClass}`.trim()
      b.innerHTML = html
      b.setAttribute('aria-label', ariaLabel)
      let activePointer: number | null = null
      const set = (v: boolean) => this.callbacks.onTouchState({ [key]: v })
      const press = (e: PointerEvent) => {
        if (activePointer !== null) return
        e.preventDefault()
        activePointer = e.pointerId
        try {
          b.setPointerCapture(e.pointerId)
        } catch {
          // Capture can fail if the pointer already ended; the button still works.
        }
        b.classList.add('active')
        set(true)
      }
      const release = (e?: PointerEvent) => {
        if (activePointer === null) return
        if (e && e.pointerId !== activePointer) return
        activePointer = null
        b.classList.remove('active')
        set(false)
      }
      b.addEventListener('pointerdown', press)
      b.addEventListener('pointerup', release)
      b.addEventListener('pointercancel', release)
      b.addEventListener('lostpointercapture', () => release())
      b.addEventListener('contextmenu', (e) => e.preventDefault())
      this.touchReleaseFns.push(() => release())
      return b
    }

    left.append(
      bindHold(iconSvg('chevronLeft', 26), 'left', 'Steer left', 'touch-steer'),
      bindHold(iconSvg('chevronRight', 26), 'right', 'Steer right', 'touch-steer'),
    )

    const right = document.createElement('div')
    right.className = 'touch-right'

    const aux = document.createElement('div')
    aux.className = 'touch-aux'
    aux.append(
      bindHold('Boost', 'ers', 'Turbo and DRS', 'touch-small touch-boost'),
      bindHold('Drift', 'drift', 'Drift', 'touch-small touch-drift'),
    )
    this.autoBtnEl = document.createElement('button')
    const autoBtn = this.autoBtnEl
    autoBtn.type = 'button'
    autoBtn.className = 'touch-btn touch-small touch-auto'
    autoBtn.textContent = 'Auto'
    autoBtn.title = 'Automatic throttle'
    autoBtn.setAttribute('aria-label', 'Automatic throttle')
    autoBtn.setAttribute('aria-pressed', String(this.autoAccel))
    autoBtn.addEventListener('click', () => {
      this.setAutoAccel(!this.autoAccel)
      this.callbacks.onTouchState({ autoAccel: this.autoAccel })
      this.callbacks.onToggleAutoAccel(this.autoAccel)
    })
    aux.append(autoBtn)

    const pedals = document.createElement('div')
    pedals.className = 'touch-pedals'
    pedals.append(
      bindHold('Brake', 'brake', 'Brake', 'touch-pedal touch-brake'),
      bindHold('Gas', 'gas', 'Throttle', 'touch-pedal touch-gas'),
    )
    right.append(aux, pedals)
    layer.append(left, right)
    return layer
  }

  setAutoAccel(enabled: boolean): void {
    this.autoAccel = enabled
    if (this.autoBtnEl) this.autoBtnEl.setAttribute('aria-pressed', String(enabled))
  }

  releaseTouchControls(): void {
    for (const release of this.touchReleaseFns) release()
  }

  setVisible(visible: boolean): void {
    this.root.classList.toggle('hidden', !visible)
    if (visible) {
      this.hintSeconds = 0
      this.keycapEl.style.opacity = '1'
    } else {
      this.releaseTouchControls()
      if (this.wheelPointerId !== null) {
        this.wheelPointerId = null
        this.wheelCurrentValue = 0
        this.wheelAccumAngle = 0
        this.wheelIslandEl.classList.remove('active')
        this.callbacks.onWheelSteer(null)
      }
    }
  }

  setCameraLabel(mode: CameraMode): void {
    const label = mode === 'chase' ? 'Chase' : mode === 'tcam' ? 'T-cam' : 'Top'
    this.camBtn.innerHTML = `${iconSvg('camera', 14)}<span>${label}</span>`
  }

  setWheelVisible(visible: boolean): void {
    this.wheelIslandEl.classList.toggle('hidden', !visible)
    this.wheelToggleBtn.setAttribute('aria-pressed', String(visible))
    this.root.classList.toggle('wheel-on', visible)
    this.touchLayer.classList.toggle('wheel-on', visible)
    if (!visible) {
      this.wheelPointerId = null
      this.wheelCurrentValue = 0
      this.wheelIslandEl.classList.remove('active')
      this.callbacks.onWheelSteer(null)
    }
  }

  setAudioLabels(muted: boolean, _music: boolean): void {
    this.muteBtn.innerHTML = iconSvg(muted ? 'volumeX' : 'volume2', 15)
    this.muteBtn.title = muted ? 'Unmute audio' : 'Mute audio'
    this.muteBtn.setAttribute('aria-pressed', String(!muted))
  }

  toggleChat(focusInput = false): void {
    this.chatOpen = !this.chatOpen
    this.chatBoxEl.classList.toggle('hidden', !this.chatOpen)
    this.chatToggleBtn.setAttribute('aria-expanded', String(this.chatOpen))
    if (this.chatOpen) {
      this.chatUnread = false
      this.refreshChatButton()
      this.keycapEl.style.opacity = '0'
      this.chatLogEl.scrollTop = this.chatLogEl.scrollHeight
    }
    if (this.chatOpen && focusInput) {
      setTimeout(() => this.chatInputEl.focus(), 10)
    }
  }

  markChatUnread(): void {
    if (this.chatOpen) return
    this.chatUnread = true
    this.refreshChatButton()
  }

  private refreshChatButton(): void {
    this.chatToggleBtn.innerHTML = `${iconSvg('messageSquare', 14)}<span>Chat</span>${
      this.chatUnread ? '<span class="status-dot" style="background:var(--go)"></span>' : ''
    }`
  }

  setMultiplayerState(state: MultiplayerHudState): void {
    this.mpState = state
    this.refreshMultiplayerBar()
  }

  private refreshMultiplayerBar(): void {
    const { mode, roomCode, status, humanCount, isHost } = this.mpState
    const dotColor =
      status === 'connected'
        ? 'var(--go)'
        : status === 'connecting' || status === 'reconnecting'
          ? 'var(--warn)'
          : status === 'offline'
            ? 'var(--danger)'
            : 'var(--go)'

    let label: string
    if (mode === 'friends' && roomCode) {
      if (status === 'connecting' || status === 'reconnecting') {
        label = `Room ${roomCode} · Connecting`
      } else if (status === 'offline') {
        label = `Room ${roomCode} · Offline`
      } else {
        label = `Room ${roomCode} · ${humanCount} live`
      }
    } else if ((mode === 'quick' || mode === 'friends') && humanCount > 1) {
      label = `Live · ${humanCount} racers`
    } else if (mode === 'quick' && (status === 'connecting' || status === 'reconnecting')) {
      label = 'Connecting'
    } else {
      label = `Online ${this.lastRosterCount}`
    }

    this.onlineBtn.dataset.mpStatus = status
    this.onlineBtn.dataset.mpHumans = String(humanCount)
    this.onlineBtn.dataset.roomCode = roomCode ?? ''
    this.onlineBtn.innerHTML = `<span class="status-dot" style="background:${dotColor}"></span><span>${escapeHtml(label)}</span>`

    const showInvite = mode === 'friends' && Boolean(roomCode)
    this.inviteSep.classList.toggle('hidden', !showInvite)
    this.inviteBtn.classList.toggle('hidden', !showInvite)

    const showRestart = showInvite && isHost && humanCount >= 2 && status === 'connected'
    this.restartSep.classList.toggle('hidden', !showRestart)
    this.restartBtn.classList.toggle('hidden', !showRestart)
  }

  isChatFocused(): boolean {
    return document.activeElement === this.chatInputEl
  }

  toggleRoster(): void {
    this.rosterOpen = !this.rosterOpen
    this.rosterDrawerEl.classList.toggle('hidden', !this.rosterOpen)
    this.onlineBtn.setAttribute('aria-expanded', String(this.rosterOpen))
  }

  showBanner(text: string, durationSec = 2.0): void {
    this.bannerEl.textContent = text
    this.bannerEl.classList.remove('hidden')
    this.bannerTimer = durationSec
  }

  renderChatMessages(messages: readonly ChatMessage[]): void {
    this.chatLogEl.innerHTML = ''
    for (const m of messages.slice(-28)) {
      const line = document.createElement('div')
      const badge = document.createElement('span')
      badge.style.color = m.color ?? 'var(--brand-ink)'
      badge.style.fontWeight = '600'
      badge.textContent = `${m.sender} `
      const body = document.createElement('span')
      body.style.color = 'var(--text)'
      body.textContent = m.text
      line.append(badge, body)
      this.chatLogEl.appendChild(line)
    }
    this.chatLogEl.scrollTop = this.chatLogEl.scrollHeight
  }

  renderRoster(members: readonly PaddockMember[]): void {
    // Only people count as online: the AI rivals are listed, marked AI.
    const humanCount = members.filter((m) => m.isHuman).length
    this.lastRosterCount = humanCount
    this.refreshMultiplayerBar()
    const title =
      this.mpState.roomCode
        ? `Room ${this.mpState.roomCode} (${humanCount} live)`
        : `Online (${humanCount})`
    this.rosterDrawerEl.innerHTML = `<div class="tower-header"><span>${escapeHtml(title)}</span><span>${this.mpState.roomCode ? 'Role' : ''}</span></div>`
    for (const m of members) {
      const def = CONSTRUCTOR_MAP[m.constructorId] ?? CONSTRUCTOR_MAP.apex
      const row = document.createElement('div')
      row.className = 'roster-item'
      const left = document.createElement('div')
      left.style.display = 'flex'
      left.style.alignItems = 'center'
      left.style.gap = '7px'
      const mark = document.createElement('span')
      mark.style.width = '7px'
      mark.style.height = '7px'
      mark.style.borderRadius = '2px'
      mark.style.background = def.accentColor
      const name = document.createElement('span')
      name.textContent = m.isHuman ? `@${m.handle}` : m.handle
      if (m.isHuman) {
        name.style.color = 'var(--brand-ink)'
        name.style.fontWeight = '600'
      }
      left.append(mark, name)
      const right = document.createElement('span')
      right.className = 'mono'
      right.style.color = m.isHuman ? 'var(--brand-ink)' : 'var(--muted)'
      right.textContent = m.isHuman ? 'Live' : 'AI'
      row.append(left, right)
      this.rosterDrawerEl.appendChild(row)
    }
  }

  update(sim: RaceSimulation, dt: number): void {
    const p = sim.playerCar

    // Fade basics strip cleanly after 8s of driving
    if (sim.phase === 'racing' && p.speed > 12) {
      this.hintSeconds += dt
      if (this.hintSeconds > 8) {
        this.keycapEl.style.opacity = '0'
      }
    }

    if (this.bannerTimer > 0) {
      this.bannerTimer -= dt
      if (this.bannerTimer <= 0) this.bannerEl.classList.add('hidden')
    }

    this.updatePreRace(sim)

    // Start Lights
    if (sim.phase === 'countdown') {
      this.startLightsEl.classList.remove('hidden')
      for (let i = 0; i < 5; i++) {
        this.lightPods[i].classList.toggle('lit', i < sim.lightsLit)
        this.lightPods[i].classList.remove('go')
      }
    } else if (sim.phase === 'racing' && sim.raceTimeMs < 1300) {
      this.startLightsEl.classList.remove('hidden')
      for (let i = 0; i < 5; i++) {
        this.lightPods[i].classList.remove('lit')
        this.lightPods[i].classList.add('go')
      }
    } else {
      this.startLightsEl.classList.add('hidden')
    }

    // Top-bar status
    const fieldSize = sim.cars.length
    this.posPill.textContent = sim.mode === 'timetrial' ? 'TT' : `P${p.position}/${fieldSize}`
    this.lapPill.textContent =
      sim.mode === 'timetrial'
        ? `Lap ${p.lap}`
        : `Lap ${Math.min(sim.totalLaps, p.lap)}/${sim.totalLaps}`
    this.trackLabel.textContent = sim.track.def.city
    const currentLapMs = Math.max(0, sim.raceTimeMs - p.lapStartTimeMs)
    this.lapTimerEl.textContent = formatLapTime(currentLapMs)
    this.lastLapEl.textContent = p.lastLapMs ? `Last ${formatLapTime(p.lastLapMs)}` : ''
    this.bestLapEl.textContent = `Best ${formatLapTime(p.bestLapMs)}`
    this.updateSectors(sim, dt)
    this.updateGaps(sim)
    this.updateCornerCue(sim)
    if (sim.rainIntensity > 0.15) {
      this.weatherEl.classList.remove('hidden')
      this.weatherEl.innerHTML = `${iconSvg('cloudRain', 13)}<span>${sim.rainIntensity > 0.5 ? 'Rain' : 'Wet'}</span>`
    } else {
      this.weatherEl.classList.add('hidden')
    }

    // Side Brake & Gas Pedals (flat solid fills)
    this.gasFillEl.style.height = `${Math.round(p.throttlePedal * 100)}%`
    this.brakeFillEl.style.height = `${Math.round(p.brakePedal * 100)}%`

    // Drive-by-Wire Steering Indicator & Live Speed-Sensitivity Readout
    const steerPct = Math.max(4, Math.min(96, 50 + p.steerAngle * 46))
    this.steerKnobEl.style.left = `${steerPct.toFixed(1)}%`
    this.steerKnobEl.style.background =
      p.spinning || p.gripOverload > 1.18
        ? 'var(--danger)'
        : p.gripOverload > 0.95
          ? 'var(--warn)'
          : 'var(--go)'
    if (this.wheelPointerId === null && !this.wheelIslandEl.classList.contains('hidden')) {
      const deg = Math.round(p.steerAngle * 105)
      this.wheelSvgEl.style.transform = `rotate(${deg}deg)`
      this.wheelReadoutEl.textContent =
        Math.abs(deg) < 2 ? 'Hold & turn' : deg < 0 ? `L ${Math.abs(deg)}°` : `R ${deg}°`
    }
    const dbwPct = Math.round(computeDriveByWireSensitivity(p.speed) * 100)
    const dbwTag = dbwPct >= 65 ? 'Sharp' : dbwPct >= 32 ? 'Medium' : 'Fine'
    this.steerSensBadge.textContent = `${dbwTag} ${dbwPct}%`
    this.steerSensBadge.style.color =
      dbwPct >= 65 ? 'var(--brand-ink)' : dbwPct >= 32 ? 'var(--text)' : 'var(--warn)'

    // Continuous Gearless Speed Readout & Flat Speed Bar Segments (zero flicker!)
    const kmh = Math.max(0, Math.round(p.speed * 3.6))
    this.speedEl.textContent = String(kmh)
    const modeKey =
      p.speed < -0.5
        ? 'rev'
        : p.ersActive
          ? 'turbo'
          : p.drifting
            ? 'drift'
            : p.onDirt
              ? 'dirt'
              : kmh > 10
                ? 'drive'
                : 'ready'
    if (modeKey !== this.lastModeKey) {
      this.lastModeKey = modeKey
      const labels: Record<string, string> = {
        rev: 'Reverse',
        turbo: 'Turbo',
        drift: 'Drift',
        dirt: 'Dirt',
        drive: 'Drive',
        ready: 'Ready',
      }
      this.speedModeEl.textContent = labels[modeKey] ?? 'Drive'
      this.speedModeEl.className =
        modeKey === 'turbo'
          ? 'speed-mode-pill boost'
          : modeKey === 'rev' || modeKey === 'dirt'
            ? 'speed-mode-pill warn'
            : 'speed-mode-pill'
    }

    const speedBarFrac = Math.max(0, Math.min(1, kmh / 360))
    const litCount = Math.round(speedBarFrac * 15)
    for (let i = 0; i < 15; i++) {
      const led = this.rpmLeds[i]
      led.className = 'rpm-led'
      if (i < litCount) {
        led.classList.add(i < 9 ? 'on-green' : i < 13 ? 'on-warn' : 'on-red')
      }
    }

    // Rock-solid Turbo availability with hysteresis (turns ready >= 20%, charging < 8% — zero jitter!)
    const boostPct = Math.round(p.ers)
    if (boostPct >= 20) this.boostReadyLatched = true
    else if (boostPct < 8) this.boostReadyLatched = false

    this.boostFillEl.style.width = `${boostPct}%`
    if (p.ersActive) {
      this.boostValEl.textContent = `Active ${boostPct}%`
      this.boostValEl.style.color = 'var(--go)'
      this.boostFillEl.style.background = 'var(--text)'
    } else if (this.boostReadyLatched) {
      this.boostValEl.textContent = `Shift ready · ${boostPct}%`
      this.boostValEl.style.color = 'var(--go)'
      this.boostFillEl.style.background = 'var(--go)'
    } else {
      this.boostValEl.textContent = `Charging ${boostPct}%`
      this.boostValEl.style.color = 'var(--faint)'
      this.boostFillEl.style.background = 'var(--warn)'
    }

    // Chassis Damage meter (only visible if damaged)
    if (p.damage > 5) {
      this.damageRowEl.classList.remove('hidden')
      const intact = Math.max(0, Math.round(100 - p.damage))
      this.damageValEl.textContent = `${intact}%`
      this.damageFillEl.style.width = `${intact}%`
    } else {
      this.damageRowEl.classList.add('hidden')
    }

    // Contextual Prompts — hysteresis-locked & diff-checked so badges NEVER jitter or flash!
    const curSample = sim.track.samples[p.sampleIndex]
    const inMarkedDrs = Boolean(curSample?.drsZone)
    const boostPromptKey =
      sim.phase !== 'racing'
        ? 'hide'
        : p.ersActive
          ? inMarkedDrs
            ? 'active-drs'
            : 'active'
          : inMarkedDrs && this.boostReadyLatched
            ? 'drs-ready'
            : 'hide'

    if (boostPromptKey !== this.lastBoostPromptKey) {
      this.lastBoostPromptKey = boostPromptKey
      if (boostPromptKey === 'active-drs') {
        this.ctxBoostEl.className = 'context-badge boost'
        this.ctxBoostEl.innerHTML = `${iconSvg('zap', 14)}<span>Turbo + DRS active</span>`
      } else if (boostPromptKey === 'active') {
        this.ctxBoostEl.className = 'context-badge boost'
        this.ctxBoostEl.innerHTML = `${iconSvg('zap', 14)}<span>Turbo active</span>`
      } else if (boostPromptKey === 'drs-ready') {
        this.ctxBoostEl.className = 'context-badge ready'
        this.ctxBoostEl.innerHTML = `<span class="keycap">Shift</span><span>DRS straight · Turbo ready</span>`
      } else {
        this.ctxBoostEl.className = 'context-badge ready hidden'
      }
    }

    const warnKey = p.spinning
      ? 'spin'
      : p.drifting
        ? 'drift'
        : p.slipstreamStrength > 0.25
          ? 'draft'
          : 'hide'
    if (warnKey !== this.lastWarnPromptKey) {
      this.lastWarnPromptKey = warnKey
      if (warnKey === 'spin') {
        this.ctxWarnEl.className = 'context-badge warn'
        this.ctxWarnEl.innerHTML = `${iconSvg('alertTriangle', 14)}<span>Spinning — settling</span>`
      } else if (warnKey === 'drift') {
        this.ctxWarnEl.className = 'context-badge info'
        this.ctxWarnEl.textContent = 'Drift'
      } else if (warnKey === 'draft') {
        this.ctxWarnEl.className = 'context-badge info'
        this.ctxWarnEl.textContent = 'Slipstream tow'
      } else {
        this.ctxWarnEl.className = 'context-badge warn hidden'
      }
    }

    const now = performance.now()
    if (now - this.lastTowerRenderMs > 160) {
      this.lastTowerRenderMs = now
      this.renderTimingTower(sim)
    }

    this.drawMinimap(sim.track, sim)
  }

  private renderTimingTower(sim: RaceSimulation): void {
    const ordered = sim.getOrderedCars()
    let html = ''
    for (const c of ordered) {
      const def = CONSTRUCTOR_MAP[c.constructorId] ?? CONSTRUCTOR_MAP.apex
      const label = c.isPlayer
        ? 'You'
        : c.isHuman
          ? c.name.slice(0, 9)
          : c.tag
      const gap = c.position === 1 ? 'P1' : formatGap(c.gapToLeaderMs)
      const rowClass = c.isPlayer
        ? 'tower-row is-player'
        : c.isHuman
          ? 'tower-row is-human'
          : 'tower-row'
      html += `<div class="${rowClass}" data-car-id="${escapeHtml(c.id)}" data-human="${c.isHuman ? '1' : '0'}">
        <span style="color:var(--faint)">P${c.position}</span>
        <span class="tower-bar" style="background:${def.accentColor}"></span>
        <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escapeHtml(label)}</span>
        <span class="tower-gap">${gap}</span>
      </div>`
    }
    this.towerList.innerHTML = html
  }

  /**
   * Sector splits (the lap's four quarters): each split is compared with this race's best for
   * that sector and flashed in the status bar, green when quicker, amber when slower.
   */
  private updateSectors(sim: RaceSimulation, dt: number): void {
    const p = sim.playerCar
    if (this.sectorSim !== sim) {
      this.sectorSim = sim
      this.sectorIdx = -1
      this.sectorBest = []
      this.sectorEl.classList.add('hidden')
    }
    if (this.sectorFlashSec > 0) {
      this.sectorFlashSec -= dt
      if (this.sectorFlashSec <= 0) this.sectorEl.classList.add('hidden')
    }
    if (sim.phase !== 'racing' || p.finished) return
    const sector = sim.track.samples[p.sampleIndex]?.sector ?? 0
    if (this.sectorIdx === -1) {
      this.sectorIdx = sector
      this.sectorStartMs = sim.raceTimeMs
      return
    }
    if (sector === this.sectorIdx) return
    // Only forward, one sector at a time (a spin across a boundary does not count).
    const forward = (this.sectorIdx + 1) % 4 === sector
    const split = sim.raceTimeMs - this.sectorStartMs
    if (forward && split > 1500) {
      const best = this.sectorBest[this.sectorIdx]
      const label = `S${this.sectorIdx + 1}`
      if (best === undefined) {
        this.sectorEl.textContent = `${label} ${(split / 1000).toFixed(2)}`
        this.sectorEl.className = 'sector-delta mono'
      } else {
        const delta = (split - best) / 1000
        this.sectorEl.textContent = `${label} ${delta <= 0 ? '−' : '+'}${Math.abs(delta).toFixed(2)}`
        this.sectorEl.className = `sector-delta mono ${delta <= 0 ? 'quicker' : 'slower'}`
      }
      if (best === undefined || split < best) this.sectorBest[this.sectorIdx] = split
      this.sectorFlashSec = 3
    }
    this.sectorIdx = sector
    this.sectorStartMs = sim.raceTimeMs
  }

  /** On the grid: the circuit map with numbered corners, the grid slot, rivals and laps. */
  private updatePreRace(sim: RaceSimulation): void {
    const show = sim.phase === 'countdown' && !sim.aiOnlyShowcase
    if (!show) {
      if (!this.preRaceEl.classList.contains('hidden')) this.preRaceEl.classList.add('hidden')
      return
    }
    if (this.preRaceSim !== sim) {
      this.preRaceSim = sim
      const track = sim.track
      const def = track.def
      const facts = circuitFacts(track)
      const canvas = document.createElement('canvas')
      canvas.className = 'pre-race-map'
      canvas.width = 340
      canvas.height = 210
      drawCircuit(canvas.getContext('2d')!, track, fitCircuit(track, canvas.width, canvas.height, 24), {
        road: 7,
        corners: true,
        cornerFont: 14,
      })
      const p = sim.playerCar
      const grid =
        sim.mode === 'timetrial'
          ? 'Time trial'
          : `Grid P${p.position} · ${DIFFICULTY_LABELS[sim.difficulty]} · ${sim.totalLaps} ${sim.totalLaps === 1 ? 'lap' : 'laps'}`
      const text = document.createElement('div')
      text.className = 'pre-race-text'
      text.innerHTML = `
        <div class="pre-race-name">${escapeHtml(def.name)}</div>
        <div class="pre-race-facts mono">${facts.km} km · ${facts.corners} corners</div>
        <div class="pre-race-grid">${escapeHtml(grid)}</div>
      `
      this.preRaceEl.replaceChildren(canvas, text)
    }
    this.preRaceEl.classList.remove('hidden')
  }

  /** Time gaps to the car in front and the car behind on the road (by race distance). */
  private updateGaps(sim: RaceSimulation): void {
    const p = sim.playerCar
    if (sim.mode === 'timetrial' || sim.cars.length < 2) {
      this.gapAheadEl.textContent = ''
      this.gapBehindEl.textContent = ''
      return
    }
    const ordered = sim.getOrderedCars()
    const i = ordered.indexOf(p)
    const ahead = i > 0 ? ordered[i - 1] : null
    const behind = i >= 0 && i < ordered.length - 1 ? ordered[i + 1] : null
    const pace = Math.max(25, p.speed)
    const label = (c: CarState) => (c.isHuman ? c.name.slice(0, 6) : c.tag)
    this.gapAheadEl.textContent = ahead
      ? `${label(ahead)} ${((ahead.totalDistance - p.totalDistance) / pace).toFixed(1)}s`
      : 'Leading'
    this.gapBehindEl.textContent = behind
      ? `${label(behind)} ${((p.totalDistance - behind.totalDistance) / pace).toFixed(1)}s`
      : ''
  }

  /** The next corner: its number and name, and a brake cue once inside its braking zone. */
  private updateCornerCue(sim: RaceSimulation): void {
    const p = sim.playerCar
    const corner = sim.phase === 'racing' ? upcomingCorner(sim.track, p.s) : null
    let key = 'hide'
    let html = ''
    if (corner && !p.finished) {
      const dist = Math.max(0, deltaS(p.s, corner.startS, sim.track.length))
      const sample = sim.track.samples[p.sampleIndex]
      const braking = (sample?.brakingLevel ?? 0) === 2 && dist < 160
      if (dist < 260) {
        const rounded = Math.max(0, Math.round(dist / 10) * 10)
        key = `${corner.number}:${braking ? 'b' : 'n'}:${rounded}`
        html = `<span class="corner-num">T${corner.number}</span><span>${escapeHtml(corner.name)}</span><span class="mono">${rounded} m</span>`
        if (braking) html = `<span class="corner-brake">Brake</span>${html}`
      }
      if (key !== this.lastCornerKey) {
        this.lastCornerKey = key
        if (key === 'hide') this.ctxCornerEl.className = 'context-badge corner hidden'
        else {
          this.ctxCornerEl.className = `context-badge corner${braking ? ' braking' : ''}`
          this.ctxCornerEl.innerHTML = html
        }
      }
      return
    }
    if (this.lastCornerKey !== 'hide') {
      this.lastCornerKey = 'hide'
      this.ctxCornerEl.className = 'context-badge corner hidden'
    }
  }

  private drawMinimap(track: CompiledTrack, sim: RaceSimulation): void {
    const ctx = this.minimapCtx
    const w = this.minimapCanvas.width
    const h = this.minimapCanvas.height
    // The circuit itself is drawn once per circuit; each frame only adds the cars.
    const key = `${track.def.id}:${w}x${h}`
    if (key !== this.mapTrackKey || !this.mapBg || !this.mapFrame) {
      this.mapTrackKey = key
      this.mapBg = document.createElement('canvas')
      this.mapBg.width = w
      this.mapBg.height = h
      this.mapFrame = fitCircuit(track, w, h, 30)
      drawCircuit(this.mapBg.getContext('2d')!, track, this.mapFrame, { road: 8, corners: true, cornerFont: 17 })
    }
    const frame = this.mapFrame
    ctx.clearRect(0, 0, w, h)
    ctx.drawImage(this.mapBg, 0, 0)

    // Draw AI cars first, then remote humans (bright cyan with crisp ring), then local player on top!
    const drawOrder = [...sim.cars].sort(
      (a, b) => (a.isPlayer ? 2 : a.isHuman ? 1 : 0) - (b.isPlayer ? 2 : b.isHuman ? 1 : 0),
    )
    for (const c of drawOrder) {
      const def = CONSTRUCTOR_MAP[c.constructorId] ?? CONSTRUCTOR_MAP.apex
      const x = frame.x(c.x)
      const y = frame.y(c.z)
      ctx.beginPath()
      ctx.arc(x, y, c.isPlayer ? 9 : c.isHuman ? 8 : 5.5, 0, Math.PI * 2)
      ctx.fillStyle = c.isPlayer ? '#e8363f' : c.isHuman ? '#3fe0c5' : def.accentColor
      ctx.fill()
      if (c.isPlayer || c.isHuman) {
        ctx.strokeStyle = '#f8f3ff'
        ctx.lineWidth = c.isPlayer ? 3 : 2.4
        ctx.stroke()
      }
    }
  }
}

function makeDockBtn(
  html: string,
  title: string,
  onClick: () => void,
  iconOnly = false,
): HTMLButtonElement {
  const b = document.createElement('button')
  b.type = 'button'
  b.className = iconOnly ? 'fb-dock-btn icon-only' : 'fb-dock-btn'
  b.innerHTML = html
  b.title = title
  b.setAttribute('aria-label', title)
  b.onclick = onClick
  return b
}

function makeDockSep(): HTMLSpanElement {
  const sep = document.createElement('span')
  sep.className = 'fb-dock-sep'
  sep.setAttribute('aria-hidden', 'true')
  return sep
}

function makeMeter(label: string, color: string): {
  el: HTMLDivElement
  val: HTMLSpanElement
  fill: HTMLDivElement
} {
  const el = document.createElement('div')
  el.className = 'meter-row'
  const top = document.createElement('div')
  top.className = 'meter-label'
  const lbl = document.createElement('span')
  lbl.textContent = label
  const val = document.createElement('span')
  val.className = 'meter-val'
  top.append(lbl, val)
  const track = document.createElement('div')
  track.className = 'meter-track'
  const fill = document.createElement('div')
  fill.className = 'meter-fill'
  fill.style.background = color
  fill.style.width = '100%'
  track.appendChild(fill)
  el.append(top, track)
  return { el, val, fill }
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (ch) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch] ?? ch,
  )
}
