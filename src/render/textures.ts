import * as THREE from 'three'
import type { TrackTheme } from '../game/types'

function makeCanvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  const ctx = c.getContext('2d')!
  return [c, ctx]
}

export function createAsphaltTexture(
  baseColor: string,
  isWet: boolean,
  roadStyle: 'street' | 'cobble' | 'highway' = 'street',
): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(256, 256)
  ctx.fillStyle = baseColor
  ctx.fillRect(0, 0, 256, 256)

  if (roadStyle === 'cobble') {
    // Sunlit European historic cobblestone / stone-block city boulevard!
    const rows = 16
    const cols = 8
    const bh = 256 / rows
    const bw = 256 / cols
    for (let r = 0; r < rows; r++) {
      const offset = (r & 1) * (bw * 0.5)
      for (let col = -1; col <= cols; col++) {
        const shade = ((r * 37 + col * 61) & 15) - 7
        ctx.fillStyle =
          shade > 2
            ? 'rgba(255,244,225,0.11)'
            : shade < -2
              ? 'rgba(15,18,26,0.18)'
              : 'rgba(215,205,190,0.06)'
        ctx.fillRect(col * bw + offset + 1, r * bh + 1, bw - 2, bh - 2)
      }
      ctx.fillStyle = 'rgba(12,14,18,0.22)'
      ctx.fillRect(0, r * bh, 256, 1.5)
    }
  } else {
    for (let i = 0; i < 4200; i++) {
      const x = (i * 73) % 256
      const y = ((i * 151) ^ (i >> 2)) % 256
      const bright = i % 3 === 0 ? 255 : 0
      const alpha = isWet ? 0.08 : 0.055
      ctx.fillStyle = `rgba(${bright},${bright},${bright},${alpha})`
      ctx.fillRect(x, y, 2, 2)
    }
  }

  // Dark rubberized racing groove
  const groove = ctx.createLinearGradient(0, 0, 256, 0)
  groove.addColorStop(0, 'rgba(0,0,0,0)')
  groove.addColorStop(0.28, 'rgba(8,10,16,0.18)')
  groove.addColorStop(0.5, 'rgba(8,10,16,0.28)')
  groove.addColorStop(0.72, 'rgba(8,10,16,0.18)')
  groove.addColorStop(1, 'rgba(0,0,0,0)')
  ctx.fillStyle = groove
  ctx.fillRect(0, 0, 256, 256)

  if (isWet) {
    ctx.fillStyle = 'rgba(130, 210, 255, 0.09)'
    for (let x = 22; x < 240; x += 36) ctx.fillRect(x, 0, 7, 256)
  }

  // Crisp track boundary lines
  ctx.fillStyle = 'rgba(248, 250, 255, 0.9)'
  ctx.fillRect(8, 0, 5, 256)
  ctx.fillRect(243, 0, 5, 256)

  if (roadStyle === 'highway') {
    // Authentic multi-lane expressway: twin amber centerlines + white lane dashes + glowing cat's-eye studs!
    ctx.fillStyle = 'rgba(250, 204, 21, 0.85)'
    ctx.fillRect(123, 0, 3, 256)
    ctx.fillRect(130, 0, 3, 256)
    ctx.fillStyle = 'rgba(248, 250, 255, 0.52)'
    for (const lx of [66, 187]) {
      ctx.fillRect(lx, 18, 3, 64)
      ctx.fillRect(lx, 146, 3, 64)
    }
    ctx.fillStyle = 'rgba(254, 240, 138, 0.95)'
    ctx.fillRect(126, 40, 4, 6)
    ctx.fillRect(126, 168, 4, 6)
  } else if (roadStyle === 'street') {
    // Crisp city avenue dashed white lane divider + subtle crosswalk hint
    ctx.fillStyle = 'rgba(255, 255, 255, 0.34)'
    ctx.fillRect(126, 20, 4, 72)
    ctx.fillRect(126, 148, 4, 72)
  } else {
    // Historic cobble street subtle stone curb trim
    ctx.fillStyle = 'rgba(255, 248, 232, 0.25)'
    ctx.fillRect(126, 28, 3, 64)
    ctx.fillRect(126, 156, 3, 64)
  }

  const tex = new THREE.CanvasTexture(c)
  tex.wrapS = THREE.ClampToEdgeWrapping
  tex.wrapT = THREE.RepeatWrapping
  tex.anisotropy = 8
  tex.colorSpace = THREE.SRGBColorSpace
  return tex
}

/** Textured golden-ochre dirt & gravel rally park road with dual tire tracks! */
export function createDirtTexture(): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(256, 256)
  ctx.fillStyle = '#9c7148'
  ctx.fillRect(0, 0, 256, 256)

  // Packed dirt tire ruts
  const ruts = ctx.createLinearGradient(0, 0, 256, 0)
  ruts.addColorStop(0, 'rgba(72,48,26,0.45)')
  ruts.addColorStop(0.24, 'rgba(66,44,24,0.34)')
  ruts.addColorStop(0.5, 'rgba(180,140,94,0.22)')
  ruts.addColorStop(0.76, 'rgba(66,44,24,0.34)')
  ruts.addColorStop(1, 'rgba(72,48,26,0.45)')
  ctx.fillStyle = ruts
  ctx.fillRect(0, 0, 256, 256)

  // Scattered gravel & warm pebbles
  for (let i = 0; i < 4800; i++) {
    const x = (i * 89) % 256
    const y = ((i * 137) ^ (i >> 2)) % 256
    ctx.fillStyle =
      i % 4 === 0
        ? 'rgba(245, 222, 179, 0.22)'
        : i % 3 === 0
          ? 'rgba(68, 42, 18, 0.24)'
          : 'rgba(165, 118, 68, 0.18)'
    ctx.fillRect(x, y, i % 5 === 0 ? 3 : 2, 2)
  }

  // Grassy dirt verges on edges
  ctx.fillStyle = 'rgba(92, 124, 58, 0.65)'
  ctx.fillRect(0, 0, 12, 256)
  ctx.fillRect(244, 0, 12, 256)

  const tex = new THREE.CanvasTexture(c)
  tex.wrapS = THREE.ClampToEdgeWrapping
  tex.wrapT = THREE.RepeatWrapping
  tex.anisotropy = 8
  tex.colorSpace = THREE.SRGBColorSpace
  return tex
}

export function createKerbTexture(colorA: string, colorB: string): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(64, 128)
  ctx.fillStyle = colorA
  ctx.fillRect(0, 0, 64, 64)
  ctx.fillStyle = colorB
  ctx.fillRect(0, 64, 64, 64)
  ctx.fillStyle = 'rgba(0,0,0,0.16)'
  ctx.fillRect(0, 0, 8, 128)
  ctx.fillStyle = 'rgba(255,255,255,0.2)'
  ctx.fillRect(54, 0, 10, 128)

  const tex = new THREE.CanvasTexture(c)
  tex.wrapS = THREE.RepeatWrapping
  tex.wrapT = THREE.RepeatWrapping
  tex.anisotropy = 4
  tex.colorSpace = THREE.SRGBColorSpace
  return tex
}

export function createBarrierTexture(
  colorA: string,
  colorB: string,
  neonAccent?: string,
): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(512, 64)
  ctx.fillStyle = colorA
  ctx.fillRect(0, 0, 512, 64)
  ctx.fillStyle = neonAccent ?? colorB
  ctx.fillRect(0, 0, 512, 7)
  ctx.fillRect(0, 57, 512, 7)

  const labels = ['F1 SIM', 'FREEBUFF', 'TURBO ERS', 'DRS ZONE']
  for (let i = 0; i < 4; i++) {
    const x = i * 128
    ctx.fillStyle = i % 2 === 0 ? colorA : colorB
    ctx.fillRect(x, 7, 128, 50)
    ctx.fillStyle = i % 2 === 0 ? '#ffffff' : '#0f172a'
    ctx.font = '900 18px system-ui, -apple-system, sans-serif'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText(labels[i], x + 64, 33)
  }

  const tex = new THREE.CanvasTexture(c)
  tex.wrapS = THREE.RepeatWrapping
  tex.wrapT = THREE.ClampToEdgeWrapping
  tex.anisotropy = 4
  tex.colorSpace = THREE.SRGBColorSpace
  return tex
}

export function createCheckeredTexture(): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(128, 64)
  const sq = 16
  for (let y = 0; y < 64; y += sq) {
    for (let x = 0; x < 128; x += sq) {
      ctx.fillStyle = ((x / sq + y / sq) & 1) === 0 ? '#f8fafc' : '#0f172a'
      ctx.fillRect(x, y, sq, sq)
    }
  }
  const tex = new THREE.CanvasTexture(c)
  tex.wrapS = THREE.RepeatWrapping
  tex.wrapT = THREE.RepeatWrapping
  tex.colorSpace = THREE.SRGBColorSpace
  return tex
}

export function createCrowdBannerTexture(): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(256, 64)
  ctx.fillStyle = '#1e293b'
  ctx.fillRect(0, 0, 256, 64)
  const palette = ['#ef4444', '#facc15', '#38bdf8', '#22c55e', '#f472b6', '#f8fafc', '#fb923c']
  for (let row = 0; row < 4; row++) {
    const y = 8 + row * 14
    for (let col = 0; col < 32; col++) {
      const x = col * 8 + (row % 2) * 3
      ctx.fillStyle = palette[(row * 17 + col * 11) % palette.length]
      ctx.fillRect(x, y, 5, 7)
      ctx.fillStyle = '#fde68a'
      ctx.fillRect(x + 1, y - 3, 3, 3)
    }
  }
  const tex = new THREE.CanvasTexture(c)
  tex.wrapS = THREE.RepeatWrapping
  tex.wrapT = THREE.ClampToEdgeWrapping
  tex.colorSpace = THREE.SRGBColorSpace
  return tex
}

/** Creates authentic red-and-white FIA 100m / 50m roadside braking marker board textures. */
export function createBrakeBoardTexture(label: '100' | '50'): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(96, 64)
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, 96, 64)
  ctx.fillStyle = '#dc2626'
  ctx.fillRect(0, 0, 96, 10)
  ctx.fillRect(0, 54, 96, 10)
  ctx.fillStyle = '#0f172a'
  ctx.font = '900 32px system-ui, -apple-system, sans-serif'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(label, 48, 34)

  const tex = new THREE.CanvasTexture(c)
  tex.colorSpace = THREE.SRGBColorSpace
  return tex
}

/**
 * One texture holding a board for every corner of a circuit (4 x 4 cells), so all the corner
 * boards share a material and draw in a single call. `cellUv(i)` gives a board's UV rectangle.
 */
export function createCornerBoardAtlas(
  corners: ReadonlyArray<{ number: number; name: string }>,
): { texture: THREE.CanvasTexture; cellUv: (i: number) => [number, number, number, number] } {
  const cols = 4
  const rows = 4
  const cw = 160
  const ch = 80
  const [c, ctx] = makeCanvas(cols * cw, rows * ch)
  corners.slice(0, cols * rows).forEach((corner, i) => {
    const x = (i % cols) * cw
    const y = Math.floor(i / cols) * ch
    ctx.fillStyle = '#15112a'
    ctx.fillRect(x, y, cw, ch)
    ctx.fillStyle = '#e8363f'
    ctx.fillRect(x, y + ch - 8, cw, 8)
    ctx.fillStyle = '#ffffff'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.font = '800 38px system-ui, -apple-system, sans-serif'
    ctx.fillText(`T${corner.number}`, x + cw / 2, y + 30)
    ctx.font = '600 14px system-ui, -apple-system, sans-serif'
    ctx.fillStyle = '#c0b6dc'
    const name = corner.name.length > 18 ? `${corner.name.slice(0, 17)}…` : corner.name
    ctx.fillText(name, x + cw / 2, y + 58)
  })
  const texture = new THREE.CanvasTexture(c)
  texture.colorSpace = THREE.SRGBColorSpace
  return {
    texture,
    cellUv: (i) => {
      const u0 = (i % cols) / cols
      const v1 = 1 - Math.floor(i / cols) / rows
      return [u0, v1 - 1 / rows, u0 + 1 / cols, v1]
    },
  }
}

/** Creates 4 rich, colorful, distinct architectural facade textures tailored to each world city! */
export function createBuildingPaletteTextures(
  kind: TrackTheme['sceneryKind'],
): THREE.CanvasTexture[] {
  const palettes: Record<
    TrackTheme['sceneryKind'],
    Array<{ wall: string; trim: string; shutter: string; win: string; awning?: string; nightLit?: string[] }>
  > = {
    monaco: [
      { wall: '#f6b394', trim: '#fff7ed', shutter: '#1d6f8a', win: '#1e3a5f', awning: '#e11d48' },
      { wall: '#fae08c', trim: '#fefce8', shutter: '#15803d', win: '#334155', awning: '#0284c7' },
      { wall: '#f5e6d3', trim: '#ffffff', shutter: '#c2410c', win: '#1e293b', awning: '#f59e0b' },
      { wall: '#9bd1f2', trim: '#f0f9ff', shutter: '#1e40af', win: '#0f172a', awning: '#ffffff' },
    ],
    venice: [
      { wall: '#e05a5a', trim: '#fef3c7', shutter: '#166534', win: '#1e293b', awning: '#fef08a' },
      { wall: '#f5c04e', trim: '#fffbeb', shutter: '#9a3412', win: '#1e293b', awning: '#dc2626' },
      { wall: '#48b8c0', trim: '#ecfeff', shutter: '#1e3a8a', win: '#0f172a', awning: '#fb923c' },
      { wall: '#ec8299', trim: '#fdf2f8', shutter: '#065f46', win: '#1e293b', awning: '#ffffff' },
    ],
    milan: [
      { wall: '#df7b57', trim: '#fef3c7', shutter: '#14532d', win: '#1e293b', awning: '#16a34a' },
      { wall: '#ecc06b', trim: '#fff7ed', shutter: '#7c2d12', win: '#292524', awning: '#dc2626' },
      { wall: '#f3e5cf', trim: '#ffffff', shutter: '#3f6212', win: '#1e293b', awning: '#b91c1c' },
      { wall: '#a9bc82', trim: '#fef9c3', shutter: '#78350f', win: '#1f2937', awning: '#f59e0b' },
    ],
    tokyo: [
      { wall: '#0f172a', trim: '#06b6d4', shutter: '#1e293b', win: '#06b6d4', nightLit: ['#00f5ff', '#ff2e97', '#e0f2fe'] },
      { wall: '#1a1130', trim: '#ec4899', shutter: '#2e1065', win: '#f472b6', nightLit: ['#f472b6', '#facc15', '#38bdf8'] },
      { wall: '#0c1a2e', trim: '#facc15', shutter: '#1e293b', win: '#fde047', nightLit: ['#facc15', '#22d3ee', '#c084fc'] },
      { wall: '#15192e', trim: '#a855f7', shutter: '#1e1b4b', win: '#c084fc', nightLit: ['#a855f7', '#00f5ff', '#fb7185'] },
    ],
    vegas: [
      { wall: '#1f1030', trim: '#fbbf24', shutter: '#3b0764', win: '#fde68a', nightLit: ['#fbbf24', '#f43f5e', '#fef08a'] },
      { wall: '#121833', trim: '#ec4899', shutter: '#1e1b4b', win: '#f472b6', nightLit: ['#ec4899', '#38bdf8', '#facc15'] },
      { wall: '#181426', trim: '#22d3ee', shutter: '#0f172a', win: '#67e8f9', nightLit: ['#22d3ee', '#a855f7', '#ffffff'] },
      { wall: '#281322', trim: '#fb923c', shutter: '#450a0a', win: '#fdba74', nightLit: ['#fb923c', '#fde047', '#f43f5e'] },
    ],
    silverstone: [
      { wall: '#e2e8f0', trim: '#dc2626', shutter: '#334155', win: '#0f172a', awning: '#dc2626' },
      { wall: '#cbd5e1', trim: '#1d4ed8', shutter: '#1e3a8a', win: '#1e293b', awning: '#1d4ed8' },
      { wall: '#f1f5f9', trim: '#059669', shutter: '#065f46', win: '#1e293b', awning: '#059669' },
      { wall: '#d6dce5', trim: '#f59e0b', shutter: '#334155', win: '#0f172a', awning: '#f59e0b' },
    ],
    singapore: [
      { wall: '#172554', trim: '#fbbf24', shutter: '#1e3a8a', win: '#fde68a', nightLit: ['#fbbf24', '#fb923c', '#38bdf8'] },
      { wall: '#1e1b4b', trim: '#38bdf8', shutter: '#312e81', win: '#7dd3fc', nightLit: ['#38bdf8', '#c084fc', '#fef08a'] },
      { wall: '#13314c', trim: '#f472b6', shutter: '#0f172a', win: '#fbcfe8', nightLit: ['#f472b6', '#fbbf24', '#34d399'] },
      { wall: '#241b3d', trim: '#34d399', shutter: '#1e1b4b', win: '#a7f3d0', nightLit: ['#34d399', '#fb923c', '#e0f2fe'] },
    ],
  }

  const list = palettes[kind]
  return list.map((p, idx) => {
    const [c, ctx] = makeCanvas(128, 256)
    ctx.fillStyle = p.wall
    ctx.fillRect(0, 0, 128, 256)

    // Decorative cornice & floor bands
    ctx.fillStyle = p.trim
    ctx.fillRect(0, 0, 128, 8)
    ctx.fillRect(0, 186, 128, 6)

    if (p.nightLit) {
      // Glowing vibrant cyber / casino / sunset skyscraper windows
      for (let y = 14; y < 242; y += 15) {
        for (let x = 8; x < 120; x += 15) {
          const on = ((x * 13 + y * 29 + idx * 7) % 11) > 2
          ctx.fillStyle = on
            ? p.nightLit[(x + y + idx) % p.nightLit.length]
            : 'rgba(15, 23, 42, 0.7)'
          ctx.fillRect(x, y, 10, 9)
        }
      }
      // Bright neon billboard stripe mid-building
      ctx.fillStyle = p.trim
      ctx.fillRect(4, 118, 120, 12)
    } else {
      // Warm European sunlit architectural windows + shutters + ground arches + cafe awnings!
      for (let y = 20; y < 176; y += 34) {
        for (let x = 14; x < 114; x += 28) {
          // Shutters flanking window
          ctx.fillStyle = p.shutter
          ctx.fillRect(x - 4, y, 4, 20)
          ctx.fillRect(x + 14, y, 4, 20)
          // Arched window pane
          ctx.fillStyle = p.win
          ctx.beginPath()
          ctx.arc(x + 7, y + 6, 7, Math.PI, 0)
          ctx.lineTo(x + 14, y + 20)
          ctx.lineTo(x, y + 20)
          ctx.closePath()
          ctx.fill()
          // White balcony sill
          ctx.fillStyle = p.trim
          ctx.fillRect(x - 3, y + 20, 20, 4)
        }
      }
      // Ground-floor arched colonnade + colorful cafe awning
      if (p.awning) {
        for (let x = 0; x < 128; x += 16) {
          ctx.fillStyle = (x / 16) % 2 === 0 ? p.awning : '#ffffff'
          ctx.fillRect(x, 192, 16, 12)
        }
      }
      for (let x = 14; x < 114; x += 36) {
        ctx.fillStyle = '#1e293b'
        ctx.beginPath()
        ctx.arc(x + 13, 224, 13, Math.PI, 0)
        ctx.lineTo(x + 26, 256)
        ctx.lineTo(x, 256)
        ctx.closePath()
        ctx.fill()
      }
    }

    const tex = new THREE.CanvasTexture(c)
    tex.wrapS = THREE.RepeatWrapping
    tex.wrapT = THREE.RepeatWrapping
    tex.colorSpace = THREE.SRGBColorSpace
    return tex
  })
}

export function createSkyTexture(
  topHex: string,
  bottomHex: string,
  isNight: boolean,
): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(64, 256)
  const g = ctx.createLinearGradient(0, 0, 0, 256)
  g.addColorStop(0, topHex)
  g.addColorStop(0.55, bottomHex)
  g.addColorStop(1, bottomHex)
  ctx.fillStyle = g
  ctx.fillRect(0, 0, 64, 256)

  if (isNight) {
    ctx.fillStyle = 'rgba(255,255,255,0.8)'
    for (let i = 0; i < 48; i++) {
      const x = (i * 37) % 64
      const y = (i * 23) % 115
      ctx.fillRect(x, y, 1.5, 1.5)
    }
  }

  const tex = new THREE.CanvasTexture(c)
  tex.colorSpace = THREE.SRGBColorSpace
  return tex
}

export function createTagSprite(tag: string, accentColor: string, isHuman: boolean): THREE.Sprite {
  const width = isHuman ? 176 : 128
  const [c, ctx] = makeCanvas(width, 44)
  ctx.clearRect(0, 0, width, 44)

  ctx.fillStyle = isHuman ? 'rgba(22, 24, 22, 0.92)' : 'rgba(10, 14, 24, 0.84)'
  ctx.beginPath()
  ctx.roundRect(6, 6, width - 12, 32, 8)
  ctx.fill()

  if (isHuman) {
    ctx.strokeStyle = '#6da34d'
    ctx.lineWidth = 2
    ctx.beginPath()
    ctx.roundRect(6, 6, width - 12, 32, 8)
    ctx.stroke()

    ctx.fillStyle = accentColor
    ctx.fillRect(10, 10, 5, 24)

    ctx.fillStyle = '#6da34d'
    ctx.beginPath()
    ctx.arc(24, 22, 4, 0, Math.PI * 2)
    ctx.fill()

    ctx.fillStyle = '#ebecea'
    ctx.font = '700 17px system-ui, -apple-system, sans-serif'
    ctx.textAlign = 'left'
    ctx.textBaseline = 'middle'
    ctx.fillText(tag.slice(0, 11), 34, 23)
  } else {
    ctx.fillStyle = accentColor
    ctx.fillRect(10, 8, 6, 28)

    ctx.fillStyle = '#f8fafc'
    ctx.font = '800 18px system-ui, -apple-system, sans-serif'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText(tag.slice(0, 7), 68, 23)
  }

  const tex = new THREE.CanvasTexture(c)
  tex.colorSpace = THREE.SRGBColorSpace
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: true })
  const sprite = new THREE.Sprite(mat)
  sprite.scale.set(isHuman ? 3.8 : 2.8, 0.96, 1)
  sprite.position.set(0, isHuman ? 2.0 : 1.85, 0)
  return sprite
}
