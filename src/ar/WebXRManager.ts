import * as THREE from 'three';
import type { SurfaceSample } from '../types/ar';

interface TrackedPlane {
  mesh: THREE.Mesh;
  lastChangedTime: number;
  orientation: 'horizontal' | 'vertical';
}

interface XRLightEstimateLike {
  primaryLightIntensity?: { x: number; y: number; z: number };
}

type XRLightProbeLike = object;

interface XRSessionWithExtensions extends XRSession {
  requestLightProbe?: () => Promise<XRLightProbeLike>;
}

interface XRFrameWithExtensions extends XRFrame {
  detectedPlanes?: Set<XRPlane>;
  getLightEstimate?: (probe: XRLightProbeLike) => XRLightEstimateLike | null;
}

export interface WebXRCallbacks {
  onSessionEnd: () => void;
  onStatusChange: (label: string, confidence: number) => void;
  onCarAutoPlaced?: (position: THREE.Vector3, quaternion: THREE.Quaternion) => void;
}

/**
 * Native WebXR 'immersive-ar' manager for Android Chrome & WebXR browsers.
 * Uses invisible plane colliders (no blue/cyan grids or wireframes) and
 * continuous 4-wheel surface raycasting + depth sensing + light estimation.
 */
export class WebXRManager {
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private callbacks: WebXRCallbacks;

  private session: XRSession | null = null;
  private baseRefSpace: XRReferenceSpace | null = null;
  private hitTestSource: XRHitTestSource | null = null;
  private hitTestRequested = false;

  private reticle: THREE.Group;
  private planesGroup = new THREE.Group();
  private trackedPlanes = new Map<XRPlane, TrackedPlane>();
  private downwardRaycaster = new THREE.Raycaster();
  private downDir = new THREE.Vector3(0, -1, 0);

  private carPlaced = false;
  private lastKnownFloorY = 0;
  private lastHitPosePos = new THREE.Vector3();
  private hasLastHit = false;

  private lightProbe: XRLightProbeLike | null = null;
  private ambientLight: THREE.HemisphereLight;
  private dirLight: THREE.DirectionalLight;

  private depthObstacleAhead = false;
  private depthObstacleBehind = false;
  private depthObstacleLeft = false;
  private depthObstacleRight = false;
  private depthDropoffAhead = false;
  private depthDropoffBehind = false;
  private wallRaycaster = new THREE.Raycaster();

  private readonly invisiblePlaneMat = new THREE.MeshBasicMaterial({
    colorWrite: false,
    depthWrite: false,
    transparent: true,
    opacity: 0,
    side: THREE.DoubleSide,
  });

  constructor(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    ambientLight: THREE.HemisphereLight,
    dirLight: THREE.DirectionalLight,
    callbacks: WebXRCallbacks
  ) {
    this.renderer = renderer;
    this.scene = scene;
    this.ambientLight = ambientLight;
    this.dirLight = dirLight;
    this.callbacks = callbacks;

    this.reticle = this.createReticle();
    this.reticle.visible = false;
    this.scene.add(this.reticle);
    this.scene.add(this.planesGroup);
  }

  public static async isSupported(): Promise<boolean> {
    if (!('xr' in navigator) || !navigator.xr) return false;
    try {
      return await navigator.xr.isSessionSupported('immersive-ar');
    } catch {
      return false;
    }
  }

  public async start(hudRoot: HTMLElement): Promise<boolean> {
    if (!navigator.xr) return false;

    try {
      const sessionInit: XRSessionInit & Record<string, unknown> = {
        requiredFeatures: ['hit-test'],
        optionalFeatures: [
          'plane-detection',
          'local-floor',
          'anchors',
          'depth-sensing',
          'dom-overlay',
          'light-estimation',
        ],
        domOverlay: { root: hudRoot },
        depthSensing: {
          usagePreference: ['cpu-optimized', 'gpu-optimized'],
          dataFormatPreference: ['luminance-alpha', 'float32'],
        },
      };

      const session = await navigator.xr.requestSession('immersive-ar', sessionInit);
      this.session = session;
      this.renderer.xr.enabled = true;
      this.renderer.xr.setReferenceSpaceType('local-floor');
      await this.renderer.xr.setSession(session);

      this.baseRefSpace =
        this.renderer.xr.getReferenceSpace() ??
        (await session.requestReferenceSpace('local').catch(() => null));

      const xrSession = session as XRSessionWithExtensions;
      if (typeof xrSession.requestLightProbe === 'function') {
        xrSession.requestLightProbe().then(
          (probe: XRLightProbeLike) => {
            this.lightProbe = probe;
          },
          () => {
            this.lightProbe = null;
          }
        );
      }

      session.addEventListener('end', () => this.cleanupSession());
      session.addEventListener('select', () => {
        if (!this.carPlaced && this.reticle.visible) {
          this.placeCarAtReticle();
        }
      });

      this.carPlaced = false;
      this.hitTestRequested = false;
      this.callbacks.onStatusChange('SCANNING SURFACE...', 0.25);
      return true;
    } catch (err) {
      console.warn('WebXR start failed:', err);
      return false;
    }
  }

  public requestRescan(): void {
    this.carPlaced = false;
    this.reticle.visible = true;
    this.callbacks.onStatusChange('POINT AT FLAT SURFACE', 0.3);
  }

  public placeNowIfReady(): boolean {
    if (this.hasLastHit) {
      this.placeCarAtReticle();
      return true;
    }
    return false;
  }

  public updateFrame(
    frame: XRFrame,
    camera: THREE.Camera,
    carWorldPos: THREE.Vector3,
    carYaw: number
  ): void {
    if (!this.session || !this.baseRefSpace) return;

    if (!this.hitTestRequested) {
      this.hitTestRequested = true;
      this.session.requestReferenceSpace('viewer').then((viewerSpace) => {
        this.session?.requestHitTestSource?.({ space: viewerSpace })?.then((source) => {
          this.hitTestSource = source;
        });
      });
    }

    if (this.hitTestSource) {
      const hits = frame.getHitTestResults(this.hitTestSource);
      if (hits.length > 0) {
        const pose = hits[0].getPose(this.baseRefSpace);
        if (pose) {
          this.reticle.matrix.fromArray(pose.transform.matrix);
          this.lastHitPosePos.setFromMatrixPosition(this.reticle.matrix);
          this.lastKnownFloorY = this.lastHitPosePos.y;
          this.hasLastHit = true;

          if (!this.carPlaced) {
            this.reticle.visible = true;
            this.callbacks.onStatusChange('SURFACE LOCKED — TAP TO DRIVE', 0.94);
          }
        }
      } else if (!this.carPlaced) {
        this.reticle.visible = false;
        this.callbacks.onStatusChange('MOVE PHONE OVER FLOOR/TABLE', 0.25);
      }
    }

    const extFrame = frame as XRFrameWithExtensions;

    if (extFrame.detectedPlanes) {
      this.syncDetectedPlanes(frame, extFrame.detectedPlanes, this.baseRefSpace);
    }

    this.updateDepthProbes(extFrame, camera, carWorldPos, carYaw);

    if (this.lightProbe && typeof extFrame.getLightEstimate === 'function') {
      const estimate = extFrame.getLightEstimate(this.lightProbe);
      if (estimate?.primaryLightIntensity) {
        const i = estimate.primaryLightIntensity;
        const avg = THREE.MathUtils.clamp((i.x + i.y + i.z) / 3, 0.35, 1.85);
        this.dirLight.intensity = 1.25 * avg;
        this.ambientLight.intensity = 0.85 * avg;
      }
    }
  }

  public sampleSurfaceAt(worldPos: THREE.Vector3, forwardDir: THREE.Vector3): SurfaceSample {
    const planeMeshes: THREE.Object3D[] = [];
    const verticalMeshes: THREE.Object3D[] = [];
    this.trackedPlanes.forEach((entry) => {
      if (entry.orientation === 'horizontal') {
        planeMeshes.push(entry.mesh);
      } else {
        verticalMeshes.push(entry.mesh);
      }
    });

    // Check WebXR vertical planes (walls/furniture) along front and rear bumpers
    let wallAhead = false;
    let wallBehind = false;
    if (verticalMeshes.length > 0) {
      const bumperOrigin = new THREE.Vector3(worldPos.x, worldPos.y + 0.06, worldPos.z);
      this.wallRaycaster.set(bumperOrigin, forwardDir);
      this.wallRaycaster.far = 0.34;
      wallAhead = this.wallRaycaster.intersectObjects(verticalMeshes, false).length > 0;

      const backwardDir = forwardDir.clone().negate();
      this.wallRaycaster.set(bumperOrigin, backwardDir);
      this.wallRaycaster.far = 0.32;
      wallBehind = this.wallRaycaster.intersectObjects(verticalMeshes, false).length > 0;
    }

    if (planeMeshes.length > 0) {
      const rightDir = new THREE.Vector3(-forwardDir.z, 0, forwardDir.x).normalize();
      const halfTrack = 0.1;
      const halfWheelbase = 0.15;

      const sampleOffsets = [
        forwardDir.clone().multiplyScalar(halfWheelbase).addScaledVector(rightDir, -halfTrack),
        forwardDir.clone().multiplyScalar(halfWheelbase).addScaledVector(rightDir, halfTrack),
        forwardDir.clone().multiplyScalar(-halfWheelbase).addScaledVector(rightDir, -halfTrack),
        forwardDir.clone().multiplyScalar(-halfWheelbase).addScaledVector(rightDir, halfTrack),
      ];

      const heights: number[] = [];
      for (const offset of sampleOffsets) {
        const origin = new THREE.Vector3(
          worldPos.x + offset.x,
          worldPos.y + 0.65,
          worldPos.z + offset.z
        );
        this.downwardRaycaster.set(origin, this.downDir);
        this.downwardRaycaster.far = 2.2;
        const hits = this.downwardRaycaster.intersectObjects(planeMeshes, false);
        heights.push(hits.length > 0 ? hits[0].point.y : this.lastKnownFloorY);
      }

      const avgY = (heights[0] + heights[1] + heights[2] + heights[3]) * 0.25;
      this.lastKnownFloorY = avgY;

      // Open-edge / drop-off probes (stops car on table/surface edges even without walls)
      const probeEdge = (offset: THREE.Vector3): boolean => {
        const origin = new THREE.Vector3(
          worldPos.x + offset.x,
          avgY + 0.45,
          worldPos.z + offset.z
        );
        this.downwardRaycaster.set(origin, this.downDir);
        this.downwardRaycaster.far = 1.6;
        const hits = this.downwardRaycaster.intersectObjects(planeMeshes, false);
        if (hits.length === 0) return true;
        return avgY - hits[0].point.y > 0.055;
      };

      const edgeFrontCenter = probeEdge(forwardDir.clone().multiplyScalar(0.32));
      const edgeFrontLeft = probeEdge(
        forwardDir.clone().multiplyScalar(0.28).addScaledVector(rightDir, -0.11)
      );
      const edgeFrontRight = probeEdge(
        forwardDir.clone().multiplyScalar(0.28).addScaledVector(rightDir, 0.11)
      );
      const edgeRearCenter = probeEdge(forwardDir.clone().multiplyScalar(-0.3));

      const frontAvg = (heights[0] + heights[1]) * 0.5;
      const rearAvg = (heights[2] + heights[3]) * 0.5;
      const leftAvg = (heights[0] + heights[2]) * 0.5;
      const rightAvg = (heights[1] + heights[3]) * 0.5;

      const slopePitch = (frontAvg - rearAvg) / (halfWheelbase * 2);
      const slopeRoll = (leftAvg - rightAvg) / (halfTrack * 2);

      const normal = new THREE.Vector3(0, 1, 0)
        .addScaledVector(forwardDir, -slopePitch)
        .addScaledVector(rightDir, slopeRoll)
        .normalize();

      return {
        height: avgY,
        normal: normal.y > 0.55 ? normal : new THREE.Vector3(0, 1, 0),
        confidence: 0.96,
        obstacleAhead: wallAhead || this.depthObstacleAhead,
        obstacleBehind: wallBehind || this.depthObstacleBehind,
        edgeAhead: edgeFrontCenter || edgeFrontLeft || edgeFrontRight || this.depthDropoffAhead,
        edgeBehind: edgeRearCenter || this.depthDropoffBehind,
        obstacleLeft: this.depthObstacleLeft,
        obstacleRight: this.depthObstacleRight,
      };
    }

    return {
      height: this.lastKnownFloorY,
      normal: new THREE.Vector3(0, 1, 0),
      confidence: this.hasLastHit ? 0.8 : 0.45,
      obstacleAhead: wallAhead || this.depthObstacleAhead,
      obstacleBehind: wallBehind || this.depthObstacleBehind,
      edgeAhead: this.depthDropoffAhead,
      edgeBehind: this.depthDropoffBehind,
      obstacleLeft: this.depthObstacleLeft,
      obstacleRight: this.depthObstacleRight,
    };
  }

  public isCarPlaced(): boolean {
    return this.carPlaced;
  }

  public endSession(): void {
    this.session?.end().catch(() => undefined);
  }

  private updateDepthProbes(
    frame: XRFrameWithExtensions,
    camera: THREE.Camera,
    carPos: THREE.Vector3,
    carYaw: number
  ): void {
    this.depthObstacleAhead = false;
    this.depthObstacleBehind = false;
    this.depthObstacleLeft = false;
    this.depthObstacleRight = false;
    this.depthDropoffAhead = false;
    this.depthDropoffBehind = false;

    if (!this.carPlaced || typeof frame.getDepthInformation !== 'function' || !this.baseRefSpace) {
      return;
    }

    try {
      const pose = frame.getViewerPose(this.baseRefSpace);
      const view = pose?.views?.[0];
      if (!view) return;
      const depthInfo = frame.getDepthInformation(view);
      if (!depthInfo?.getDepthInMeters) return;

      const forward = new THREE.Vector3(-Math.sin(carYaw), 0, -Math.cos(carYaw));
      const right = new THREE.Vector3(Math.cos(carYaw), 0, -Math.sin(carYaw));

      const sampleDepth = (worldPt: THREE.Vector3): { wall: boolean; dropoff: boolean } => {
        const expectedDist = worldPt.distanceTo(camera.position);
        const ndc = worldPt.clone().project(camera);
        if (ndc.z >= 1 || Math.abs(ndc.x) > 0.95 || Math.abs(ndc.y) > 0.95) {
          return { wall: false, dropoff: false };
        }
        const u = (ndc.x + 1) * 0.5;
        const v = (1 - ndc.y) * 0.5;
        const realDepth = depthInfo.getDepthInMeters!(u, v);
        if (realDepth <= 0.12) return { wall: false, dropoff: false };
        return {
          wall: realDepth < expectedDist - 0.18,
          dropoff: realDepth > expectedDist + 0.35,
        };
      };

      const aheadPt = carPos.clone().addScaledVector(forward, 0.34).add(new THREE.Vector3(0, 0.08, 0));
      const behindPt = carPos.clone().addScaledVector(forward, -0.32).add(new THREE.Vector3(0, 0.08, 0));
      const leftPt = carPos.clone().addScaledVector(forward, 0.25).addScaledVector(right, -0.18).add(new THREE.Vector3(0, 0.08, 0));
      const rightPt = carPos.clone().addScaledVector(forward, 0.25).addScaledVector(right, 0.18).add(new THREE.Vector3(0, 0.08, 0));

      const ahead = sampleDepth(aheadPt);
      const behind = sampleDepth(behindPt);
      const left = sampleDepth(leftPt);
      const rightRes = sampleDepth(rightPt);

      this.depthObstacleAhead = ahead.wall;
      this.depthDropoffAhead = ahead.dropoff;
      this.depthObstacleBehind = behind.wall;
      this.depthDropoffBehind = behind.dropoff;
      this.depthObstacleLeft = left.wall;
      this.depthObstacleRight = rightRes.wall;
    } catch {
      // Depth info optional
    }
  }

  private placeCarAtReticle(): void {
    const pos = new THREE.Vector3();
    const quat = new THREE.Quaternion();
    const scale = new THREE.Vector3();
    this.reticle.matrix.decompose(pos, quat, scale);

    this.carPlaced = true;
    this.reticle.visible = false;
    this.callbacks.onStatusChange('AR SURFACE ACTIVE', 0.98);
    this.callbacks.onCarAutoPlaced?.(pos, quat);
  }

  private syncDetectedPlanes(
    frame: XRFrame,
    detectedPlanes: Set<XRPlane>,
    refSpace: XRReferenceSpace
  ): void {
    this.trackedPlanes.forEach((entry, plane) => {
      if (!detectedPlanes.has(plane)) {
        this.planesGroup.remove(entry.mesh);
        entry.mesh.geometry.dispose();
        this.trackedPlanes.delete(plane);
      }
    });

    detectedPlanes.forEach((plane) => {
      const pose = frame.getPose(plane.planeSpace, refSpace);
      if (!pose) return;

      const isHorizontal = plane.orientation !== 'vertical';
      let entry = this.trackedPlanes.get(plane);

      if (!entry) {
        const geom = this.createPlaneGeometry(plane.polygon);
        const mesh = new THREE.Mesh(geom, this.invisiblePlaneMat);
        mesh.matrixAutoUpdate = false;
        this.planesGroup.add(mesh);

        entry = {
          mesh,
          lastChangedTime: plane.lastChangedTime,
          orientation: isHorizontal ? 'horizontal' : 'vertical',
        };
        this.trackedPlanes.set(plane, entry);
      } else if (entry.lastChangedTime < plane.lastChangedTime) {
        entry.lastChangedTime = plane.lastChangedTime;
        const newGeom = this.createPlaneGeometry(plane.polygon);
        entry.mesh.geometry.dispose();
        entry.mesh.geometry = newGeom;
      }

      entry.mesh.matrix.fromArray(pose.transform.matrix);
      entry.mesh.matrixWorldNeedsUpdate = true;
    });
  }

  private createPlaneGeometry(polygon: DOMPointReadOnly[]): THREE.BufferGeometry {
    const geom = new THREE.BufferGeometry();
    const vertices: number[] = [];
    const indices: number[] = [];

    for (const pt of polygon) {
      vertices.push(pt.x, pt.y, pt.z);
    }
    for (let i = 2; i < polygon.length; i++) {
      indices.push(0, i - 1, i);
    }

    geom.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
    geom.setIndex(indices);
    geom.computeVertexNormals();
    return geom;
  }

  private createReticle(): THREE.Group {
    const group = new THREE.Group();
    group.matrixAutoUpdate = false;

    const ring = new THREE.Mesh(
      new THREE.RingGeometry(0.13, 0.155, 36).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({
        color: 0xffffff,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.72,
      })
    );
    const centerDot = new THREE.Mesh(
      new THREE.CircleGeometry(0.02, 20).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({
        color: 0xf97316,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.9,
      })
    );
    group.add(ring, centerDot);
    return group;
  }

  private cleanupSession(): void {
    this.session = null;
    this.hitTestSource = null;
    this.hitTestRequested = false;
    this.lightProbe = null;
    this.reticle.visible = false;
    this.trackedPlanes.forEach((p) => {
      this.planesGroup.remove(p.mesh);
      p.mesh.geometry.dispose();
    });
    this.trackedPlanes.clear();
    this.callbacks.onSessionEnd();
  }
}
