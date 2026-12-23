import * as THREE from 'three'
import { CONSTRUCTOR_MAP } from '../game/constructors'
import { TIRE_COMPOUNDS } from '../game/physics'
import type { CarState, ConstructorId, TireCompound } from '../game/types'
import { flattenInto, mergeMeshesByMaterial } from './merge'
import { createTagSprite } from './textures'

/**
 * Composed low-poly Formula 1 open-wheel chassis mesh with:
 * - Multi-element front wing + endplates
 * - Sculpted monocoque nose, sidepods, shark fin & underfloor splitter
 * - Protective halo + driver helmet visor
 * - 4 rotating open wheels with Pirelli-style tire compound rings & steerable front wheels
 * - Physically opening hinged DRS rear-wing flap
 * - Pulsing red rain/ERS-harvest rear LED
 * - Twin glowing blue-gold ERS exhaust flames
 * - Translucent slipstream airflow vortex ribbons
 */
export class CarVisual {
  readonly root = new THREE.Group()
  private bodyGroup = new THREE.Group()
  private frontLeftPivot = new THREE.Group()
  private frontRightPivot = new THREE.Group()
  private wheels: THREE.Object3D[] = []
  private tireRingMats: THREE.MeshBasicMaterial[] = []
  private drsFlapPivot = new THREE.Group()
  private tailLedMat: THREE.MeshBasicMaterial
  private ersFlameGroup = new THREE.Group()
  private slipstreamGroup = new THREE.Group()
  private tagSprite: THREE.Sprite | null = null
  private currentCompound: TireCompound = 'soft'
  /** Geometries made by merging this car's parts. */
  private ownGeometries: THREE.BufferGeometry[] = []
  private wheelSpin = 0

  constructor(
    constructorId: ConstructorId,
    options?: {
      isGhost?: boolean
      tag?: string
      isHuman?: boolean
      showTag?: boolean
    },
  ) {
    const def = CONSTRUCTOR_MAP[constructorId] ?? CONSTRUCTOR_MAP.apex
    const isGhost = options?.isGhost ?? false

    const primaryMat = isGhost
      ? new THREE.MeshBasicMaterial({
          color: 0x38bdf8,
          transparent: true,
          opacity: 0.36,
          wireframe: false,
        })
      : new THREE.MeshStandardMaterial({
          color: def.primaryColor,
          metalness: 0.42,
          roughness: 0.28,
        })

    const secondaryMat = isGhost
      ? new THREE.MeshBasicMaterial({
          color: 0x0ea5e9,
          transparent: true,
          opacity: 0.28,
        })
      : new THREE.MeshStandardMaterial({
          color: def.secondaryColor,
          metalness: 0.25,
          roughness: 0.52,
        })

    const accentMat = isGhost
      ? new THREE.MeshBasicMaterial({
          color: 0x7dd3fc,
          transparent: true,
          opacity: 0.55,
        })
      : new THREE.MeshStandardMaterial({
          color: def.accentColor,
          emissive: def.accentColor,
          emissiveIntensity: 0.22,
          metalness: 0.35,
          roughness: 0.25,
        })

    const carbonMat = new THREE.MeshStandardMaterial({
      color: 0x151820,
      metalness: 0.2,
      roughness: 0.65,
      transparent: isGhost,
      opacity: isGhost ? 0.32 : 1,
    })

    const tireMat = new THREE.MeshStandardMaterial({
      color: 0x181a20,
      roughness: 0.85,
      metalness: 0.05,
      transparent: isGhost,
      opacity: isGhost ? 0.35 : 1,
    })

    // Underfloor carbon plank + rear diffuser
    const floor = new THREE.Mesh(new THREE.BoxGeometry(1.42, 0.09, 4.15), carbonMat)
    floor.position.set(0, 0.14, 0.05)
    this.bodyGroup.add(floor)

    // Main monocoque tub
    const tub = new THREE.Mesh(new THREE.BoxGeometry(0.66, 0.44, 2.35), primaryMat)
    tub.position.set(0, 0.4, -0.05)
    tub.castShadow = !isGhost
    this.bodyGroup.add(tub)

    // Tapered F1 Nose Cone (+Z is forward!)
    const nose = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.26, 1.55), primaryMat)
    nose.position.set(0, 0.33, 1.62)
    nose.rotation.x = 0.08
    nose.castShadow = !isGhost
    this.bodyGroup.add(nose)

    const noseTip = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.14, 0.55), accentMat)
    noseTip.position.set(0, 0.26, 2.32)
    this.bodyGroup.add(noseTip)

    // Sidepods + accent aero undercut stripe
    for (const side of [-1, 1]) {
      const pod = new THREE.Mesh(new THREE.BoxGeometry(0.44, 0.38, 1.85), primaryMat)
      pod.position.set(side * 0.56, 0.37, -0.25)
      pod.castShadow = !isGhost
      this.bodyGroup.add(pod)

      const intake = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.24, 0.14), carbonMat)
      intake.position.set(side * 0.56, 0.39, 0.68)
      this.bodyGroup.add(intake)

      const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.47, 0.09, 1.75), accentMat)
      stripe.position.set(side * 0.56, 0.5, -0.25)
      this.bodyGroup.add(stripe)
    }

    // Engine cover + vertical shark fin + T-cam overhead pod
    const engineCover = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.42, 1.35), secondaryMat)
    engineCover.position.set(0, 0.66, -0.78)
    this.bodyGroup.add(engineCover)

    const sharkFin = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.42, 1.15), accentMat)
    sharkFin.position.set(0, 0.82, -0.98)
    this.bodyGroup.add(sharkFin)

    const tCamStem = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.22, 0.1), carbonMat)
    tCamStem.position.set(0, 1.0, -0.28)
    const tCamBar = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.06, 0.1), accentMat)
    tCamBar.position.set(0, 1.11, -0.28)
    this.bodyGroup.add(tCamStem, tCamBar)

    // Cockpit + Halo + Driver Helmet
    const cockpit = new THREE.Mesh(new THREE.BoxGeometry(0.48, 0.18, 0.72), carbonMat)
    cockpit.position.set(0, 0.58, 0.24)
    this.bodyGroup.add(cockpit)

    const helmetMat = new THREE.MeshStandardMaterial({
      color: isGhost ? 0x7dd3fc : def.helmetColor,
      metalness: 0.45,
      roughness: 0.2,
      transparent: isGhost,
      opacity: isGhost ? 0.5 : 1,
    })
    const helmet = new THREE.Mesh(new THREE.SphereGeometry(0.18, 12, 10), helmetMat)
    helmet.position.set(0, 0.73, 0.18)
    this.bodyGroup.add(helmet)

    const visor = new THREE.Mesh(
      new THREE.BoxGeometry(0.24, 0.09, 0.16),
      new THREE.MeshBasicMaterial({ color: 0x0f172a }),
    )
    visor.position.set(0, 0.75, 0.29)
    this.bodyGroup.add(visor)

    // Protective Halo arch
    const haloRing = new THREE.Mesh(new THREE.TorusGeometry(0.28, 0.036, 6, 14, Math.PI), carbonMat)
    haloRing.rotation.x = Math.PI * 0.5
    haloRing.position.set(0, 0.84, 0.24)
    const haloPillar = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.24, 0.07), carbonMat)
    haloPillar.position.set(0, 0.72, 0.52)
    haloPillar.rotation.x = -0.35
    this.bodyGroup.add(haloRing, haloPillar)

    // Multi-element Front Wing + Endplates
    const frontWingMain = new THREE.Mesh(new THREE.BoxGeometry(2.02, 0.07, 0.46), secondaryMat)
    frontWingMain.position.set(0, 0.17, 2.28)
    const frontWingFlap = new THREE.Mesh(new THREE.BoxGeometry(1.94, 0.06, 0.24), accentMat)
    frontWingFlap.position.set(0, 0.24, 2.12)
    frontWingFlap.rotation.x = 0.22
    this.bodyGroup.add(frontWingMain, frontWingFlap)

    for (const side of [-1, 1]) {
      const endplate = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.34, 0.54), primaryMat)
      endplate.position.set(side * 1.01, 0.27, 2.24)
      this.bodyGroup.add(endplate)
    }

    // Rear Wing + Hinged Animated DRS Flap!
    const rwPylon = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.52, 0.26), carbonMat)
    rwPylon.position.set(0, 0.62, -1.96)
    const rwMain = new THREE.Mesh(new THREE.BoxGeometry(1.48, 0.07, 0.34), secondaryMat)
    rwMain.position.set(0, 0.86, -2.02)
    this.bodyGroup.add(rwPylon, rwMain)

    for (const side of [-1, 1]) {
      const rwEnd = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.64, 0.58), primaryMat)
      rwEnd.position.set(side * 0.75, 0.74, -2.02)
      this.bodyGroup.add(rwEnd)
    }

    // DRS Flap pivots open flat when drsOpen === true!
    this.drsFlapPivot.position.set(0, 0.96, -2.14)
    const drsFlap = new THREE.Mesh(new THREE.BoxGeometry(1.42, 0.06, 0.26), accentMat)
    drsFlap.position.set(0, 0.04, 0.12)
    this.drsFlapPivot.add(drsFlap)
    this.bodyGroup.add(this.drsFlapPivot)

    // Rear FIA rain / ERS harvesting tail LED
    this.tailLedMat = new THREE.MeshBasicMaterial({ color: 0xff1e42 })
    const tailLed = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.18, 0.08), this.tailLedMat)
    tailLed.position.set(0, 0.36, -2.14)
    this.bodyGroup.add(tailLed)

    // ERS Boost Blue-Gold Exhaust Flame Cones
    const outerFlame = new THREE.Mesh(
      new THREE.ConeGeometry(0.18, 1.45, 8),
      new THREE.MeshBasicMaterial({
        color: 0x38bdf8,
        transparent: true,
        opacity: 0.85,
      }),
    )
    outerFlame.rotation.x = -Math.PI / 2
    outerFlame.position.set(0, 0.36, -2.85)
    const innerFlame = new THREE.Mesh(
      new THREE.ConeGeometry(0.1, 0.95, 8),
      new THREE.MeshBasicMaterial({
        color: 0xfef08a,
        transparent: true,
        opacity: 0.95,
      }),
    )
    innerFlame.rotation.x = -Math.PI / 2
    innerFlame.position.set(0, 0.36, -2.62)
    this.ersFlameGroup.add(outerFlame, innerFlame)
    this.ersFlameGroup.visible = false
    this.bodyGroup.add(this.ersFlameGroup)

    // Slipstream airflow vortex ribbons off rear wing endplates
    const ribbonMat = new THREE.MeshBasicMaterial({
      color: 0xe0f7ff,
      transparent: true,
      opacity: 0.45,
      side: THREE.DoubleSide,
    })
    for (const side of [-1, 1]) {
      const ribbon = new THREE.Mesh(new THREE.PlaneGeometry(0.14, 3.8), ribbonMat)
      ribbon.rotation.x = Math.PI / 2
      ribbon.position.set(side * 0.76, 0.94, -4.1)
      this.slipstreamGroup.add(ribbon)
    }
    this.slipstreamGroup.visible = false
    this.bodyGroup.add(this.slipstreamGroup)

    // 4 Open Wheels + Suspension Wishbones
    const ringMat = new THREE.MeshBasicMaterial({
      color: TIRE_COMPOUNDS.soft.color,
      transparent: isGhost,
      opacity: isGhost ? 0.55 : 1,
    })
    this.tireRingMats.push(ringMat)
    const buildWheel = (isRear: boolean): THREE.Group => {
      const wg = new THREE.Group()
      const radius = isRear ? 0.39 : 0.36
      const width = isRear ? 0.42 : 0.34
      const cyl = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, width, 14), tireMat)
      cyl.rotation.z = Math.PI / 2
      cyl.castShadow = !isGhost
      wg.add(cyl)

      const rim = new THREE.Mesh(
        new THREE.CylinderGeometry(radius * 0.56, radius * 0.56, width + 0.02, 10),
        carbonMat,
      )
      rim.rotation.z = Math.PI / 2
      wg.add(rim)

      // Pirelli-style colored compound sidewall ring (one material per car)
      const ring = new THREE.Mesh(
        new THREE.TorusGeometry(radius * 0.72, 0.032, 6, 16),
        ringMat,
      )
      ring.rotation.y = Math.PI / 2
      ring.position.x = width * 0.5 + 0.005
      const ringIn = ring.clone()
      ringIn.position.x = -width * 0.5 - 0.005
      wg.add(ring, ringIn)

      this.wheels.push(wg)
      return wg
    }

    // Suspension arms
    const frontAxle = new THREE.Mesh(new THREE.BoxGeometry(1.88, 0.06, 0.14), carbonMat)
    frontAxle.position.set(0, 0.36, 1.48)
    const rearAxle = new THREE.Mesh(new THREE.BoxGeometry(1.86, 0.07, 0.16), carbonMat)
    rearAxle.position.set(0, 0.39, -1.48)
    this.bodyGroup.add(frontAxle, rearAxle)

    // Front steerable pivots
    this.frontLeftPivot.position.set(0.94, 0.36, 1.48)
    this.frontLeftPivot.add(buildWheel(false))
    this.frontRightPivot.position.set(-0.94, 0.36, 1.48)
    this.frontRightPivot.add(buildWheel(false))

    const rearLeft = buildWheel(true)
    rearLeft.position.set(0.96, 0.39, -1.48)
    const rearRight = buildWheel(true)
    rearRight.position.set(-0.96, 0.39, -1.48)

    this.bodyGroup.add(this.frontLeftPivot, this.frontRightPivot, rearLeft, rearRight)
    this.root.add(this.bodyGroup)

    // A car is ~50 parts; draw it in ~15 calls. Wheels are round, so the rear ones join the body
    // (their spin is invisible) and each steering front wheel keeps its own pivot.
    this.wheels = this.wheels.filter((w) => w !== rearLeft && w !== rearRight)
    flattenInto(rearLeft, this.bodyGroup)
    flattenInto(rearRight, this.bodyGroup)
    this.ownGeometries.push(...mergeMeshesByMaterial(this.bodyGroup, false))
    for (const wheel of this.wheels) this.ownGeometries.push(...mergeMeshesByMaterial(wheel, false))

    if (options?.showTag && options.tag && !isGhost) {
      this.tagSprite = createTagSprite(options.tag, def.accentColor, options.isHuman ?? false)
      this.root.add(this.tagSprite)
    }
  }

  /** Frees the GPU buffers, materials and tag texture this car made. */
  dispose(): void {
    const seen = new Set<{ dispose(): void }>()
    this.root.traverse((obj) => {
      const mesh = obj as THREE.Mesh | THREE.Sprite
      if (!('geometry' in mesh) || !mesh.geometry) return
      seen.add(mesh.geometry)
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
      for (const m of mats) {
        if (!m) continue
        seen.add(m)
        const map = (m as THREE.SpriteMaterial).map
        if (map) seen.add(map)
      }
    })
    for (const g of this.ownGeometries) seen.add(g)
    for (const d of seen) d.dispose()
  }

  setTireCompound(compound: TireCompound): void {
    if (compound === this.currentCompound) return
    this.currentCompound = compound
    const color = TIRE_COMPOUNDS[compound].color
    for (const mat of this.tireRingMats) {
      mat.color.set(color)
    }
  }

  setTagVisible(visible: boolean): void {
    if (this.tagSprite) this.tagSprite.visible = visible
  }

  syncFromCar(car: CarState, dt: number, nowSec: number): void {
    this.root.position.set(car.x, car.y, car.z)
    this.root.rotation.y = car.yaw

    // Subtle dynamic visual body roll & drift counter-slip presentation
    const targetRoll = -car.steerAngle * Math.min(1, car.speed / 65) * 0.055
    this.bodyGroup.rotation.z += (targetRoll - this.bodyGroup.rotation.z) * Math.min(1, dt * 10)
    const visualDriftYaw = car.drifting ? -car.steerAngle * 0.16 : 0
    this.bodyGroup.rotation.y += (visualDriftYaw - this.bodyGroup.rotation.y) * Math.min(1, dt * 8)

    // Steer front wheels
    const wheelSteer = -car.steerAngle * 0.38
    this.frontLeftPivot.rotation.y = wheelSteer
    this.frontRightPivot.rotation.y = wheelSteer

    // Spin all 4 wheels
    this.wheelSpin += (car.speed / 0.38) * dt
    for (const w of this.wheels) {
      w.rotation.x = this.wheelSpin
    }

    // Physically tilt DRS flap open!
    const targetDrsRot = car.drsOpen ? -0.58 : 0.22
    this.drsFlapPivot.rotation.x += (targetDrsRot - this.drsFlapPivot.rotation.x) * Math.min(1, dt * 14)

    // ERS flame pulse
    this.ersFlameGroup.visible = car.ersActive
    if (car.ersActive) {
      const flicker = 0.85 + Math.sin(nowSec * 55) * 0.25
      this.ersFlameGroup.scale.set(1, 1, flicker)
    }

    // Slipstream vortex ribbons visible when trailing closely behind another car
    this.slipstreamGroup.visible = car.slipstreamStrength > 0.15

    // Rear FIA LED flashes when harvesting ERS or raining
    const blink = Math.sin(nowSec * 14) > 0
    this.tailLedMat.color.setHex(car.ersActive ? 0x38bdf8 : blink ? 0xff1e42 : 0x550816)

    this.setTireCompound(car.tireCompound)
  }

  syncGhostPose(
    x: number,
    y: number,
    z: number,
    yaw: number,
    drs: boolean,
    ers: boolean,
    dt: number,
  ): void {
    this.root.position.set(x, y + 0.04, z)
    this.root.rotation.y = yaw
    this.drsFlapPivot.rotation.x = drs ? -0.58 : 0.22
    this.ersFlameGroup.visible = ers
    this.wheelSpin += 18 * dt
    for (const w of this.wheels) {
      w.rotation.x = this.wheelSpin
    }
  }
}
