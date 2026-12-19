import * as THREE from 'three';

/**
 * Lightweight circular-buffer tire skid mark system using InstancedMesh
 * with automatic fade-out so stale marks do not linger across camera tilts.
 */
export class SkidMarks {
  private readonly maxMarks = 160;
  private readonly lifetimeMs = 4000;
  private mesh: THREE.InstancedMesh;
  private writeIndex = 0;
  private dummy = new THREE.Object3D();
  private lastLeftPos = new THREE.Vector3();
  private lastRightPos = new THREE.Vector3();
  private hasLast = false;

  private markTimes: Float64Array;
  private markPos: Float32Array;
  private markYaw: Float32Array;

  constructor(scene: THREE.Scene) {
    const geo = new THREE.PlaneGeometry(0.022, 0.08).rotateX(-Math.PI / 2);
    const mat = new THREE.MeshBasicMaterial({
      color: 0x0a0a0c,
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
    });
    this.mesh = new THREE.InstancedMesh(geo, mat, this.maxMarks);
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;
    scene.add(this.mesh);

    this.markTimes = new Float64Array(this.maxMarks);
    this.markPos = new Float32Array(this.maxMarks * 3);
    this.markYaw = new Float32Array(this.maxMarks);
  }

  public update(
    carPos: THREE.Vector3,
    carYaw: number,
    speedMs: number,
    driftIntensity: number,
    isBraking: boolean,
    nowMs = performance.now()
  ): void {
    const shouldMark =
      Math.abs(speedMs) > 0.65 && (driftIntensity > 0.22 || (isBraking && Math.abs(speedMs) > 1.2));

    if (shouldMark) {
      const forward = new THREE.Vector3(-Math.sin(carYaw), 0, -Math.cos(carYaw));
      const right = new THREE.Vector3(-forward.z, 0, forward.x);

      const rearCenter = carPos.clone().addScaledVector(forward, -0.145);
      const leftPt = rearCenter.clone().addScaledVector(right, -0.098);
      const rightPt = rearCenter.clone().addScaledVector(right, 0.098);

      if (!this.hasLast || leftPt.distanceTo(this.lastLeftPos) > 0.055) {
        this.addMark(leftPt, carYaw, nowMs);
        this.addMark(rightPt, carYaw, nowMs);
        this.lastLeftPos.copy(leftPt);
        this.lastRightPos.copy(rightPt);
        this.hasLast = true;
      }
    } else {
      this.hasLast = false;
    }

    this.tickFade(nowMs);
  }

  public tickFade(nowMs: number): void {
    if (this.mesh.count === 0) return;

    let dirty = false;
    for (let i = 0; i < this.mesh.count; i++) {
      const created = this.markTimes[i];
      if (created <= 0) continue;

      const age = nowMs - created;
      if (age >= this.lifetimeMs) {
        this.markTimes[i] = 0;
        this.dummy.position.set(0, -100, 0);
        this.dummy.scale.set(0, 0, 0);
        this.dummy.updateMatrix();
        this.mesh.setMatrixAt(i, this.dummy.matrix);
        dirty = true;
      } else if (age > this.lifetimeMs * 0.55) {
        const t = 1 - (age - this.lifetimeMs * 0.55) / (this.lifetimeMs * 0.45);
        const s = Math.max(0.01, t);
        const p = i * 3;
        this.dummy.position.set(this.markPos[p], this.markPos[p + 1], this.markPos[p + 2]);
        this.dummy.rotation.set(0, this.markYaw[i], 0);
        this.dummy.scale.set(s, 1, s);
        this.dummy.updateMatrix();
        this.mesh.setMatrixAt(i, this.dummy.matrix);
        dirty = true;
      }
    }

    if (dirty) {
      this.mesh.instanceMatrix.needsUpdate = true;
    }
  }

  public clear(): void {
    this.writeIndex = 0;
    this.mesh.count = 0;
    this.hasLast = false;
    this.markTimes.fill(0);
  }

  private addMark(pos: THREE.Vector3, yaw: number, nowMs: number): void {
    const i = this.writeIndex;
    const p = i * 3;
    this.markTimes[i] = nowMs;
    this.markPos[p] = pos.x;
    this.markPos[p + 1] = pos.y + 0.002;
    this.markPos[p + 2] = pos.z;
    this.markYaw[i] = yaw;

    this.dummy.position.set(pos.x, pos.y + 0.002, pos.z);
    this.dummy.rotation.set(0, yaw, 0);
    this.dummy.scale.set(1, 1, 1);
    this.dummy.updateMatrix();

    this.mesh.setMatrixAt(i, this.dummy.matrix);
    this.mesh.instanceMatrix.needsUpdate = true;

    this.writeIndex = (this.writeIndex + 1) % this.maxMarks;
    if (this.mesh.count < this.maxMarks) {
      this.mesh.count++;
    }
  }
}
