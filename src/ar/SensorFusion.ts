import * as THREE from 'three';

/**
 * Stable mobile orientation AR anchor using Three.js's standard DeviceOrientation
 * quaternion math (alpha/beta/gamma + screen orientation angle).
 *
 * Camera position stays anchored at a fixed eye point so tilting the phone
 * up, down, left, or right NEVER produces false translational sliding onto walls.
 */
export class SensorFusion {
  private hasOrientation = false;
  private alpha = 0;
  private beta = 48;
  private gamma = 0;
  private screenAngle = 0;

  private baselineYaw: number | null = null;
  private smoothedQuat = new THREE.Quaternion();
  private targetQuat = new THREE.Quaternion();

  private readonly zee = new THREE.Vector3(0, 0, 1);
  private readonly euler = new THREE.Euler();
  private readonly q0 = new THREE.Quaternion();
  private readonly q1 = new THREE.Quaternion(-Math.sqrt(0.5), 0, 0, Math.sqrt(0.5));

  // Fixed anchor eye position in AR world space (prevents tilt-induced car sliding)
  private readonly worldOffset = new THREE.Vector3(0, 0.7, 0);

  private raycaster = new THREE.Raycaster();
  private floorPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);

  private boundOnOrientation = (e: DeviceOrientationEvent) => this.onDeviceOrientation(e);
  private boundOnScreenChange = () => this.updateScreenOrientation();

  public async requestPermissionsAndStart(): Promise<boolean> {
    this.updateScreenOrientation();

    const DeviceOrientationCtor = window.DeviceOrientationEvent as unknown as {
      requestPermission?: () => Promise<'granted' | 'denied'>;
    };

    if (typeof DeviceOrientationCtor?.requestPermission === 'function') {
      try {
        const res = await DeviceOrientationCtor.requestPermission();
        if (res !== 'granted') return false;
      } catch {
        return false;
      }
    }

    window.addEventListener('deviceorientation', this.boundOnOrientation, true);
    window.addEventListener('orientationchange', this.boundOnScreenChange);
    return true;
  }

  public stop(): void {
    window.removeEventListener('deviceorientation', this.boundOnOrientation, true);
    window.removeEventListener('orientationchange', this.boundOnScreenChange);
  }

  public recenterYaw(): void {
    this.baselineYaw = null;
    this.worldOffset.set(0, 0.7, 0);
  }

  public get isActive(): boolean {
    return this.hasOrientation;
  }

  private updateScreenOrientation(): void {
    if (window.screen?.orientation && typeof window.screen.orientation.angle === 'number') {
      this.screenAngle = window.screen.orientation.angle;
    } else if (typeof (window as unknown as { orientation?: number }).orientation === 'number') {
      this.screenAngle = (window as unknown as { orientation: number }).orientation;
    } else {
      this.screenAngle = 0;
    }
  }

  private onDeviceOrientation(event: DeviceOrientationEvent): void {
    if (event.alpha === null || event.beta === null || event.gamma === null) return;
    this.hasOrientation = true;
    if (this.baselineYaw === null) {
      this.baselineYaw = event.alpha;
    }
    this.alpha = event.alpha - this.baselineYaw;
    this.beta = event.beta;
    this.gamma = event.gamma;
  }

  /**
   * Returns the anchored camera eye position.
   */
  public getCameraPosition(): THREE.Vector3 {
    return this.worldOffset;
  }

  /**
   * Adaptive-SLERP IMU quaternion: steady at rest (suppresses micro-jitter),
   * fast and responsive when rotating/tilting.
   */
  public getCameraQuaternion(out: THREE.Quaternion): boolean {
    if (!this.hasOrientation) return false;

    const alphaRad = THREE.MathUtils.degToRad(this.alpha);
    const betaRad = THREE.MathUtils.degToRad(this.beta);
    const gammaRad = THREE.MathUtils.degToRad(this.gamma);
    const orientRad = THREE.MathUtils.degToRad(this.screenAngle);

    this.euler.set(betaRad, alphaRad, -gammaRad, 'YXZ');
    this.targetQuat.setFromEuler(this.euler);
    this.targetQuat.multiply(this.q1);
    this.targetQuat.multiply(this.q0.setFromAxisAngle(this.zee, -orientRad));

    const angleDiff = this.smoothedQuat.angleTo(this.targetQuat);
    const adaptiveSlerp = THREE.MathUtils.clamp(0.14 + angleDiff * 2.2, 0.14, 0.55);

    this.smoothedQuat.slerp(this.targetQuat, adaptiveSlerp);
    out.copy(this.smoothedQuat);
    return true;
  }

  public projectScreenToFloor(
    ndcX: number,
    ndcY: number,
    camera: THREE.Camera,
    out: THREE.Vector3
  ): boolean {
    this.raycaster.setFromCamera(new THREE.Vector2(ndcX, ndcY), camera);
    const hit = this.raycaster.ray.intersectPlane(this.floorPlane, out);
    if (!hit) return false;
    if (hit.distanceTo(camera.position) > 8.0) {
      const dir = hit.clone().sub(camera.position).normalize();
      out.copy(camera.position).addScaledVector(dir, 3.5);
      out.y = 0;
    }
    return true;
  }
}
