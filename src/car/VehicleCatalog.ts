export type VehicleId =
  | 'mclaren-senna'
  | 'formula-1'
  | 'mustang-compressed'
  | 'challenger'
  | 'motorrad-bike'
  | 'supercar'
  | 'mustang-classic'
  | 'underground-garage';

export interface VehicleSpec {
  id: VehicleId;
  name: string;
  badge: string;
  kind: 'car' | 'bike' | 'scene';
  url: string;
  targetLengthM: number;
  /** Explicit Y rotation (radians) so the vehicle's actual front faces -Z */
  headingOffsetRad?: number;
  /** Capsule disc half-width radius in meters for car-to-car collision */
  collisionRadiusM: number;
  /** Longitudinal offset from center to front/rear capsule discs in meters */
  collisionHalfOffsetM: number;
  /** Default accent tint applied gently for remote players */
  defaultAccent?: string;
}

export const VEHICLE_CATALOG: VehicleSpec[] = [
  {
    id: 'mclaren-senna',
    name: 'McLaren Senna',
    badge: 'CAR',
    kind: 'car',
    url: '/models/mclaren_senna.glb',
    targetLengthM: 0.48,
    collisionRadiusM: 0.115,
    collisionHalfOffsetM: 0.125,
  },
  {
    id: 'formula-1',
    name: 'Formula 1',
    badge: 'F1',
    kind: 'car',
    url: '/models/formula_1.glb',
    targetLengthM: 0.52,
    headingOffsetRad: -Math.PI / 2,
    collisionRadiusM: 0.11,
    collisionHalfOffsetM: 0.145,
  },
  {
    id: 'underground-garage',
    name: 'Garage GT',
    badge: 'CAR',
    kind: 'car',
    url: '/models/underground_garage.glb',
    targetLengthM: 0.48,
    collisionRadiusM: 0.115,
    collisionHalfOffsetM: 0.125,
  },
  {
    id: 'mustang-compressed',
    name: 'Mustang 2021',
    badge: 'CAR',
    kind: 'car',
    url: '/models/mustang_2021.glb',
    targetLengthM: 0.48,
    collisionRadiusM: 0.115,
    collisionHalfOffsetM: 0.125,
  },
  {
    id: 'challenger',
    name: 'Dodge Challenger',
    badge: 'CAR',
    kind: 'car',
    url: '/models/challenger.glb',
    targetLengthM: 0.49,
    headingOffsetRad: -Math.PI / 2,
    collisionRadiusM: 0.115,
    collisionHalfOffsetM: 0.13,
  },
  {
    id: 'motorrad-bike',
    name: 'Motorrad Bike',
    badge: 'BIKE',
    kind: 'bike',
    url: '/models/motorrad_bike.glb',
    targetLengthM: 0.36,
    headingOffsetRad: Math.PI / 2,
    collisionRadiusM: 0.085,
    collisionHalfOffsetM: 0.095,
  },
  {
    id: 'supercar',
    name: 'Supercar',
    badge: 'CAR',
    kind: 'car',
    url: '/models/supercar.glb',
    targetLengthM: 0.48,
    headingOffsetRad: Math.PI,
    collisionRadiusM: 0.115,
    collisionHalfOffsetM: 0.125,
  },
  {
    id: 'mustang-classic',
    name: 'Mustang Classic',
    badge: 'CAR',
    kind: 'car',
    url: '/models/mustang_classic.glb',
    targetLengthM: 0.48,
    collisionRadiusM: 0.115,
    collisionHalfOffsetM: 0.125,
  },
];

const CATALOG_MAP = new Map<string, VehicleSpec>(VEHICLE_CATALOG.map((v) => [v.id, v]));

export function getVehicleSpec(id: string | undefined | null): VehicleSpec {
  if (id && CATALOG_MAP.has(id)) {
    return CATALOG_MAP.get(id)!;
  }
  return VEHICLE_CATALOG[0];
}
