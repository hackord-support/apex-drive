import * as THREE from 'three';
import { SurfaceAnalyzer } from './SurfaceAnalyzer';
import { SensorFusion } from './SensorFusion';
import type { EnvironmentAnalysis, SurfaceSample } from '../types/ar';

export interface CameraARCallbacks {
  onStatusChange: (label: string, confidence: number) => void;
}

/**
 * Universal Live-Camera + Real-Time CV Surface Analyzer + IMU Sensor Fusion AR Manager.
 * Renders pure real-world video behind the McLaren Senna with live environment
 * reflections and zero debug grids/lines.
 */
export class CameraARManager {
  private video: HTMLVideoElement;
  private camera: THREE.PerspectiveCamera;
  private scene: THREE.Scene;
  private ambientLight: THREE.HemisphereLight;
  private dirLight: THREE.DirectionalLight;
  private callbacks: CameraARCallbacks;

  private analyzer = new SurfaceAnalyzer();
  private sensorFusion = new SensorFusion();

  private stream: MediaStream | null = null;
  private isLiveCamera = false;

  private envTexture: THREE.CanvasTexture;
  private latestAnalysis: EnvironmentAnalysis | null = null;

  private imuQuat = new THREE.Quaternion();
  private smoothedCamPos = new THREE.Vector3(0, 0.72, 0.9);
  private smoothedLookAt = new THREE.Vector3(0, 0.08, -1.35);

  constructor(
    video: HTMLVideoElement,
    camera: THREE.PerspectiveCamera,
    scene: THREE.Scene,
    ambientLight: THREE.HemisphereLight,
    dirLight: THREE.DirectionalLight,
    callbacks: CameraARCallbacks
  ) {
    this.video = video;
    this.camera = camera;
    this.scene = scene;
    this.ambientLight = ambientLight;
    this.dirLight = dirLight;
    this.callbacks = callbacks;

    this.envTexture = new THREE.CanvasTexture(this.analyzer.envCanvas);
    this.envTexture.mapping = THREE.EquirectangularReflectionMapping;
    this.envTexture.colorSpace = THREE.SRGBColorSpace;
  }

  public async startCameraAR(): Promise<{ ok: boolean; error?: string }> {
    this.scene.background = null;
    this.scene.fog = null;

    await this.sensorFusion.requestPermissionsAndStart();

    if (!navigator.mediaDevices?.getUserMedia) {
      return {
        ok: false,
        error: 'Camera API unavailable. Please open over HTTPS on a device with a camera.',
      };
    }

    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
        audio: false,
      });

      this.video.srcObject = this.stream;
      await this.video.play();
      this.video.classList.add('active');

      this.isLiveCamera = true;
      this.scene.environment = this.envTexture;
      this.scene.environmentIntensity = 0.9;
      this.callbacks.onStatusChange('LIVE AR ACTIVE', 0.88);
      return { ok: true };
    } catch (err) {
      console.warn('Camera permission/stream unavailable:', err);
      return {
        ok: false,
        error: 'Camera access is required for AR. Allow camera permission and tap Start AR Camera.',
      };
    }
  }

  public recenterOnSurface(carPos: THREE.Vector3): void {
    this.sensorFusion.recenterYaw();
    this.analyzer.resetFloorBaseline();
    if (!this.isLiveCamera) return;

    const hitPos = new THREE.Vector3();
    if (this.sensorFusion.projectScreenToFloor(0, -0.18, this.camera, hitPos)) {
      carPos.copy(hitPos);
    } else {
      const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion);
      forward.y = 0;
      if (forward.lengthSq() < 0.001) forward.set(0, 0, -1);
      forward.normalize();
      carPos.set(
        this.camera.position.x + forward.x * 1.25,
        0,
        this.camera.position.z + forward.z * 1.25
      );
    }
    this.callbacks.onStatusChange('SURFACE RE-ANCHORED', 0.95);
  }

  public update(nowMs: number, dt: number, carPos: THREE.Vector3): void {
    const smooth = 1 - Math.exp(-dt * 11);
    if (this.isLiveCamera && this.sensorFusion.getCameraQuaternion(this.imuQuat)) {
      this.camera.quaternion.copy(this.imuQuat);
    } else {
      const targetCam = new THREE.Vector3(carPos.x * 0.65, 0.92, carPos.z + 1.95);
      this.smoothedCamPos.lerp(targetCam, smooth);
      this.smoothedLookAt.lerp(new THREE.Vector3(carPos.x, carPos.y + 0.08, carPos.z), smooth);
      this.camera.position.copy(this.smoothedCamPos);
      this.camera.lookAt(this.smoothedLookAt);
    }

    if (this.isLiveCamera) {
      const analysis = this.analyzer.analyze(this.video, nowMs);
      this.latestAnalysis = analysis;

      if (this.analyzer.updateEnvReflection(this.video, nowMs)) {
        this.envTexture.needsUpdate = true;
      }

      const brightnessFactor = THREE.MathUtils.lerp(0.68, 1.5, analysis.ambientBrightness);
      this.dirLight.intensity = 1.4 * brightnessFactor;
      this.ambientLight.intensity = 0.85 * brightnessFactor;
      this.ambientLight.groundColor.copy(analysis.groundTint).multiplyScalar(0.8);

      if (this.sensorFusion.isActive) {
        this.camera.position.copy(this.sensorFusion.getCameraPosition());
      }

      const conf = analysis.flatnessScore;
      if (conf >= 0.58) {
        this.callbacks.onStatusChange(`SURFACE LOCKED ${Math.round(conf * 100)}%`, conf);
      } else {
        this.callbacks.onStatusChange('OBSTACLE / EDGE NEARBY', conf);
      }
    }
  }

  public sampleSurfaceAt(carPos: THREE.Vector3, forwardDir: THREE.Vector3): SurfaceSample {
    if (!this.isLiveCamera || !this.latestAnalysis) {
      return {
        height: 0,
        normal: new THREE.Vector3(0, 1, 0),
        confidence: 1.0,
        obstacleAhead: false,
        obstacleBehind: false,
        edgeAhead: false,
        edgeBehind: false,
      };
    }

    const probePoint = (offset: THREE.Vector3): { flatness: number; inView: boolean } => {
      const pt = carPos.clone().add(offset).project(this.camera);
      // Outside the phone camera viewport = unseen real world, NOT an edge or boundary.
      // Ignore a small margin near the very edge of the frame to avoid edge-pixel artifacts.
      const inView =
        pt.z >= -1 && pt.z < 1 && Math.abs(pt.x) <= 0.92 && Math.abs(pt.y) <= 0.92;
      if (!inView) {
        return { flatness: 1.0, inView: false };
      }
      const flat = this.analyzer.sampleFlatnessAtScreen((pt.x + 1) * 0.5, (1 - pt.y) * 0.5);
      return { flatness: flat, inView: true };
    };

    const rightDir = new THREE.Vector3(-forwardDir.z, 0, forwardDir.x).normalize();
    const under = probePoint(new THREE.Vector3(0, 0, 0));
    const aheadNear = probePoint(forwardDir.clone().multiplyScalar(0.28));
    const aheadFar = probePoint(forwardDir.clone().multiplyScalar(0.4));
    const behind = probePoint(forwardDir.clone().multiplyScalar(-0.3));
    const leftFront = probePoint(
      forwardDir.clone().multiplyScalar(0.28).addScaledVector(rightDir, -0.15)
    );
    const rightFront = probePoint(
      forwardDir.clone().multiplyScalar(0.28).addScaledVector(rightDir, 0.15)
    );

    // Only treat real-world visual discontinuities INSIDE the camera view as edges/obstacles.
    // Never stop the car just because it drives toward the phone screen edge.
    const aheadInView = aheadNear.inView || aheadFar.inView;
    const minAheadFlat = Math.min(aheadNear.flatness, aheadFar.flatness);

    const edgeAhead =
      (aheadInView && minAheadFlat < 0.28) ||
      (leftFront.inView && leftFront.flatness < 0.22) ||
      (rightFront.inView && rightFront.flatness < 0.22);

    const edgeBehind = behind.inView && behind.flatness < 0.26;

    const roughness = under.inView ? Math.max(0, 0.55 - under.flatness) * 0.025 : 0;
    const height = Math.sin(carPos.x * 11 + carPos.z * 11) * roughness;

    return {
      height,
      normal: new THREE.Vector3(0, 1, 0),
      confidence: under.inView ? under.flatness : this.latestAnalysis.flatnessScore,
      obstacleAhead: aheadInView && minAheadFlat < 0.34,
      obstacleBehind: behind.inView && behind.flatness < 0.34,
      edgeAhead,
      edgeBehind,
      obstacleLeft: leftFront.inView && leftFront.flatness < 0.3,
      obstacleRight: rightFront.inView && rightFront.flatness < 0.3,
    };
  }

  public getAmbientBrightness(): number {
    return this.latestAnalysis?.ambientBrightness ?? 0.7;
  }

  public stopCameraAR(): void {
    this.isLiveCamera = false;
    this.stopCameraStream();
    this.sensorFusion.stop();
  }

  public dispose(): void {
    this.stopCameraStream();
    this.sensorFusion.stop();
    this.envTexture.dispose();
  }

  private stopCameraStream(): void {
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }
    this.video.srcObject = null;
    this.video.classList.remove('active');
  }
}
