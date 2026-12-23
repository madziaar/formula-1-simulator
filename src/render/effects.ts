import * as THREE from 'three'

interface Particle {
  x: number
  y: number
  z: number
  vx: number
  vy: number
  vz: number
  rx: number
  ry: number
  wx: number
  wy: number
  size: number
  life: number
  maxLife: number
  color: THREE.Color
}

const MAX_SPARKS = 380
const MAX_SMOKE = 280
const MAX_DEBRIS = 220
const MAX_RAIN = 260
const MAX_FIREWORKS = 220

export class RaceEffects {
  readonly group = new THREE.Group()
  private sparks: Particle[] = []
  private smoke: Particle[] = []
  private debris: Particle[] = []
  private fireworks: Particle[] = []
  private sparkMesh: THREE.InstancedMesh
  private smokeMesh: THREE.InstancedMesh
  private debrisMesh: THREE.InstancedMesh
  private fireworkMesh: THREE.InstancedMesh
  private rainMesh: THREE.InstancedMesh
  private rainDrops: Array<{ ox: number; oy: number; oz: number; speed: number }> = []
  private fireworkCooldown = 0
  private dummy = new THREE.Object3D()

  constructor() {
    const sparkGeo = new THREE.BoxGeometry(0.045, 0.045, 0.65)
    this.sparkMesh = new THREE.InstancedMesh(sparkGeo, new THREE.MeshBasicMaterial({ color: 0xffffff }), MAX_SPARKS)
    this.sparkMesh.count = 0
    this.sparkMesh.frustumCulled = false

    const smokeGeo = new THREE.DodecahedronGeometry(0.28, 0)
    this.smokeMesh = new THREE.InstancedMesh(
      smokeGeo,
      new THREE.MeshBasicMaterial({ color: 0xe2e8f0, transparent: true, opacity: 0.36, depthWrite: false }),
      MAX_SMOKE,
    )
    this.smokeMesh.count = 0
    this.smokeMesh.frustumCulled = false

    // Tumbling carbon-fiber & painted bodywork crash shards!
    const debrisGeo = new THREE.BoxGeometry(0.32, 0.08, 0.42)
    this.debrisMesh = new THREE.InstancedMesh(
      debrisGeo,
      new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.45, metalness: 0.3 }),
      MAX_DEBRIS,
    )
    this.debrisMesh.count = 0
    this.debrisMesh.frustumCulled = false

    const fwGeo = new THREE.OctahedronGeometry(0.65, 0)
    this.fireworkMesh = new THREE.InstancedMesh(fwGeo, new THREE.MeshBasicMaterial({ color: 0xffffff }), MAX_FIREWORKS)
    this.fireworkMesh.count = 0
    this.fireworkMesh.frustumCulled = false

    const rainGeo = new THREE.BoxGeometry(0.03, 1.35, 0.03)
    this.rainMesh = new THREE.InstancedMesh(
      rainGeo,
      new THREE.MeshBasicMaterial({ color: 0xcbe9ff, transparent: true, opacity: 0.42 }),
      MAX_RAIN,
    )
    this.rainMesh.count = 0
    this.rainMesh.frustumCulled = false

    for (let i = 0; i < MAX_RAIN; i++) {
      this.rainDrops.push({
        ox: (Math.random() - 0.5) * 44,
        oy: Math.random() * 24,
        oz: (Math.random() - 0.5) * 44,
        speed: 28 + Math.random() * 14,
      })
    }

    this.group.add(this.sparkMesh, this.smokeMesh, this.debrisMesh, this.fireworkMesh, this.rainMesh)
  }

  emitSparks(x: number, y: number, z: number, vx: number, vz: number, count = 4): void {
    for (let i = 0; i < count; i++) {
      if (this.sparks.length >= MAX_SPARKS) this.sparks.shift()
      const hot = Math.random() > 0.35
      this.sparks.push({
        x: x + (Math.random() - 0.5) * 0.6,
        y: y + 0.16,
        z: z + (Math.random() - 0.5) * 0.6,
        vx: -vx * 0.22 + (Math.random() - 0.5) * 12,
        vy: 2.0 + Math.random() * 5.2,
        vz: -vz * 0.22 + (Math.random() - 0.5) * 12,
        rx: 0,
        ry: 0,
        wx: 0,
        wy: 0,
        size: 0.7 + Math.random() * 0.9,
        life: 0,
        maxLife: 0.22 + Math.random() * 0.26,
        color: new THREE.Color(hot ? 0xfef08a : 0xfb923c),
      })
    }
  }

  emitDriftSmoke(x: number, y: number, z: number, count = 2, scale = 1): void {
    for (let i = 0; i < count; i++) {
      if (this.smoke.length >= MAX_SMOKE) this.smoke.shift()
      this.smoke.push({
        x: x + (Math.random() - 0.5) * 0.9,
        y: y + 0.18,
        z: z + (Math.random() - 0.5) * 0.9,
        vx: (Math.random() - 0.5) * 2.8,
        vy: 1.2 + Math.random() * 1.6,
        vz: (Math.random() - 0.5) * 2.8,
        rx: 0,
        ry: 0,
        wx: 0,
        wy: 0,
        size: (0.65 + Math.random() * 0.45) * scale,
        life: 0,
        maxLife: 0.48 + Math.random() * 0.32,
        color: new THREE.Color(0xe2e8f0),
      })
    }
  }

  /** Explosive carbon-fiber & bodywork crash debris + spark shower on car-to-car or wall crashes! */
  emitCrashDebris(x: number, y: number, z: number, primaryHex: string, severity: number): void {
    const chunkCount = Math.max(8, Math.round(8 + severity * 18))
    const sparkCount = Math.max(12, Math.round(12 + severity * 24))
    this.emitSparks(x, y, z, 0, 0, sparkCount)
    this.emitDriftSmoke(x, y + 0.2, z, Math.max(4, Math.round(4 + severity * 6)), 1.4)

    const bodyCol = new THREE.Color(primaryHex)
    const carbonCol = new THREE.Color(0x181c24)

    for (let i = 0; i < chunkCount; i++) {
      if (this.debris.length >= MAX_DEBRIS) this.debris.shift()
      const angle = Math.random() * Math.PI * 2
      const speed = (6 + Math.random() * 16) * (0.55 + severity * 0.7)
      this.debris.push({
        x: x + (Math.random() - 0.5) * 0.9,
        y: y + 0.25 + Math.random() * 0.4,
        z: z + (Math.random() - 0.5) * 0.9,
        vx: Math.cos(angle) * speed,
        vy: 4.5 + Math.random() * 8.5 * (0.5 + severity * 0.7),
        vz: Math.sin(angle) * speed,
        rx: Math.random() * Math.PI,
        ry: Math.random() * Math.PI,
        wx: (Math.random() - 0.5) * 16,
        wy: (Math.random() - 0.5) * 16,
        size: 0.65 + Math.random() * 0.95,
        life: 0,
        maxLife: 1.35 + Math.random() * 1.1,
        color: i % 2 === 0 ? bodyCol : carbonCol,
      })
    }
  }

  spawnFireworkBurst(cx: number, cy: number, cz: number): void {
    const palette = [0xf43f5e, 0xfacc15, 0x38bdf8, 0xa855f7, 0x22c55e, 0xfb923c]
    const col = new THREE.Color(palette[Math.floor(Math.random() * palette.length)])
    for (let i = 0; i < 28; i++) {
      if (this.fireworks.length >= MAX_FIREWORKS) this.fireworks.shift()
      const theta = Math.random() * Math.PI * 2
      const phi = Math.acos(2 * Math.random() - 1)
      const spd = 12 + Math.random() * 18
      this.fireworks.push({
        x: cx,
        y: cy,
        z: cz,
        vx: Math.sin(phi) * Math.cos(theta) * spd,
        vy: Math.cos(phi) * spd + 4,
        vz: Math.sin(phi) * Math.sin(theta) * spd,
        rx: 0,
        ry: 0,
        wx: 0,
        wy: 0,
        size: 1.1 + Math.random() * 0.8,
        life: 0,
        maxLife: 1.1 + Math.random() * 0.55,
        color: col,
      })
    }
  }

  update(
    dt: number,
    focusX: number,
    focusY: number,
    focusZ: number,
    rainIntensity: number,
    enableFireworks: boolean,
  ): void {
    // 1. Sparks
    let si = 0
    for (let i = this.sparks.length - 1; i >= 0; i--) {
      const p = this.sparks[i]
      p.life += dt
      if (p.life >= p.maxLife) {
        this.sparks.splice(i, 1)
        continue
      }
      p.vy -= 14 * dt
      p.x += p.vx * dt
      p.y = Math.max(0.05, p.y + p.vy * dt)
      p.z += p.vz * dt
      const scale = p.size * (1 - p.life / p.maxLife)
      this.dummy.position.set(p.x, p.y, p.z)
      this.dummy.rotation.set(0, Math.atan2(p.vx, p.vz), 0)
      this.dummy.scale.set(scale, scale, scale * 1.45)
      this.dummy.updateMatrix()
      this.sparkMesh.setMatrixAt(si, this.dummy.matrix)
      this.sparkMesh.setColorAt(si, p.color)
      si++
    }
    this.sparkMesh.count = si
    this.sparkMesh.instanceMatrix.needsUpdate = true
    if (this.sparkMesh.instanceColor) this.sparkMesh.instanceColor.needsUpdate = true

    // 2. Smoke
    let sm = 0
    for (let i = this.smoke.length - 1; i >= 0; i--) {
      const p = this.smoke[i]
      p.life += dt
      if (p.life >= p.maxLife) {
        this.smoke.splice(i, 1)
        continue
      }
      p.x += p.vx * dt
      p.y += p.vy * dt
      p.z += p.vz * dt
      const f = p.life / p.maxLife
      const scale = p.size * (0.8 + f * 2.1) * (1 - f * 0.55)
      this.dummy.position.set(p.x, p.y, p.z)
      this.dummy.rotation.set(f * 2, f * 1.5, 0)
      this.dummy.scale.set(scale, scale, scale)
      this.dummy.updateMatrix()
      this.smokeMesh.setMatrixAt(sm, this.dummy.matrix)
      sm++
    }
    this.smokeMesh.count = sm
    this.smokeMesh.instanceMatrix.needsUpdate = true

    // 3. Tumbling bouncing crash debris chunks!
    let di = 0
    for (let i = this.debris.length - 1; i >= 0; i--) {
      const p = this.debris[i]
      p.life += dt
      if (p.life >= p.maxLife) {
        this.debris.splice(i, 1)
        continue
      }
      p.vy -= 22 * dt
      p.x += p.vx * dt
      p.y += p.vy * dt
      p.z += p.vz * dt
      if (p.y < focusY + 0.08) {
        p.y = focusY + 0.08
        p.vy = Math.abs(p.vy) * 0.42
        p.vx *= 0.72
        p.vz *= 0.72
      }
      p.rx += p.wx * dt
      p.ry += p.wy * dt
      const fade = p.life > p.maxLife * 0.75 ? (p.maxLife - p.life) / (p.maxLife * 0.25) : 1
      const scale = p.size * Math.max(0.05, fade)
      this.dummy.position.set(p.x, p.y, p.z)
      this.dummy.rotation.set(p.rx, p.ry, 0)
      this.dummy.scale.set(scale, scale, scale)
      this.dummy.updateMatrix()
      this.debrisMesh.setMatrixAt(di, this.dummy.matrix)
      this.debrisMesh.setColorAt(di, p.color)
      di++
    }
    this.debrisMesh.count = di
    this.debrisMesh.instanceMatrix.needsUpdate = true
    if (this.debrisMesh.instanceColor) this.debrisMesh.instanceColor.needsUpdate = true

    // 4. Rain
    const activeRain = Math.floor(Math.min(1, Math.max(0, rainIntensity)) * MAX_RAIN)
    for (let i = 0; i < activeRain; i++) {
      const d = this.rainDrops[i]
      d.oy -= d.speed * dt
      if (d.oy < -1) d.oy += 24
      this.dummy.position.set(focusX + d.ox, focusY + d.oy, focusZ + d.oz)
      this.dummy.rotation.set(0.12, 0, 0.08)
      this.dummy.scale.set(1, 1, 1)
      this.dummy.updateMatrix()
      this.rainMesh.setMatrixAt(i, this.dummy.matrix)
    }
    this.rainMesh.count = activeRain
    this.rainMesh.instanceMatrix.needsUpdate = true

    // 5. Fireworks
    if (enableFireworks) {
      this.fireworkCooldown -= dt
      if (this.fireworkCooldown <= 0) {
        this.fireworkCooldown = 0.65 + Math.random() * 0.55
        const angle = Math.random() * Math.PI * 2
        const radius = 55 + Math.random() * 65
        this.spawnFireworkBurst(
          focusX + Math.cos(angle) * radius,
          focusY + 34 + Math.random() * 24,
          focusZ + Math.sin(angle) * radius,
        )
      }
    }

    let fi = 0
    for (let i = this.fireworks.length - 1; i >= 0; i--) {
      const p = this.fireworks[i]
      p.life += dt
      if (p.life >= p.maxLife) {
        this.fireworks.splice(i, 1)
        continue
      }
      p.vy -= 9.5 * dt
      p.vx *= 0.985
      p.vz *= 0.985
      p.x += p.vx * dt
      p.y += p.vy * dt
      p.z += p.vz * dt
      const scale = p.size * (1 - p.life / p.maxLife)
      this.dummy.position.set(p.x, p.y, p.z)
      this.dummy.rotation.set(p.life * 4, p.life * 3, 0)
      this.dummy.scale.set(scale, scale, scale)
      this.dummy.updateMatrix()
      this.fireworkMesh.setMatrixAt(fi, this.dummy.matrix)
      this.fireworkMesh.setColorAt(fi, p.color)
      fi++
    }
    this.fireworkMesh.count = fi
    this.fireworkMesh.instanceMatrix.needsUpdate = true
    if (this.fireworkMesh.instanceColor) this.fireworkMesh.instanceColor.needsUpdate = true
  }

  clear(): void {
    this.sparks = []
    this.smoke = []
    this.debris = []
    this.fireworks = []
    this.sparkMesh.count = 0
    this.smokeMesh.count = 0
    this.debrisMesh.count = 0
    this.fireworkMesh.count = 0
  }
}
