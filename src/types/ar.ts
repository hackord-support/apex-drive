import * as THREE from 'three';

export type ARBackendMode = 'webxr' | 'camera-cv';

export type SteerControlMode = 'arrows' | 'wheel';

export interface ControlInput {
  /** -1 (full left) to +1 (full right) */
  steer: number;
  /** 0 to 1 */
  throttle: number;
  /** 0 to 1 */
  brake: number;
  /** Explicit reverse gear toggle */
  reverseGear: boolean;
  /** Headlights toggle ON/OFF */
  headlightsOn: boolean;
  /** Horn held ON/OFF */
  hornActive: boolean;
}

export interface SurfaceSample {
  /** World-space Y height of the detected surface under the car */
  height: number;
  /** Surface normal vector (default UP (0,1,0)) */
  normal: THREE.Vector3;
  /** Confidence 0..1 of flat surface tracking */
  confidence: number;
  /** True if a physical obstacle/boundary wall is detected ahead */
  obstacleAhead: boolean;
  /** True if a physical obstacle/boundary wall is detected behind */
  obstacleBehind?: boolean;
  /** True if an open surface edge / drop-off / unmapped boundary is ahead */
  edgeAhead?: boolean;
  /** True if an open surface edge / drop-off is detected directly behind */
  edgeBehind?: boolean;
  /** Optional lateral obstacle flags for smooth wall deflection */
  obstacleLeft?: boolean;
  obstacleRight?: boolean;
}

export interface EnvironmentAnalysis {
  /** Average frame brightness 0..1 for lighting/headlights estimation */
  ambientBrightness: number;
  /** Estimated dominant ground tint RGB */
  groundTint: THREE.Color;
  /** Overall flatness score 0..1 across lower-half ground region */
  flatnessScore: number;
  /** Filtered optical flow delta in X, Y across ground grid */
  opticalFlowX: number;
  opticalFlowY: number;
  /** Estimated forward/backward radial flow divergence (walking forward/back) */
  opticalScaleDelta: number;
  /** 24x18 flat-surface mask (1 = flat navigable floor, 0 = edge/obstacle) */
  flatGrid: Float32Array;
  gridCols: number;
  gridRows: number;
}

export interface VehicleTelemetry {
  speedKmh: number;
  signedSpeedMs: number;
  gear: 'D' | 'R' | 'N';
  rpmNormalized: number;
  isBraking: boolean;
  isReversing: boolean;
  steerAngle: number;
  driftIntensity: number;
  justCrashed: boolean;
  crashIntensity: number;
  stoppedAtEdge: boolean;
  headlightsOn: boolean;
  hornActive: boolean;
}

export interface VehicleCollider {
  x: number;
  z: number;
  yaw: number;
  /** Half-width radius of each capsule disc (meters) */
  radius: number;
  /** Longitudinal offset from center to front/rear capsule disc (meters) */
  halfOffset: number;
}

export interface RemotePlayerState {
  id: string;
  name: string;
  color: string;
  vehicle: string;
  x: number;
  y: number;
  z: number;
  yaw: number;
  speed: number;
  steer: number;
  brake: boolean;
  rev: boolean;
  hl: boolean;
  horn: boolean;
}
