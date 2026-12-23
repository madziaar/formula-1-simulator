import type { CarState } from '../game/types'

/**
 * Procedural Web Audio F1 Engine & Race Sound Engine:
 * - Multi-harmonic revving V6/V10 engine + turbo whine
 * - Crisp upshift pops & downshift crackles
 * - Tire drift screech proportional to slip angle
 * - DRS aerodynamic whoosh & ERS electric surge
 * - Kerb rumble thumps, start lights beeps, radio chimes
 * - Toggleable synthwave GP background music loop
 */
export class RaceAudio {
  private ctx: AudioContext | null = null
  private master: GainNode | null = null
  private engineOsc1: OscillatorNode | null = null
  private engineOsc2: OscillatorNode | null = null
  private turboOsc: OscillatorNode | null = null
  private engineGain: GainNode | null = null
  private turboGain: GainNode | null = null
  private screechGain: GainNode | null = null
  private windGain: GainNode | null = null
  private muted = false
  private musicEnabled = false
  private musicTimer: number | null = null
  private musicStep = 0
  private lastDrs = false
  private kerbTick = 0

  unlock(): void {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') {
        void this.ctx.resume()
      }
      return
    }
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
    if (!AudioCtx) return
    const ctx = new AudioCtx()
    this.ctx = ctx

    const master = ctx.createGain()
    master.gain.value = this.muted ? 0 : 0.36
    master.connect(ctx.destination)
    this.master = master

    // Engine voice (V10-inspired dual sawtooth + sub triangle through warm lowpass)
    const engineFilter = ctx.createBiquadFilter()
    engineFilter.type = 'lowpass'
    engineFilter.frequency.value = 1400
    engineFilter.Q.value = 2.4

    const engineGain = ctx.createGain()
    engineGain.gain.value = 0.0001
    engineFilter.connect(engineGain)
    engineGain.connect(master)

    const osc1 = ctx.createOscillator()
    osc1.type = 'sawtooth'
    osc1.frequency.value = 110
    osc1.connect(engineFilter)

    const osc2 = ctx.createOscillator()
    osc2.type = 'triangle'
    osc2.frequency.value = 220
    osc2.connect(engineFilter)

    // Turbo / ERS high whine
    const turboOsc = ctx.createOscillator()
    turboOsc.type = 'sine'
    turboOsc.frequency.value = 880
    const turboGain = ctx.createGain()
    turboGain.gain.value = 0.0001
    turboOsc.connect(turboGain)
    turboGain.connect(master)

    // Shared white noise buffer for tire screech & 330 km/h wind rush
    const noiseLen = ctx.sampleRate * 2
    const noiseBuf = ctx.createBuffer(1, noiseLen, ctx.sampleRate)
    const ch = noiseBuf.getChannelData(0)
    for (let i = 0; i < noiseLen; i++) ch[i] = Math.random() * 2 - 1

    const screechSrc = ctx.createBufferSource()
    screechSrc.buffer = noiseBuf
    screechSrc.loop = true
    const screechBand = ctx.createBiquadFilter()
    screechBand.type = 'bandpass'
    screechBand.frequency.value = 1850
    screechBand.Q.value = 6.5
    const screechGain = ctx.createGain()
    screechGain.gain.value = 0.0001
    screechSrc.connect(screechBand)
    screechBand.connect(screechGain)
    screechGain.connect(master)

    const windSrc = ctx.createBufferSource()
    windSrc.buffer = noiseBuf
    windSrc.loop = true
    const windFilter = ctx.createBiquadFilter()
    windFilter.type = 'bandpass'
    windFilter.frequency.value = 540
    windFilter.Q.value = 1.2
    const windGain = ctx.createGain()
    windGain.gain.value = 0.0001
    windSrc.connect(windFilter)
    windFilter.connect(windGain)
    windGain.connect(master)

    osc1.start()
    osc2.start()
    turboOsc.start()
    screechSrc.start()
    windSrc.start()

    this.engineOsc1 = osc1
    this.engineOsc2 = osc2
    this.turboOsc = turboOsc
    this.engineGain = engineGain
    this.turboGain = turboGain
    this.screechGain = screechGain
    this.windGain = windGain

    if (this.musicEnabled) this.startMusicLoop()
  }

  setMuted(muted: boolean): void {
    this.muted = muted
    if (this.master && this.ctx) {
      this.master.gain.setTargetAtTime(muted ? 0 : 0.36, this.ctx.currentTime, 0.04)
    }
  }

  setMusicEnabled(enabled: boolean): void {
    this.musicEnabled = enabled
    if (enabled) this.startMusicLoop()
    else this.stopMusicLoop()
  }

  updateCar(car: CarState, active: boolean, dt: number): void {
    if (!this.ctx || !this.engineOsc1 || !this.engineOsc2 || !this.engineGain || !this.turboOsc || !this.turboGain || !this.screechGain || !this.windGain) {
      return
    }
    const t = this.ctx.currentTime
    if (!active) {
      this.engineGain.gain.setTargetAtTime(0.0001, t, 0.08)
      this.turboGain.gain.setTargetAtTime(0.0001, t, 0.08)
      this.screechGain.gain.setTargetAtTime(0.0001, t, 0.08)
      this.windGain.gain.setTargetAtTime(0.0001, t, 0.08)
      return
    }

    // Smooth continuous speed-based turbine/V10 pitch (zero gear-shift jumps!)
    const speedNorm = Math.max(0, Math.min(1.15, Math.abs(car.speed) / 96))
    const revNorm = Math.max(speedNorm, car.throttlePedal * 0.35)
    const baseFreq = 95 + revNorm * 310
    this.engineOsc1.frequency.setTargetAtTime(baseFreq, t, 0.04)
    this.engineOsc2.frequency.setTargetAtTime(baseFreq * 1.995, t, 0.04)
    this.engineGain.gain.setTargetAtTime(0.1 + revNorm * 0.085, t, 0.05)

    // Turbo + ERS electric whine
    const turboFreq = 680 + revNorm * 950 + (car.ersActive ? 420 : 0)
    this.turboOsc.frequency.setTargetAtTime(turboFreq, t, 0.05)
    this.turboGain.gain.setTargetAtTime(
      car.ersActive ? 0.085 : 0.014 + revNorm * 0.02,
      t,
      0.05,
    )

    // Tire screech ramps up audibly when approaching grip limit or spinning out!
    const slipIntensity = car.spinning
      ? 0.15
      : car.drifting
        ? 0.095
        : Math.max(
            0,
            (Math.abs(car.slipAngle) - 0.12) * 0.3 + Math.max(0, car.gripOverload - 1.0) * 0.12,
          )
    this.screechGain.gain.setTargetAtTime(Math.min(0.16, slipIntensity), t, 0.04)

    // Wind rush at 220..340 km/h
    const speedFrac = Math.max(0, (car.speed - 35) / 55)
    this.windGain.gain.setTargetAtTime(Math.min(0.14, speedFrac * 0.09), t, 0.08)

    // DRS open whoosh
    if (car.drsOpen && !this.lastDrs) {
      this.playTone(540, 920, 0.14, 'triangle', 0.08)
    }
    this.lastDrs = car.drsOpen

    // Kerb rumble thumps
    if (car.onKerb && car.speed > 18) {
      this.kerbTick -= dt
      if (this.kerbTick <= 0) {
        this.kerbTick = 0.055
        this.playTone(74, 48, 0.045, 'sine', 0.14)
      }
    }
  }

  playStartLight(go: boolean): void {
    if (!this.ctx) return
    if (go) {
      this.playTone(988, 1318, 0.34, 'triangle', 0.2)
    } else {
      this.playTone(440, 440, 0.14, 'sine', 0.16)
    }
  }

  playRadioChime(): void {
    if (!this.ctx) return
    this.playTone(1174, 1174, 0.07, 'sine', 0.11)
    setTimeout(() => this.playTone(1568, 1568, 0.11, 'sine', 0.11), 85)
  }

  playPitComplete(lightning: boolean): void {
    if (!this.ctx) return
    this.playTone(lightning ? 660 : 440, lightning ? 1320 : 660, 0.24, 'triangle', 0.16)
  }

  playUiClick(): void {
    if (!this.ctx) return
    this.playTone(620, 860, 0.045, 'sine', 0.08)
  }

  /** Layered low thud + metallic carbon-fiber crunch on hard collisions! */
  playCrash(severity: number, isCarHit: boolean): void {
    if (!this.ctx || !this.master || this.muted) return
    const v = Math.max(0.08, Math.min(0.32, 0.1 + severity * 0.22))
    this.playTone(isCarHit ? 140 : 95, 34, 0.22, 'sawtooth', v)
    this.playTone(isCarHit ? 380 : 210, 68, 0.16, 'square', v * 0.55)
    // Short burst of filtered crunch noise
    const t = this.ctx.currentTime
    const dur = 0.18 + severity * 0.14
    const len = Math.floor(this.ctx.sampleRate * dur)
    const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate)
    const ch = buf.getChannelData(0)
    for (let i = 0; i < len; i++) {
      ch[i] = (Math.random() * 2 - 1) * (1 - i / len)
    }
    const src = this.ctx.createBufferSource()
    src.buffer = buf
    const filt = this.ctx.createBiquadFilter()
    filt.type = 'bandpass'
    filt.frequency.value = isCarHit ? 920 : 620
    const g = this.ctx.createGain()
    g.gain.setValueAtTime(v * 0.85, t)
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur)
    src.connect(filt)
    filt.connect(g)
    g.connect(this.master)
    src.start(t)
  }

  private playTone(
    f0: number,
    f1: number,
    dur: number,
    type: OscillatorType,
    vol: number,
  ): void {
    if (!this.ctx || !this.master || this.muted) return
    const t = this.ctx.currentTime
    const osc = this.ctx.createOscillator()
    const g = this.ctx.createGain()
    osc.type = type
    osc.frequency.setValueAtTime(f0, t)
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur)
    g.gain.setValueAtTime(vol, t)
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur)
    osc.connect(g)
    g.connect(this.master)
    osc.start(t)
    osc.stop(t + dur + 0.02)
  }

  private startMusicLoop(): void {
    if (this.musicTimer !== null || !this.ctx) return
    // Driving 128 BPM synthwave F1 pulse (D minor arpeggio)
    const bassNotes = [73.42, 73.42, 87.31, 73.42, 110.0, 98.0, 87.31, 65.41]
    const leadNotes = [293.66, 349.23, 440.0, 523.25, 440.0, 392.0, 349.23, 329.63]
    this.musicTimer = window.setInterval(() => {
      if (!this.musicEnabled || this.muted || !this.ctx) return
      const step = this.musicStep++ % 16
      const bass = bassNotes[step % bassNotes.length]
      this.playTone(bass, bass * 0.98, 0.19, 'sawtooth', 0.045)
      if (step % 2 === 0) {
        const lead = leadNotes[(step / 2) % leadNotes.length]
        this.playTone(lead, lead, 0.14, 'triangle', 0.032)
      }
    }, 234)
  }

  private stopMusicLoop(): void {
    if (this.musicTimer !== null) {
      clearInterval(this.musicTimer)
      this.musicTimer = null
    }
  }

  dispose(): void {
    this.stopMusicLoop()
    void this.ctx?.close()
  }
}
