import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import type { CarVisualRig } from './CarRigTypes';
import { getVehicleSpec, type VehicleId, type VehicleSpec } from './VehicleCatalog';

let sharedBeamTex: THREE.CanvasTexture | null = null;
let sharedGroundPoolTex: THREE.CanvasTexture | null = null;
const templateRigCache = new Map<string, Promise<CarVisualRig>>();

function getBeamTexture(): THREE.CanvasTexture {
  if (sharedBeamTex) return sharedBeamTex;
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 128;
  const ctx = c.getContext('2d');
  if (ctx) {
    const grad = ctx.createLinearGradient(0, 0, 0, 128);
    grad.addColorStop(0.0, 'rgba(255, 252, 235, 0.55)');
    grad.addColorStop(0.25, 'rgba(230, 244, 255, 0.28)');
    grad.addColorStop(0.7, 'rgba(210, 235, 255, 0.08)');
    grad.addColorStop(1.0, 'rgba(200, 230, 255, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 64, 128);
  }
  sharedBeamTex = new THREE.CanvasTexture(c);
  return sharedBeamTex;
}

function getGroundPoolTexture(): THREE.CanvasTexture {
  if (sharedGroundPoolTex) return sharedGroundPoolTex;
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d');
  if (ctx) {
    ctx.clearRect(0, 0, 256, 256);
    const drawBeam = (cx: number) => {
      const g = ctx.createRadialGradient(cx, 230, 4, cx, 125, 118);
      g.addColorStop(0.0, 'rgba(255, 252, 235, 0.42)');
      g.addColorStop(0.35, 'rgba(235, 246, 255, 0.22)');
      g.addColorStop(0.75, 'rgba(215, 238, 255, 0.06)');
      g.addColorStop(1.0, 'rgba(215, 238, 255, 0.0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.ellipse(cx, 120, 62, 125, 0, 0, Math.PI * 2);
      ctx.fill();
    };
    drawBeam(88);
    drawBeam(168);
  }
  sharedGroundPoolTex = new THREE.CanvasTexture(c);
  return sharedGroundPoolTex;
}

/**
 * Builds realistic working dual headlights:
 * - Two SpotLights illuminating the floor & nearby cars/objects
 * - Two volumetric additive light cone beams extending from the lenses
 * - Additive twin-beam ground light pool so illumination reads clearly in transparent AR
 */
function createHeadlightRig(attachSpotLights: boolean, isBike = false): THREE.Group {
  const group = new THREE.Group();
  group.name = 'car_headlight_group';
  group.userData.isBike = isBike;
  group.visible = false;

  const lensZ = isBike ? -0.17 : -0.225;
  const lensY = isBike ? 0.11 : 0.056;
  const lensX = isBike ? 0.0 : 0.068;
  const sides = isBike ? [0] : [-1, 1];

  const beamLength = 0.92;
  const beamGeo = new THREE.CylinderGeometry(0.012, 0.21, beamLength, 18, 1, true);
  beamGeo.translate(0, -beamLength * 0.5, 0);
  beamGeo.rotateX(Math.PI / 2 - 0.11);

  const beamMat = new THREE.MeshBasicMaterial({
    map: getBeamTexture(),
    color: 0xf4f9ff,
    transparent: true,
    opacity: 0.72,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });

  for (const side of sides) {
    const beam = new THREE.Mesh(beamGeo, beamMat);
    beam.position.set(side * lensX, lensY, lensZ);
    beam.renderOrder = 2;
    group.add(beam);

    const flare = new THREE.Mesh(
      new THREE.PlaneGeometry(0.065, 0.042),
      new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.65,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      })
    );
    flare.position.set(side * lensX, lensY, lensZ - 0.01);
    flare.renderOrder = 3;
    group.add(flare);

    if (attachSpotLights) {
      const spot = new THREE.SpotLight(0xf6fbff, 4.2, 3.0, Math.PI / 6.5, 0.6, 1.5);
      spot.position.set(side * lensX, lensY + 0.01, lensZ);
      spot.target.position.set(side * 0.12, 0.0, lensZ - 1.3);
      group.add(spot);
      group.add(spot.target);
    }
  }

  const pool = new THREE.Mesh(
    new THREE.PlaneGeometry(isBike ? 0.52 : 0.76, 1.25).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({
      map: getGroundPoolTexture(),
      color: 0xf2f8ff,
      transparent: true,
      opacity: 0.75,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    })
  );
  pool.position.set(0, 0.004, lensZ - 0.56);
  pool.renderOrder = 1;
  group.add(pool);

  return group;
}

/**
 * Loads the default McLaren Senna rig (kept as convenience alias).
 */
export async function loadCarVisualRig(): Promise<CarVisualRig> {
  return loadVehicleRigById('mclaren-senna');
}

/**
 * Loads and caches any vehicle GLB from VEHICLE_CATALOG by ID.
 * Returns a fresh clone safe for independent local or remote player animation.
 */
export async function loadVehicleRigById(
  vehicleId: VehicleId | string,
  accentColorHex?: string
): Promise<CarVisualRig> {
  const spec = getVehicleSpec(vehicleId);

  let templatePromise = templateRigCache.get(spec.id);
  if (!templatePromise) {
    templatePromise = loadTemplateRig(spec).catch((err) => {
      templateRigCache.delete(spec.id);
      throw err;
    });
    templateRigCache.set(spec.id, templatePromise);
  }

  const template = await templatePromise;
  if (!accentColorHex && spec.id === 'mclaren-senna') {
    return cloneCarVisualRig(template, null, true);
  }
  return cloneCarVisualRig(template, accentColorHex ?? null, !accentColorHex);
}

async function loadTemplateRig(spec: VehicleSpec): Promise<CarVisualRig> {
  const { url, targetLengthM } = spec;
  const isBike = spec.kind === 'bike';
  const dracoLoader = new DRACOLoader();
  dracoLoader.setDecoderPath('/draco/');

  const loader = new GLTFLoader();
  loader.setDRACOLoader(dracoLoader);

  const gltf = await loader.loadAsync(url);
  const model = gltf.scene;
  model.updateMatrixWorld(true);

  const root = new THREE.Group();
  const bodyGroup = new THREE.Group();
  bodyGroup.name = 'car_body_group';
  root.add(bodyGroup);

  // Locate wheel nodes if present (McLaren Senna, Garage GT, Challenger, Supercar use FL/FR/RL/RR)
  const flObj = model.getObjectByName('FL') ?? null;
  const frObj = model.getObjectByName('FR') ?? null;
  const rlObj = model.getObjectByName('RL') ?? null;
  const rrObj = model.getObjectByName('RR') ?? null;

  const modelHolder = new THREE.Group();
  modelHolder.add(model);

  if (typeof spec.headingOffsetRad === 'number') {
    modelHolder.rotation.y = spec.headingOffsetRad;
  } else if (flObj && rlObj) {
    const flWorld = new THREE.Vector3();
    const rlWorld = new THREE.Vector3();
    flObj.getWorldPosition(flWorld);
    rlObj.getWorldPosition(rlWorld);
    if (flWorld.z > rlWorld.z) {
      modelHolder.rotation.y = Math.PI;
    }
  } else {
    // Ensure longest horizontal dimension aligns along Z (forward/back)
    const rawBox = new THREE.Box3().setFromObject(modelHolder);
    const rawSize = new THREE.Vector3();
    rawBox.getSize(rawSize);
    if (rawSize.x > rawSize.z * 1.15) {
      modelHolder.rotation.y = Math.PI / 2;
    }
  }
  modelHolder.updateMatrixWorld(true);

  const box = new THREE.Box3().setFromObject(modelHolder);
  const size = new THREE.Vector3();
  box.getSize(size);
  const maxHoriz = Math.max(size.x, size.z, 0.001);
  const scale = targetLengthM / maxHoriz;
  modelHolder.scale.setScalar(scale);
  modelHolder.updateMatrixWorld(true);

  const scaledBox = new THREE.Box3().setFromObject(modelHolder);
  const scaledCenter = new THREE.Vector3();
  scaledBox.getCenter(scaledCenter);
  modelHolder.position.set(-scaledCenter.x, -scaledBox.min.y, -scaledCenter.z);
  modelHolder.updateMatrixWorld(true);

  bodyGroup.add(modelHolder);

  const brakeLightsMats: THREE.MeshStandardMaterial[] = [];
  const reverseLightsMats: THREE.MeshStandardMaterial[] = [];
  const headlightsMats: THREE.MeshStandardMaterial[] = [];

  model.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.castShadow = true;
    mesh.receiveShadow = true;

    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const m of mats) {
      const std = m as THREE.MeshStandardMaterial;
      if (!std || !std.isMeshStandardMaterial) continue;
      const mName = std.name.toLowerCase();

      if (
        mName.includes('backligh') ||
        mName.includes('baclight') ||
        mName.includes('red light') ||
        mName.includes('taillight') ||
        mName.includes('brake')
      ) {
        std.emissive = new THREE.Color(0xff1a1a);
        std.emissiveIntensity = 0.5;
        if (!brakeLightsMats.includes(std)) brakeLightsMats.push(std);
      } else if (mName.includes('headlight') || mName.includes('frontlight')) {
        std.emissive = new THREE.Color(0xf0f7ff);
        std.emissiveIntensity = 0.3;
        if (!headlightsMats.includes(std)) headlightsMats.push(std);
      } else if (mName.includes('bodypaint') || mName.includes('orangebody') || mName.includes('paint')) {
        std.envMapIntensity = 1.45;
      } else if ((mName.includes('windows') || mName.includes('glass')) && !mName.includes('darktint')) {
        std.transparent = true;
        std.opacity = 0.28;
        std.envMapIntensity = 1.5;
      }
    }
  });

  const headlightGroup = createHeadlightRig(false, isBike);
  bodyGroup.add(headlightGroup);

  let wheelRadius = isBike ? 0.042 : 0.036;

  const reparentWheel = (wheel: THREE.Object3D | null): THREE.Group | null => {
    if (!wheel) return null;
    wheel.updateMatrixWorld(true);
    const wPos = new THREE.Vector3();
    const wQuat = new THREE.Quaternion();
    const wScale = new THREE.Vector3();
    wheel.matrixWorld.decompose(wPos, wQuat, wScale);

    const wBox = new THREE.Box3().setFromObject(wheel);
    const wSize = new THREE.Vector3();
    wBox.getSize(wSize);
    wheelRadius = Math.max(0.02, wSize.y * 0.5);

    const pivot = new THREE.Group();
    pivot.position.copy(wPos);
    pivot.name = `${wheel.name}_pivot`;
    root.add(pivot);

    wheel.parent?.remove(wheel);
    wheel.position.set(0, 0, 0);
    wheel.quaternion.copy(wQuat);
    wheel.scale.copy(wScale);
    pivot.add(wheel);

    return pivot;
  };

  const frontLeftPivot = reparentWheel(flObj);
  const frontRightPivot = reparentWheel(frObj);
  const rearLeftPivot = reparentWheel(rlObj);
  const rearRightPivot = reparentWheel(rrObj);

  const makeSpinNode = (pivot: THREE.Group | null, name: string): THREE.Object3D | null => {
    if (!pivot || pivot.children.length === 0) return null;
    const wheelChild = pivot.children[0];
    const spinNode = new THREE.Group();
    spinNode.name = name;
    pivot.add(spinNode);
    pivot.remove(wheelChild);
    spinNode.add(wheelChild);
    return spinNode;
  };

  const spinFL = makeSpinNode(frontLeftPivot, 'FL_spin');
  const spinFR = makeSpinNode(frontRightPivot, 'FR_spin');
  const spinRL = makeSpinNode(rearLeftPivot, 'RL_spin');
  const spinRR = makeSpinNode(rearRightPivot, 'RR_spin');

  const shadowPlane = new THREE.Mesh(
    new THREE.PlaneGeometry(1.6, 1.6).rotateX(-Math.PI / 2),
    new THREE.ShadowMaterial({ opacity: 0.52 })
  );
  shadowPlane.position.y = 0.001;
  shadowPlane.name = 'car_shadow_plane';
  shadowPlane.receiveShadow = true;
  root.add(shadowPlane);

  dracoLoader.dispose();

  return {
    root,
    bodyGroup,
    frontLeftPivot,
    frontRightPivot,
    wheels: [spinFL, spinFR, spinRL, spinRR],
    cockpitWheel: null,
    brakeLightsMats,
    reverseLightsMats,
    headlightsMats,
    headlightGroup,
    shadowPlane,
    wheelRadius,
  };
}

/**
 * Clones a loaded vehicle rig for local or remote multiplayer players
 * with zero extra GLB download/Draco decode and independent light/paint materials.
 */
export function cloneCarVisualRig(
  base: CarVisualRig,
  accentColorHex: string | null,
  attachSpotLights = false
): CarVisualRig {
  const root = base.root.clone(true);
  const bodyGroup = root.getObjectByName('car_body_group') as THREE.Group;
  const shadowPlane = root.getObjectByName('car_shadow_plane') as THREE.Mesh;

  const frontLeftPivot = (root.getObjectByName('FL_pivot') as THREE.Group) ?? null;
  const frontRightPivot = (root.getObjectByName('FR_pivot') as THREE.Group) ?? null;
  const spinFL = root.getObjectByName('FL_spin') ?? null;
  const spinFR = root.getObjectByName('FR_spin') ?? null;
  const spinRL = root.getObjectByName('RL_spin') ?? null;
  const spinRR = root.getObjectByName('RR_spin') ?? null;

  const oldHl = bodyGroup.getObjectByName('car_headlight_group');
  const isBike = Boolean(oldHl?.userData?.isBike);
  if (oldHl) bodyGroup.remove(oldHl);
  const headlightGroup = createHeadlightRig(attachSpotLights, isBike);
  bodyGroup.add(headlightGroup);

  const brakeLightsMats: THREE.MeshStandardMaterial[] = [];
  const reverseLightsMats: THREE.MeshStandardMaterial[] = [];
  const headlightsMats: THREE.MeshStandardMaterial[] = [];
  const accentColor = accentColorHex ? new THREE.Color(accentColorHex) : null;
  const matCache = new Map<THREE.Material, THREE.Material>();

  bodyGroup.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    if (headlightGroup.children.includes(mesh)) return;

    const cloneMat = (m: THREE.Material): THREE.Material => {
      const existing = matCache.get(m);
      if (existing) return existing;
      const std = m as THREE.MeshStandardMaterial;
      if (!std?.isMeshStandardMaterial) return m;
      const mName = std.name.toLowerCase();
      if (
        mName.includes('backligh') ||
        mName.includes('baclight') ||
        mName.includes('red light') ||
        mName.includes('taillight') ||
        mName.includes('brake') ||
        mName.includes('headlight') ||
        mName.includes('frontlight') ||
        mName.includes('bodypaint')
      ) {
        const cloned = std.clone();
        matCache.set(m, cloned);
        if (
          mName.includes('backligh') ||
          mName.includes('baclight') ||
          mName.includes('red light') ||
          mName.includes('taillight') ||
          mName.includes('brake')
        ) {
          brakeLightsMats.push(cloned);
        } else if (mName.includes('headlight') || mName.includes('frontlight')) {
          headlightsMats.push(cloned);
        } else if (mName.includes('bodypaint') && accentColor) {
          cloned.color.lerp(accentColor, 0.5);
        }
        return cloned;
      }
      return m;
    };

    if (Array.isArray(mesh.material)) {
      mesh.material = mesh.material.map(cloneMat);
    } else if (mesh.material) {
      mesh.material = cloneMat(mesh.material);
    }
  });

  return {
    root,
    bodyGroup,
    frontLeftPivot,
    frontRightPivot,
    wheels: [spinFL, spinFR, spinRL, spinRR],
    cockpitWheel: null,
    brakeLightsMats,
    reverseLightsMats,
    headlightsMats,
    headlightGroup,
    shadowPlane,
    wheelRadius: base.wheelRadius,
  };
}
