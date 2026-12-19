import * as THREE from 'three';

export interface CarVisualRig {
  root: THREE.Group;
  bodyGroup: THREE.Group;
  frontLeftPivot: THREE.Group | null;
  frontRightPivot: THREE.Group | null;
  wheels: Array<THREE.Object3D | null>; // [FL, FR, RL, RR]
  cockpitWheel: THREE.Object3D | null;
  brakeLightsMats: THREE.MeshStandardMaterial[];
  reverseLightsMats: THREE.MeshStandardMaterial[];
  headlightsMats: THREE.MeshStandardMaterial[];
  headlightGroup: THREE.Group;
  shadowPlane: THREE.Mesh;
  wheelRadius: number;
}
