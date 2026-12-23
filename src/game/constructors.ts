import type {
  CarSpecs,
  ConstructorDef,
  ConstructorId,
  UpgradeLevels,
  UpgradeStat,
} from './types'

export const CONSTRUCTORS: readonly ConstructorDef[] = [
  {
    id: 'apex',
    name: 'Gridline Works',
    shortName: 'GRD',
    tagline: 'Balanced Factory Entry',
    specialty: 'Predictable balance & forgiving corner recovery',
    unlockCost: 0,
    primaryColor: '#eef4fa',
    secondaryColor: '#0f172a',
    accentColor: '#10b981',
    helmetColor: '#34d399',
    ratings: {
      topSpeed: 76,
      acceleration: 77,
      downforce: 78,
      ersEfficiency: 78,
      tireEndurance: 78,
      driftBoost: 77,
    },
  },
  {
    id: 'silver',
    name: 'Quicksilver Racing',
    shortName: 'QSR',
    tagline: 'Top Speed & ERS Efficiency',
    specialty: 'Blistering straight-line power & deep ERS battery',
    unlockCost: 450,
    primaryColor: '#cfd8e3',
    secondaryColor: '#111827',
    accentColor: '#00d2be',
    helmetColor: '#2dd4bf',
    ratings: {
      topSpeed: 93,
      acceleration: 82,
      downforce: 80,
      ersEfficiency: 94,
      tireEndurance: 84,
      driftBoost: 79,
    },
  },
  {
    id: 'rosso',
    name: 'Vermilion Motorsport',
    shortName: 'VRM',
    tagline: 'Explosive Acceleration & Corner Exit',
    specialty: 'Ferocious low-gear traction out of city hairpins',
    unlockCost: 700,
    primaryColor: '#dc143c',
    secondaryColor: '#181216',
    accentColor: '#fbbf24',
    helmetColor: '#facc15',
    ratings: {
      topSpeed: 88,
      acceleration: 95,
      downforce: 83,
      ersEfficiency: 84,
      tireEndurance: 80,
      driftBoost: 85,
    },
  },
  {
    id: 'bull',
    name: 'Thunderhead Aero',
    shortName: 'THD',
    tagline: 'Extreme Downforce & High-Speed Cornering',
    specialty: 'Razor-sharp turn-in & fearless flat-out chicanes',
    unlockCost: 950,
    primaryColor: '#12204a',
    secondaryColor: '#ef233c',
    accentColor: '#facc15',
    helmetColor: '#f97316',
    ratings: {
      topSpeed: 89,
      acceleration: 88,
      downforce: 96,
      ersEfficiency: 88,
      tireEndurance: 85,
      driftBoost: 84,
    },
  },
  {
    id: 'papaya',
    name: 'Blaze Velocity',
    shortName: 'BLZ',
    tagline: 'Balanced Agility & Drift Boost Charge',
    specialty: 'Rapid ERS regeneration from controlled street drifts',
    unlockCost: 1150,
    primaryColor: '#ff7a00',
    secondaryColor: '#1b202b',
    accentColor: '#38bdf8',
    helmetColor: '#fb923c',
    ratings: {
      topSpeed: 87,
      acceleration: 89,
      downforce: 90,
      ersEfficiency: 87,
      tireEndurance: 86,
      driftBoost: 96,
    },
  },
  {
    id: 'emerald',
    name: 'Emerald Heritage',
    shortName: 'EMR',
    tagline: 'Rain grip & stability',
    specialty: 'Unshakable wet-track traction and corner composure',
    unlockCost: 1350,
    primaryColor: '#00594f',
    secondaryColor: '#0a1f1c',
    accentColor: '#b7e43c',
    helmetColor: '#bef264',
    ratings: {
      topSpeed: 85,
      acceleration: 85,
      downforce: 89,
      ersEfficiency: 86,
      tireEndurance: 97,
      driftBoost: 86,
    },
  },
  {
    id: 'hyper',
    name: 'Hyper Prototype',
    shortName: 'HYP',
    tagline: 'Experimental Aero Beast',
    specialty: 'Championship Finals prototype with supreme aero & ERS',
    unlockCost: 3200,
    championshipUnlock: true,
    primaryColor: '#0e1726',
    secondaryColor: '#38bdf8',
    accentColor: '#f43f5e',
    helmetColor: '#e879f9',
    ratings: {
      topSpeed: 98,
      acceleration: 96,
      downforce: 97,
      ersEfficiency: 96,
      tireEndurance: 94,
      driftBoost: 96,
    },
  },
] as const

export const CONSTRUCTOR_MAP: Record<ConstructorId, ConstructorDef> = Object.fromEntries(
  CONSTRUCTORS.map((c) => [c.id, c]),
) as Record<ConstructorId, ConstructorDef>

export interface UpgradeDef {
  stat: UpgradeStat
  name: string
  shortLabel: string
  description: string
  costs: readonly [number, number, number, number, number]
}

export const UPGRADE_DEFS: readonly UpgradeDef[] = [
  {
    stat: 'power',
    name: 'Power Unit',
    shortLabel: 'TOP SPEED',
    description: '+Top speed & stronger DRS straightaway velocity',
    costs: [150, 300, 520, 820, 1200],
  },
  {
    stat: 'aero',
    name: 'Aero Package',
    shortLabel: 'CORNER GRIP',
    description: '+High-speed downforce & tighter apex cornering',
    costs: [150, 300, 520, 820, 1200],
  },
  {
    stat: 'ers',
    name: 'ERS Battery',
    shortLabel: 'BOOST & REGEN',
    description: '+Longer ERS turbo boost & faster braking/drift recharge',
    costs: [140, 280, 480, 760, 1100],
  },
  {
    stat: 'brakes',
    name: 'Carbon Brakes',
    shortLabel: 'LATE BRAKING',
    description: '+Sharper hairpin deceleration & ERS braking harvest',
    costs: [130, 260, 460, 720, 1050],
  },
  {
    stat: 'chassis',
    name: 'Lightweight Chassis',
    shortLabel: 'ACCEL & DRIFT',
    description: '+Faster launch acceleration & crisp drift exit control',
    costs: [140, 280, 500, 780, 1150],
  },
]

export const MAX_UPGRADE_LEVEL = 5

export const DEFAULT_UPGRADES: UpgradeLevels = {
  power: 0,
  aero: 0,
  ers: 0,
  brakes: 0,
  chassis: 0,
}

export function getUpgradeCost(stat: UpgradeStat, currentLevel: number): number | null {
  if (currentLevel >= MAX_UPGRADE_LEVEL) return null
  const def = UPGRADE_DEFS.find((u) => u.stat === stat)
  if (!def) return null
  return def.costs[Math.max(0, currentLevel)] ?? null
}

/**
 * Translates a constructor + garage upgrade levels into concrete arcade-sim physics specs.
 * Speed units are m/s (1 m/s = 3.6 km/h).
 * - Normal full gas (W / Space): ~63–74 m/s (~227–266 km/h) — planted, easy to steer around turns!
 * - Straightaway Boost + DRS (Shift): ~97–112 m/s (~350–403 km/h) — blistering straights where
 *   drive-by-wire widens your turning arc so releasing Shift sets you up cleanly for corners!
 */
export function computeCarSpecs(
  constructorId: ConstructorId,
  upgrades: UpgradeLevels = DEFAULT_UPGRADES,
): CarSpecs {
  const c = CONSTRUCTOR_MAP[constructorId] ?? CONSTRUCTOR_MAP.apex
  const r = c.ratings

  const speedNorm = (r.topSpeed - 75) / 25 // ~0..0.92
  const accelNorm = (r.acceleration - 75) / 25
  const aeroNorm = (r.downforce - 75) / 25
  const ersNorm = (r.ersEfficiency - 75) / 25
  const tireNorm = (r.tireEndurance - 75) / 25
  const driftNorm = (r.driftBoost - 75) / 25

  const pLvl = Math.min(MAX_UPGRADE_LEVEL, Math.max(0, upgrades.power))
  const aLvl = Math.min(MAX_UPGRADE_LEVEL, Math.max(0, upgrades.aero))
  const eLvl = Math.min(MAX_UPGRADE_LEVEL, Math.max(0, upgrades.ers))
  const bLvl = Math.min(MAX_UPGRADE_LEVEL, Math.max(0, upgrades.brakes))
  const cLvl = Math.min(MAX_UPGRADE_LEVEL, Math.max(0, upgrades.chassis))

  return {
    topSpeedMps: 62.5 + speedNorm * 5.0 + pLvl * 1.1, // 62.5..72.5 m/s (~205..245 km/h equilibrium W cruise!)
    accelMps2: 32.5 + accelNorm * 4.2 + cLvl * 1.1,
    brakeMps2: 60.0 + aeroNorm * 5.0 + bLvl * 2.5,
    gripFactor: 1.08 + aeroNorm * 0.15 + aLvl * 0.032,
    downforceFactor: 1.08 + aeroNorm * 0.18 + aLvl * 0.035,
    ersCapacity: 100,
    ersRegenRate: 16.0 + ersNorm * 3.2 + eLvl * 0.9 + bLvl * 0.4,
    ersDrainRate: Math.max(14, 20 - ersNorm * 3.2 - eLvl * 0.8),
    ersBoostMps: 25.0 + ersNorm * 3.5 + eLvl * 0.9, // +90..115 km/h Shift straightaway surge!
    drsBonusMps: 11.5 + speedNorm * 1.8 + pLvl * 0.4, // +41..54 km/h DRS wing on straights!
    driftControl: 1.0 + driftNorm * 0.16 + cLvl * 0.04,
    driftChargeMult: 1.0 + driftNorm * 0.35 + eLvl * 0.08,
    tireWearMult: 0, // Tire durability removed — consistent grip every lap!
    rainGripMult: Math.min(0.98, 0.86 + tireNorm * 0.1 + aLvl * 0.015),
  }
}

export const F1_POINTS_TABLE = [25, 18, 15, 12, 10, 8, 6, 4, 2, 1] as const

export function pointsForPosition(pos: number): number {
  return F1_POINTS_TABLE[pos - 1] ?? 0
}
