import * as THREE from 'three'
import { sampleGhostAtTime } from '../game/ghost'
import type { RaceSimulation } from '../game/race'
import type { CameraMode, CompiledTrack, ConstructorId } from '../game/types'
import { CarVisual } from './carMesh'
import { RaceEffects } from './effects'
import { createSkyTexture } from './textures'
import { buildTrackScene, type TrackSceneHandles } from './trackMesh'

export type ViewMode = 'race' | 'showcase' | 'garage' | 'podium'

export class RaceScene {
  private renderer: THREE.WebGLRenderer
  private scene = new THREE.Scene()
  private camera: THREE.PerspectiveCamera
  private ambientLight: THREE.AmbientLight
  private sunLight: THREE.DirectionalLight
  private skyMesh: THREE.Mesh
  private trackHandles: TrackSceneHandles | null = null
  private carVisuals = new Map<string, CarVisual>()
  private carVisualMeta = new Map<
    string,
    { constructorId: ConstructorId; label: string; isHuman: boolean; showTag: boolean }
  >()
  private ghostVisual: CarVisual | null = null
  private garageGroup = new THREE.Group()
  private garageCar: CarVisual | null = null
  private garageConstructor: ConstructorId | null = null
  private effects = new RaceEffects()

  private currentTrackId: string | null = null
  private camPos = new THREE.Vector3(0, 12, -25)
  private camLook = new THREE.Vector3(0, 1, 0)
  private smoothCamSteer = 0
  private smoothCamYaw = 0
  private currentFov = 65
  private viewMode: ViewMode = 'showcase'
  private cameraMode: CameraMode = 'chase'
  private crashShake = 0
  private orbitAngle = 0
  private fpsSamples: number[] = []
  private lastFrameMs = performance.now()

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      powerPreference: 'high-performance',
    })
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    this.renderer.setSize(window.innerWidth, window.innerHeight)
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping
    this.renderer.toneMappingExposure = 1.12

    this.camera = new THREE.PerspectiveCamera(
      65,
      window.innerWidth / Math.max(1, window.innerHeight),
      0.25,
      1400,
    )

    this.ambientLight = new THREE.AmbientLight(0xdbeeff, 0.85)
    this.sunLight = new THREE.DirectionalLight(0xfff5dd, 1.5)
    this.sunLight.position.set(160, 240, -120)
    this.scene.add(this.ambientLight, this.sunLight)

    const skyGeo = new THREE.SphereGeometry(980, 20, 14)
    const skyMat = new THREE.MeshBasicMaterial({ side: THREE.BackSide, fog: false })
    this.skyMesh = new THREE.Mesh(skyGeo, skyMat)
    this.scene.add(this.skyMesh)

    this.scene.add(this.effects.group)
    this.buildGaragePlatform()
    this.scene.add(this.garageGroup)
    this.garageGroup.visible = false

    window.addEventListener('resize', this.onResize)
  }

  private buildGaragePlatform(): void {
    this.garageGroup.position.set(0, -60, 0)
    const disc = new THREE.Mesh(
      new THREE.CylinderGeometry(5.2, 5.8, 0.45, 32),
      new THREE.MeshStandardMaterial({ color: 0x161c2a, metalness: 0.6, roughness: 0.25 }),
    )
    disc.position.y = -0.22
    const neonRing = new THREE.Mesh(
      new THREE.TorusGeometry(5.1, 0.08, 8, 48),
      new THREE.MeshBasicMaterial({ color: 0x10b981 }),
    )
    neonRing.rotation.x = Math.PI / 2
    neonRing.position.y = 0.04
    const spot = new THREE.PointLight(0xffffff, 85, 28)
    spot.position.set(4, 6, 5)
    const rim = new THREE.PointLight(0x38bdf8, 55, 24)
    rim.position.set(-5, 4, -5)
    this.garageGroup.add(disc, neonRing, spot, rim)
  }

  private onResize = (): void => {
    const w = window.innerWidth
    const h = Math.max(1, window.innerHeight)
    this.camera.aspect = w / h
    this.camera.updateProjectionMatrix()
    this.renderer.setSize(w, h)
  }

  setViewMode(mode: ViewMode): void {
    this.viewMode = mode
    this.garageGroup.visible = mode === 'garage'
    if (this.trackHandles) {
      this.trackHandles.group.visible = mode !== 'garage'
    }
    this.effects.group.visible = mode !== 'garage'
    for (const v of this.carVisuals.values()) {
      v.root.visible = mode !== 'garage'
    }
    if (this.ghostVisual) this.ghostVisual.root.visible = mode === 'race'
  }

  setCameraMode(mode: CameraMode): void {
    this.cameraMode = mode
  }

  triggerCrashShake(severity: number): void {
    this.crashShake = Math.max(this.crashShake, Math.min(1.0, severity))
  }

  emitCrashEffect(x: number, y: number, z: number, color: string, severity: number): void {
    this.effects.emitCrashDebris(x, y, z, color, severity)
  }

  setGarageCar(constructorId: ConstructorId): void {
    if (this.garageConstructor === constructorId && this.garageCar) return
    if (this.garageCar) {
      this.garageGroup.remove(this.garageCar.root)
      this.garageCar.dispose()
    }
    this.garageConstructor = constructorId
    this.garageCar = new CarVisual(constructorId, { showTag: false })
    this.garageGroup.add(this.garageCar.root)
  }

  loadSimulation(sim: RaceSimulation): void {
    this.loadTrack(sim.track)
    // Rebuild car visuals cleanly
    for (const v of this.carVisuals.values()) {
      this.scene.remove(v.root)
      v.dispose()
    }
    this.carVisuals.clear()
    this.carVisualMeta.clear()

    this.syncCarVisuals(sim)

    if (this.ghostVisual) {
      this.scene.remove(this.ghostVisual.root)
      this.ghostVisual.dispose()
      this.ghostVisual = null
    }
    if (sim.targetGhost) {
      this.ghostVisual = new CarVisual(sim.targetGhost.constructorId, { isGhost: true })
      this.scene.add(this.ghostVisual.root)
    }

    // Snap camera immediately behind player car so first frame has zero swoop lag
    const p = sim.playerCar
    const fx = Math.sin(p.yaw)
    const fz = Math.cos(p.yaw)
    this.smoothCamSteer = 0
    this.smoothCamYaw = p.yaw
    this.camPos.set(p.x - fx * 9.5, p.y + 4.0, p.z - fz * 9.5)
    this.camLook.set(p.x + fx * 12, p.y + 1.0, p.z + fz * 12)
    this.effects.clear()
  }

  /** Dynamically adds, updates, and removes 3D car meshes when remote human racers join or leave mid-race. */
  syncCarVisuals(sim: RaceSimulation): void {
    const activeIds = new Set<string>()
    for (const car of sim.cars) {
      activeIds.add(car.id)
      const label = car.isHuman && !car.isPlayer ? car.name.slice(0, 11) : car.tag
      const showTag = !car.isPlayer || sim.aiOnlyShowcase
      const prev = this.carVisualMeta.get(car.id)
      const existing = this.carVisuals.get(car.id)
      if (
        existing &&
        prev &&
        prev.constructorId === car.constructorId &&
        prev.label === label &&
        prev.isHuman === car.isHuman &&
        prev.showTag === showTag
      ) {
        continue
      }
      if (existing) {
        this.scene.remove(existing.root)
        existing.dispose()
      }
      const vis = new CarVisual(car.constructorId, {
        tag: label,
        isHuman: car.isHuman,
        showTag,
      })
      vis.root.visible = this.viewMode !== 'garage'
      vis.syncFromCar(car, 0.016, 0)
      this.scene.add(vis.root)
      this.carVisuals.set(car.id, vis)
      this.carVisualMeta.set(car.id, {
        constructorId: car.constructorId,
        label,
        isHuman: car.isHuman,
        showTag,
      })
    }

    for (const [id, vis] of this.carVisuals) {
      if (!activeIds.has(id)) {
        this.scene.remove(vis.root)
        vis.dispose()
        this.carVisuals.delete(id)
        this.carVisualMeta.delete(id)
      }
    }
  }

  private loadTrack(track: CompiledTrack): void {
    if (this.currentTrackId === track.def.id && this.trackHandles) {
      return
    }
    if (this.trackHandles) {
      this.scene.remove(this.trackHandles.group)
      this.trackHandles.dispose()
    }
    this.currentTrackId = track.def.id
    const theme = track.def.theme

    this.scene.fog = new THREE.Fog(theme.fogColor, theme.fogNear, theme.fogFar)
    this.ambientLight.color.set(theme.ambientColor)
    this.ambientLight.intensity = theme.ambientIntensity
    this.sunLight.color.set(theme.sunColor)
    this.sunLight.intensity = theme.sunIntensity
    this.sunLight.position.set(...theme.sunPosition)

    const skyMat = this.skyMesh.material as THREE.MeshBasicMaterial
    skyMat.map?.dispose()
    skyMat.map = createSkyTexture(theme.skyTop, theme.skyBottom, theme.isNight)
    skyMat.needsUpdate = true

    this.trackHandles = buildTrackScene(track)
    this.scene.add(this.trackHandles.group)
  }

  render(sim: RaceSimulation, dt: number): void {
    const nowMs = performance.now()
    const frameDt = Math.max(1, nowMs - this.lastFrameMs)
    this.lastFrameMs = nowMs
    this.fpsSamples.push(1000 / frameDt)
    if (this.fpsSamples.length > 90) this.fpsSamples.shift()

    const nowSec = nowMs * 0.001

    // Garage 3D Turntable showcase
    if (this.viewMode === 'garage') {
      this.orbitAngle += dt * 0.52
      if (this.garageCar) {
        // Demo DRS flap opening periodically & wheels slowly gleaming
        this.garageCar.root.rotation.y = this.orbitAngle
      }
      this.camera.fov = 40
      this.camera.updateProjectionMatrix()
      this.camera.position.set(7.2, -56.4, 7.6)
      this.camera.lookAt(0, -59.55, 0)
      this.renderer.render(this.scene, this.camera)
      return
    }

    // Update 5 physical red gantry lights during start countdown
    if (this.trackHandles) {
      const lights = this.trackHandles.startLightMats
      for (let i = 0; i < lights.length; i++) {
        if (sim.phase === 'countdown' && i < sim.lightsLit) {
          lights[i].color.setHex(0xff1e2d)
        } else if (sim.phase === 'racing' && sim.raceTimeMs < 1400) {
          lights[i].color.setHex(0x22c55e)
        } else {
          lights[i].color.setHex(0x2b1216)
        }
      }
    }

    // Ensure dynamic multiplayer cars always have matching 3D meshes
    if (sim.cars.length !== this.carVisuals.size || sim.cars.some((c) => !this.carVisuals.has(c.id))) {
      this.syncCarVisuals(sim)
    }

    // Sync all cars + emit titanium kerb/wall sparks & tire drift smoke!
    for (const car of sim.cars) {
      const vis = this.carVisuals.get(car.id)
      if (!vis) continue
      vis.syncFromCar(car, dt, nowSec)
      vis.setTagVisible(
        this.viewMode === 'race' &&
          !car.isPlayer &&
          this.cameraMode !== 'topdown',
      )

      if ((car.onKerb && car.speed > 42 && Math.random() < 0.42) || car.wallScrape > 0.25) {
        const fx = Math.sin(car.yaw)
        const fz = Math.cos(car.yaw)
        this.effects.emitSparks(
          car.x - fx * 1.6,
          car.y,
          car.z - fz * 1.6,
          car.vx,
          car.vz,
          car.wallScrape > 0.25 ? 6 : 2,
        )
      }
      if (
        (car.drifting || car.spinning || car.onDirt || car.gripOverload > 1.12) &&
        car.speed > 18 &&
        Math.random() < (car.spinning ? 0.92 : car.onDirt ? 0.55 : 0.72)
      ) {
        const fx = Math.sin(car.yaw)
        const fz = Math.cos(car.yaw)
        this.effects.emitDriftSmoke(
          car.x - fx * 1.5,
          car.y,
          car.z - fz * 1.5,
          car.spinning ? 3 : car.onDirt ? 1 : 2,
          car.spinning ? 1.35 : car.onDirt ? 0.85 : 1,
        )
      }
      if (car.damage > 45 && Math.random() < 0.25) {
        this.effects.emitDriftSmoke(car.x, car.y + 0.45, car.z, 1, 0.75)
      }
    }

    // Sync Time Trial Ghost Car
    if (this.ghostVisual && sim.targetGhost && this.viewMode === 'race') {
      const lapElapsed = Math.max(0, sim.raceTimeMs - sim.playerCar.lapStartTimeMs)
      const pose = sampleGhostAtTime(sim.targetGhost, lapElapsed, sim.track)
      if (pose) {
        this.ghostVisual.root.visible = true
        this.ghostVisual.syncGhostPose(pose.x, pose.y, pose.z, pose.yaw, pose.drs, pose.ers, dt)
      }
    }

    const focus = sim.playerCar
    const fx = Math.sin(focus.yaw)
    const fz = Math.cos(focus.yaw)
    const rx = -fz
    const rz = fx

    // Update camera smoothly based on ViewMode & CameraMode
    let targetFov = 65
    if (this.viewMode === 'showcase') {
      this.orbitAngle += dt * 0.22
      const lead = sim.getOrderedCars()[0] ?? focus
      const lfx = Math.sin(lead.yaw)
      const lfz = Math.cos(lead.yaw)
      const dist = 12.5
      const sideSwing = Math.sin(this.orbitAngle) * 5.2
      const desiredPos = new THREE.Vector3(
        lead.x - lfx * dist + -lfz * sideSwing,
        lead.y + 5.2 + Math.cos(this.orbitAngle * 0.7) * 1.4,
        lead.z - lfz * dist + lfx * sideSwing,
      )
      this.camPos.lerp(desiredPos, Math.min(1, dt * 4.5))
      this.camLook.lerp(new THREE.Vector3(lead.x + lfx * 9, lead.y + 1.0, lead.z + lfz * 9), Math.min(1, dt * 6))
      targetFov = 68
    } else if (this.viewMode === 'podium') {
      this.orbitAngle += dt * 0.6
      const winner = sim.getOrderedCars()[0] ?? focus
      const desiredPos = new THREE.Vector3(
        winner.x + Math.cos(this.orbitAngle) * 9.5,
        winner.y + 3.6,
        winner.z + Math.sin(this.orbitAngle) * 9.5,
      )
      this.camPos.lerp(desiredPos, Math.min(1, dt * 3.5))
      this.camLook.lerp(new THREE.Vector3(winner.x, winner.y + 0.85, winner.z), Math.min(1, dt * 5))
      targetFov = 58
    } else if (this.cameraMode === 'tcam') {
      // Iconic F1 Broadcast Overhead Halo T-Cam!
      const pos = new THREE.Vector3(focus.x - fx * 0.45, focus.y + 1.42, focus.z - fz * 0.45)
      this.camPos.copy(pos)
      this.camLook.set(focus.x + fx * 32, focus.y + 0.75, focus.z + fz * 32)
      targetFov = 74 + Math.min(14, (focus.speed / 90) * 10 + (focus.drsOpen ? 4 : 0))
    } else if (this.cameraMode === 'topdown') {
      // Classic Arcade Overhead GP Camera
      const leadX = focus.x + fx * 11
      const leadZ = focus.z + fz * 11
      const desiredPos = new THREE.Vector3(leadX - fx * 9, focus.y + 42, leadZ - fz * 9)
      this.camPos.lerp(desiredPos, Math.min(1, dt * 8))
      this.camLook.lerp(new THREE.Vector3(leadX, focus.y, leadZ), Math.min(1, dt * 10))
      targetFov = 54
    } else {
      // Silky-Smooth Dynamic Chase Cam (zero steering/boost jitter; subtle shake only on real crashes!)
      this.crashShake = Math.max(0, this.crashShake - dt * 3.0)
      this.smoothCamSteer += (focus.steerAngle - this.smoothCamSteer) * (1 - Math.exp(-6.5 * dt))
      let yawDelta = (focus.yaw - this.smoothCamYaw) % (Math.PI * 2)
      if (yawDelta > Math.PI) yawDelta -= Math.PI * 2
      if (yawDelta < -Math.PI) yawDelta += Math.PI * 2
      const yawSmooth = focus.spinning ? 4.2 : 10.5
      this.smoothCamYaw += yawDelta * (1 - Math.exp(-yawSmooth * dt))

      const cfx = Math.sin(this.smoothCamYaw)
      const cfz = Math.cos(this.smoothCamYaw)
      const crx = -cfz
      const crz = cfx

      const speedFrac = Math.min(1.35, Math.max(0, focus.speed / 95))
      const chaseDist = 8.4 + speedFrac * 1.45 + (focus.ersActive ? 0.75 : 0)
      const chaseHeight = 3.35 + speedFrac * 0.3
      const apexLean = this.smoothCamSteer * 0.75
      const shake = this.crashShake * 0.32
      const jx = shake > 0.002 ? (Math.random() - 0.5) * shake : 0
      const jy = shake > 0.002 ? (Math.random() - 0.5) * shake : 0

      const desiredPos = new THREE.Vector3(
        focus.x - cfx * chaseDist + crx * apexLean + jx,
        focus.y + chaseHeight + jy,
        focus.z - cfz * chaseDist + crz * apexLean,
      )
      this.camPos.lerp(desiredPos, 1 - Math.exp(-14 * dt))
      const desiredLook = new THREE.Vector3(
        focus.x + cfx * 15,
        focus.y + 1.15,
        focus.z + cfz * 15,
      )
      this.camLook.lerp(desiredLook, 1 - Math.exp(-16 * dt))
      targetFov = 64 + speedFrac * 15 + (focus.drsOpen ? 4.0 : 0) + (focus.ersActive ? 5.0 : 0)
    }

    this.currentFov += (targetFov - this.currentFov) * (1 - Math.exp(-6 * dt))
    this.camera.fov = this.currentFov
    this.camera.updateProjectionMatrix()
    this.camera.position.copy(this.camPos)
    this.camera.lookAt(this.camLook)
    if (this.viewMode === 'race' && this.cameraMode === 'chase') {
      // Gentle smoothed banking roll in corners
      this.camera.rotation.z += -this.smoothCamSteer * 0.016
    }

    this.skyMesh.position.copy(this.camPos)

    const fireworksActive =
      this.viewMode === 'podium' ||
      (sim.track.def.theme.hasFireworks &&
        (focus.lap >= sim.totalLaps || focus.finished))
    this.effects.update(
      dt,
      focus.x,
      focus.y,
      focus.z,
      sim.rainIntensity,
      fireworksActive,
    )

    this.renderer.render(this.scene, this.camera)
  }

  getFpsP50(): number {
    if (this.fpsSamples.length === 0) return 60
    const sorted = [...this.fpsSamples].sort((a, b) => a - b)
    return sorted[sorted.length >> 1]
  }

  dispose(): void {
    window.removeEventListener('resize', this.onResize)
    this.trackHandles?.dispose()
    this.renderer.dispose()
  }
}
