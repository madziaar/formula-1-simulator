import * as THREE from 'three'
import type { CompiledTrack, TrackSample } from '../game/types'
import { mergeMeshesByMaterial } from './merge'
import {
  createAsphaltTexture,
  createBarrierTexture,
  createBrakeBoardTexture,
  createBuildingPaletteTextures,
  createCheckeredTexture,
  createCornerBoardAtlas,
  createCrowdBannerTexture,
  createDirtTexture,
  createKerbTexture,
} from './textures'

export interface TrackSceneHandles {
  group: THREE.Group
  startLightMats: THREE.MeshBasicMaterial[]
  dispose: () => void
}

function buildRibbonGeometry(
  samples: readonly TrackSample[],
  offsetLeftFn: (s: TrackSample) => number,
  offsetRightFn: (s: TrackSample) => number,
  yOffsetLeft: number,
  yOffsetRight: number,
  vRepeatPerMeter: number,
): THREE.BufferGeometry {
  const n = samples.length
  const positions = new Float32Array((n + 1) * 2 * 3)
  const uvs = new Float32Array((n + 1) * 2 * 2)
  const indices: number[] = []

  for (let i = 0; i <= n; i++) {
    const s = samples[i % n]
    const dL = offsetLeftFn(s)
    const dR = offsetRightFn(s)
    const vCoord = (i === n ? samples[n - 1].s + 3 : s.s) * vRepeatPerMeter

    const vi = i * 2
    positions[vi * 3 + 0] = s.x + s.nx * dL
    positions[vi * 3 + 1] = s.y + yOffsetLeft
    positions[vi * 3 + 2] = s.z + s.nz * dL
    uvs[vi * 2 + 0] = 0
    uvs[vi * 2 + 1] = vCoord

    positions[(vi + 1) * 3 + 0] = s.x + s.nx * dR
    positions[(vi + 1) * 3 + 1] = s.y + yOffsetRight
    positions[(vi + 1) * 3 + 2] = s.z + s.nz * dR
    uvs[(vi + 1) * 2 + 0] = 1
    uvs[(vi + 1) * 2 + 1] = vCoord

    if (i < n) {
      const a = vi
      const b = vi + 1
      const c = vi + 2
      const d = vi + 3
      // Upward-facing winding (+Y)
      indices.push(a, b, c)
      indices.push(b, d, c)
    }
  }

  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2))
  geo.setIndex(indices)
  geo.computeVertexNormals()
  return geo
}

function buildWallRibbon(
  samples: readonly TrackSample[],
  side: -1 | 1,
  wallHeight: number,
  wallInset: number,
): THREE.BufferGeometry {
  const n = samples.length
  const positions = new Float32Array((n + 1) * 2 * 3)
  const uvs = new Float32Array((n + 1) * 2 * 2)
  const indices: number[] = []

  for (let i = 0; i <= n; i++) {
    const s = samples[i % n]
    const d = side * (s.halfWidth + wallInset)
    const x = s.x + s.nx * d
    const z = s.z + s.nz * d
    const rawU = (i === n ? samples[n - 1].s + 3 : s.s) * 0.055
    const uCoord = side === 1 ? -rawU : rawU

    const vi = i * 2
    positions[vi * 3 + 0] = x
    positions[vi * 3 + 1] = s.y - 0.1
    positions[vi * 3 + 2] = z
    uvs[vi * 2 + 0] = uCoord
    uvs[vi * 2 + 1] = 0

    positions[(vi + 1) * 3 + 0] = x
    positions[(vi + 1) * 3 + 1] = s.y + wallHeight
    positions[(vi + 1) * 3 + 2] = z
    uvs[(vi + 1) * 2 + 0] = uCoord
    uvs[(vi + 1) * 2 + 1] = 1

    if (i < n) {
      const a = vi
      const b = vi + 1
      const c = vi + 2
      const dIdx = vi + 3
      indices.push(a, b, c)
      indices.push(b, dIdx, c)
    }
  }

  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2))
  geo.setIndex(indices)
  geo.computeVertexNormals()
  return geo
}

function hashDet(n: number): number {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453123
  return s - Math.floor(s)
}

function tooCloseToTrack(
  samples: readonly TrackSample[],
  x: number,
  z: number,
  margin: number,
): boolean {
  for (let k = 0; k < samples.length; k += 6) {
    const sp = samples[k]
    if (Math.hypot(x - sp.x, z - sp.z) < sp.halfWidth + margin) return true
  }
  return false
}

export function buildTrackScene(track: CompiledTrack): TrackSceneHandles {
  const group = new THREE.Group()
  const theme = track.def.theme
  const samples = track.samples
  const disposables: Array<{ dispose(): void }> = []

  const isWaterCity =
    theme.sceneryKind === 'monaco' ||
    theme.sceneryKind === 'venice' ||
    theme.sceneryKind === 'singapore'

  // 1. Ground / Shimmering Sea / Lagoon Plane
  const groundMat = new THREE.MeshStandardMaterial({
    color: theme.groundColor,
    roughness: isWaterCity ? 0.18 : 0.86,
    metalness: isWaterCity ? 0.32 : 0.05,
  })
  const groundGeo = new THREE.PlaneGeometry(2400, 2400)
  const ground = new THREE.Mesh(groundGeo, groundMat)
  ground.rotation.x = -Math.PI / 2
  ground.position.y = -0.38
  ground.receiveShadow = true
  group.add(ground)
  disposables.push(groundGeo, groundMat)

  // Stone quayside promenade / boulevard sidewalk apron for EVERY city circuit!
  const apronColor =
    theme.sceneryKind === 'venice'
      ? 0xe2d5be
      : theme.sceneryKind === 'monaco'
        ? 0xd6dde6
        : theme.sceneryKind === 'milan'
          ? 0xdac8ad
          : theme.sceneryKind === 'silverstone'
            ? 0x4b7f48
            : theme.sceneryKind === 'tokyo'
              ? 0x1e2436
              : theme.sceneryKind === 'vegas'
                ? 0x261e36
                : 0x334155
  const quayMat = new THREE.MeshStandardMaterial({
    color: apronColor,
    roughness: 0.8,
    side: THREE.DoubleSide,
  })
  const quayGeo = buildRibbonGeometry(
    samples,
    (s) => -(s.halfWidth + 6.4),
    (s) => s.halfWidth + 6.4,
    -0.14,
    -0.14,
    0.04,
  )
  group.add(new THREE.Mesh(quayGeo, quayMat))
  disposables.push(quayGeo, quayMat)

  // 2. Main Textured Road Surface (City Street / European Cobble / Multi-Lane Highway!)
  const isWet = theme.rainIntensity > 0.1 || theme.dynamicRain
  const asphaltTex = createAsphaltTexture(theme.asphaltColor, isWet, theme.roadStyle)
  const asphaltMat = new THREE.MeshStandardMaterial({
    map: asphaltTex,
    roughness: isWet ? 0.26 : theme.roadStyle === 'cobble' ? 0.82 : 0.74,
    metalness: isWet ? 0.28 : 0.06,
    side: THREE.DoubleSide,
  })
  const roadGeo = buildRibbonGeometry(
    samples,
    (s) => -s.halfWidth,
    (s) => s.halfWidth,
    0.02,
    0.02,
    0.09,
  )
  const roadMesh = new THREE.Mesh(roadGeo, asphaltMat)
  roadMesh.receiveShadow = true
  group.add(roadMesh)
  disposables.push(asphaltTex, asphaltMat, roadGeo)

  // 2b. Golden-Ochre Dirt / Gravel Park Shortcut Overlay Segments!
  const dirtRuns: TrackSample[][] = []
  let curDirtRun: TrackSample[] = []
  for (const s of samples) {
    if (s.onDirt) {
      curDirtRun.push(s)
    } else if (curDirtRun.length > 0) {
      dirtRuns.push(curDirtRun)
      curDirtRun = []
    }
  }
  if (curDirtRun.length > 0) dirtRuns.push(curDirtRun)

  if (dirtRuns.length > 0) {
    const dirtTex = createDirtTexture()
    const dirtMat = new THREE.MeshStandardMaterial({
      map: dirtTex,
      roughness: 0.92,
      metalness: 0.02,
      side: THREE.DoubleSide,
    })
    const timberMat = new THREE.MeshStandardMaterial({ color: 0x7c4d2b, roughness: 0.9 })
    const postGeo = new THREE.BoxGeometry(0.32, 1.35, 0.32)
    disposables.push(dirtTex, dirtMat, timberMat, postGeo)

    for (const run of dirtRuns) {
      if (run.length < 3) continue
      const rn = run.length
      const positions = new Float32Array(rn * 2 * 3)
      const uvs = new Float32Array(rn * 2 * 2)
      const indices: number[] = []
      for (let i = 0; i < rn; i++) {
        const s = run[i]
        const vCoord = s.s * 0.085
        const vi = i * 2
        positions[vi * 3 + 0] = s.x - s.nx * (s.halfWidth + 0.15)
        positions[vi * 3 + 1] = s.y + 0.055
        positions[vi * 3 + 2] = s.z - s.nz * (s.halfWidth + 0.15)
        uvs[vi * 2 + 0] = 0
        uvs[vi * 2 + 1] = vCoord

        positions[(vi + 1) * 3 + 0] = s.x + s.nx * (s.halfWidth + 0.15)
        positions[(vi + 1) * 3 + 1] = s.y + 0.055
        positions[(vi + 1) * 3 + 2] = s.z + s.nz * (s.halfWidth + 0.15)
        uvs[(vi + 1) * 2 + 0] = 1
        uvs[(vi + 1) * 2 + 1] = vCoord

        if (i < rn - 1) {
          indices.push(vi, vi + 1, vi + 2, vi + 1, vi + 3, vi + 2)
        }
        // Rustic park timber fence posts lining dirt roads!
        if (i % 4 === 0) {
          for (const side of [-1, 1]) {
            const p = new THREE.Mesh(postGeo, timberMat)
            const d = side * (s.halfWidth + 1.55)
            p.position.set(s.x + s.nx * d, s.y + 0.7, s.z + s.nz * d)
            group.add(p)
          }
        }
      }
      const dGeo = new THREE.BufferGeometry()
      dGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3))
      dGeo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2))
      dGeo.setIndex(indices)
      dGeo.computeVertexNormals()
      group.add(new THREE.Mesh(dGeo, dirtMat))
      disposables.push(dGeo)
    }
  }

  // 2c. Concrete Support Pillars under Elevated Highway Ramps, Hills & Viaducts (y > 2.2m)!
  const pierMat = new THREE.MeshStandardMaterial({
    color: theme.isNight ? 0x2d3748 : 0x94a3b8,
    roughness: 0.85,
  })
  const pierGeo = new THREE.BoxGeometry(2.2, 1, 2.2)
  disposables.push(pierMat, pierGeo)
  for (let i = 0; i < samples.length; i += 9) {
    const s = samples[i]
    if (s.y <= 2.2) continue
    // From the ground up to just under the deck (never poking through the road surface).
    const h = s.y
    for (const side of [-0.62, 0.62]) {
      const col = new THREE.Mesh(pierGeo, pierMat)
      col.scale.set(1, h, 1)
      const d = side * s.halfWidth
      col.position.set(s.x + s.nx * d, h * 0.5 - 0.42, s.z + s.nz * d)
      group.add(col)
    }
  }

  // Under-road concrete deck
  const deckGeo = buildRibbonGeometry(
    samples,
    (s) => -(s.halfWidth + 1.5),
    (s) => s.halfWidth + 1.5,
    -0.36,
    -0.36,
    0.04,
  )
  const deckMat = new THREE.MeshStandardMaterial({
    color: 0x262c36,
    roughness: 0.9,
    side: THREE.DoubleSide,
  })
  group.add(new THREE.Mesh(deckGeo, deckMat))
  disposables.push(deckGeo, deckMat)

  // 3. Left & Right Serrated Apex Kerbs
  const kerbTex = createKerbTexture(theme.kerbA, theme.kerbB)
  const kerbMat = new THREE.MeshStandardMaterial({
    map: kerbTex,
    roughness: 0.56,
    side: THREE.DoubleSide,
  })
  const leftKerbGeo = buildRibbonGeometry(
    samples,
    (s) => -s.halfWidth - 0.15,
    (s) => -s.halfWidth + 1.28,
    0.06,
    0.1,
    0.22,
  )
  const rightKerbGeo = buildRibbonGeometry(
    samples,
    (s) => s.halfWidth - 1.28,
    (s) => s.halfWidth + 0.15,
    0.1,
    0.06,
    0.22,
  )
  group.add(new THREE.Mesh(leftKerbGeo, kerbMat), new THREE.Mesh(rightKerbGeo, kerbMat))
  disposables.push(kerbTex, kerbMat, leftKerbGeo, rightKerbGeo)

  // 4. FIA Sponsor Barrier Walls (left-to-right readable on BOTH sides!)
  const barrierTex = createBarrierTexture(theme.barrierA, theme.barrierB, theme.accentNeon)
  const barrierMat = new THREE.MeshStandardMaterial({
    map: barrierTex,
    side: THREE.DoubleSide,
    roughness: 0.52,
    metalness: 0.12,
  })
  const leftWallGeo = buildWallRibbon(samples, -1, 1.45, 0.35)
  const rightWallGeo = buildWallRibbon(samples, 1, 1.45, 0.35)
  group.add(new THREE.Mesh(leftWallGeo, barrierMat), new THREE.Mesh(rightWallGeo, barrierMat))
  disposables.push(barrierTex, barrierMat, leftWallGeo, rightWallGeo)

  // 5. Checkered Start/Finish Line & 5-Light F1 Start Gantry
  const s0 = samples[0]
  const startYaw = Math.atan2(s0.tx, s0.tz)
  const checkTex = createCheckeredTexture()
  const checkMat = new THREE.MeshBasicMaterial({ map: checkTex, side: THREE.DoubleSide })
  const checkGeo = new THREE.PlaneGeometry(s0.halfWidth * 1.92, 3.8)
  const checkLine = new THREE.Mesh(checkGeo, checkMat)
  checkLine.rotation.x = -Math.PI / 2
  checkLine.rotation.z = -startYaw
  checkLine.position.set(s0.x, s0.y + 0.07, s0.z)
  group.add(checkLine)
  disposables.push(checkTex, checkMat, checkGeo)

  const gantryGroup = new THREE.Group()
  gantryGroup.position.set(s0.x, s0.y, s0.z)
  gantryGroup.rotation.y = startYaw
  const gantryMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, metalness: 0.45, roughness: 0.4 })
  const gantryAccent = new THREE.MeshBasicMaterial({ color: theme.accentNeon ?? '#ef4444' })
  const span = s0.halfWidth * 2 + 2.6
  for (const side of [-1, 1]) {
    const pillar = new THREE.Mesh(new THREE.BoxGeometry(0.95, 9.4, 1.15), gantryMat)
    pillar.position.set(side * (s0.halfWidth + 1.1), 4.7, 0)
    gantryGroup.add(pillar)
  }
  const crossBeam = new THREE.Mesh(new THREE.BoxGeometry(span, 1.5, 1.15), gantryMat)
  crossBeam.position.set(0, 8.7, 0)
  const bannerStrip = new THREE.Mesh(new THREE.BoxGeometry(span - 1.2, 0.28, 1.22), gantryAccent)
  bannerStrip.position.set(0, 9.35, 0)
  gantryGroup.add(crossBeam, bannerStrip)

  const startLightMats: THREE.MeshBasicMaterial[] = []
  for (let i = 0; i < 5; i++) {
    const pod = new THREE.Mesh(new THREE.BoxGeometry(1.1, 1.25, 0.65), gantryMat)
    pod.position.set((i - 2) * 1.7, 7.25, 0.15)
    const bulbMat = new THREE.MeshBasicMaterial({ color: 0x2b1216 })
    startLightMats.push(bulbMat)
    const bulbF = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.32, 0.14, 12), bulbMat)
    bulbF.rotation.x = Math.PI / 2
    bulbF.position.set((i - 2) * 1.7, 7.25, -0.22)
    const bulbB = bulbF.clone()
    bulbB.position.z = 0.52
    gantryGroup.add(pod, bulbF, bulbB)
  }
  group.add(gantryGroup)
  disposables.push(gantryMat, gantryAccent)

  // 6. Real FIA 100m / 50m Roadside Braking Marker Boards (natural F1 corner cues — NO arcade chevrons!)
  const tex100 = createBrakeBoardTexture('100')
  const tex50 = createBrakeBoardTexture('50')
  const mat100 = new THREE.MeshBasicMaterial({ map: tex100, side: THREE.DoubleSide })
  const mat50 = new THREE.MeshBasicMaterial({ map: tex50, side: THREE.DoubleSide })
  const boardGeo = new THREE.PlaneGeometry(2.1, 1.35)
  disposables.push(tex100, tex50, mat100, mat50, boardGeo)

  let prevBrakeLvl = 0
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i]
    if (s.brakingLevel === 2 && prevBrakeLvl < 2 && !s.inTunnel) {
      // Place 100m board right at braking zone start and 50m board halfway to apex
      const placements: Array<[number, THREE.MeshBasicMaterial]> = [
        [i, mat100],
        [(i + 7) % samples.length, mat50],
      ]
      for (const [idx, bMat] of placements) {
        const sp = samples[idx]
        const outerSide = sp.curvature >= 0 ? -1 : 1
        const d = outerSide * (sp.halfWidth + 1.1)
        const board = new THREE.Mesh(boardGeo, bMat)
        board.position.set(sp.x + sp.nx * d, sp.y + 2.35, sp.z + sp.nz * d)
        board.rotation.y = Math.atan2(-sp.tx, -sp.tz)
        group.add(board)
      }
    }
    prevBrakeLvl = s.brakingLevel
  }

  // 6b. Corner boards: the corner's number and name on the outside, just before turn-in.
  const atlas = createCornerBoardAtlas(track.corners)
  const cornerMat = new THREE.MeshBasicMaterial({ map: atlas.texture, side: THREE.DoubleSide })
  const postGeo = new THREE.BoxGeometry(0.16, 2.0, 0.16)
  const postMat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.6 })
  disposables.push(atlas.texture, cornerMat, postGeo, postMat)
  track.corners.forEach((corner, i) => {
    if (i >= 16) return
    const at = (corner.startS - 12 + track.length) % track.length
    const sp = samples[Math.floor(at / track.stepLen) % samples.length]!
    if (sp.inTunnel) return
    const outside = corner.direction === 'right' ? -1 : 1
    const d = outside * (sp.halfWidth + 1.6)
    const geo = new THREE.PlaneGeometry(2.6, 1.3)
    const [u0, v0, u1, v1] = atlas.cellUv(i)
    const uv = geo.getAttribute('uv') as THREE.BufferAttribute
    for (let k = 0; k < uv.count; k++) {
      uv.setXY(k, uv.getX(k) < 0.5 ? u0 : u1, uv.getY(k) < 0.5 ? v0 : v1)
    }
    disposables.push(geo)
    const board = new THREE.Mesh(geo, cornerMat)
    board.position.set(sp.x + sp.nx * d, sp.y + 2.6, sp.z + sp.nz * d)
    board.rotation.y = Math.atan2(-sp.tx, -sp.tz)
    const post = new THREE.Mesh(postGeo, postMat)
    post.position.set(sp.x + sp.nx * d, sp.y + 1.0, sp.z + sp.nz * d)
    group.add(board, post)
  })

  // 7. DRS Zone Neon Green Indicators & Arches
  const drsMat = new THREE.MeshBasicMaterial({ color: 0x22c55e, transparent: true, opacity: 0.78, side: THREE.DoubleSide })
  const drsBoardMat = new THREE.MeshBasicMaterial({ color: 0x10b981 })
  let prevDrs = false
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i]
    if (s.drsZone && !prevDrs) {
      const arch = new THREE.Group()
      arch.position.set(s.x, s.y, s.z)
      arch.rotation.y = Math.atan2(s.tx, s.tz)
      const beam = new THREE.Mesh(new THREE.BoxGeometry(s.halfWidth * 2 + 1.4, 0.55, 0.5), drsBoardMat)
      beam.position.set(0, 7.2, 0)
      for (const side of [-1, 1]) {
        const p = new THREE.Mesh(new THREE.BoxGeometry(0.45, 7.4, 0.45), gantryMat)
        p.position.set(side * (s.halfWidth + 0.8), 3.7, 0)
        arch.add(p)
      }
      arch.add(beam)
      group.add(arch)
    }
    if (s.drsZone && i % 4 === 0) {
      const strip = new THREE.Mesh(new THREE.PlaneGeometry(0.45, 3.2), drsMat)
      strip.rotation.x = -Math.PI / 2
      strip.rotation.z = -Math.atan2(s.tx, s.tz)
      strip.position.set(s.x + s.nx * (s.halfWidth - 1.5), s.y + 0.08, s.z + s.nz * (s.halfWidth - 1.5))
      group.add(strip)
    }
    prevDrs = s.drsZone
  }
  disposables.push(drsMat, drsBoardMat)

  // 8. Roadside Street Promenade Details (Café Umbrellas / Neon Kiosks / Boulevard Planters!)
  const isEuroDay =
    theme.sceneryKind === 'monaco' ||
    theme.sceneryKind === 'venice' ||
    theme.sceneryKind === 'milan'
  if (isEuroDay) {
    const umbrellaPoleGeo = new THREE.CylinderGeometry(0.08, 0.08, 2.7, 6)
    const umbrellaTopGeo = new THREE.ConeGeometry(1.95, 0.85, 8)
    const tableGeo = new THREE.CylinderGeometry(0.68, 0.68, 0.12, 8)
    const umbrellaPoleMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.5 })
    const tableMat = new THREE.MeshStandardMaterial({ color: 0xfef3c7, roughness: 0.65 })
    const canopyColors =
      theme.sceneryKind === 'monaco'
        ? [0xe11d48, 0x0284c7, 0xf8fafc, 0xf59e0b]
        : theme.sceneryKind === 'venice'
          ? [0xdc2626, 0x0ea5e9, 0xfacc15, 0x10b981]
          : [0x16a34a, 0xdc2626, 0xfef3c7, 0xd97706]
    const canopyMats = canopyColors.map(
      (c) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.58 }),
    )
    disposables.push(umbrellaPoleGeo, umbrellaTopGeo, tableGeo, umbrellaPoleMat, tableMat, ...canopyMats)

    for (let i = 4; i < samples.length; i += 10) {
      const s = samples[i]
      if (s.inTunnel || s.onBridge) continue
      const side = i % 20 === 4 ? 1 : -1
      const dist = s.halfWidth + 3.4
      const ux = s.x + s.nx * side * dist
      const uz = s.z + s.nz * side * dist
      if (tooCloseToTrack(samples, ux, uz, 2.4)) continue

      const cafe = new THREE.Group()
      cafe.position.set(ux, s.y - 0.1, uz)
      const pole = new THREE.Mesh(umbrellaPoleGeo, umbrellaPoleMat)
      pole.position.y = 1.35
      const canopy = new THREE.Mesh(umbrellaTopGeo, canopyMats[(i / 10) % canopyMats.length | 0])
      canopy.position.y = 2.8
      const table = new THREE.Mesh(tableGeo, tableMat)
      table.position.y = 0.85
      cafe.add(pole, canopy, table)
      group.add(cafe)
    }
  } else if (theme.sceneryKind === 'tokyo' || theme.sceneryKind === 'vegas') {
    // Trackside illuminated neon bollards / glowing boulevard lanterns!
    const bollardGeo = new THREE.BoxGeometry(0.45, 2.4, 0.45)
    const bollardTopGeo = new THREE.BoxGeometry(0.62, 0.55, 0.62)
    const bollardBaseMat = new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.45 })
    const glowCols = theme.sceneryKind === 'tokyo' ? [0x00f5ff, 0xff2e97, 0xfacc15] : [0xf59e0b, 0xec4899, 0x38bdf8]
    const glowMats = glowCols.map((c) => new THREE.MeshBasicMaterial({ color: c }))
    disposables.push(bollardGeo, bollardTopGeo, bollardBaseMat, ...glowMats)

    for (let i = 6; i < samples.length; i += 12) {
      const s = samples[i]
      if (s.inTunnel || s.onBridge) continue
      const side = i % 24 === 6 ? 1 : -1
      const dist = s.halfWidth + 3.2
      const bx = s.x + s.nx * side * dist
      const bz = s.z + s.nz * side * dist
      if (tooCloseToTrack(samples, bx, bz, 2.2)) continue

      const post = new THREE.Group()
      post.position.set(bx, s.y - 0.1, bz)
      const base = new THREE.Mesh(bollardGeo, bollardBaseMat)
      base.position.y = 1.2
      const cap = new THREE.Mesh(bollardTopGeo, glowMats[(i / 12) % glowMats.length | 0])
      cap.position.y = 2.6
      post.add(base, cap)
      group.add(post)
    }
  }

  // 9. Illuminated Architectural Tunnels (Entry/Exit Portals + Ceiling Light Strips) & Bridges!
  const tunnelSamples = samples.filter((s) => s.inTunnel)
  if (tunnelSamples.length > 4) {
    const tunnelMat = new THREE.MeshStandardMaterial({
      color: theme.isNight ? 0x1e293b : 0x475569,
      roughness: 0.8,
      side: THREE.DoubleSide,
    })
    const portalMat = new THREE.MeshStandardMaterial({
      color: theme.sceneryKind === 'milan' ? 0xe7dcc3 : theme.isNight ? 0x334155 : 0xcbd5e1,
      roughness: 0.68,
    })
    const tunnelLightMat = new THREE.MeshBasicMaterial({
      color: theme.accentNeon ?? 0xffe8a3,
    })
    for (let i = 0; i < tunnelSamples.length; i += 2) {
      const s = tunnelSamples[i]
      const rib = new THREE.Group()
      rib.position.set(s.x, s.y, s.z)
      rib.rotation.y = Math.atan2(s.tx, s.tz)
      const isPortal = i === 0 || i >= tunnelSamples.length - 2
      const arch = new THREE.Mesh(
        new THREE.CylinderGeometry(
          s.halfWidth + 1.5,
          s.halfWidth + 1.5,
          track.stepLen * (isPortal ? 2.8 : 2.3),
          14,
          1,
          true,
          0,
          Math.PI,
        ),
        isPortal ? portalMat : tunnelMat,
      )
      arch.rotation.z = Math.PI / 2
      arch.rotation.y = Math.PI / 2
      rib.add(arch)
      if (isPortal) {
        // Bold architectural portal facade ring framing the tunnel mouth!
        const header = new THREE.Mesh(
          new THREE.BoxGeometry(s.halfWidth * 2 + 5.2, 2.8, 2.2),
          portalMat,
        )
        header.position.set(0, s.halfWidth + 1.8, 0)
        const trim = new THREE.Mesh(
          new THREE.BoxGeometry(s.halfWidth * 2 + 4.4, 0.45, 2.4),
          tunnelLightMat,
        )
        trim.position.set(0, s.halfWidth + 0.5, 0)
        rib.add(header, trim)
      }
      if (i % 4 === 0) {
        const lamp = new THREE.Mesh(new THREE.BoxGeometry(3.4, 0.28, 1.8), tunnelLightMat)
        lamp.position.set(0, s.halfWidth + 0.65, 0)
        rib.add(lamp)
      }
      group.add(rib)
    }
    disposables.push(tunnelMat, portalMat, tunnelLightMat)
  }

  const bridgeSamples = samples.filter((s) => s.onBridge)
  if (bridgeSamples.length > 4) {
    const isVeniceBridge = theme.sceneryKind === 'venice'
    const archMat = new THREE.MeshStandardMaterial({
      color: isVeniceBridge ? 0xf5efe2 : theme.sceneryKind === 'singapore' ? 0xf59e0b : 0x06b6d4,
      emissive: isVeniceBridge ? 0x000000 : theme.sceneryKind === 'singapore' ? 0xd97706 : 0x0891b2,
      emissiveIntensity: isVeniceBridge ? 0 : 0.55,
      metalness: isVeniceBridge ? 0.1 : 0.4,
      roughness: isVeniceBridge ? 0.72 : 0.35,
    })
    for (let i = 0; i < bridgeSamples.length; i += 6) {
      const s = bridgeSamples[i]
      const tower = new THREE.Group()
      tower.position.set(s.x, s.y, s.z)
      tower.rotation.y = Math.atan2(s.tx, s.tz)
      for (const side of [-1, 1]) {
        const pylon = new THREE.Mesh(
          new THREE.BoxGeometry(isVeniceBridge ? 0.9 : 0.7, isVeniceBridge ? 8.5 : 14, 1.0),
          archMat,
        )
        pylon.position.set(side * (s.halfWidth + 1.3), isVeniceBridge ? 3.2 : 4.5, 0)
        tower.add(pylon)
      }
      const topSpan = new THREE.Mesh(
        new THREE.BoxGeometry(s.halfWidth * 2 + 3.2, isVeniceBridge ? 1.1 : 0.65, 0.9),
        archMat,
      )
      topSpan.position.set(0, isVeniceBridge ? 7.6 : 11.2, 0)
      tower.add(topSpan)
      group.add(tower)
    }
    disposables.push(archMat)
  }

  // 10. Vibrant Multi-Hue City Architecture (4 distinct facade palettes + pitched roofs & glowing crowns!)
  const facadeTextures = createBuildingPaletteTextures(theme.sceneryKind)
  const facadeMats = facadeTextures.map(
    (tex) =>
      new THREE.MeshStandardMaterial({
        map: tex,
        roughness: theme.isNight ? 0.42 : 0.68,
        emissive: theme.isNight ? new THREE.Color(0x282442) : new THREE.Color(0x000000),
        emissiveIntensity: theme.isNight ? 0.7 : 0,
      }),
  )
  const terracottaRoofMat = new THREE.MeshStandardMaterial({ color: 0xb84a32, roughness: 0.75 })
  const slateRoofMat = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.65 })
  const neonCrownColors = [0x00f5ff, 0xff2e97, 0xfacc15, 0xa855f7]
  const neonCrownMats = neonCrownColors.map((c) => new THREE.MeshBasicMaterial({ color: c }))
  const crowdTex = createCrowdBannerTexture()
  const crowdMat = new THREE.MeshStandardMaterial({ map: crowdTex, roughness: 0.8 })
  const standStructMat = new THREE.MeshStandardMaterial({
    color: theme.isNight ? 0x263147 : 0xe2e8f0,
    metalness: 0.2,
    roughness: 0.6,
  })
  const standRoofMat = new THREE.MeshStandardMaterial({
    color: theme.sceneryKind === 'milan' || theme.sceneryKind === 'venice' ? 0xb91c1c : theme.isNight ? 0x1e293b : 0x0ea5e9,
    roughness: 0.45,
  })
  const lampPoleMat = new THREE.MeshStandardMaterial({ color: 0x334155, metalness: 0.5 })
  const lampGlowMat = new THREE.MeshBasicMaterial({
    color: theme.accentNeon ?? (theme.isNight ? '#fef08a' : '#fffbeb'),
  })
  disposables.push(
    ...facadeTextures,
    ...facadeMats,
    terracottaRoofMat,
    slateRoofMat,
    ...neonCrownMats,
    crowdTex,
    crowdMat,
    standStructMat,
    standRoofMat,
    lampPoleMat,
    lampGlowMat,
  )

  // Dense Real-City Architecture:
  // Tier 1 (Street-Hugging Urban Canyon): tight storefronts & palazzos right alongside the sidewalks!
  // Tier 2 (Outer Skyline Blocks): taller mid-rise & skyscraper city fabric behind Tier 1!
  const corniceMat = new THREE.MeshStandardMaterial({ color: 0xf5ebd6, roughness: 0.65 })
  const balconyMat = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.6 })
  const flowerBoxMat = new THREE.MeshStandardMaterial({ color: 0xef4444, roughness: 0.7 })
  const awningMat = new THREE.MeshStandardMaterial({
    color: theme.sceneryKind === 'milan' ? 0xb91c1c : theme.sceneryKind === 'venice' ? 0x0284c7 : 0xe11d48,
    roughness: 0.55,
  })
  disposables.push(corniceMat, balconyMat, flowerBoxMat, awningMat)

  const placeCityBuilding = (
    sample: TrackSample,
    outward: -1 | 1,
    dist: number,
    w: number,
    d: number,
    h: number,
    seed: number,
    tightStreet: boolean,
  ) => {
    const bx = sample.x + sample.nx * outward * dist
    const bz = sample.z + sample.nz * outward * dist
    const clearance = Math.hypot(w, d) * 0.5 + 2.8
    if (tooCloseToTrack(samples, bx, bz, clearance)) return

    const bGroup = new THREE.Group()
    bGroup.position.set(bx, -0.35, bz)
    bGroup.rotation.y = Math.atan2(sample.tx, sample.tz) + (tightStreet ? 0 : (hashDet(seed * 13.1) - 0.5) * 0.3)

    const mat = facadeMats[seed % facadeMats.length]
    const body = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat)
    body.position.y = h * 0.5
    bGroup.add(body)

    if (isEuroDay) {
      const cornice = new THREE.Mesh(new THREE.BoxGeometry(w + 0.85, 0.7, d + 0.85), corniceMat)
      cornice.position.y = h - 0.2
      bGroup.add(cornice)

      if (tightStreet) {
        // Ground-floor European storefront awning facing the street!
        const awning = new THREE.Mesh(new THREE.BoxGeometry(2.0, 0.45, d * 0.72), awningMat)
        awning.position.set(-outward * (w * 0.5 + 0.9), 4.2, 0)
        bGroup.add(awning)
      }

      if (seed % 2 === 0) {
        const balcY = Math.min(h - 4, 7.5 + (seed % 3) * 4.2)
        const balc = new THREE.Mesh(new THREE.BoxGeometry(1.25, 0.85, d * 0.52), balconyMat)
        balc.position.set(-outward * (w * 0.5 + 0.45), balcY, 0)
        const flowers = new THREE.Mesh(new THREE.BoxGeometry(0.65, 0.5, d * 0.46), flowerBoxMat)
        flowers.position.set(-outward * (w * 0.5 + 0.65), balcY + 0.58, 0)
        bGroup.add(balc, flowers)
      }

      const roofH = 3.2 + hashDet(seed * 2.7) * 2.8
      const roof = new THREE.Mesh(
        new THREE.ConeGeometry(Math.max(w, d) * 0.75, roofH, 4),
        seed % 4 === 0 ? slateRoofMat : terracottaRoofMat,
      )
      roof.position.y = h + roofH * 0.5
      roof.rotation.y = Math.PI / 4
      bGroup.add(roof)
    } else if (theme.isNight) {
      const crownMat = neonCrownMats[seed % neonCrownMats.length]
      const crown = new THREE.Mesh(new THREE.BoxGeometry(w + 0.7, 0.95, d + 0.7), crownMat)
      crown.position.y = h + 0.48
      bGroup.add(crown)

      if (seed % 2 === 0 && h > 28) {
        const bladeH = Math.min(22, h * 0.46)
        const blade = new THREE.Mesh(
          new THREE.BoxGeometry(2.6, bladeH, 0.5),
          neonCrownMats[(seed + 1) % neonCrownMats.length],
        )
        blade.position.set(-outward * (w * 0.5 + 1.4), h * 0.52, 0)
        bGroup.add(blade)
      }
    }
    group.add(bGroup)
  }

  // Tier 1: Tight street-front city canyon (skip dirt park sections so dirt roads stay surrounded by lush trees!)
  const streetRowCount = theme.sceneryKind === 'silverstone' ? 32 : 96
  for (let i = 0; i < streetRowCount; i++) {
    const sample = samples[Math.floor((i / streetRowCount) * samples.length)]
    if (sample.onDirt || sample.inTunnel) continue
    const outward: -1 | 1 = i % 2 === 0 ? 1 : -1
    const w = 10 + hashDet(i * 4.3) * 8
    const d = 12 + hashDet(i * 6.7) * 10
    const dist = sample.halfWidth + 7.2 + w * 0.5 + hashDet(i * 2.3) * 3.5
    const h =
      theme.sceneryKind === 'tokyo' || theme.sceneryKind === 'vegas' || theme.sceneryKind === 'singapore'
        ? 28 + hashDet(i * 9.7) * 56
        : theme.sceneryKind === 'silverstone'
          ? 7 + hashDet(i * 9.7) * 7
          : 13 + hashDet(i * 9.7) * 18
    placeCityBuilding(sample, outward, dist, w, d, h, i, true)
  }

  // Tier 2: Dense Outer City Skyline Blocks behind street fronts!
  const outerCount = theme.sceneryKind === 'silverstone' ? 36 : 74
  for (let i = 0; i < outerCount; i++) {
    const sample = samples[Math.floor((i / outerCount) * samples.length)]
    if (sample.onDirt) continue
    const outward: -1 | 1 = i % 2 === 0 ? -1 : 1
    const w = 15 + hashDet(i * 7.3) * 18
    const d = 15 + hashDet(i * 5.9) * 18
    const dist = sample.halfWidth + 28 + hashDet(i * 3.1) * 56
    const h =
      theme.sceneryKind === 'tokyo' || theme.sceneryKind === 'vegas' || theme.sceneryKind === 'singapore'
        ? 46 + hashDet(i * 11.7) * 88
        : theme.sceneryKind === 'silverstone'
          ? 9 + hashDet(i * 11.7) * 10
          : 18 + hashDet(i * 11.7) * 28
    placeCityBuilding(sample, outward, dist, w, d, h, i + 200, false)
  }

  // 11. Lush Varied Trackside Trees (Palms, Tuscan Cypresses, Sakura Blossoms, Pines!)
  const trunkMat = new THREE.MeshStandardMaterial({ color: 0x6b4423, roughness: 0.9 })
  const foliageColor =
    theme.sceneryKind === 'tokyo'
      ? 0xf9a8d4 // Glowing Cherry Blossom Sakura pink!
      : theme.sceneryKind === 'milan' || theme.sceneryKind === 'venice'
        ? 0x1e6b3a // Rich Tuscan cypress green
        : theme.sceneryKind === 'vegas'
          ? 0x10b981 // Neon-lit desert palm emerald
          : 0x16a34a // Bright Mediterranean Riviera green
  const foliageMat = new THREE.MeshStandardMaterial({
    color: foliageColor,
    emissive: theme.sceneryKind === 'tokyo' ? 0xbe185d : 0x000000,
    emissiveIntensity: theme.sceneryKind === 'tokyo' ? 0.35 : 0,
    roughness: 0.75,
  })
  disposables.push(trunkMat, foliageMat)

  for (let i = 0; i < samples.length; i += 6) {
    const s = samples[i]
    if (s.inTunnel || s.onBridge) continue
    // Extra dense woodland/cypress lining along dirt park paths!
    if (!s.onDirt && i % 8 !== 0) continue
    const sides: Array<-1 | 1> = s.onDirt ? [-1, 1] : [i % 16 === 0 ? 1 : -1]
    for (const side of sides) {
      const dist = s.halfWidth + (s.onDirt ? 4.8 : 5.5) + hashDet(i * 4.7 + side) * 6.0
      const tx = s.x + s.nx * side * dist
      const tz = s.z + s.nz * side * dist
      if (tooCloseToTrack(samples, tx, tz, 4.0)) continue

      const tree = new THREE.Group()
      tree.position.set(tx, s.y - 0.1, tz)

      if (theme.sceneryKind === 'monaco' || theme.sceneryKind === 'vegas' || theme.sceneryKind === 'singapore') {
        // Palm tree with radiating emerald fronds!
        const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.36, 7.2, 6), trunkMat)
        trunk.position.y = 3.6
        tree.add(trunk)
        for (let f = 0; f < 5; f++) {
          const frond = new THREE.Mesh(new THREE.ConeGeometry(1.1, 3.8, 5), foliageMat)
          frond.position.y = 7.2
          frond.rotation.z = 1.05
          frond.rotation.y = (f / 5) * Math.PI * 2
          tree.add(frond)
        }
      } else if (theme.sceneryKind === 'milan' || theme.sceneryKind === 'venice') {
        // Classic tall sculpted Tuscan cypress!
        const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.28, 2.2, 6), trunkMat)
        trunk.position.y = 1.1
        const spire = new THREE.Mesh(new THREE.ConeGeometry(1.35, 9.5, 7), foliageMat)
        spire.position.y = 6.2
        tree.add(trunk, spire)
      } else {
        // Lush Sakura / British woodland canopy tree
        const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.38, 3.4, 6), trunkMat)
        trunk.position.y = 1.7
        const crown = new THREE.Mesh(new THREE.DodecahedronGeometry(2.7, 0), foliageMat)
        crown.position.y = 4.6
        tree.add(trunk, crown)
      }
      group.add(tree)
    }
  }

  // Trackside floodlights & bright grandstands
  for (let i = 0; i < samples.length; i += 16) {
    const s = samples[i]
    if (s.inTunnel) continue
    const side: -1 | 1 = i % 32 === 0 ? 1 : -1

    if (theme.isNight || i % 32 === 0) {
      const pole = new THREE.Group()
      const d = side * (s.halfWidth + 2.8)
      pole.position.set(s.x + s.nx * d, s.y, s.z + s.nz * d)
      pole.rotation.y = Math.atan2(s.tx, s.tz)
      const shaft = new THREE.Mesh(new THREE.BoxGeometry(0.26, 10.5, 0.26), lampPoleMat)
      shaft.position.y = 5.25
      const head = new THREE.Mesh(new THREE.BoxGeometry(2.1, 0.35, 0.6), lampGlowMat)
      head.position.set(-side * 1.1, 10.4, 0)
      pole.add(shaft, head)
      group.add(pole)
    }

    if (i % 48 === 16) {
      const stand = new THREE.Group()
      const standDist = -side * (s.halfWidth + 11.2)
      const sx = s.x + s.nx * standDist
      const sz = s.z + s.nz * standDist
      if (!tooCloseToTrack(samples, sx, sz, 9.5)) {
        stand.position.set(sx, s.y, sz)
        stand.rotation.y = Math.atan2(s.tx, s.tz)
        const base = new THREE.Mesh(new THREE.BoxGeometry(8.5, 5.4, 22), standStructMat)
        base.position.set(0, 2.7, 0)
        const crowdFace = new THREE.Mesh(new THREE.PlaneGeometry(21.4, 4.3), crowdMat)
        crowdFace.position.set(side * 4.32, 2.95, 0)
        crowdFace.rotation.y = side > 0 ? Math.PI / 2 : -Math.PI / 2
        const roof = new THREE.Mesh(new THREE.BoxGeometry(10.2, 0.45, 23), standRoofMat)
        roof.position.set(side * 0.75, 6.1, 0)
        stand.add(base, crowdFace, roof)
        group.add(stand)
      }
    }
  }

  // 12. Signature Centerpiece Landmarks Per World City!
  if (theme.sceneryKind === 'monaco') {
    const hullMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.2 })
    const deckColors = [0x0ea5e9, 0xef4444, 0xf59e0b, 0x10b981]
    const deckMats = deckColors.map((c) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.35 }))
    const pierMat = new THREE.MeshStandardMaterial({ color: 0xb08968, roughness: 0.85 })
    const pier = new THREE.Mesh(new THREE.BoxGeometry(140, 0.7, 6.5), pierMat)
    pier.position.set(-20, 0.05, -25)
    group.add(pier)

    const yachtCoords: [number, number, number][] = [
      [-72, -52, 0.35], [-34, -48, 0.12], [6, -54, -0.22], [44, -46, 0.25],
      [-75, 18, 0.9], [-28, 34, -0.45], [22, 48, 0.15], [60, 75, -0.35],
    ]
    yachtCoords.forEach(([yx, yz, yr], idx) => {
      const y = new THREE.Group()
      y.position.set(yx, 0.1, yz)
      y.rotation.y = yr
      const hull = new THREE.Mesh(new THREE.BoxGeometry(5.8, 1.9, 19), hullMat)
      hull.position.y = 0.65
      const cabin = new THREE.Mesh(new THREE.BoxGeometry(4.2, 2.3, 10.5), hullMat)
      cabin.position.set(0, 2.4, -1)
      const awning = new THREE.Mesh(new THREE.BoxGeometry(4.4, 0.75, 9.2), deckMats[idx % deckMats.length])
      awning.position.set(0, 2.8, -0.5)
      y.add(hull, cabin, awning)
      group.add(y)
    })
    disposables.push(hullMat, pierMat, ...deckMats)
  } else if (theme.sceneryKind === 'venice') {
    // St. Mark's Campanile brick bell tower with golden spire!
    const brickMat = new THREE.MeshStandardMaterial({ color: 0xb94734, roughness: 0.8 })
    const marbleMat = new THREE.MeshStandardMaterial({ color: 0xfef3c7, roughness: 0.5 })
    const spireMat = new THREE.MeshStandardMaterial({ color: 0xf59e0b, metalness: 0.55, roughness: 0.25 })
    const campanile = new THREE.Group()
    campanile.position.set(-15, -0.35, -15)
    const shaft = new THREE.Mesh(new THREE.BoxGeometry(12, 62, 12), brickMat)
    shaft.position.y = 31
    const belfry = new THREE.Mesh(new THREE.BoxGeometry(13.5, 12, 13.5), marbleMat)
    belfry.position.y = 68
    const spire = new THREE.Mesh(new THREE.ConeGeometry(8.5, 22, 4), spireMat)
    spire.position.y = 85
    spire.rotation.y = Math.PI / 4
    campanile.add(shaft, belfry, spire)
    group.add(campanile)

    // St. Mark's Basilica Byzantine domes right beside the Campanile!
    const domeCapMat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.48, metalness: 0.25 })
    const basilica = new THREE.Group()
    basilica.position.set(22, -0.35, -24)
    const basBody = new THREE.Mesh(new THREE.BoxGeometry(34, 15, 24), marbleMat)
    basBody.position.y = 7.5
    basilica.add(basBody)
    for (const [dx, dz, rad] of [[0, 0, 7.5], [-10, 0, 5.2], [10, 0, 5.2], [0, -7, 4.8], [0, 7, 4.8]]) {
      const dm = new THREE.Mesh(
        new THREE.SphereGeometry(rad, 12, 10, 0, Math.PI * 2, 0, Math.PI / 2),
        domeCapMat,
      )
      dm.position.set(dx, 15, dz)
      basilica.add(dm)
    }
    group.add(basilica)

    // Floating black Venetian gondolas with crimson cushions & striped mooring poles!
    const gondolaMat = new THREE.MeshStandardMaterial({ color: 0x111827, roughness: 0.3 })
    const cushionMat = new THREE.MeshStandardMaterial({ color: 0xdc2626, roughness: 0.7 })
    const poleMat = new THREE.MeshStandardMaterial({ color: 0x2563eb, roughness: 0.6 })
    const poleRedMat = new THREE.MeshStandardMaterial({ color: 0xe11d48, roughness: 0.6 })
    const gCoords: [number, number, number][] = [
      [-68, -68, 0.4], [-35, 42, -0.7], [38, -58, 1.1], [55, 28, -0.3],
      [-82, 12, 0.8], [15, 86, 0.15], [-45, -18, 1.4],
      [-110, -82, -0.3], [78, -90, 0.65], [-92, 95, -0.8], [105, 58, 0.9],
      [-12, 118, 0.1], [-135, -12, 1.2], [95, -15, -0.5],
    ]
    gCoords.forEach(([gx, gz, gr], idx) => {
      const g = new THREE.Group()
      g.position.set(gx, 0.02, gz)
      g.rotation.y = gr
      const boat = new THREE.Mesh(new THREE.BoxGeometry(1.7, 0.7, 9.2), gondolaMat)
      boat.position.y = 0.25
      const seat = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.45, 2.2), cushionMat)
      seat.position.set(0, 0.75, 0)
      const prow = new THREE.Mesh(new THREE.BoxGeometry(0.25, 1.4, 0.5), spireMat)
      prow.position.set(0, 0.9, 4.4)
      const pole = new THREE.Mesh(
        new THREE.CylinderGeometry(0.18, 0.18, 4.2, 8),
        idx % 2 === 0 ? poleMat : poleRedMat,
      )
      pole.position.set(2.2, 1.8, 1.2)
      g.add(boat, seat, prow, pole)
      group.add(g)
    })

    // Overhead festive Venetian warm street lanterns spanning across straightaways!
    const festGlowMat = new THREE.MeshBasicMaterial({ color: 0xfef08a })
    for (let k = 0; k < 4; k++) {
      const sp = samples[Math.floor(((k + 0.12) / 4) * samples.length)]
      if (sp.onBridge) continue
      const garland = new THREE.Group()
      garland.position.set(sp.x, sp.y + 7.6, sp.z)
      garland.rotation.y = Math.atan2(sp.tx, sp.tz)
      for (let b = -4; b <= 4; b++) {
        const orb = new THREE.Mesh(new THREE.SphereGeometry(0.32, 6, 6), festGlowMat)
        orb.position.set(b * 3.1, -Math.cos((b / 4) * (Math.PI * 0.4)) * 0.7, 0)
        garland.add(orb)
      }
      group.add(garland)
    }
    disposables.push(brickMat, marbleMat, spireMat, domeCapMat, gondolaMat, cushionMat, poleMat, poleRedMat, festGlowMat)
  } else if (theme.sceneryKind === 'milan') {
    // Historic Italian Triumphal Marble Arch + Classic Renaissance Duomo Dome + Festive Tricolor Street Pennants!
    const stoneMat = new THREE.MeshStandardMaterial({ color: 0xf4e8d1, roughness: 0.78 })
    const domeMat = new THREE.MeshStandardMaterial({ color: 0xc2543a, roughness: 0.65 })
    const archSample = samples[Math.floor(samples.length * 0.52)]
    const arch = new THREE.Group()
    arch.position.set(archSample.x, archSample.y, archSample.z)
    arch.rotation.y = Math.atan2(archSample.tx, archSample.tz)
    for (const side of [-1, 1]) {
      const col = new THREE.Mesh(new THREE.BoxGeometry(3.4, 15.5, 4.4), stoneMat)
      col.position.set(side * (archSample.halfWidth + 2.5), 7.75, 0)
      arch.add(col)
    }
    const lintel = new THREE.Mesh(new THREE.BoxGeometry(archSample.halfWidth * 2 + 8.8, 3.8, 4.8), stoneMat)
    lintel.position.set(0, 15.5, 0)
    arch.add(lintel)
    group.add(arch)

    // Central Duomo Dome!
    const duomo = new THREE.Group()
    duomo.position.set(10, -0.35, -10)
    const drum = new THREE.Mesh(new THREE.CylinderGeometry(22, 24, 26, 12), stoneMat)
    drum.position.y = 13
    const dome = new THREE.Mesh(new THREE.SphereGeometry(22, 16, 12, 0, Math.PI * 2, 0, Math.PI / 2), domeMat)
    dome.position.y = 26
    const lantern = new THREE.Mesh(new THREE.CylinderGeometry(3.5, 4.5, 11, 8), stoneMat)
    lantern.position.y = 51
    duomo.add(drum, dome, lantern)
    group.add(duomo)

    // Festive Italian Tricolor street banners spanning across the piazza straightaways!
    const triMats = [
      new THREE.MeshBasicMaterial({ color: 0x16a34a }),
      new THREE.MeshBasicMaterial({ color: 0xffffff }),
      new THREE.MeshBasicMaterial({ color: 0xdc2626 }),
    ]
    for (let k = 0; k < 5; k++) {
      const sp = samples[Math.floor(((k + 0.08) / 5) * samples.length)]
      const banner = new THREE.Group()
      banner.position.set(sp.x, sp.y + 8.0, sp.z)
      banner.rotation.y = Math.atan2(sp.tx, sp.tz)
      for (let b = -3; b <= 3; b++) {
        const flag = new THREE.Mesh(new THREE.BoxGeometry(2.6, 0.75, 0.18), triMats[(b + 3) % 3])
        flag.position.x = b * 3.0
        banner.add(flag)
      }
      group.add(banner)
    }
    disposables.push(stoneMat, domeMat, ...triMats)
  } else if (theme.sceneryKind === 'tokyo') {
    // Iconic illuminated Red-and-White Tokyo Tower!
    const redTowerMat = new THREE.MeshStandardMaterial({ color: 0xef4444, emissive: 0x991b1b, emissiveIntensity: 0.6 })
    const whiteTowerMat = new THREE.MeshBasicMaterial({ color: 0xf8fafc })
    const tower = new THREE.Group()
    tower.position.set(-20, -0.35, 10)
    const base = new THREE.Mesh(new THREE.ConeGeometry(22, 52, 4), redTowerMat)
    base.position.y = 26
    const midDeck = new THREE.Mesh(new THREE.BoxGeometry(16, 4.5, 16), whiteTowerMat)
    midDeck.position.y = 48
    const upper = new THREE.Mesh(new THREE.ConeGeometry(10, 56, 4), redTowerMat)
    upper.position.y = 78
    const antenna = new THREE.Mesh(new THREE.CylinderGeometry(0.4, 1.5, 28, 6), whiteTowerMat)
    antenna.position.y = 118
    tower.add(base, midDeck, upper, antenna)
    group.add(tower)

    // Glowing overhead neon expressway billboards
    const neonColors = [0x00f5ff, 0xff2e97, 0xa855f7, 0xfacc15]
    for (let k = 0; k < 4; k++) {
      const sp = samples[Math.floor(((k + 0.18) / 4) * samples.length)]
      const signMat = new THREE.MeshBasicMaterial({ color: neonColors[k] })
      const gate = new THREE.Group()
      gate.position.set(sp.x, sp.y, sp.z)
      gate.rotation.y = Math.atan2(sp.tx, sp.tz)
      const board = new THREE.Mesh(new THREE.BoxGeometry(sp.halfWidth * 1.9, 1.6, 0.35), signMat)
      board.position.set(0, 8.2, 0)
      gate.add(board)
      group.add(gate)
      disposables.push(signMat)
    }
    disposables.push(redTowerMat, whiteTowerMat)
  } else if (theme.sceneryKind === 'vegas') {
    // Glowing Las Vegas Sphere + Black Pyramid with Sky Beam + Golden Eiffel Spire!
    const sphereMat = new THREE.MeshBasicMaterial({ color: 0xf59e0b })
    const sphereMesh = new THREE.Mesh(new THREE.SphereGeometry(32, 24, 18), sphereMat)
    sphereMesh.position.set(20, 20, 20)
    const ringMat = new THREE.MeshBasicMaterial({ color: 0xec4899 })
    const ring = new THREE.Mesh(new THREE.TorusGeometry(33.5, 1.2, 8, 32), ringMat)
    ring.rotation.x = Math.PI * 0.42
    ring.position.set(20, 20, 20)

    const pyrMat = new THREE.MeshStandardMaterial({ color: 0x0f172a, metalness: 0.7, roughness: 0.2 })
    const beamMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.45 })
    const pyramid = new THREE.Mesh(new THREE.ConeGeometry(34, 42, 4), pyrMat)
    pyramid.position.set(-70, 20, -45)
    pyramid.rotation.y = Math.PI / 4
    const skyBeam = new THREE.Mesh(new THREE.CylinderGeometry(1.2, 2.8, 220, 8), beamMat)
    skyBeam.position.set(-70, 145, -45)

    // Illuminated Golden Paris Las Vegas Eiffel Spire!
    const goldSpireMat = new THREE.MeshStandardMaterial({
      color: 0xf59e0b,
      emissive: 0xb45309,
      emissiveIntensity: 0.55,
      metalness: 0.4,
      roughness: 0.35,
    })
    const eiffel = new THREE.Group()
    eiffel.position.set(78, -0.35, -75)
    const eBase = new THREE.Mesh(new THREE.ConeGeometry(16, 42, 4), goldSpireMat)
    eBase.position.y = 21
    const eDeck = new THREE.Mesh(new THREE.BoxGeometry(13, 3.5, 13), sphereMat)
    eDeck.position.y = 38
    const eTop = new THREE.Mesh(new THREE.ConeGeometry(7.5, 58, 4), goldSpireMat)
    eTop.position.y = 66
    eiffel.add(eBase, eDeck, eTop)

    group.add(sphereMesh, ring, pyramid, skyBeam, eiffel)
    disposables.push(sphereMat, ringMat, pyrMat, beamMat, goldSpireMat)
  } else if (theme.sceneryKind === 'silverstone') {
    // Iconic Silverstone Wing curved paddock building + British marshall towers!
    const wingMat = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.45, metalness: 0.25 })
    const wingRoofMat = new THREE.MeshStandardMaterial({ color: 0x1e3a8a, roughness: 0.35 })
    const wing = new THREE.Group()
    wing.position.set(-10, -0.35, -10)
    const wingBody = new THREE.Mesh(new THREE.BoxGeometry(92, 12, 24), wingMat)
    wingBody.position.y = 6
    const wingCanopy = new THREE.Mesh(new THREE.BoxGeometry(98, 2.2, 30), wingRoofMat)
    wingCanopy.position.set(0, 13.4, 0)
    wingCanopy.rotation.z = 0.05
    wing.add(wingBody, wingCanopy)
    group.add(wing)
    disposables.push(wingMat, wingRoofMat)
  } else if (theme.sceneryKind === 'singapore') {
    // Marina Bay Sands Tri-Tower SkyPark + Giant Glowing Singapore Flyer + Supertree Grove!
    const towerMat = new THREE.MeshStandardMaterial({
      color: 0x1e293b,
      emissive: 0x3b2448,
      emissiveIntensity: 0.55,
      metalness: 0.5,
      roughness: 0.3,
    })
    const deckGlow = new THREE.MeshBasicMaterial({ color: 0xfbbf24 })
    const landmark = new THREE.Group()
    landmark.position.set(-25, 0, -25)
    for (const ox of [-24, 0, 24]) {
      const t = new THREE.Mesh(new THREE.BoxGeometry(11, 72, 16), towerMat)
      t.position.set(ox, 36, 0)
      landmark.add(t)
    }
    const skyPark = new THREE.Mesh(new THREE.BoxGeometry(78, 4.2, 22), deckGlow)
    skyPark.position.set(0, 74, 0)
    landmark.add(skyPark)

    // Giant glowing Ferris Wheel!
    const wheelMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8 })
    const wheel = new THREE.Mesh(new THREE.TorusGeometry(36, 1.3, 8, 32), wheelMat)
    wheel.position.set(62, 42, 35)
    wheel.rotation.y = 0.6

    // Illuminated Supertree Grove!
    const stMat = new THREE.MeshBasicMaterial({ color: 0xc084fc })
    for (const [sx, sz] of [[18, 56], [4, 72], [32, 70]]) {
      const stem = new THREE.Mesh(new THREE.CylinderGeometry(1.5, 3.2, 26, 7), towerMat)
      stem.position.set(sx, 13, sz)
      const canopy = new THREE.Mesh(new THREE.ConeGeometry(9.5, 5.5, 8), stMat)
      canopy.position.set(sx, 26, sz)
      canopy.rotation.x = Math.PI
      group.add(stem, canopy)
    }
    group.add(landmark, wheel)
    disposables.push(towerMat, deckGlow, wheelMat, stMat)
  }

  // 13. Distant Scenic Horizon Backdrop (Coastal Mountains / City Skyline Ring for depth!)
  const horizonCount = 28
  if (!theme.isNight) {
    const hillColor =
      theme.sceneryKind === 'monaco'
        ? 0x4b7867
        : theme.sceneryKind === 'venice'
          ? 0x6f8fa8
          : theme.sceneryKind === 'milan'
            ? 0x5c7c58
            : 0x48694c
    const hillMat = new THREE.MeshStandardMaterial({ color: hillColor, roughness: 0.92 })
    const hillGeo = new THREE.ConeGeometry(1, 1, 6)
    for (let h = 0; h < horizonCount; h++) {
      const ang = (h / horizonCount) * Math.PI * 2 + hashDet(h * 2.1) * 0.14
      const rad = 520 + hashDet(h * 5.3) * 140
      const peakH = 52 + hashDet(h * 8.7) * 95
      const peakR = 85 + hashDet(h * 3.9) * 80
      const m = new THREE.Mesh(hillGeo, hillMat)
      m.scale.set(peakR, peakH, peakR)
      m.position.set(Math.cos(ang) * rad, peakH * 0.42 - 2, Math.sin(ang) * rad)
      group.add(m)
    }
    disposables.push(hillMat, hillGeo)
  } else {
    // Distant silhouetted night skyscrapers along the outer horizon!
    const skySilMat = new THREE.MeshStandardMaterial({
      color: 0x101426,
      emissive: 0x1b1a38,
      emissiveIntensity: 0.45,
      roughness: 0.7,
    })
    const silGeo = new THREE.BoxGeometry(1, 1, 1)
    for (let h = 0; h < horizonCount; h++) {
      const ang = (h / horizonCount) * Math.PI * 2
      const rad = 490 + hashDet(h * 4.1) * 120
      const sh = 70 + hashDet(h * 9.3) * 125
      const sw = 24 + hashDet(h * 6.7) * 28
      const b = new THREE.Mesh(silGeo, skySilMat)
      b.scale.set(sw, sh, sw)
      b.position.set(Math.cos(ang) * rad, sh * 0.5 - 1, Math.sin(ang) * rad)
      group.add(b)
    }
    disposables.push(skySilMat, silGeo)
  }

  // Everything above is static: merge it into one mesh per material, so a circuit draws in
  // well under a hundred calls instead of a thousand (phones are draw-call bound).
  disposables.push(...mergeMeshesByMaterial(group, true))

  return {
    group,
    startLightMats,
    dispose: () => {
      for (const d of disposables) d.dispose()
    },
  }
}
